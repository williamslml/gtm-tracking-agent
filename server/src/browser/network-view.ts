/**
 * Lo que se muestra de los pedidos de una sesión de prueba. De un envío a una plataforma, la
 * dirección y el cuerpo limpios: el QA necesita ver el evento y sus datos. De un pedido del sitio,
 * solo la ruta y la forma: sus valores pueden ser contraseñas o datos de la persona.
 */
import { cleanAddress, cleanBody } from '../qa/clean-value.js';
import { parseBody, shapeOfExchange, templatePath, type ShapeField } from './endpoint-shape.js';
import { isPlatformHitRequest } from './live-traffic-guard.js';
import type { NetworkCall } from './types.js';

export type NetworkCallView = NetworkCall & { sent?: ShapeField[] };

/** La captura no trae el tipo del cuerpo: se reconoce por cómo empieza. */
const typeOfBody = (body: string) =>
  /Content-Disposition:\s*form-data/i.test(body)
    ? 'multipart/form-data'
    : /^[\w.%+[\]-]{1,40}=/.test(body)
      ? 'application/x-www-form-urlencoded'
      : '';

export function viewNetworkCall({ body, url, ...call }: NetworkCall): NetworkCallView {
  const parsed = URL.parse(url);
  if (!parsed || !/^(https?|wss?):$/.test(parsed.protocol)) return { ...call, url: parsed?.protocol ?? '' };
  if (isPlatformHitRequest(url, call.resourceType ?? '')) {
    return { ...call, url: cleanAddress(url), ...(body === undefined ? {} : { body: cleanBody(body) }) };
  }
  const { sent } = shapeOfExchange({
    status: null,
    sent: parseBody(body, typeOfBody(body ?? '')),
    received: undefined,
  });
  return { ...call, url: `${parsed.origin}${templatePath(parsed.pathname)}`, ...(sent ? { sent } : {}) };
}
