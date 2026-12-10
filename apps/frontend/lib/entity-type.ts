import { Braces, Tag, Zap, type LucideIcon } from 'lucide-react';
import type { GtmEntity } from './types';

export const ENTITY_TYPE_ICON: Record<GtmEntity['entityType'], LucideIcon> = {
  tag: Tag,
  trigger: Zap,
  variable: Braces,
};

/**
 * Clave única de una entidad de Tag Manager. Los tags, triggers y variables se
 * numeran por separado (puede haber un tag 7 y un trigger 7), así que el
 * número solo no alcanza para asociar un pendiente o reconocer una entidad.
 */
export function entityKey(entity: { entityType: string; entityId: string }): string {
  return `${entity.entityType}:${entity.entityId}`;
}
