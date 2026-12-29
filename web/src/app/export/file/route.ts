import type { NextRequest } from 'next/server';
import { exportFile } from '@/server/export-file';
import { serverEnv } from '@/server/env';

export const dynamic = 'force-dynamic';

export const POST = (req: NextRequest): Promise<Response> => exportFile(serverEnv(), req);
