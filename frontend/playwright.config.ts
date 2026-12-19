import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: './e2e',
  workers: 1,
  use: {
    baseURL: 'http://127.0.0.1:4173',
    channel: process.env.PLAYWRIGHT_CHANNEL ?? 'chromium',
  },
  webServer: [
    {
      command: 'node e2e/hub.mjs',
      url: 'http://127.0.0.1:4317/health',
    },
    {
      command: 'npm run preview -- --host 127.0.0.1 --port 4173 --strictPort',
      url: 'http://127.0.0.1:4173',
      env: { AURA_API_URL: 'http://127.0.0.1:4317' },
    },
  ],
});
