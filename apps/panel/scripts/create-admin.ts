// Cria um usuário do painel. O 2FA é configurado no primeiro login (QR code na tela).
// Uso: DATABASE_URL=... ADMIN_EMAIL=voce@x.com [ADMIN_PASSWORD=...] [ADMIN_ROLE=viewer] npm run create-admin -w apps/panel
import { randomBytes } from 'node:crypto';
import { fromPg, type PgPoolLike } from '@desvio/db';
import pkg from 'pg';
import { createUser } from '../src/lib/auth';

const url = process.env['DATABASE_URL'];
const email = process.env['ADMIN_EMAIL'];
if (!url || !email) {
  console.error('Defina DATABASE_URL e ADMIN_EMAIL.');
  process.exit(1);
}
const generated = !process.env['ADMIN_PASSWORD'];
const password = process.env['ADMIN_PASSWORD'] ?? randomBytes(15).toString('base64url');
const role = process.env['ADMIN_ROLE'] === 'viewer' ? 'viewer' : 'admin';

const pool = new pkg.Pool({ connectionString: url });
try {
  const u = await createUser(fromPg(pool as unknown as PgPoolLike), { email, password, role });
  console.log(`usuário criado: ${u.email} (${u.role})`);
  if (generated) console.log(`senha gerada (anote agora, não é guardada em claro): ${password}`);
} catch (e) {
  console.error(e instanceof Error ? e.message : e);
  process.exitCode = 1;
} finally {
  await pool.end();
}
