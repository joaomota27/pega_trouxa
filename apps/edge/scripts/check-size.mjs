import { statSync } from 'node:fs';
const LIMIT = 200 * 1024;
const size = statSync(new URL('../dist/worker.js', import.meta.url)).size;
console.log(`worker.js: ${(size / 1024).toFixed(1)} KB (limite ${LIMIT / 1024} KB)`);
if (size > LIMIT) {
  console.error('bundle acima do limite');
  process.exit(1);
}
