import { defineConfig } from '@playwright/test';
import { resolve } from 'node:path';

const api = 'http://127.0.0.1:3291';
const baseURL = 'http://127.0.0.1:3290';
const db = resolve('test-results/inventory');
export default defineConfig({
  testDir: './e2e',
  workers: 1,
  forbidOnly: !!process.env.CI,
  use: { baseURL, trace: 'retain-on-failure' },
  webServer: [
    {
      command: 'bun src/main.ts',
      cwd: '../nest-api',
      url: api,
      env: {
        FEVEX_PORT: '3291',
        FEVEX_UNFOL_TEST: '1',
        FEVEX_DEMO_AUTH: '1',
        FEVEX_UNFOL_DIR: resolve('../nest-api/.fevex/unfol'),
        FEVEX_DB_PATH: db + '/runs.sqlite',
        FEVEX_OWNERS_PATH: db + '/owners.json',
        FEVEX_UNFOL_CHAT_DB: db + '/chat.sqlite',
        FEVEX_UNFOL_ARTIFACTS: db + '/artifacts',
        FEVEX_UNFOL_ARTIFACT_CATALOG: db + '/artifact-catalog.sqlite',
        FEVEX_UNFOL_REVIEWS_DB: db + '/reviews.sqlite',
        FEVEX_UNFOL_ERP_DB: db + '/erp.sqlite',
      },
    },
    {
      command: 'bun run dev --hostname 127.0.0.1 --port 3290',
      url: baseURL,
      env: { NEXT_PUBLIC_NEST_API_URL: api },
      timeout: 120_000,
    },
  ],
});
