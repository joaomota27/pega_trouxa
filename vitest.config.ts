import { defineConfig } from 'vitest/config';

const panelSrc = new URL('./apps/panel/src/', import.meta.url).pathname;

export default defineConfig({
  resolve: {
    alias: [
      // "@/…" do painel (regex: não pode casar com pacotes "@desvio/…")
      { find: /^@\/(.*)$/, replacement: `${panelSrc}$1` },
      // `server-only` lança fora do bundler do Next; nos testes é vazio
      { find: 'server-only', replacement: new URL('./apps/panel/test/stubs/server-only.ts', import.meta.url).pathname },
    ],
  },
});
