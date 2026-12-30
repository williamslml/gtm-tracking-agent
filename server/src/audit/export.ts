/** Guarda la auditoría como `.md` en la carpeta de informes del cliente. */
import { getProperty } from '../gtm/client.js';
import { cleanForReport } from '../lib/redact.js';
import { writeTextAtomic } from '../store/atomic-file.js';
import { inertLine, inertText, renderTable } from '../store/markdown.js';
import { reportPath } from '../store/reports.js';
import { localDay } from '../store/today.js';
import type { Finding } from './rules.js';
import type { AuditReport } from './service.js';

const HEADERS = ['Gravedad', 'Certeza', 'Elemento', 'Evidencia', 'Impacto', 'Corrección'];
const rowOf = (item: Finding) =>
  [
    item.severity,
    item.confidence,
    `${item.entity.name} (${item.entity.kind})`,
    item.evidence,
    item.impact,
    item.fix,
  ].map((text) => inertText(cleanForReport(text)));

export function renderAudit(report: AuditReport): string {
  const section = (title: string, findings: Finding[], empty: string) =>
    `## ${title}\n\n${findings.length > 0 ? renderTable({ headers: HEADERS, rows: findings.map(rowOf) }) : empty}\n`;
  const version = report.published ? `versión ${report.published.containerVersionId}` : 'sin versión publicada';
  const scope =
    report.scope === 'all' ? 'Alcance: todo el contenedor.' : 'Alcance: solo los eventos elegidos en monitoring.md.';
  return [
    `# Auditoría de ${report.propertyAlias}\n`,
    `${report.containerPublicId ?? 'Contenedor'}, ${version}. Revisado el ${localDay(report.auditedAt)}. ${scope}\n`,
    section(
      'Publicado',
      report.published?.findings ?? [],
      report.published ? 'Las reglas no encontraron problemas.' : 'No hay una versión publicada que revisar.'
    ),
    ...(report.workspace
      ? [
          section(
            'Cambios sin publicar',
            report.workspace.newFindings,
            'Los cambios del workspace no agregan problemas.'
          ),
        ]
      : []),
    `## Sin revisar\n\n${report.notReviewed.length > 0 ? report.notReviewed.map((item) => `- ${inertLine(cleanForReport(item))}`).join('\n') : 'Nada quedó sin revisar.'}\n`,
    'Los puntos «por revisar» necesitan que una persona los confirme. Esta auditoría no certifica el cumplimiento de ninguna ley.\n',
  ].join('\n');
}

export async function exportAudit(report: AuditReport): Promise<string> {
  const file = reportPath('audit', (await getProperty(report.propertyAlias)).client, report.propertyAlias);
  writeTextAtomic(file, renderAudit(report));
  return file;
}
