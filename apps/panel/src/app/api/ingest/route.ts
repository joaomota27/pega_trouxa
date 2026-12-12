import { handleIngest } from '@/lib/ingest';
import { sql } from '@/lib/db';
import { env } from '@/lib/env';

export const dynamic = 'force-dynamic';

export function POST(req: Request): Promise<Response> {
  return handleIngest(req, sql(), env.ingestToken());
}
