import { defineConfig } from 'vitest/config';

/** Mesma suíte do db, contra Postgres real. Rodar: npm run test:pg -w packages/db */
export default defineConfig({
  test: {
    root: new URL('.', import.meta.url).pathname,
    include: ['test/**/*.test.ts'],
    globalSetup: ['test/pg-global.ts'],
    testTimeout: 30_000,
    hookTimeout: 60_000,
    // um servidor, muitos bancos: arquivos em paralelo são seguros (um banco novo por teste)
  },
});
