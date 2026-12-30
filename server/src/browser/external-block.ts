/**
 * Por qué no se pudo ver la página: el sitio bloquea la automatización (CAPTCHA, detección de bot, conexión
 * cortada) o hay otra causa que la persona puede resolver. Lo usan la clasificación del QA y las
 * herramientas que abren páginas.
 *
 * Es por texto porque Playwright no da un código para esto. Ante la duda, no es un bloqueo.
 */
import type { Page } from 'playwright';
import { AppError } from '../lib/errors.js';
import { hasStopped, PAGE_STOPPED } from './responsiveness.js';

const BLOCK_WORDS =
  /captcha|are you (a )?human|verify you are (a )?human|unusual traffic|automated queries|access denied|forbidden|checking your browser|cloudflare/i;

/** El sitio cortó o no contestó: puede estar caído o rechazar la automatización. */
const NO_ANSWER =
  /net::err_(connection_(reset|refused|closed|aborted|timed_out)|timed_out|empty_response|http2_protocol_error|http_response_code_failure)|page\.goto:.*timeout/i;

/** Páginas de verificación que el sitio muestra en vez de la suya. «reCAPTCHA» no cuenta: aparece en formularios normales. */
const BLOCK_PAGE_PATTERN =
  /just a moment|security verification|verify(ing)? (that )?you are (a )?human|are you a (human|robot)|unusual traffic|checking your browser|attention required|access denied|pardon our interruption|enable javascript and cookies to continue|un momento…|verificaci[oó]n de seguridad en curso|acceso denegado|error code 5\d\d/i;

export function looksLikeBlockPage(text: string): boolean {
  return BLOCK_PAGE_PATTERN.test(text);
}

/** Selectores, textos citados, etiquetas y direcciones son de la prueba o del sitio: `#captcha` no es un bloqueo. */
const withoutQuotedParts = (message: string): string =>
  message.replace(/<[^>\n]*>[^<\n]*<\/[^>\n]*>|\blocator\(.*|"[^"\n]*"|'[^'\n]*'|<[^>\n]*>|https?:\/\/\S+/g, ' ');

export const didNotAnswer = (message: string): boolean => NO_ANSWER.test(message);

export function looksLikeExternalBlock(message: string): boolean {
  return didNotAnswer(message) || BLOCK_WORDS.test(withoutQuotedParts(message));
}

export interface UnreachablePage {
  /** Causa y salida, para la persona. */
  reason: string;
  /** Si volver a intentar puede servir. */
  isTransient: boolean;
}

const UNREACHABLE: ReadonlyArray<[RegExp, UnreachablePage]> = [
  [/^La página dejó de responder/, { reason: PAGE_STOPPED, isTransient: true }],
  [
    /No se pudo resolver el dominio|ERR_NAME_NOT_RESOLVED/,
    {
      reason:
        'No se encontró el sitio. Comprueba tu conexión a internet y que la dirección esté bien escrita, y vuelve a intentarlo.',
      isTransient: true,
    },
  ],
  [
    /ERR_(INTERNET_DISCONNECTED|NETWORK_|ADDRESS_UNREACHABLE|PROXY_|TUNNEL_)/,
    {
      reason: 'Se cortó la conexión al abrir la página. Comprueba tu conexión a internet y vuelve a intentarlo.',
      isTransient: true,
    },
  ],
  [
    /ERR_(CERT|SSL|BAD_SSL)/,
    {
      reason:
        'El navegador no abre la página porque su certificado de seguridad no es válido. Pide a quien administra el sitio que lo corrija y vuelve a intentarlo.',
      isTransient: false,
    },
  ],
  [
    /ERR_TOO_MANY_REDIRECTS/,
    {
      reason:
        'La página redirige una y otra vez y no llega a abrir. Comprueba la dirección en tu navegador y vuelve a intentarlo.',
      isTransient: false,
    },
  ],
  [
    /direcci[oó]n (IP )?privada|(Protocolo|protocolo) no permitido|^La URL .* no es válida/,
    {
      reason:
        'Esa dirección no se puede abrir: es privada, lleva a una privada o no empieza con http o https. Usa la de una página pública y vuelve a intentarlo.',
      isTransient: false,
    },
  ],
  [
    /page\.goto:/,
    { reason: 'La página no terminó de abrir. Ábrela en tu navegador y vuelve a intentarlo.', isTransient: true },
  ],
];

/** Por qué no abrió la página, si no fue un bloqueo. `null` si el error es otro. */
export function describeUnreachable(message: string): UnreachablePage | null {
  if (looksLikeExternalBlock(message)) return null;
  return UNREACHABLE.find(([pattern]) => pattern.test(message))?.[1] ?? null;
}

export const NO_ANSWER_REASON =
  'La página no respondió: puede estar caída o rechazar la revisión automática. Ábrela en tu navegador y, si carga bien, compruébalo ahí.';

/** El mismo error, con la causa y la salida en palabras si la página no abrió o dejó de responder. */
export function pageError(error: unknown, page?: Page): unknown {
  if (page && hasStopped(page)) return new AppError('EXTERNAL_SERVICE_ERROR', PAGE_STOPPED, { cause: error });
  const message = error instanceof Error ? error.message : '';
  const reason = didNotAnswer(message) ? NO_ANSWER_REASON : describeUnreachable(message)?.reason;
  // Una dirección rechazada sigue siendo un dato por corregir, no una falla del sitio.
  const code = error instanceof AppError ? error.code : 'EXTERNAL_SERVICE_ERROR';
  return reason ? new AppError(code, reason, { cause: error }) : error;
}
