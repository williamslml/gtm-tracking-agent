<div align="center">

# GTM Tracking Agent

**Una aplicación de escritorio que crea, prueba y publica el tracking de tu sitio en Google Tag Manager y GA4.**

<p>
  <img src="https://img.shields.io/badge/licencia-MIT-22c55e?style=for-the-badge" alt="Licencia MIT">
  <img src="https://img.shields.io/badge/plataforma-Windows-0ea5e9?style=for-the-badge" alt="Para Windows">
  <img src="https://img.shields.io/badge/compatibilidad-GTM_y_GA4-246FDB?style=for-the-badge" alt="Compatible con GTM y GA4">
</p>

[Instalación](#instalación) · [Funcionamiento](#funcionamiento) · [Seguridad](#seguridad) · [Desarrollo](#desarrollo)

</div>

---

## Instalación

Necesitas Windows, Node.js 22 o superior, una cuenta de Google con acceso a GTM y GA4, y una clave de IA (Claude, Gemini, OpenAI, DeepSeek u OpenRouter) o una suscripción de ChatGPT. Quien crea el espacio del equipo necesita además una cuenta de Cloudflare.

```powershell
git clone https://github.com/williamslml/gtm-tracking-agent.git
cd gtm-tracking-agent
npm install
npx playwright install --with-deps chromium
npm run dev:desktop
```

No hace falta configurar nada más: la app crea lo que necesita al abrirse. En la app, crea tu cuenta, crea o únete a un espacio, conecta GTM, GA4 y tu IA en Ajustes y pulsa «Sincronizar».

Para actualizar, ejecuta `git pull`, `npm install` y vuelve a abrir la app. Si el espacio tiene una versión nueva, el Propietario la aplica con «Actualizar».

## Funcionamiento

Pide en el chat lo que quieres medir, por ejemplo "mide los clics del botón Comprar en la portada". La app prepara los tags, triggers y variables en un workspace de GTM, los prueba en un navegador real y los deja listos para que una persona los publique.

| Sección | Contenido |
|---|---|
| Chat | Peticiones de medición y preguntas sobre tus datos |
| Pendientes | Cambios preparados y el resultado de su QA |
| Aprobación | Qué se agrega, cambia o elimina, con su evidencia, y el botón para publicar |
| Historial | Versiones publicadas y la opción de volver a una anterior |
| Catálogo | Eventos publicados, revisados de nuevo cada 1, 6, 12 o 24 horas |
| Monitoreo | Datos de GA4 y alertas cuando algo cambia de forma inusual |
| Knowledge | Nombres de eventos y parámetros que usa el equipo |
| Ajustes | Conexiones, propiedades, permisos e integrantes |

Los eventos llegan a GA4, Google Ads, Floodlight, Meta, TikTok, Microsoft Ads, Clarity, LinkedIn y X con las plantillas oficiales de cada plataforma.

## Seguridad

La IA prepara y prueba, pero solo una persona publica, y cada publicación necesita una aprobación que vence y se usa una sola vez. La única excepción es la instalación del SDK de tracking, que siempre tiene el mismo contenido.

| Dato | Dónde se guarda |
|---|---|
| Propiedades, cambios, resultados de QA y métricas | En tu computadora |
| Cuentas, permisos y aprobaciones del equipo | En el espacio del equipo, en la cuenta de Cloudflare del Propietario |
| Conversaciones del chat | Cifradas; solo tú las lees |
| Conexiones con Google y con la IA | Cifradas en tu computadora |

Tu contraseña no sale de tu computadora. La app no recibe datos de quienes visitan tu sitio, no gestiona usuarios ni containers en GTM y solo lee GA4. Los detalles están en [SECURITY.md](docs/SECURITY.md).

## Desarrollo

| Carpeta | Contenido |
|---|---|
| `apps/backend/` | Backend local (Fastify): chat, herramientas de GTM, QA, catálogo y GA4 |
| `apps/frontend/` | Frontend (Next.js) |
| `apps/desktop/` | App de Electron: sesión, credenciales y espacios |
| `apps/cloudflare/` | Worker y D1 del espacio de cada equipo |
| `apps/directory/` | Worker del directorio que indica en qué espacios está cada cuenta |
| `sdk/` | SDK de tracking que se instala en los sitios |
| `docs/` | Arquitectura, API, base de datos, convenciones y pruebas |

Pruebas:

```powershell
npm test                  # servidor local
npm run test:ui           # pantallas
npm run test:cloudflare   # espacio del equipo
npm run test:directory    # directorio de cuentas
```

Para entender cómo está construida, empieza por [ARCHITECTURE.md](docs/ARCHITECTURE.md); lo pendiente está en [ROADMAP.md](ROADMAP.md).

**Licencia:** [MIT](LICENSE).
