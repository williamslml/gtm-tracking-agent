/**
 * Vocabulario por defecto de Knowledge — este archivo ES la fuente vigente
 * (transcripción original de una guía de eventos que ya no existe como
 * archivo separado en el repo) — pedido explícito: toda organización
 * nueva arranca con esto ya cargado, sin que un admin tenga que darlo de
 * alta a mano. `seedDefaultKnowledgeForOrganization` la llama el hook
 * `afterCreateOrganization` (ver `auth/auth.ts`) apenas se crea la
 * organización. Las descripciones se transcriben SIN las frases de ejemplo
 * ("Ejemplo: ..." / "(ej: ...)") de la guía (pedido explícito): la guía
 * conserva esos ejemplos para el lector humano; el panel y el chat muestran
 * la descripción ya depurada.
 *
 * `protectionLevel` (ver knowledge.ts): 'ecommerce' en los 15 eventos de
 * "Eventos Ecommerce (GA4)" (ni se editan ni se borran — formato estándar
 * con parámetros obligatorios fijos); 'standard' en los 13 de "Eventos
 * Estándar (GA4)" (se editan, no se borran); 'custom' en los 27 restantes
 * (Personalizados + SaaS/Suscripciones + Adicionales) — libres, igual que
 * cualquier evento que la organización cree después.
 *
 * Cada parámetro de un evento se marca `optional: true` cuando la guía lo
 * marca "(Opcional)" explícito, o con prosa condicional equivalente ("si se
 * puede calcular", "si está disponible", "si no se envía, GA4 asume 1", "si
 * es parcial", "uno de los dos es obligatorio"). Es la ÚNICA fuente de qué
 * parámetros de ecommerce quedan protegidos (`gtm/knowledge.ts`,
 * `isProtectedForEcommerce`): obligatorio (no opcional) en al menos un
 * evento `'ecommerce'` = protegido — nunca una lista de nombres fija.
 *
 * El bloque `items[]` de la sección ecommerce de la guía se transcribe como
 * sus parámetros sueltos ya existentes (`item_id`, `item_name`,
 * `item_category`, `price`, `quantity`) — Knowledge no modela arrays
 * anidados, y la propia guía ya los desglosa así en su tabla final de "21
 * parámetros recomendados". Las 3 "Propiedades de Usuario" (`user_id`,
 * `login_status`, `customer_type`) se siembran como parámetros sueltos SIN
 * asociar a ningún evento — son atributos del usuario, no de un evento
 * puntual.
 */
import { randomUUID } from 'node:crypto';
import { db } from '../db/client.js';
import { knowledgeEventParameters, knowledgeEvents, knowledgeParameters } from '../db/schema.js';
import { childLogger } from '../lib/logger.js';
import type { KnowledgeEventProtectionLevel, ParameterType } from './knowledge.js';

const log = childLogger('gtm.knowledge-seed');

interface SeedParameter {
  name: string;
  description: string;
  type: ParameterType | null;
}

// String = obligatorio (el caso común); objeto = opcional para ESE evento
// puntual (ver el comentario de cabecera sobre de dónde sale cada uno).
type SeedEventParameter = string | { name: string; optional: true };

interface SeedEvent {
  name: string;
  description: string;
  protectionLevel: KnowledgeEventProtectionLevel;
  parameters: SeedEventParameter[];
}

function parameterName(p: SeedEventParameter): string {
  return typeof p === 'string' ? p : p.name;
}

function isOptionalParameter(p: SeedEventParameter): boolean {
  return typeof p !== 'string' && p.optional === true;
}

// 32 parámetros únicos de la guía — orden: los 14 de la tabla de "Eventos
// Personalizados", los 17 de "Parámetros recomendados y User Properties"
// que no se repiten ahí, y `virtual_currency_name` (earn/spend_virtual_currency).
export const KNOWLEDGE_SEED_PARAMETERS: SeedParameter[] = [
  {
    name: 'section',
    description: 'Página donde ocurre la acción. Inicio: "home".',
    type: 'text',
  },
  {
    name: 'sub_section',
    description: 'Zona específica dentro de la sección.',
    type: 'text',
  },
  {
    name: 'option',
    description: 'Texto o nombre del elemento interactuado.',
    type: 'text',
  },
  {
    name: 'element_type',
    description: 'Tipo de elemento o módulo visual.',
    type: 'text',
  },
  {
    name: 'position',
    description: 'Orden del elemento dentro de la sección.',
    type: 'text',
  },
  {
    name: 'target_url',
    description: 'Página destino del enlace o elemento.',
    type: 'text',
  },
  {
    name: 'status',
    description: 'Estado final o resultado de la acción.',
    type: 'text',
  },
  {
    name: 'search_term',
    description: 'Término de búsqueda del usuario.',
    type: 'text',
  },
  {
    name: 'method',
    description: 'Medio o mecanismo de la acción.',
    type: 'text',
  },
  {
    name: 'step',
    description: 'Número o nombre del paso del formulario.',
    type: 'text',
  },
  {
    name: 'sub_option',
    description: 'Detalle más específico dentro de la opción.',
    type: 'text',
  },
  {
    name: 'content_type',
    description: 'Tipo de contenido interactuado.',
    type: 'text',
  },
  {
    name: 'error_type',
    description: 'Tipo de error ocurrido.',
    type: 'text',
  },
  {
    name: 'description',
    description: 'Texto descriptivo de lo que sucede en pantalla.',
    type: 'text',
  },
  {
    name: 'user_id',
    description: 'Identificador único del usuario.',
    type: 'text',
  },
  {
    name: 'login_status',
    description: 'Estado de la sesión del usuario.',
    type: 'text',
  },
  {
    name: 'customer_type',
    description: 'Tipo o nivel del cliente.',
    type: 'text',
  },
  {
    name: 'content_id',
    description: 'ID del contenido seleccionado.',
    type: 'text',
  },
  { name: 'item_id', description: 'ID del producto, plan o contenido.', type: 'text' },
  { name: 'item_name', description: 'Nombre del producto, plan o contenido.', type: 'text' },
  { name: 'item_category', description: 'Categoría principal del producto.', type: 'text' },
  { name: 'item_list_name', description: 'Nombre del listado donde se mostró el producto.', type: 'text' },
  { name: 'price', description: 'Precio unitario del producto o plan.', type: 'currency' },
  { name: 'quantity', description: 'Cantidad de unidades, si no se envía GA4 asume 1.', type: 'number' },
  { name: 'currency', description: 'Moneda de la transacción.', type: 'text' },
  { name: 'value', description: 'Valor monetario total de la acción realizada.', type: 'currency' },
  { name: 'transaction_id', description: 'ID único de la transacción.', type: 'text' },
  { name: 'shipping_tier', description: 'Tipo o método de envío seleccionado.', type: 'text' },
  { name: 'payment_type', description: 'Método de pago utilizado.', type: 'text' },
  { name: 'promotion_id', description: 'ID de la promoción visualizada o seleccionada.', type: 'text' },
  { name: 'promotion_name', description: 'Nombre de la promoción visualizada o seleccionada.', type: 'text' },
  {
    name: 'virtual_currency_name',
    description: 'Nombre de la moneda virtual.',
    type: 'text',
  },
];

const OPT = (name: string): SeedEventParameter => ({ name, optional: true });

export const KNOWLEDGE_SEED_EVENTS: SeedEvent[] = [
  // ── Eventos Personalizados (17) — protectionLevel: 'custom' ──────────
  {
    name: 'menu_click',
    description: 'Click en cualquier elemento de un menú del sitio.',
    protectionLevel: 'custom',
    parameters: ['section', 'sub_section', 'option', OPT('sub_option'), OPT('element_type')],
  },
  {
    name: 'link_click',
    description: 'Click en texto vinculado.',
    protectionLevel: 'custom',
    parameters: ['section', 'sub_section', 'option', OPT('target_url')],
  },
  {
    name: 'image_click',
    description: 'Click en imagen vinculada.',
    protectionLevel: 'custom',
    parameters: ['section', 'sub_section', 'option', OPT('element_type'), OPT('position'), OPT('target_url')],
  },
  {
    name: 'button_click',
    description: 'Click en un elemento botón.',
    protectionLevel: 'custom',
    parameters: ['section', 'sub_section', 'option'],
  },
  {
    name: 'tab_click',
    description: 'Click en una pestaña interna.',
    protectionLevel: 'custom',
    parameters: ['section', 'sub_section', 'option'],
  },
  {
    name: 'form_start',
    description: 'Primera interacción con un campo del formulario.',
    protectionLevel: 'custom',
    parameters: ['section', 'sub_section'],
  },
  {
    name: 'form_step',
    description: 'Carga de un paso en un formulario multi-paso.',
    protectionLevel: 'custom',
    parameters: ['section', 'sub_section', 'step'],
  },
  {
    name: 'form_send',
    description: 'Al enviar un formulario completado.',
    protectionLevel: 'custom',
    parameters: ['section', 'sub_section', 'status'],
  },
  {
    name: 'form_success',
    description: 'Confirmación de envío exitoso del formulario.',
    protectionLevel: 'custom',
    parameters: ['section', 'sub_section'],
  },
  {
    name: 'search_result_click',
    description: 'Click en un resultado recomendado de la búsqueda.',
    protectionLevel: 'custom',
    parameters: ['section', 'sub_section', 'option', 'search_term'],
  },
  {
    name: 'modal_view',
    description: 'Cada vez que aparece un modal.',
    protectionLevel: 'custom',
    parameters: ['section', 'sub_section', 'description', OPT('status')],
  },
  {
    name: 'widget_chat',
    description: 'Al abrir o cerrar la ventana de chat.',
    protectionLevel: 'custom',
    parameters: ['section', 'status'],
  },
  {
    name: 'media_play',
    description: 'Interacción con un reproductor de audio o video.',
    protectionLevel: 'custom',
    parameters: ['section', 'sub_section', 'option', 'content_type', 'status'],
  },
  {
    name: 'embed_action',
    description: 'Al interactuar con un elemento embebido.',
    protectionLevel: 'custom',
    parameters: ['section', 'sub_section', 'option'],
  },
  {
    name: 'card_view',
    description: 'Cuando aparece una tarjeta en pantalla.',
    protectionLevel: 'custom',
    parameters: ['section', 'sub_section', 'description'],
  },
  {
    name: 'filter',
    description: 'Aplicar o modificar un filtro sobre una lista.',
    protectionLevel: 'custom',
    parameters: ['section', 'sub_section', 'option', OPT('sub_option'), 'content_type', OPT('method')],
  },
  {
    name: 'file_download',
    description: 'Al descargar un archivo.',
    protectionLevel: 'custom',
    parameters: ['section', 'sub_section', 'option', OPT('target_url')],
  },

  // ── Eventos Estándar (GA4) (13) — protectionLevel: 'standard' ────────
  {
    name: 'login',
    description: 'Cuando un usuario intenta o logra iniciar sesión.',
    protectionLevel: 'standard',
    parameters: ['method', 'section', 'sub_section', 'status'],
  },
  {
    name: 'sign_up',
    description: 'Cuando un usuario intenta o completa el registro.',
    protectionLevel: 'standard',
    parameters: ['method', 'section', 'sub_section', 'status'],
  },
  {
    name: 'search',
    description: 'Cuando el usuario realiza una búsqueda.',
    protectionLevel: 'standard',
    parameters: ['search_term', 'section'],
  },
  {
    name: 'view_search_results',
    description: 'El usuario ve los resultados de una búsqueda.',
    protectionLevel: 'standard',
    parameters: ['search_term', 'section', 'content_type'],
  },
  {
    name: 'share',
    description: 'Cuando el usuario comparte contenido.',
    protectionLevel: 'standard',
    parameters: ['content_type', 'item_id', 'method', 'section', 'sub_section', 'option'],
  },
  {
    name: 'select_content',
    description: 'El usuario selecciona contenido o un elemento.',
    protectionLevel: 'standard',
    parameters: ['content_type', 'content_id', 'section', 'sub_section', 'option'],
  },
  {
    name: 'generate_lead',
    description: 'Cuando el usuario genera un lead.',
    protectionLevel: 'standard',
    // La guía: "value: ...si se puede calcular" / "currency: ...obligatorio SI se envía value" — ninguno es incondicional.
    parameters: [OPT('value'), OPT('currency')],
  },
  {
    name: 'tutorial_begin',
    description: 'Cuando el usuario comienza un tutorial.',
    protectionLevel: 'standard',
    parameters: [],
  },
  {
    name: 'tutorial_complete',
    description: 'Cuando el usuario termina un tutorial.',
    protectionLevel: 'standard',
    parameters: [],
  },
  {
    name: 'join_group',
    description: 'Cuando el usuario se une a un grupo o comunidad.',
    protectionLevel: 'standard',
    parameters: [],
  },
  {
    name: 'invite',
    description: 'Cuando el usuario invita a otra persona.',
    protectionLevel: 'standard',
    parameters: ['method'],
  },
  {
    name: 'earn_virtual_currency',
    description: 'Cuando el usuario obtiene moneda virtual.',
    protectionLevel: 'standard',
    parameters: ['value', 'virtual_currency_name'],
  },
  {
    name: 'spend_virtual_currency',
    description: 'Cuando el usuario gasta moneda virtual.',
    protectionLevel: 'standard',
    parameters: ['value', 'virtual_currency_name', 'item_name'],
  },

  // ── Eventos Ecommerce (GA4) (15) — protectionLevel: 'ecommerce' ──────
  // items[] de la guía transcrito como item_id/item_name/item_category/price/quantity sueltos.
  // item_id/item_name opcionales en TODOS ("uno de los dos es obligatorio", nunca ambos a la vez);
  // quantity opcional en TODOS ("si no se envía, GA4 asume 1") — el resto queda obligatorio, por
  // eso protegido (ver isProtectedForEcommerce en knowledge.ts).
  {
    name: 'view_item_list',
    description: 'El usuario visualiza una lista de productos.',
    protectionLevel: 'ecommerce',
    parameters: ['item_list_name', OPT('item_id'), OPT('item_name'), 'item_category', 'price'],
  },
  {
    name: 'select_item',
    description: 'Cuando selecciona un producto dentro de una lista.',
    protectionLevel: 'ecommerce',
    parameters: ['item_list_name', OPT('item_id'), OPT('item_name'), 'item_category', 'price'],
  },
  {
    name: 'view_item',
    description: 'Cuando visualiza el detalle de un producto.',
    protectionLevel: 'ecommerce',
    parameters: ['currency', 'value', OPT('item_id'), OPT('item_name'), 'item_category', 'price'],
  },
  {
    name: 'add_to_cart',
    description: 'Cuando agrega un producto al carrito.',
    protectionLevel: 'ecommerce',
    parameters: ['currency', 'value', OPT('item_id'), OPT('item_name'), 'item_category', 'price', OPT('quantity')],
  },
  {
    name: 'remove_from_cart',
    description: 'Cuando elimina un producto del carrito.',
    protectionLevel: 'ecommerce',
    parameters: ['currency', 'value', OPT('item_id'), OPT('item_name'), 'item_category', 'price', OPT('quantity')],
  },
  {
    name: 'add_to_wishlist',
    description: 'Cuando agrega un producto a favoritos/wishlist.',
    protectionLevel: 'ecommerce',
    parameters: ['currency', 'value', OPT('item_id'), OPT('item_name'), 'item_category', 'price'],
  },
  {
    name: 'remove_from_wishlist',
    description: 'Cuando quita un producto de favoritos/wishlist.',
    protectionLevel: 'ecommerce',
    parameters: ['currency', 'value', OPT('item_id'), OPT('item_name'), 'item_category', 'price'],
  },
  {
    name: 'view_cart',
    description: 'Cuando visualiza el carrito.',
    protectionLevel: 'ecommerce',
    parameters: ['currency', 'value', OPT('item_id'), OPT('item_name'), 'item_category', 'price', OPT('quantity')],
  },
  {
    name: 'begin_checkout',
    description: 'Cuando inicia el proceso de checkout.',
    protectionLevel: 'ecommerce',
    parameters: ['currency', 'value', OPT('item_id'), OPT('item_name'), 'item_category', 'price', OPT('quantity')],
  },
  {
    name: 'add_shipping_info',
    description: 'Cuando proporciona información de envío.',
    protectionLevel: 'ecommerce',
    parameters: [
      'currency',
      'value',
      'shipping_tier',
      OPT('item_id'),
      OPT('item_name'),
      'item_category',
      'price',
      OPT('quantity'),
    ],
  },
  {
    name: 'add_payment_info',
    description: 'Cuando proporciona información de pago.',
    protectionLevel: 'ecommerce',
    parameters: [
      'currency',
      'value',
      'payment_type',
      OPT('item_id'),
      OPT('item_name'),
      'item_category',
      'price',
      OPT('quantity'),
    ],
  },
  {
    name: 'purchase',
    description: 'Cuando completa una compra.',
    protectionLevel: 'ecommerce',
    parameters: [
      'transaction_id',
      'currency',
      'value',
      OPT('item_id'),
      OPT('item_name'),
      'item_category',
      'price',
      OPT('quantity'),
    ],
  },
  {
    name: 'refund',
    description: 'Cuando se registra una devolución o reembolso.',
    protectionLevel: 'ecommerce',
    // La guía: "quantity (si es parcial)" — mismo criterio opcional que el resto de la sección.
    parameters: [
      'transaction_id',
      'currency',
      'value',
      OPT('item_id'),
      OPT('item_name'),
      'item_category',
      'price',
      OPT('quantity'),
    ],
  },
  {
    name: 'view_promotion',
    description: 'Cuando visualiza una promoción.',
    protectionLevel: 'ecommerce',
    parameters: ['promotion_id', 'promotion_name'],
  },
  {
    name: 'select_promotion',
    description: 'Cuando interactúa/selecciona una promoción.',
    protectionLevel: 'ecommerce',
    parameters: ['promotion_id', 'promotion_name'],
  },

  // ── Eventos SaaS / Suscripciones (7) — protectionLevel: 'custom' ─────
  {
    name: 'plan_selected',
    description: 'El usuario elige un plan antes de contratarlo.',
    protectionLevel: 'custom',
    parameters: ['item_id', 'item_name', 'price', 'currency'],
  },
  {
    name: 'trial_start',
    description: 'Cuando el usuario inicia una prueba gratuita.',
    protectionLevel: 'custom',
    parameters: ['item_id', 'item_name'],
  },
  {
    name: 'trial_conversion',
    description: 'La prueba gratuita se convierte en plan pago.',
    protectionLevel: 'custom',
    parameters: ['item_id', 'item_name', 'price', 'currency'],
  },
  {
    name: 'subscription_upgrade',
    description: 'Cuando el usuario mejora su plan de suscripción.',
    protectionLevel: 'custom',
    // La guía: "value: diferencia..., si se calcula" — condicional.
    parameters: ['item_id', 'item_name', 'price', 'currency', OPT('value')],
  },
  {
    name: 'subscription_downgrade',
    description: 'Cuando el usuario baja de plan de suscripción.',
    protectionLevel: 'custom',
    parameters: ['item_id', 'item_name', 'price', 'currency', OPT('value')],
  },
  {
    name: 'payment_failed',
    description: 'Falla un cobro de la suscripción.',
    protectionLevel: 'custom',
    parameters: ['item_id', 'item_name', 'error_type'],
  },
  {
    name: 'subscription_cancel',
    description: 'Cuando el usuario cancela su suscripción.',
    protectionLevel: 'custom',
    parameters: ['item_id', 'item_name'],
  },

  // ── Eventos Adicionales (3) — protectionLevel: 'custom' ──────────────
  {
    name: 'check_availability',
    description: 'Consulta de disponibilidad de un producto.',
    protectionLevel: 'custom',
    parameters: ['section', 'item_id', 'item_name', 'content_type', 'method'],
  },
  {
    name: 'cookie_consent',
    description: 'El usuario acepta o rechaza las cookies.',
    protectionLevel: 'custom',
    parameters: ['section', 'status'],
  },
  {
    name: 'error',
    description: 'Cuando ocurre un error visible para el usuario.',
    protectionLevel: 'custom',
    // La guía: "description: ...si está disponible" — condicional.
    parameters: ['section', 'error_type', OPT('description')],
  },
];

/**
 * 3 inserciones masivas (parámetros, eventos, asociaciones), NUNCA
 * createKnowledgeEvent/createKnowledgeParameter/addEventParameter uno por
 * uno — esos hacen 2-3 SELECT de validación por llamada (duplicados, tope),
 * innecesario acá: los datos del seed son fijos y ya se validan una sola
 * vez con un test dedicado (nombres únicos, exactamente 55/32, todo
 * parameterName resuelve a un parámetro real), nunca en cada alta de
 * organización. Con ~390 llamadas async secuenciales (el equivalente
 * reusando esas funciones) esto llegó a superar el timeout de tests que ni
 * tocan Knowledge, por contención de CPU real entre los forks de la suite
 * (ver el comentario de `maxWorkers` en vitest.config.ts) — hallazgo real
 * al implementar. best-effort: un fallo queda logueado pero NUNCA revierte
 * la creación de la organización (registrarse nunca debe bloquearse por
 * esto).
 */
export async function seedDefaultKnowledgeForOrganization(organizationId: string): Promise<void> {
  try {
    const now = new Date();

    const parameterIdByName = new Map(KNOWLEDGE_SEED_PARAMETERS.map((p) => [p.name, randomUUID()]));
    await db.insert(knowledgeParameters).values(
      KNOWLEDGE_SEED_PARAMETERS.map((parameter) => ({
        id: parameterIdByName.get(parameter.name)!,
        organizationId,
        name: parameter.name,
        description: parameter.description,
        type: parameter.type,
        createdAt: now,
      }))
    );

    const eventIdByName = new Map(KNOWLEDGE_SEED_EVENTS.map((e) => [e.name, randomUUID()]));
    await db.insert(knowledgeEvents).values(
      KNOWLEDGE_SEED_EVENTS.map((event) => ({
        id: eventIdByName.get(event.name)!,
        organizationId,
        name: event.name,
        description: event.description,
        protectionLevel: event.protectionLevel,
        createdAt: now,
      }))
    );

    const associations = KNOWLEDGE_SEED_EVENTS.flatMap((event) =>
      event.parameters.map((parameter) => ({
        organizationId,
        eventId: eventIdByName.get(event.name)!,
        parameterId: parameterIdByName.get(parameterName(parameter))!,
        isOptional: isOptionalParameter(parameter),
      }))
    );
    if (associations.length > 0) {
      await db.insert(knowledgeEventParameters).values(associations);
    }

    log.info({ organizationId }, 'Knowledge sembrado con el vocabulario por defecto');
  } catch (error) {
    log.error({ err: error, organizationId }, 'no se pudo sembrar el vocabulario por defecto de Knowledge');
  }
}
