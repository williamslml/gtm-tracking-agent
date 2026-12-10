/**
 * Rol y alcance de cada contenedor (propiedad) dentro del sitio, y de qué
 * constructores recibe eventos cada contenedor de tracking. Reemplaza a los
 * pares 1:1 de `tag_placement_policy_pairs` como fuente de verdad (un sitio
 * real puede tener hasta 4 contenedores, por dominio completo o por rutas).
 * Ver ARCHITECTURE.md 12.5 y gtm/container-roles.ts.
 *
 * - `builder`/`tracking`: roles NO exclusivos (decisión del usuario,
 *   2026-12-05). Constructor arma los eventos y lleva el SDK; tracking los
 *   manda a GA4/Meta/etc. Una propiedad puede ser las dos cosas; sin ninguna
 *   y con el rol confirmado, no está gestionada. Sin fila o sin
 *   `role_confirmed_at`, no está confirmada y el SDK no se instala.
 * - `scope_type` `domain` (`scope_host` y sus subdominios), `subdomain`
 *   (`scope_host` exacto o patrón `*.sitio.com`) o `routes` (solo las rutas
 *   de `scope_routes` en ese host, JSON con patrones `/checkout`, `/cuenta/*`).
 * - `role_confirmed_at`/`confirmed_by`: quién lo eligió. La detección solo
 *   sugiere; nunca escribe acá.
 */
import { sqliteTable, text, integer, primaryKey, index } from 'drizzle-orm/sqlite-core';
import { gtmProperties } from './properties.js';

export const gtmPropertyRoles = sqliteTable('gtm_property_roles', {
  propertyAlias: text('property_alias')
    .primaryKey()
    .references(() => gtmProperties.alias, { onDelete: 'cascade' }),
  builder: integer('builder', { mode: 'boolean' }).notNull().default(false),
  tracking: integer('tracking', { mode: 'boolean' }).notNull().default(false),
  scopeType: text('scope_type', { enum: ['domain', 'subdomain', 'routes'] }).notNull().default('domain'),
  scopeHost: text('scope_host'),
  scopeRoutes: text('scope_routes', { mode: 'json' }).$type<string[]>().notNull().default([]),
  roleConfirmedAt: integer('role_confirmed_at', { mode: 'timestamp_ms' }),
  confirmedBy: text('confirmed_by'),
  updatedAt: integer('updated_at', { mode: 'timestamp_ms' })
    .$onUpdate(() => new Date())
    .notNull(),
});

/** N:N: el contenedor de tracking `tracking_alias` recibe los eventos del constructor `builder_alias` (puede ser el mismo). */
export const gtmPropertyRelations = sqliteTable(
  'gtm_property_relations',
  {
    trackingAlias: text('tracking_alias')
      .notNull()
      .references(() => gtmProperties.alias, { onDelete: 'cascade' }),
    builderAlias: text('builder_alias')
      .notNull()
      .references(() => gtmProperties.alias, { onDelete: 'cascade' }),
  },
  (table) => [
    primaryKey({ columns: [table.trackingAlias, table.builderAlias] }),
    index('gtm_property_relations_builder_idx').on(table.builderAlias),
  ]
);
