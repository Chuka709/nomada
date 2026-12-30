import { openApiFile } from '@/api-docs/spec';
import { serverEnv } from '@/server/env';

export const dynamic = 'force-dynamic';
export const GET = (): Response =>
  Response.json(openApiFile(serverEnv().API_PUBLIC_URL), { headers: { 'Cache-Control': 'public, max-age=3600' } });
