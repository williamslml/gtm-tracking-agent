/**
 * QA según el estilo del evento (ver gtm/tagging-style.ts).
 *
 * Un evento `sdk` se valida como siempre (push al dataLayer del SDK, más red
 * si la spec lo pide). Un evento `native` no tiene push del SDK: lo único que
 * prueba que la etiqueta disparó es el hit de la plataforma, así que su spec
 * tiene que declarar ese hit con su evento (`platformExpectations` con
 * `event`) o los fragmentos que deben viajar juntos (`networkMatchAll`). Un
 * fragmento suelto de dominio (`networkMatch`) no alcanza: lo cumple la
 * etiqueta base sin que el evento haya disparado.
 */
import { AppError } from '../lib/errors.js';
import { allowsTaggingStyle, implicitTaggingStyle, type TaggingStyle } from './tagging-style.js';
import type { QASpec } from './types.js';

export function resolveQaSpecTaggingStyle(
  property: { taggingStyles?: readonly TaggingStyle[] | null },
  qaSpec: QASpec
): QASpec {
  const style: TaggingStyle = qaSpec.taggingStyle ?? implicitTaggingStyle(property) ?? 'sdk';
  if (!allowsTaggingStyle(property, style)) {
    throw new AppError(
      'VALIDATION_ERROR',
      style === 'native'
        ? 'Esta propiedad no admite el estilo nativo de GTM. Construye el evento con el SDK o pide que se habilite el estilo nativo en el detalle de la propiedad.'
        : 'Esta propiedad solo admite el estilo nativo de GTM. Construye el evento con la etiqueta de la plataforma y un activador nativo.'
    );
  }
  if (style === 'native') {
    if (qaSpec.eventConfig) {
      throw new AppError('VALIDATION_ERROR', 'Un evento nativo no usa el SDK: quita eventConfig de la especificación de QA.');
    }
    const declaresEventHit = (qaSpec.platformExpectations ?? []).some((expectation) => Boolean(expectation.event?.trim()));
    const declaresAllFragments = (qaSpec.networkMatchAll ?? []).length > 0;
    if (!declaresEventHit && !declaresAllFragments) {
      throw new AppError(
        'VALIDATION_ERROR',
        'Un evento nativo se valida por el hit de la plataforma: agrega platformExpectations con la plataforma, el evento y sus parámetros clave (o networkMatchAll con el evento y sus parámetros).'
      );
    }
  }
  return { ...qaSpec, taggingStyle: style };
}
