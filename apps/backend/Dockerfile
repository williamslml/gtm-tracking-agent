# Ver docs/DEPLOYMENT.md para el detalle de la estrategia de despliegue.
# Build context: la raíz del repo (workspace npm) — `docker build -f apps/backend/Dockerfile .`
FROM node:22-slim

WORKDIR /app

# `npm ci` exige que existan TODOS los workspaces del lockfile; se copian sus
# package.json, pero solo se instala el backend (sin Electron, Wrangler ni Next).
COPY package*.json ./
COPY apps/backend/package.json apps/backend/package.json
COPY apps/frontend/package.json apps/frontend/package.json
COPY apps/desktop/package.json apps/desktop/package.json
COPY apps/cloudflare/package.json apps/cloudflare/package.json
RUN npm ci --workspace=apps/backend

# Playwright requiere sus dependencias de sistema para Chromium
RUN npx --workspace=apps/backend playwright install --with-deps chromium

COPY . .
RUN npm run build --workspace=apps/backend

EXPOSE 3000
CMD ["npm", "run", "start", "--workspace=apps/backend"]
