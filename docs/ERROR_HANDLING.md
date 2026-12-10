# ERROR_HANDLING.md

Cómo se manejan y comunican los errores de sistema en todas las capas. La clasificación de fallos de QA (selector no encontrado, trigger mal configurado, bloqueo externo) es lógica de negocio y está en `ARCHITECTURE.md` 7 y en `qa/failure-classifier.ts`.

## Formato estándar de error

Todas las herramientas `gtm_*` y cualquier capa que llame a una API externa lanzan `AppError` (`apps/backend/src/lib/errors.ts`), nunca un `Error` genérico ni el objeto crudo del SDK:

```typescript
class AppError extends Error {
  code:
    | 'GTM_API_ERROR' | 'GTM_QUOTA_EXCEEDED' | 'GTM_NOT_FOUND' | 'GTM_CONFLICT' | 'GTM_PERMISSION_DENIED'
    | 'GA4_API_ERROR' | 'GA4_QUOTA_EXCEEDED' | 'GA4_NOT_FOUND' | 'GA4_PERMISSION_DENIED'
    | 'VALIDATION_ERROR' | 'CONFIG_ERROR' | 'EXTERNAL_SERVICE_ERROR' | 'UNAUTHORIZED'
    | 'GUARDRAIL_BLOCKED' | 'RATE_LIMITED';
  retryable: boolean;
  cause?: unknown; // el error original, para depurar
}
```

- `wrapGtmError()` clasifica por status HTTP: `429` → `GTM_QUOTA_EXCEEDED` (`retryable: true`), `404` → `GTM_NOT_FOUND`, `409` → `GTM_CONFLICT`, `403` → `GTM_PERMISSION_DENIED` (con un mensaje que dice qué permiso de GTM falta en vez del mensaje crudo de Google), cualquier otro → `GTM_API_ERROR`.
- `wrapGa4Error()` (`ga4/client.ts`) arma los códigos `GA4_*`.
- `EXTERNAL_SERVICE_ERROR` cubre proveedores que no son Google (el modelo de IA, el correo). `GUARDRAIL_BLOCKED` es el corte de seguridad del chat (`SECURITY.md` §23) y `RATE_LIMITED` el límite de `lib/rate-limit.ts`.
- `httpStatusForAppError()` (`lib/http-error-status.ts`) traduce cada código a su status HTTP (400, 401, 403, 404, 409, 429, 500 o 502).
- El Worker del espacio y el directorio responden errores con un código corto y su status (por ejemplo `503 auth_not_configured`, `email_domain_not_allowed`); el escritorio los traduce a texto visible.

## Qué ve la persona

El mensaje de un `AppError` llega tal cual a un toast o a un diálogo, así que se escribe en español latinoamericano neutro, en 1 o 2 oraciones y sin jerga técnica (glosario y patrones de `CONVENTIONS.md`, skill `ui-component`). Las herramientas `gtm_*` propagan el `AppError`; el chat lo resume en lenguaje simple y nunca muestra los intentos fallidos que el modelo ya corrigió. Los motivos de un fallo de QA los arma `classifyFailure`.

## Reintento automático o fallo inmediato

Se reintenta automáticamente solo en estos lugares. Fuera de ellos, un `AppError` se propaga hasta quien llamó la herramienta, y las herramientas `gtm_*` no reintentan por su cuenta (`retryable` solo indica si tiene sentido intentarlo de nuevo).

- **Bucle de QA por item**, con límite de intentos, en la cola local (`jobs/local-scheduler.ts`).
- **Recolección de GA4**, con `p-retry` y backoff (`ga4/collector-report.ts`).
- **`googleapis`**: `lib/google-api-retry.ts` deja que reintente solo timeouts (408) y 5xx; un 429 vuelve enseguida a la capa que decide cuándo reprogramar.
- **Llamadas por Stape**: `stape/gateway.ts` espera y reintenta los 429 (`stape/retry.ts`) con espera exponencial de 2 s a 30 s y jitter, respetando `Retry-After`, con tope de 5 intentos y 60 s de espera total. Solo para lecturas y escrituras idempotentes (`update`, que lleva la huella, `moveEntitiesToFolder`, `sync`, `quickPreview`); nunca para `create`, `remove`, `createVersion`, `publish`, `importFromGallery` ni `resolveConflict`. Al rendirse devuelve `GTM_QUOTA_EXCEEDED` o `GA4_QUOTA_EXCEEDED` (`retryable: true`) con un mensaje que explica si se reintentó o si el cambio no se repite solo para no duplicarlo. Detalle en `ARCHITECTURE.md` 2.3. Falta confirmarlo contra un error de cuota real de Stape (`ROADMAP.md`).

## Fallos a mitad de una secuencia

No hay compensación automática: cada operación de GTM es independiente y sus efectos parciales quedan en el workspace, visibles para revisión humana (por ejemplo, si `gtm_create_tag` falla después de que `gtm_create_trigger` se ejecutó, el trigger queda en el workspace). Es coherente con el workspace acumulado (`ARCHITECTURE.md` 5). Si se pierde la respuesta tras un posible efecto externo, se consulta el estado real antes de repetir.
