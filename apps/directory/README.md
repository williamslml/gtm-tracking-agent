# Directorio de GTM Tracking Agent

Worker `gtm-agent-directory` (con su D1 del mismo nombre) en la cuenta de Cloudflare del proyecto. Le dice a la aplicación de escritorio en qué espacios
(el Worker de cada cliente) está una cuenta, para poder iniciar sesión desde cualquier computador.

## Qué guarda

- `entries`: `lookup`, origen `https://` del Worker del espacio, nombre del espacio y fecha.
  `lookup = base64url(HMAC-SHA256(DIRECTORY_PEPPER, correo + "\n" + dirKey))`.
- `attempts`: contador por IP y minuto para el límite de 30 solicitudes por minuto (se limpia solo). Guarda
  `HMAC(DIRECTORY_PEPPER, "lookup-ip:" + IP)`, nunca la IP.
- `lookup_ip_failures`: búsquedas sin resultado por correo e IP. Desde el 5.º fallo seguido, esa IP espera 30 s
  que se duplican hasta 64 min.
- `lookup_failures`: tope por correo desde cualquier IP. Desde el fallo 20, 60 s que se duplican hasta 15 min
  como máximo. Correo e IP solo como HMAC; las filas sin fallos en 24 horas se borran.

El correo se normaliza con la regla compartida (`src/shared/email-rules.js`, copia de `shared/account-rules/`):
sin espacios a los lados, NFC, minúsculas y dominio en ASCII.

## Qué nunca guarda

El correo, la contraseña, `dirKey` ni nada que permita leerlos. Sin `DIRECTORY_PEPPER` no se puede
calcular ningún `lookup`, y sin la contraseña de la persona no se puede calcular `dirKey`.

## API (solo `POST`, JSON, sin CORS, `Cache-Control: no-store`)

- `/v1/lookup` `{ email, dirKey }` → `200 { spaces: [{ origin, name }] }` (lista vacía si no hay).
- `/v1/register` `{ email, dirKey, origin, name }` → `204`.
- `/v1/unregister` `{ email, dirKey, origin }` → `204`.

El escritorio quita la entrada al salir de un espacio, al ver que el espacio ya no tiene a la persona y,
tras cambiar la contraseña, las que tenían la clave anterior.

Errores: `400` (`invalid_request`, `invalid_email`, `invalid_key`, `invalid_origin`, `invalid_name`),
`413 payload_too_large`, `429 try_later` (con `retryAfterSeconds`), `503 not_configured`, `500 internal_error`.

## Despliegue

```sh
cd apps/directory
npx wrangler d1 create gtm-agent-directory        # copiar el database_id a wrangler.toml
npx wrangler secret put DIRECTORY_PEPPER      # 32 caracteres o más, aleatorio
npx wrangler d1 migrations apply gtm-agent-directory --remote   # incluye 0003_lookup_ip_failures.sql
npx wrangler deploy
```

Si se cambia `DIRECTORY_PEPPER`, todas las entradas dejan de encontrarse y cada persona debe
volver a registrar sus espacios.
