/** Versión mínima: al integrar queda la del área de simulación, con la misma firma. */
import type { Page } from 'playwright';
import type { SimulationRule } from './simulation-types.js';

const STATUS: Partial<Record<SimulationRule['outcome'], number>> = { error: 500, rejected: 400, empty: 204 };

export async function applyResponseSimulation(page: Page, rules: SimulationRule[]): Promise<void> {
  await page.route('**/*', async (route) => {
    const request = route.request();
    const { pathname } = new URL(request.url());
    const rule = rules.find((item) => item.path === pathname && (!item.method || item.method.toUpperCase() === request.method()));
    if (!rule) return route.fallback();
    if (rule.outcome === 'offline') return route.abort('internetdisconnected');
    return route.fulfill({ status: rule.status ?? STATUS[rule.outcome] ?? 200, contentType: 'application/json', body: rule.body ?? '{}' });
  });
}
