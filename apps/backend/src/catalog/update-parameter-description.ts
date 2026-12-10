/**
 * Único carve-out deliberado a "el catálogo es de solo lectura" (ver
 * src/catalog/routes.ts) — agregar/corregir la descripción de un parámetro
 * puntual, nunca borrarla (por eso no hay ninguna función de "borrar" acá,
 * ni una que acepte un string vacío: la ruta que llama a esto ya valida
 * `description` no vacío con Zod antes de llegar).
 *
 * Mismo patrón que ya usa reconcile.ts::upsertActiveRow para esta columna:
 * no hay UPDATE parcial de JSON en este proyecto, se lee el array entero,
 * se reemplaza el elemento en JS, se escribe entero de vuelta.
 */
import { eq } from 'drizzle-orm';
import { db } from '../db/client.js';
import { publishedEventsCatalog } from '../db/schema.js';
import type { CatalogParameter } from '../gtm/parameter-mapper.js';
import { AppError } from '../lib/errors.js';

export async function updateCatalogParameterDescription(
  propertyAlias: string,
  id: string,
  parameterName: string,
  description: string
): Promise<typeof publishedEventsCatalog.$inferSelect> {
  const [row] = await db.select().from(publishedEventsCatalog).where(eq(publishedEventsCatalog.id, id));
  // Nunca solo por `id` — sin este chequeo, alguien con rol `editor` sobre
  // OTRA propiedad podría editar una fila que no es suya con solo adivinar
  // el id (authorize() en la ruta valida el rol, pero sobre `propertyAlias`
  // de la URL, no sobre la fila real).
  if (!row || row.propertyAlias !== propertyAlias) {
    throw new AppError('VALIDATION_ERROR', `No se encontró ese evento en el catálogo de "${propertyAlias}". Actualiza la página.`);
  }

  const parameters = row.parameters as CatalogParameter[];
  if (!parameters.some((parameter) => parameter.name === parameterName)) {
    throw new AppError('VALIDATION_ERROR', `No se encontró el parámetro "${parameterName}" en este evento del catálogo.`);
  }

  const updatedParameters = parameters.map((parameter) =>
    parameter.name === parameterName ? { ...parameter, description } : parameter
  );
  await db
    .update(publishedEventsCatalog)
    .set({ parameters: updatedParameters })
    .where(eq(publishedEventsCatalog.id, id));
  return { ...row, parameters: updatedParameters };
}
