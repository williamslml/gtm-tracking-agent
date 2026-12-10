/**
 * Eventos nativos de cada plataforma de destino.
 */
import { type PlatformId } from './catalog.js';

/**
 * Lista COMPLETA de eventos **nativos** de cada plataforma, con el casing exacto
 * que publica el vendor. Es la base de la regla "usa el nativo si existe": el
 * chat y el validador leen de acá, nunca de una lista inventada. Cada lista cita
 * su fuente; las plataformas sin lista (Ads, Floodlight, Clarity, LinkedIn)
 * quedan vacías **a propósito**, porque su tag no lleva un campo de nombre de
 * evento y la conversión se identifica por un ID.
 */
export const PLATFORM_NATIVE_EVENTS: Record<PlatformId, readonly string[]> = {
  // GA4 — recommended events; el nombre viaja tal cual, en snake_case.
  // support.google.com/analytics/answer/9267735
  ga4: [
    'ad_impression',
    'add_payment_info',
    'add_shipping_info',
    'add_to_cart',
    'add_to_wishlist',
    'begin_checkout',
    'close_convert_lead',
    'close_unconvert_lead',
    'disqualify_lead',
    'earn_virtual_currency',
    'generate_lead',
    'join_group',
    'level_end',
    'level_start',
    'level_up',
    'login',
    'post_score',
    'purchase',
    'qualify_lead',
    'refund',
    'remove_from_cart',
    'search',
    'select_content',
    'select_item',
    'select_promotion',
    'share',
    'sign_up',
    'spend_virtual_currency',
    'tutorial_begin',
    'tutorial_complete',
    'unlock_achievement',
    'view_cart',
    'view_item',
    'view_item_list',
    'view_promotion',
    'working_lead',
  ],
  // Google Ads — no hay lista de nombres: la conversión (awct) se identifica por
  // conversionId + conversionLabel. support.google.com/tagmanager/answer/6105160
  google_ads: [],
  // Floodlight — Counter (flc) y Sales (fls) se identifican por advertiser ID +
  // activity group tag + activity tag; no hay nombre de evento.
  // support.google.com/tagmanager/answer/6107168
  floodlight: [],
  // Meta — standard events (17). developers.facebook.com/docs/meta-pixel/reference
  meta: [
    'AddPaymentInfo',
    'AddToCart',
    'AddToWishlist',
    'CompleteRegistration',
    'Contact',
    'CustomizeProduct',
    'Donate',
    'FindLocation',
    'InitiateCheckout',
  'Lead',
  // `PageView` es el evento estándar de la BASE de Meta y faltaba en la lista
  // (bug real, encontrado el 2026-09-19): sin él, TODA corrida reportaba el
  // PageView de la base como "evento no nativo".
  'PageView',
  'Purchase',
    'Schedule',
    'Search',
    'StartTrial',
    'SubmitApplication',
    'Subscribe',
    'ViewContent',
  ],
  // TikTok — nombres que acepta su plantilla oficial de GTM (`ValidEvents` de
  // template.js, v0.2.03). Incluye tanto los estándar actuales como los nombres
  // que la propia plantilla mapea (CompletePayment/PlaceAnOrder).
  // github.com/tiktok/gtm-template-pixel
  tiktok: [
    'ViewContent',
    'ClickButton',
    'Search',
    'AddToWishlist',
    'AddToCart',
    'InitiateCheckout',
    'AddPaymentInfo',
    'CompletePayment',
    'PlaceAnOrder',
    'Contact',
    'Download',
    'SubmitForm',
    'CompleteRegistration',
    'Subscribe',
    'CustomizeProduct',
    'FindLocation',
    'Schedule',
    'ApplicationApproval',
    'StartTrial',
    'SubmitApplication',
    'Purchase',
  ],
  // Bing/UET — valores documentados de `event_name` para product audiences /
  // dynamic remarketing (el campo event_action del tag acepta texto libre).
  // learn.microsoft.com/advertising/msa-help/hlp_ba_proc_uet_exampleeventsecommerce
  bing: [
    'add_payment_info',
    'add_to_cart',
    'add_to_wishlist',
    'begin_checkout',
    'checkout_progress',
    'exception',
    'generate_lead',
    'login',
    'page_view',
    'purchase',
    'refund',
    'remove_from_cart',
    'screen_view',
    'search',
    'select_content',
    'set_checkout_option',
    'share',
    'sign_up',
    'timing_complete',
    'view_item',
    'view_item_list',
    'view_promotion',
    'view_search_results',
  ],
  // Clarity — sólo la base (grabación); no tiene eventos.
  // learn.microsoft.com/clarity/third-party-integrations/google-tag-manager
  clarity: [],
  // LinkedIn — la conversión se identifica por su conversion id, no por un
  // nombre de evento. linkedin.com/help/lms/answer/a1437736
  linkedin: [],
  // "Otra": sin lista fija (depende del snippet que dé el usuario).
  // X/Twitter Ads: la plantilla oficial de eventos NO expone una lista de
  // eventos nativos (el evento lo define el `event_id`/`conversion_id` que genera
  // Ads Manager) — por eso la lista queda vacía a propósito.
  x_ads: [],
  custom: [],
};
