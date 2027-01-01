/** Auditoría de solo lectura: junta las reglas, el sitio, los otros contenedores y GA4. */
import type { tagmanager_v2 } from 'googleapis';
import { readWorkspace } from '../approval/workspace-snapshot.js';
import { eventsInVersion, readPropertyCatalog } from '../catalog/query.js';
import { detectContainerRoles } from '../gtm/container-detection.js';
import { pickDefaultWorkspaceId } from '../gtm/api/workspaces.js';
import { getGtmClient, getProperty } from '../gtm/client.js';
import { readClientContext } from '../gtm/client-context.js';
import { listVocabulary } from '../gtm/knowledge.js';
import { extractSdkEventName, extractTagEventName, isSdkInstallTag } from '../gtm/tagging-style.js';
import { duplicateDestinations, listPlatformConnections } from '../gtm/platform-consents.js';
import { missingRowsNotes, monitorProperty } from '../ga4/monitor.js';
import { readWatchlist } from '../ga4/watchlist.js';
import { ga4LinkOf } from '../ga4/report.js';
import { withCancellableBrowser } from '../browser/cancellable.js';
import { AppError } from '../lib/errors.js';
import type { Operation } from '../lib/operation.js';
import { findingsWithin, partOf, type AuditScope } from './scope.js';
import { findingKey, runRules, sortFindings, type Finding } from './rules.js';

export interface AuditReport {
  propertyAlias: string;
  scope: AuditScope;
  containerPublicId: string | null;
  auditedAt: string;
  published: {
    containerVersionId: string;
    name: string | null;
    reviewed: { tags: number; triggers: number; variables: number; events: number };
    findings: Finding[];
  } | null;
  /** Solo lo que cambiaría respecto de lo publicado. */
  workspace: { workspaceId: string; newFindings: Finding[]; resolved: number } | null;
  /** Lo que no se pudo revisar. No significa que esté bien. */
  notReviewed: string[];
}

/** Lo que las reglas no alcanzan a ver en esta versión. */
function blindSpots(
  version: tagmanager_v2.Schema$ContainerVersion,
  part: tagmanager_v2.Schema$ContainerVersion
): string[] {
  const active = (content: tagmanager_v2.Schema$ContainerVersion) =>
    (content.tag ?? []).filter((tag) => tag.paused !== true);
  // Un nombre que sale de una variable podría ser el de un evento elegido: se avisa con cualquier alcance.
  const dynamic = active(version).filter((tag) => tag.type === 'gaawe' && !extractTagEventName(tag));
  const customHtml = active(part).filter(
    (tag) => tag.type === 'html' && !isSdkInstallTag(tag) && !extractSdkEventName(tag)
  );
  const javascript = (part.variable ?? []).filter((variable) => variable.type === 'jsm');
  return [
    ...(javascript.length > 0
      ? [
          `Datos personales en ${javascript.length} variable(s) de JavaScript: se revisa su código, no el valor que devuelve.`,
        ]
      : []),
    ...(dynamic.length > 0
      ? [`Nombre y llegada de ${dynamic.length} evento(s) de GA4: su nombre sale de una variable.`]
      : []),
    ...(customHtml.length > 0
      ? [
          `Datos personales en ${customHtml.length} tag(s) de HTML personalizado: solo se miran las variables que usan, no lo que envía su código.`,
        ]
      : []),
  ];
}

const reasonOf = (error: unknown) => (error instanceof AppError ? error.message : 'ocurrió un error inesperado.');

export async function auditProperty(
  propertyAlias: string,
  options: { scope?: AuditScope; checkSite?: boolean } = {},
  operation: Operation = {}
): Promise<AuditReport> {
  const property = await getProperty(propertyAlias);
  const { scope = 'all' } = options;
  const watched = new Set(readWatchlist(property).map((event) => event.eventName));
  if (scope === 'monitored' && watched.size === 0) {
    throw new AppError(
      'VALIDATION_ERROR',
      'No hay eventos elegidos en monitoring.md. Audita todo el contenedor o elige antes qué eventos vigilar.'
    );
  }
  const notReviewed: string[] = [];
  const attempt = async <T>(what: string, run: () => Promise<T>): Promise<T | null> => {
    operation.signal?.throwIfAborted();
    try {
      return await run();
    } catch (error) {
      operation.signal?.throwIfAborted();
      notReviewed.push(`${what}: ${reasonOf(error)}`);
      return null;
    }
  };

  operation.progress?.(0, 4, 'Leyendo el contenedor');
  const { rows, published } = await readPropertyCatalog(property);
  const { live } = published;
  const vocabulary = await attempt('Nombres frente a Knowledge', listVocabulary);
  // Los nombres que el cliente ya usa y confirmó no son un error de nomenclatura.
  const own = (readClientContext(property).conventions?.events ?? []).filter(
    (event) => !vocabulary?.events.some((known) => known.name === event.name)
  );
  const knowledge = vocabulary && {
    ...vocabulary,
    events: [
      ...vocabulary.events,
      ...own.map((event) => ({
        name: event.name,
        description: '',
        protectionLevel: 'custom' as const,
        parameters: [],
      })),
    ],
  };
  const publishedPart = live && (scope === 'all' ? live : partOf(live, watched));
  const within = (...parts: Array<tagmanager_v2.Schema$ContainerVersion | null>) =>
    scope === 'all'
      ? () => true
      : findingsWithin(
          parts.filter((part) => part !== null),
          watched
        );
  const all = live ? runRules({ version: live, knowledge }) : [];
  const findings = all.filter(within(publishedPart));
  if (scope === 'monitored')
    notReviewed.push('El resto del contenedor: se pidieron solo los eventos elegidos en monitoring.md.');
  if (knowledge?.events.length === 0) notReviewed.push('Nombres frente a Knowledge: no hay eventos en glossary.md.');
  if (live) notReviewed.push(...blindSpots(live, publishedPart!));
  else notReviewed.push('Versión publicada: este contenedor todavía no publicó ninguna.');

  operation.progress?.(1, 4, 'Revisando el workspace');
  const activeWorkspaceId =
    property.activeWorkspaceId ??
    (await attempt('Cambios del workspace', () =>
      getGtmClient().listWorkspaces(property).then(pickDefaultWorkspaceId)
    )) ??
    null;
  let workspace: AuditReport['workspace'] = null;
  if (activeWorkspaceId) {
    workspace = await attempt('Cambios del workspace', async () => {
      const client = getGtmClient();
      const [{ tags, triggers, variables, templates }, builtIn] = await Promise.all([
        readWorkspace(client, property, activeWorkspaceId),
        client.listBuiltInVariables(property, activeWorkspaceId),
      ]);
      const version = {
        ...live,
        tag: tags,
        trigger: triggers,
        variable: variables,
        builtInVariable: builtIn,
        // Se leen solo si algo las usa.
        customTemplate: templates.length > 0 ? templates : live?.customTemplate,
      };
      const inScope = within(publishedPart, scope === 'all' ? version : partOf(version, watched));
      const after = runRules({ version, knowledge }).filter(inScope);
      // Mismo alcance en los dos lados: un cambio puede sumar a un evento elegido algo que ya existía.
      const before = all.filter(inScope);
      const known = new Set(before.map(findingKey));
      // El mismo problema puede cambiar de texto, por ejemplo al sumar otro tag: eso no lo resuelve.
      const problem = ({ rule, entity }: Finding) => JSON.stringify([rule, entity.kind, entity.id ?? entity.name]);
      const now = new Set(after.map(problem));
      return {
        workspaceId: activeWorkspaceId,
        newFindings: after.filter((item) => !known.has(findingKey(item))),
        resolved: [...new Set(before.map(problem))].filter((key) => !now.has(key)).length,
      };
    });
  }

  const connections = await attempt('Destinos en otros contenedores', () => listPlatformConnections(property.client));
  for (const { propertyAliases, message } of duplicateDestinations(connections ?? [])) {
    if (!propertyAliases.includes(propertyAlias)) continue;
    findings.push({
      rule: 'destino-en-varios-contenedores',
      severity: 'media',
      confidence: 'por revisar',
      entity: { kind: 'contenedor', id: property.containerId, name: propertyAlias },
      evidence: message,
      impact: 'Si los dos envían el mismo evento en la misma página, se cuenta dos veces.',
      fix: 'Deja ese destino en un solo contenedor o separa las páginas de cada uno.',
    });
  }

  operation.progress?.(2, 4, 'Revisando el sitio');
  if (options.checkSite === false) notReviewed.push('Sitio: no se pidió revisarlo.');
  else if (!property.baseUrl) notReviewed.push('Sitio: falta la dirección de esta propiedad.');
  else {
    const detection = await attempt('Sitio', () =>
      withCancellableBrowser('validation', operation.signal, () =>
        detectContainerRoles(property.client, [property.baseUrl!])
      )
    );
    const failed = detection?.pages.filter((page) => page.error) ?? [];
    if (failed.length > 0)
      notReviewed.push(`Sitio: no cargaron ${failed.length} de ${detection!.pages.length} páginas.`);
    for (const warning of (detection?.warnings ?? []).filter((text) => !text.startsWith('No se pudo revisar'))) {
      findings.push({
        rule: 'sitio',
        severity: 'media',
        confidence: 'por revisar',
        entity: { kind: 'contenedor', id: property.containerId, name: propertyAlias },
        evidence: warning,
        impact: 'La medición del sitio puede no ser la que muestra este contenedor.',
        fix: 'Confirma qué contenedores deben cargar en el sitio.',
      });
    }
  }

  operation.progress?.(3, 4, 'Comparando con GA4');
  const publishedNames = new Set(rows.filter((row) => row.isLive).map((row) => row.eventName));
  for (const name of [...watched].filter((eventName) => !publishedNames.has(eventName))) {
    findings.push({
      rule: 'evento-vigilado-sin-publicar',
      severity: 'alta',
      confidence: 'comprobado',
      entity: { kind: 'evento', id: null, name },
      evidence: rows.some((row) => row.eventName === name)
        ? 'Está en monitoring.md y está en pausa en lo publicado.'
        : 'Está en monitoring.md y ya no está publicado.',
      impact: 'Dejó de medirse.',
      fix: 'Vuelve a publicarlo sin pausa, o quítalo de monitoring.md si ya no hace falta.',
    });
  }
  const link = ga4LinkOf(property);
  if (!link) notReviewed.push('Llegada de eventos a GA4: esta propiedad no tiene GA4 vinculado.');
  else {
    const report = await attempt('Llegada de eventos a GA4', () =>
      monitorProperty(link, rows, scope === 'all' ? {} : { only: [...watched] })
    );
    const isPartial = report !== null && missingRowsNotes(report).length > 0;
    for (const event of report?.events ?? []) {
      const neverArrived = event.count === 0 && event.lastSeen === null;
      const stoppedLongAgo =
        event.count === 0 && event.lastSeen !== null && (event.ga4Health === 'degraded' || event.previousCount === 0);
      if (!neverArrived && !stoppedLongAgo && event.ga4Health !== 'failed') continue;
      findings.push({
        rule: 'evento-no-llega-a-ga4',
        severity: 'alta',
        confidence: neverArrived || stoppedLongAgo || isPartial ? 'por revisar' : 'comprobado',
        entity: { kind: 'evento', id: event.tags[0]?.tagId ?? null, name: event.eventName },
        evidence: neverArrived
          ? `Está publicado y no llegó a GA4 en las últimas semanas (hasta el ${report!.dataUntil}).`
          : stoppedLongAgo
            ? `Está publicado y la última vez que llegó a GA4 fue el ${event.lastSeen}.`
            : event.since && event.count > 0 && event.lastSeen !== null && event.lastSeen < event.since
              ? `Dejó de llegar a GA4 desde el ${event.since}.`
              : `Cayó: ${event.count} frente a ${event.previousCount} en el período anterior.`,
        impact: 'Faltan datos en los informes.',
        fix: 'Pruébalo en el sitio con el QA para saber si falla el tag o si nadie hizo esa acción.',
      });
    }
    if (report && report.notInGa4.length > 0)
      notReviewed.push(`Llegada a otras plataformas: GA4 no puede confirmar ${report.notInGa4.length} evento(s).`);
    for (const warning of report?.warnings ?? []) notReviewed.push(`GA4: ${warning}`);
  }
  // Sin versión publicada no hay tabla de hallazgos: lo que mostró el sitio o GA4 no se pierde.
  if (!live) notReviewed.push(...findings.map((item) => `Por revisar: ${item.evidence}`));
  operation.progress?.(4, 4, 'Auditoría terminada');

  return {
    propertyAlias,
    scope,
    containerPublicId: property.containerPublicId,
    auditedAt: new Date().toISOString(),
    published: live && {
      containerVersionId: live.containerVersionId!,
      name: live.name ?? null,
      reviewed: {
        tags: publishedPart!.tag?.length ?? 0,
        triggers: publishedPart!.trigger?.length ?? 0,
        variables: publishedPart!.variable?.length ?? 0,
        events: eventsInVersion(propertyAlias, publishedPart!, new Set()).length,
      },
      findings: sortFindings(findings),
    },
    workspace,
    notReviewed,
  };
}
