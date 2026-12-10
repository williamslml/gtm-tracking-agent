# DEPLOYMENT.md

Cómo se despliega cada pieza. La app de escritorio no tiene un servidor propio: el backend y la interfaz corren en el equipo de cada persona, y los datos compartidos viven en el Cloudflare de cada espacio.

| Pieza | Cómo se despliega |
|---|---|
| App (`apps/desktop`, con el backend y la interfaz locales) | Se corre desde el repo (`npm run dev:desktop`). El instalador (Electron Forge con el maker Squirrel.Windows, `apps/desktop/forge.config.cjs`, publicado como release en GitHub del repo `williamslml/gtm-tracking-agent`) está pendiente en `ROADMAP.md` («Instalador y distribución») |
| Worker y D1 de cada espacio (`apps/cloudflare`) | Los provisiona la propia app en la cuenta de Cloudflare del Propietario al crear el espacio, con sus secretos `SETUP_SECRET` y `PASSWORD_PEPPER`. Las actualizaciones las aplica el Propietario con «Actualizar» (`ARCHITECTURE.md` 2.2, `SECURITY.md` §28) |
| Directorio de cuentas (`apps/directory`, Worker `gtm-agent-directory`) | En el Cloudflare del proyecto, con `npm run deploy --workspace=apps/directory` y el secreto `DIRECTORY_PEPPER` (ver `apps/directory/README.md`) |
| SDK de tracking (`sdk/`) | Lo sirve el Worker de cada espacio en `/sdk/v1/`. Los lanzamientos firmados los genera `.github/workflows/release-sdk.yml` al publicar una etiqueta `sdk-vX.Y.Z`, y «Actualizar SDK» los despliega en cada espacio (`ARCHITECTURE.md` 7.7, `SECURITY.md` §29) |

## Migraciones

- Base local (SQLite por persona): las migraciones de Drizzle se generan en desarrollo (`npm run db:generate`), se versionan en `apps/backend/drizzle/` y `dev:desktop` las aplica al arrancar. Cómo las aplica la app instalada se define con el instalador.
- D1 de cada espacio: las migraciones de `apps/cloudflare/migrations/` se aplican al crear el espacio y después solo con «Actualizar». Son siempre aditivas y suben `schemaVersion` y `workerVersion` en `apps/cloudflare/src/release.json` en el mismo cambio (reglas en `apps/cloudflare/migrations/README.md`).

## Firma de lanzamientos del SDK

El único secreto del flujo de CI es `SDK_SIGNING_KEY`, generado una vez con `npm run sdk:keygen`. La clave pública va en `apps/desktop/src/sdk-release-key.json`. No hay tokens de Cloudflare en CI: el flujo solo construye, firma y sube el paquete como assets del release.

## Pendiente

- Instalador de Windows y su distribución (`ROADMAP.md`).
- CI que corra las suites de `TESTING.md` en cada PR.

> El código web heredado incluye `apps/backend/Dockerfile` y variables de despliegue propias. No es un camino de despliegue de este producto y se retira según `ROADMAP.md` («Paridad y retiro de la web»).
