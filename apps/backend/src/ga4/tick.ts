/**
 * Un ciclo del monitoreo GA4 (recolectar, recalcular y alertar), independiente de
 * quién lo programe: Inngest en la web y el programador local en escritorio.
 */
import { runGa4CollectionCycle, computeMonitoredEventSet } from './collector.js';
import { evaluatePropertyHealth, recalculateBaselines } from './evaluator.js';
import { listActiveGa4PropertyMappings } from './property-mapping.js';
import { detectAndSendGa4Alerts } from './alerts.js';
import { onGa4HealthEvaluated } from '../catalog/validation/service.js';
import { childLogger } from '../lib/logger.js';

const log = childLogger('ga4.inngest');

export async function runGa4Tick(step: { run: <T>(id: string, fn: () => Promise<T>) => Promise<T> }) {
  const now = new Date();
  const cycleResult = await step.run('collect-ga4-metrics', () => runGa4CollectionCycle(now));

  await step.run('recalculate-baselines', async () => {
    const mappings = await listActiveGa4PropertyMappings();
    for (const mapping of mappings) {
      if (!cycleResult.collected.includes(mapping.propertyAlias)) continue;
      try {
        const { queried } = await computeMonitoredEventSet(mapping, now);
        await recalculateBaselines(mapping, queried, now);
      } catch (error) {
        log.error({ alias: mapping.propertyAlias, err: error }, 'no se pudo recalcular la línea base de esta propiedad');
      }
    }
  });

  const alertSummary = await step.run('detect-and-send-ga4-alerts', async () => {
    const mappings = await listActiveGa4PropertyMappings();
    let sent = 0;
    let skipped = 0;
    for (const mapping of mappings) {
      if (!cycleResult.collected.includes(mapping.propertyAlias)) continue;
      try {
        const results = await evaluatePropertyHealth(mapping, now);
        // Validación en vivo del Catálogo: guarda el estado de GA4 de cada
        // evento y valida enseguida en el sitio los que empezaron a caer.
        await onGa4HealthEvaluated(mapping.propertyAlias, results, now);
        const summary = await detectAndSendGa4Alerts(mapping, results, now);
        sent += summary.sent;
        skipped += summary.skipped;
      } catch (error) {
        log.error({ alias: mapping.propertyAlias, err: error }, 'no se pudieron evaluar/enviar las alertas de esta propiedad');
      }
    }
    return { sent, skipped };
  });

  return { ...cycleResult, alerts: alertSummary };
}
