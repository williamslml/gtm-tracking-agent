/**
 * QA según el estilo del evento (ver gtm/tagging-style.ts).
 *
 * Un evento `sdk` se valida como siempre (push al dataLayer del SDK, más red
 * si la spec lo pide). Un evento `native` no tiene push del SDK: lo único que
 * prueba que el tag disparó es el hit de la plataforma, así que su spec
 * tiene que declarar ese hit con su evento (`platformExpectations`) o los
 * fragmentos que deben viajar juntos (`networkMatchAll`). Un dominio suelto
 * (`networkMatch`) solo prueba un tag base: para un evento lo cumpliría la
 * base sin que el evento haya disparado.
 */
import type { tagmanager_v2 } from 'googleapis';
import { AppError } from '../lib/errors.js';
import {
  allowsTaggingStyle,
  EVENT_NAME_KEYS,
  extractTagEventName,
  implicitTaggingStyle,
  type TaggingStyle,
} from './tagging-style.js';
import { sameEvent } from '../tracking/expectations.js';
import { TRACKING_PROVIDERS } from '../tracking/providers/index.js';
import type { QASpec } from './types.js';

/** `en=compra` identifica un envío; `http` o el dominio de la plataforma los cumple cualquier carga de la página. */
const IDENTIFIES_HIT = /[\w.\]]=[^\s&=]|"\s*:\s*["\d{[]/;
const LOOKS_LIKE_DOMAIN = /[a-z0-9-]+\.[a-z]{2,}/i;
/** Un tag de estos tipos siempre es una conversión, aunque se active en todas las páginas. */
const CONVERSION_TYPES = new Set(['gaawe', 'awct', 'sp', 'flc', 'fls']);

const declaresHitFragments = (qaSpec: QASpec) =>
  (qaSpec.networkMatchAll ?? []).some((fragment) => IDENTIFIES_HIT.test(fragment));
const declaresDomain = (qaSpec: QASpec) =>
  (qaSpec.networkMatch ?? []).some((fragment) => LOOKS_LIKE_DOMAIN.test(fragment));

/** ¿Es ese dominio o uno de sus subdominios? `mitienda.com` no es `tienda.com`. */
const isUnder = (host: string, domain: string) => host === domain || host.endsWith(`.${domain}`);

/** GTM y el propio sitio cargan siempre: no demuestran nada de la plataforma. */
function declaresPlatformDomain(qaSpec: QASpec, platforms: readonly string[] | null): boolean {
  const site = new URL(qaSpec.baseUrl).hostname.replace(/^www\./, '');
  const hosts = TRACKING_PROVIDERS.filter((provider) => platforms?.includes(provider.platform)).flatMap(
    (provider) => provider.hosts
  );
  return (qaSpec.networkMatch ?? []).some((fragment) => {
    const domain = /[a-z0-9-]+(\.[a-z0-9-]+)+/i.exec(fragment)?.[0].toLowerCase();
    if (!domain || /(^|\.)googletagmanager\.com$/.test(domain) || isUnder(domain, site)) return false;
    return hosts.length === 0 || hosts.some((host) => isUnder(host, domain) || isUnder(domain, host));
  });
}
const declaresEvent = (qaSpec: QASpec) =>
  (qaSpec.platformExpectations ?? []).some(
    (item) => Boolean(item.event?.trim()) || Object.keys(item.params ?? {}).length > 0
  );

/** Valores con los que las plataformas marcan la visita en su propio tag base. */
const PAGE_EVENT = /^(standard|page_?(view|load)|session_start|first_visit|user_engagement|library load)$/i;
const PAGE_TRIGGERS = new Set(['pageview', 'init', 'consentinit', 'domready', 'windowloaded']);
/** GTM no devuelve los triggers integrados al listarlos: se reconocen por su ID. */
const BUILT_IN_TRIGGER_FROM = 2_147_479_000;

/** Si todos los triggers del tag se activan al cargar cualquier página. */
export function firesOnPageLoad(
  tag: tagmanager_v2.Schema$Tag,
  triggers: readonly tagmanager_v2.Schema$Trigger[]
): boolean {
  const ids = tag.firingTriggerId ?? [];
  return (
    ids.length > 0 &&
    ids.every((id) => {
      if (Number(id) >= BUILT_IN_TRIGGER_FROM) return true;
      const trigger = triggers.find((item) => item.triggerId === id);
      return trigger !== undefined && PAGE_TRIGGERS.has((trigger.type ?? '').toLowerCase());
    })
  );
}

/** LinkedIn y X distinguen cada conversión por su ID, no por un nombre. */
const CONVERSION_ID = /^(conversion_?id|event_?id)$/i;
const filled = (tag: tagmanager_v2.Schema$Tag, isKey: (key: string) => boolean) =>
  (tag.parameter ?? []).filter((item) => isKey(item.key ?? '') && item.value?.trim()).map((item) => item.value!.trim());

/**
 * Un tag base no tiene evento propio: basta con ver que la plataforma cargue. Se reconoce por su contenido, porque
 * también puede activarse con un evento del consentimiento. De una plantilla desconocida solo se sabe si carga en
 * todas las páginas.
 */
export function isBaseTag(
  tag: tagmanager_v2.Schema$Tag,
  { onPageLoad = false, isKnown = false }: { onPageLoad?: boolean; isKnown?: boolean } = {}
): boolean {
  if (tag.type === 'googtag') return true;
  if (CONVERSION_TYPES.has(tag.type ?? '')) return false;
  if (tag.type === 'html') {
    const html = htmlOf(tag);
    return (
      onPageLoad &&
      !HTML_DYNAMIC_EVENT.test(html) &&
      !/dataLayer\s*\.push\s*\(\s*\{/.test(html) &&
      sentBy(tag).every((name) => PAGE_EVENT.test(name))
    );
  }
  const isPage = filled(tag, (key) => EVENT_NAME_KEYS.includes(key)).every((name) => PAGE_EVENT.test(name));
  return (
    (onPageLoad || isKnown || tag.type === 'baut') &&
    isPage &&
    filled(tag, (key) => CONVERSION_ID.test(key)).length === 0
  );
}

const PLATFORMS_OF_TYPE: Partial<Record<string, readonly string[]>> = {
  gaawe: ['ga4'],
  googtag: ['ga4', 'google_ads', 'floodlight'],
  awct: ['google_ads'],
  sp: ['google_ads'],
  flc: ['floodlight'],
  fls: ['floodlight'],
  baut: ['bing_uet'],
};
/** Código que envía a una plataforma, con el nombre del evento cuando está escrito. */
const HTML_SENDS = /\b(?:fbq|gtag|twq|lintrk|pintrk|rdt|snaptr|qp)\s*\(|\bttq\s*\.|\buetq\b/;
/** El evento existe, pero su nombre o su ID sale de una variable o de un objeto. */
const HTML_DYNAMIC_EVENT =
  /\b(?:fbq|gtag|twq|lintrk|pintrk|rdt|snaptr|qp)\s*\(\s*['"](?:track\w*|event)['"]\s*,\s*(?!\s*['"])|\bttq\.track\s*\(\s*(?!\s*['"])/;
const HTML_EVENT =
  /\b(?:fbq\s*\(\s*['"]track(?:Custom)?['"]|gtag\s*\(\s*['"]event['"]|(?:twq|pintrk|rdt|snaptr|qp)\s*\(\s*['"](?:event|track)['"]|uetq\.push\s*\(\s*['"]event['"])\s*,\s*['"]([^'"]+)['"]|\bttq\.track\s*\(\s*['"]([^'"]+)['"]/g;

const htmlOf = (tag: tagmanager_v2.Schema$Tag) =>
  tag.type === 'html' ? (tag.parameter?.find((item) => item.key === 'html')?.value ?? '') : '';

/** Lo que distingue el envío de este tag de los demás. Vacío si sale de una variable. */
function sentBy(tag: tagmanager_v2.Schema$Tag): string[] {
  if (tag.type === 'html') {
    const names = [...htmlOf(tag).matchAll(HTML_EVENT)].map(([, first, second]) => first ?? second!);
    const own = names.filter((name) => !PAGE_EVENT.test(name));
    return own.length > 0 ? own : names;
  }
  const field = { awct: 'conversionLabel', flc: 'activityTag', fls: 'activityTag' }[tag.type ?? ''];
  const [conversionId] = tag.type?.startsWith('cvt_') ? filled(tag, (key) => CONVERSION_ID.test(key)) : [];
  const value = field
    ? tag.parameter?.find((item) => item.key === field)?.value?.trim()
    : (extractTagEventName(tag) ?? conversionId);
  return value && !value.includes('{{') ? [value] : [];
}

const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const decode = (text: string) => {
  try {
    return decodeURIComponent(text.replace(/\+/g, ' '));
  } catch {
    return text;
  }
};

/** Los fragmentos, o lo que se espera de la plataforma del tag, tienen que nombrar lo que él envía. */
function looksForOwnHit(qaSpec: QASpec, platforms: readonly string[] | null, sent: readonly string[]): boolean {
  const relevant = (qaSpec.platformExpectations ?? []).filter(
    (item) => !platforms || platforms.includes(item.platform)
  );
  const fragments = (qaSpec.networkMatchAll ?? []).map(decode);
  if (sent.length > 0) {
    return sent.some(
      (name) =>
        relevant.some(
          (item) =>
            sameEvent(item.platform, item.event?.trim(), name) || Object.values(item.params ?? {}).includes(name)
        ) ||
        fragments.some(
          (fragment) => fragment.endsWith(`=${name}`) || new RegExp(`["'=]${escapeRegExp(name)}["'&]`).test(fragment)
        )
    );
  }
  // Sin nombre escrito, por lo menos no puede ser la visita, que la base envía siempre.
  return (
    relevant.some((item) =>
      item.event?.trim() ? !PAGE_EVENT.test(item.event.trim()) : Object.keys(item.params ?? {}).length > 0
    ) ||
    fragments.some(
      (fragment) =>
        /(^|[?&])(en|ev|ea|event|label|type|conversionId)=[^&\s]+|"event"\s*:/i.test(fragment) &&
        !PAGE_EVENT.test(fragment.split('=').pop()!)
    )
  );
}

const fail = (message: string): never => {
  throw new AppError('VALIDATION_ERROR', message);
};

/**
 * La prueba tiene que poder fallar si el tag no dispara. Un tag de plataforma solo se demuestra con su envío:
 * que el evento llegue al dataLayer, o que otro tag envíe algo, no dice nada de él. `templatePlatform` es la
 * plataforma de un tag de plantilla, si se conoce.
 */
export function assertSpecProvesTag(
  qaSpec: QASpec,
  tag: tagmanager_v2.Schema$Tag,
  { onPageLoad = false, templatePlatform = null }: { onPageLoad?: boolean; templatePlatform?: string | null } = {}
): void {
  const expectations = qaSpec.platformExpectations ?? [];
  const provesEvent = declaresHitFragments(qaSpec) || declaresEvent(qaSpec);
  const html = htmlOf(tag);
  if (html.includes('registerEvent')) {
    if (!qaSpec.eventConfig)
      fail(
        'Esta prueba no distingue este evento de los demás del SDK: agrega eventConfig, con la misma configuración que registra el tag.'
      );
    return;
  }
  const isBase = isBaseTag(tag, { onPageLoad, isKnown: templatePlatform !== null });
  if (tag.type === 'html' && !isBase && !HTML_SENDS.test(html) && !provesEvent) {
    // El evento solo demuestra algo si lo crea este mismo código: el sitio también puede enviarlo.
    const event = qaSpec.expectedEvent.trim();
    const pushesIt =
      /dataLayer/.test(html) &&
      event !== '' &&
      !event.startsWith('gtm.') &&
      (html.includes(event) || html.includes('{{'));
    if (!pushesIt) {
      fail(
        'Esta prueba pasaría aunque el tag no dispare. Si el código envía datos a una plataforma, indica ese envío en platformExpectations o networkMatchAll. Si crea un evento en el dataLayer, indica su nombre en expectedEvent. Los eventos «gtm.…» no sirven: los crea GTM en cualquier página.'
      );
    }
    return;
  }

  const platforms = PLATFORMS_OF_TYPE[tag.type ?? ''] ?? (templatePlatform ? [templatePlatform] : null);
  if (platforms && expectations.length > 0 && !expectations.some((item) => platforms.includes(item.platform))) {
    fail(`La prueba busca un envío a otra plataforma. En platformExpectations usa ${platforms.join(' o ')}.`);
  }
  if (isBase) {
    if (!provesEvent && !declaresPlatformDomain(qaSpec, platforms) && expectations.length === 0) {
      fail(
        'Esta prueba no demuestra que el tag base cargue: agrega platformExpectations con la plataforma y su ID, o networkMatch con el dominio al que envía. El de Google Tag Manager no sirve, porque carga siempre.'
      );
    }
    return;
  }
  // El remarketing de Ads no lleva etiqueta: se reconoce por la cuenta.
  if (tag.type === 'sp' && sentBy(tag).length === 0) {
    const isSeen =
      expectations.some(
        (item) => item.platform === 'google_ads' && (item.accountId || Object.keys(item.params ?? {}).length > 0)
      ) || (qaSpec.networkMatchAll ?? []).some((fragment) => fragment.includes('viewthroughconversion'));
    if (!isSeen)
      fail(
        'Esta prueba no demuestra que el remarketing envíe datos: agrega platformExpectations con google_ads y su accountId.'
      );
    return;
  }
  if (!provesEvent)
    fail(
      'Esta prueba no demuestra que el tag envíe datos: agrega platformExpectations con la plataforma, el evento y sus parámetros clave.'
    );
  const sent = sentBy(tag);
  if (!looksForOwnHit(qaSpec, platforms, sent)) {
    fail(
      sent.length > 0
        ? `El tag envía «${sent.join('» o «')}», pero la prueba no lo busca. Indícalo en platformExpectations.event.`
        : 'La prueba busca la visita, que se envía aunque este tag no dispare. Indica en platformExpectations.event el evento que envía el tag.'
    );
  }
}

export function resolveQaSpecTaggingStyle(
  property: { taggingStyles?: readonly TaggingStyle[] | null },
  qaSpec: QASpec
): QASpec {
  const style: TaggingStyle = qaSpec.taggingStyle ?? implicitTaggingStyle(property) ?? 'sdk';
  if (!allowsTaggingStyle(property, style)) {
    throw new AppError(
      'VALIDATION_ERROR',
      style === 'native'
        ? 'Esta propiedad no admite el estilo nativo de GTM. Construye el evento con el SDK o habilita el estilo nativo con gtm_update_property, si la persona está de acuerdo.'
        : 'Esta propiedad solo admite el estilo nativo de GTM. Construye el evento con el tag de la plataforma y un trigger nativo.'
    );
  }
  if (style === 'native') {
    if (qaSpec.eventConfig) {
      throw new AppError(
        'VALIDATION_ERROR',
        'Un evento nativo no usa el SDK: quita eventConfig de la especificación de QA.'
      );
    }
    // Si además es un tag de evento, `assertSpecProvesTag` exige el evento y no solo la plataforma.
    if ((qaSpec.platformExpectations ?? []).length === 0 && !declaresHitFragments(qaSpec) && !declaresDomain(qaSpec)) {
      throw new AppError(
        'VALIDATION_ERROR',
        'Un evento nativo se valida por el hit de la plataforma: agrega platformExpectations con la plataforma, el evento y sus parámetros clave (o networkMatchAll con el evento y sus parámetros).'
      );
    }
  }
  return { ...qaSpec, taggingStyle: style };
}
