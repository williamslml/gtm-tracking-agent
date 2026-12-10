/**
 * Rutas del sandbox para los ajustes del usuario: modelo de IA, notificaciones, chat y modelos por proveedor.
 */
import type { AiProvider, ModelOption, NotificationPreferences } from '../types';
import { state } from './store';
import { type DemoRequest, UNHANDLED } from './request';
import { DEMO_MONITORING_CHAT_NOTICE } from './ga4-data';
import { EMAIL_FORMAT_RE } from './helpers';

/** Ajustes del usuario: modelo de IA, notificaciones y chat. */
export function handleUserSettings({ method, body, seg }: DemoRequest): unknown {
  if (seg[0] === 'users' && seg[1]) {
    // GET/POST /users/:userId/model-config
    if (seg[2] === 'model-config') {
      if (method === 'GET') return state.modelConfig;
      if (method === 'POST') {
        state.modelConfig = {
          connected: true,
          provider: (body?.provider as AiProvider | undefined) ?? 'claude',
          selectedModel: String(body?.selectedModel ?? ''),
          maskedApiKey: 'sk-••••demo',
          connectedAt: state.modelConfig.connected ? state.modelConfig.connectedAt : new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        };
        return state.modelConfig;
      }
    }

    // GET/PUT /users/:userId/notification-preferences
    if (seg[2] === 'notification-preferences') {
      const current: NotificationPreferences = state.notificationPreferences ?? {
        userId: seg[1],
        email: null,
        secondaryEmail: null,
        notifyApprovalReady: true,
        notifyPublished: true,
        notifyGa4Alerts: true,
      };
      if (method === 'GET') return current;
      if (method === 'PUT') {
        // Fase 5 de la auditoría del sandbox: espejo de updateBodySchema en
        // src/notifications/routes.ts — antes el demo hacía spread ciego del
        // body, aceptando cualquier string (o vacío) como email. `email` es
        // obligatorio y válido (el formulario siempre lo manda, ver
        // use-notification-preferences.ts); `secondaryEmail: ''` significa
        // "sacar el segundo correo" → se guarda como `null`, nunca como
        // string vacío.
        const email = typeof body?.email === 'string' ? body.email : '';
        if (!EMAIL_FORMAT_RE.test(email)) {
          throw new Error('El correo principal no es válido');
        }
        let secondaryEmail = current.secondaryEmail;
        if (typeof body?.secondaryEmail === 'string') {
          secondaryEmail = body.secondaryEmail === '' ? null : body.secondaryEmail;
          if (secondaryEmail !== null && !EMAIL_FORMAT_RE.test(secondaryEmail)) {
            throw new Error('El correo secundario no es válido');
          }
        }
        state.notificationPreferences = {
          ...current,
          ...body,
          email,
          secondaryEmail,
        } as NotificationPreferences;
        return state.notificationPreferences;
      }
    }

    // POST /users/:userId/chat — la respuesta con IA real se mantiene SIEMPRE
    // fuera del sandbox (decisión del usuario, ver cabecera y GAP-2 del plan):
    // el contexto 'monitoring' responde con DEMO_MONITORING_CHAT_NOTICE en
    // local. El widget hijackea la llamada antes de llegar acá
    // (ver components/monitoring-chat-widget.tsx) — este branch es el refugio
    // para cualquier otra llamada con ese contexto que sí caiga al router, para
    // que nunca toque el backend real.
    if (seg[2] === 'chat' && method === 'POST') {
      if (body?.context === 'monitoring') {
        return {
          text: DEMO_MONITORING_CHAT_NOTICE,
          toolCalls: [],
          toolResults: [],
        };
      }
      return {
        text: 'Estás en el modo demo, así que esta respuesta es de ejemplo, sin ningún modelo de IA real conectado.',
        toolCalls: [
          { toolName: 'browser_find_element', input: {} },
          { toolName: 'gtm_find_entity_by_name', input: {} },
          { toolName: 'browser_preview_event_config', input: {} },
          {
            toolName: 'chat_report_process',
            input: {
              title: 'Medición del botón de compra',
              summary: 'Revisé la página y probé la medición. Falta que decidas un detalle.',
              status: 'in_review',
              question: { text: '¿Quieres medir también el botón del pie de página?', options: ['Sí, los dos', 'Solo el principal'] },
              details: [
                { label: 'Elemento', value: 'button.comprar-ahora' },
                { label: 'Evento', value: 'button_click' },
                { label: 'Página', value: 'https://ejemplo.com/producto' },
              ],
            },
          },
        ],
        toolResults: [],
      };
    }
  }
  return UNHANDLED;
}

/** Modelos disponibles por proveedor. */
export function handleModelProviders({ method, seg }: DemoRequest): unknown {
  // POST /model-providers/:provider/available-models — modelos reales por
  // proveedor (espejo de src/ai/models-catalog.ts): antes el sandbox devolvía
  // siempre la lista de Claude aunque pidieras OpenAI.
  if (seg[0] === 'model-providers' && seg[2] === 'available-models' && method === 'POST') {
    const provider = seg[1];
    if (provider === 'openai') {
      return [
        { id: 'gpt-4.1', displayName: 'GPT-4.1', recommended: true },
        { id: 'gpt-4.1-mini', displayName: 'GPT-4.1 mini', recommended: false },
        { id: 'gpt-4o', displayName: 'GPT-4o', recommended: false },
      ] satisfies ModelOption[];
    }
    if (provider === 'gemini') {
      return [
        { id: 'gemini-2.5-pro', displayName: 'Gemini 2.5 Pro', recommended: true },
        { id: 'gemini-2.5-flash', displayName: 'Gemini 2.5 Flash', recommended: false },
      ] satisfies ModelOption[];
    }
    if (provider === 'deepseek') {
      // DeepSeek real consulta en vivo (src/ai/models-catalog.ts,
      // fetchDeepseekModels) — no hay ningún catálogo fijo que espejar 1:1
      // como con OpenRouter. Se deja como simplificación aceptada (ver §6 de
      // la auditoría del sandbox): 2 opciones en vez de 1, para que el selector
      // de modelo tenga sentido, con una marcada recomendada.
      return [
        { id: 'deepseek-chat', displayName: 'deepseek-chat', recommended: true },
        { id: 'deepseek-reasoner', displayName: 'deepseek-reasoner', recommended: false },
      ] satisfies ModelOption[];
    }
    if (provider === 'openrouter') {
      // OJO: esta lista NO es una allow-list de producción. El sandbox nunca
      // llama APIs reales, así que es un SNAPSHOT estático del catálogo que
      // pasó el filtro estricto de src/ai/models-catalog.ts al momento de
      // capturarlo — el catálogo de OpenRouter cambia continuamente y estos
      // IDs pueden dejar de existir. En producción el backend consulta en
      // vivo y decide con patrones, sin lista fija.
      // Capturado contra el catálogo real el 2026-09-14 (orden y recommended
      // = score compuesto de calidad: contexto + parámetros + familia).
      return [
        { id: 'nvidia/nemotron-3-ultra-550b-a55b:free', displayName: 'Nemotron 3 Ultra', recommended: true },
        { id: 'nvidia/nemotron-3.5-lightning:free', displayName: 'Nemotron 3.5 Lightning', recommended: false },
        { id: 'nvidia/nemotron-3-super-120b-a12b:free', displayName: 'Nemotron 3 Super', recommended: false },
        { id: 'thinkingmachines/inkling:free', displayName: 'Inkling', recommended: false },
        { id: 'google/gemma-4-31b-it:free', displayName: 'Gemma 4 31B', recommended: false },
      ] satisfies ModelOption[];
    }
    return [
      { id: 'claude-sonnet-5', displayName: 'Claude Sonnet 5', recommended: true },
      { id: 'claude-haiku-4.5', displayName: 'Claude Haiku 4.5', recommended: false },
    ] satisfies ModelOption[];
  }
  return UNHANDLED;
}
