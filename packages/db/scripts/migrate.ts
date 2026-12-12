import pkg from 'pg';
import { fromPg, loadMigrations, migrate, type PgPoolLike } from '../src';

const url = process.env['DATABASE_URL'];
if (!url) {
  console.error('DATABASE_URL ausente');
  process.exit(1);
}
const pool = new pkg.Pool({ connectionString: url });
try {
  const applied = await migrate(fromPg(pool as unknown as PgPoolLike), loadMigrations(new URL('../migrations/', import.meta.url)));
  console.log(applied.length ? `aplicadas: ${applied.join(', ')}` : 'nada a aplicar');
} finally {
  await pool.end();
}
