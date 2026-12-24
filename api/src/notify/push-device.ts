import { z } from 'zod';
import type { UrlPolicy } from './net-guard';
import { isPushEndpoint } from './push-endpoint';

const bytes = (name: string, size: number) =>
  z
    .string({ error: `${name}: алга` })
    .regex(/^[\w-]{1,100}={0,2}$/, { error: `${name}: base64url биш` })
    .transform((v) => Buffer.from(v, 'base64url'))
    .refine((b) => b.length === size, { error: `${name}: урт буруу` });
const DeviceBody = z.strictObject({
  endpoint: z.string({ error: 'endpoint: хаяг алга' }),
  p256dh: bytes('p256dh', 65).refine((b) => b[0] === 4, { error: 'p256dh: түлхүүр биш' }),
  auth: bytes('auth', 16),
});

/** Хөтчийн `PushSubscription`: жолоочийн апп, вэб хоёулаа. */
export const pushDeviceBody = (p: UrlPolicy) =>
  DeviceBody.refine((x) => isPushEndpoint(x.endpoint, p), { error: 'endpoint: танигдаагүй push үйлчилгээ' });
