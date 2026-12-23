import { ForbiddenException, GoneException } from '@nestjs/common';
import { z } from 'zod';
import type { Principal } from '../auth/principal';
import { parseInvite } from '../driver-app/invite';

export const Token = z.string().max(200);
/** Хүчингүй холбоосын шалтгааныг ялгахгүй. */
export const gone = (): GoneException => new GoneException('Холбоос хүчингүй болсон. Ажил өгсөн хүнээсээ шинийг аваарай');

export function inviteOf(token: string): { tenantId: string; hash: Buffer } {
  const parsed = parseInvite(token, 'ins');
  if (!parsed) throw gone();
  return parsed;
}

export function needConfigure(p: Principal): void {
  if (!p.permissions.includes('units.configure')) throw new ForbiddenException();
}
