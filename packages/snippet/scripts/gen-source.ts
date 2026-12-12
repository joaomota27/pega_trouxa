// Embute src/lock.ts como string: o build do snippet roda sem ler disco (painel, bundlers).
import { readFileSync, writeFileSync } from 'node:fs';

const src = readFileSync(new URL('../src/lock.ts', import.meta.url), 'utf8');
export const render = (s: string): string =>
  `// GERADO por scripts/gen-source.ts a partir de lock.ts. Não editar: rode \`npm run gen -w packages/snippet\`.\n` +
  `export const LOCK_SOURCE = ${JSON.stringify(s)};\n`;

if (process.argv[1]?.endsWith('gen-source.ts')) {
  writeFileSync(new URL('../src/lock-source.generated.ts', import.meta.url), render(src));
  console.log('lock-source.generated.ts atualizado');
}
