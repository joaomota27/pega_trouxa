import type { NextConfig } from 'next';

const config: NextConfig = {
  transpilePackages: ['@desvio/core', '@desvio/db', '@desvio/snippet'],
  serverExternalPackages: ['pg', 'esbuild'],
  poweredByHeader: false,
  async headers() {
    return [
      {
        // tudo menos os estáticos versionados: páginas autenticadas nunca são cacheadas
        source: '/((?!_next/static|_next/image).*)',
        headers: [
          { key: 'Cache-Control', value: 'no-store' },
          { key: 'X-Frame-Options', value: 'DENY' },
          { key: 'X-Content-Type-Options', value: 'nosniff' },
          { key: 'Referrer-Policy', value: 'same-origin' },
          { key: 'Content-Security-Policy', value: "frame-ancestors 'none'; base-uri 'self'; form-action 'self'; object-src 'none'" },
        ],
      },
    ];
  },
};

export default config;
