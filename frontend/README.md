# AURA web client

Mobile-first React dashboard for the [NestJS API](../docs/api.md). It displays hub
and MQTT health, manages rooms and assigns discovered ESP nodes. Language (English
or Hebrew) and light/dark mode stay in this browser. Only the backend talks to MQTT.
Appliance control, learning and natural-language commands require additional APIs.

## Local development

Use Node 26 and npm. From the repository root, in one terminal:

```sh
cd backend
npm ci --ignore-scripts
npm run build
npm start
```

In another terminal:

```sh
cd frontend
npm ci --ignore-scripts
npm run dev
```

Open `http://localhost:5173`. Vite proxies `/api/*` to `http://127.0.0.1:3000`
without the prefix. To change the target, set `AURA_API_URL` in the Vite process
environment. Keep development servers on trusted interfaces only. No MQTT credentials
belong in the browser. Without a broker, room editing still works but presence is unknown.

For a disposable demo, run `node e2e/hub.mjs` from `frontend/` instead of `npm start`
after building the backend. Set `AURA_API_URL=http://127.0.0.1:4317` for Vite.
The demo uses real NestJS routes, in-memory SQLite and MQTT with two simulated nodes.
Stop the demo before running browser tests.

## Checks and distribution

```sh
npm run format:check
npm run lint
npm test
npm run build
npx playwright install chromium
npm run test:e2e
```

`build` runs TypeScript and writes static files to `dist/`. Playwright starts both the
isolated test hub and a preview of this build (loopback ports 4317 and 4173).
Set `PLAYWRIGHT_CHANNEL=msedge` to use an installed Edge instead of Chromium.
The tests do not read the production database or contact real hardware.

After a backend API change, rebuild `backend/`, run `npm run api:generate` here and
commit `src/api/schema.d.ts`. Generation starts a temporary local Swagger endpoint;
production Swagger is not required. This client uses TypeScript 5.9 because the
OpenAPI generator requires the TypeScript 5 compiler API. The backend uses its own compiler.

CI checks generated types and the production build and uploads `aura-frontend`.
See [optional web hosting](../deploy/README.md#optional-web-client) for Caddy and Tailscale.
