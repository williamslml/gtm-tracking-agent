# apps/frontend/

Frontend Next.js (App Router). Las pantallas de `docs/REQUIREMENTS.md` están
conectadas al backend (`apps/backend/src/`) mediante el proxy server-side en
`app/api/backend/[...path]/route.ts`:

- `/`: Chat (②)
- `/pending`: Panel de pendientes (③)
- `/approval`: Panel de aprobación (④)
- `/catalog`: Catálogo de eventos (⑤)
- `/history`: Historial de publicaciones (⑥)
- `/monitoring`: Monitoreo GA4 (⑧)
- `/knowledge`: Knowledge, con los eventos y parámetros de la organización
- `/settings`: Panel de conexión (①), Preferencias de notificación (⑦) y, en escritorio, conexión con Google mediante Stape
- `/account`: Cuenta de la persona
- `/login`, `/complete-profile`, `/accept-invitation`, `/reset-password`: acceso y alta

La misma interfaz corre dentro de la app de escritorio (`apps/desktop/`, ver `docs/ARCHITECTURE.md` 2.2).

Ver `docs/TECH_STACK.md` para las librerías elegidas (shadcn/ui, TanStack
Table/Query, React Hook Form y Zod).

## Cómo correrlo

Para la app de escritorio, `npm run dev:desktop` desde la raíz levanta backend e
interfaz juntos. Para la versión web, `cp .env.example .env.local`, completar
`BACKEND_URL` (ver `docs/DEVELOPMENT.md` y `docs/ENVIRONMENT.md`) y correr
`npm run dev:ui` desde la raíz. Usa el puerto 3011, no 3000 ni 3001, para no
chocar con el backend ni con otros procesos.

## Identidad

- **Escritorio:** cuentas propias con correo y contraseña, gestionadas por el
  proceso principal de Electron (`window.desktopBridge.identity`, envuelto en
  `lib/desktop-identity.ts`). `lib/backend-fetch.ts` agrega a cada solicitud al
  backend local el token que firma el proceso principal.
- **Web (se retira, ver `ROADMAP.md`):** Better Auth con correo y contraseña o
  Google (ver `apps/backend/src/auth/auth.ts` y `lib/auth-client.ts`). El enlace
  por correo se usa solo para invitaciones a una organización. Las llamadas al
  backend pasan por dos proxies server-side: `app/api/backend/[...path]/route.ts`
  (rutas de negocio) y `app/api/auth/[...path]/route.ts` (Better Auth); ambos
  reenvían la cookie de sesión del navegador, nunca un token compartido.

## Tests

`npm run test:ui` desde la raíz: suite propia de Vitest
(`apps/frontend/vitest.config.ts`, entorno `jsdom` y React Testing Library),
separada de la del backend (`npm test`). Ver `docs/TESTING.md`, sección
"Tests de `apps/frontend/`", para la configuración y las convenciones. La
verificación visual completa (modo claro y oscuro, recorrido real) es manual en
el navegador por pantalla: los tests automatizados cubren lógica y
comportamiento, no diseño.
