import QRCode from 'qrcode';
import { redirect } from 'next/navigation';
import { getEnrollment } from '@/lib/auth';
import { sql } from '@/lib/db';
import { env } from '@/lib/env';
import { currentToken, getCurrent } from '@/lib/session';
import { Enroll } from './Enroll';

export const dynamic = 'force-dynamic';
export const metadata = { title: 'Ativar 2FA' };

export default async function EnrollPage() {
  const s = await getCurrent();
  const token = await currentToken();
  if (!s || !token) redirect('/login');
  // Sessão já completa: NÃO redirecionar. Logo após confirmar, o Next re-renderiza esta página
  // e redirecionar derrubaria a tela dos códigos de recuperação (o estado vive no cliente).
  if (s.mfaVerified) {
    return (
      <main className="authwrap">
        <div className="authcard">
          <Enroll qrSvg="" secret="" finished />
        </div>
      </main>
    );
  }
  const e = await getEnrollment(sql(), token, env.totpKey());
  if (!e) redirect('/login/two-factor');
  // SVG gerado aqui, no servidor, a partir do nosso próprio URI: sem serviço externo de QR
  const qrSvg = await QRCode.toString(e.uri, { type: 'svg', margin: 0, errorCorrectionLevel: 'M' });
  return (
    <main className="authwrap">
      <div className="authcard">
        <Enroll qrSvg={qrSvg} secret={e.secret} />
      </div>
    </main>
  );
}
