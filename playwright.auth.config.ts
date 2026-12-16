import { defineConfig, devices } from '@playwright/test'
export default defineConfig({
  testDir: './tests/auth-e2e',
  timeout: 60000,
  fullyParallel: false,
  workers: 1,
  use: {
    baseURL: 'http://127.0.0.1:3000',
    ...devices['Desktop Chrome'],
    trace: 'retain-on-failure',
  },
  webServer: {
    command: 'pnpm dev',
    env: { NUXT_PUBLIC_FIREBASE_MODE: 'emulator' },
    url: 'http://127.0.0.1:3000',
    reuseExistingServer: false,
    timeout: 120000,
  },
})
