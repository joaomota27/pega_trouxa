import pkg from 'pg';
import { fromPg, seedDev, type PgPoolLike } from '../src';

const url = process.env['DATABASE_URL'];
if (!url) {
  console.error('DATABASE_URL ausente');
  process.exit(1);
}
if (process.env['NODE_ENV'] === 'production') {
  console.error('seed é só de desenvolvimento: recusado com NODE_ENV=production');
  process.exit(1);
}
const pool = new pkg.Pool({ connectionString: url });
try {
  const { version } = await seedDev(fromPg(pool as unknown as PgPoolLike));
  console.log(`seed ok, config publicada: ${version}`);
} finally {
  await pool.end();
}
