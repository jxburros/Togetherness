import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['tests/**/*.test.ts'],
    globalSetup: ['tests/warm-browser.ts'],
    testTimeout: 60000,
    pool: 'forks',
    env: { TOGETHERNESS_RETRY_BASE_MS: '10', TOGETHERNESS_RUN_CODE_MS: '25000', TOGETHERNESS_SILENT_MS: '4000' },
  },
});
