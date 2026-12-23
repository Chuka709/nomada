import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

// Webhook-ийн нууц түлхүүрийг санд AES-256-GCM-ээр хадгална: гарын үсэг зурахад эх утга хэрэгтэй тул hash болохгүй.
// Хэлбэр: хувилбар (1) | iv (12) | tag (16) | өгөгдөл. `context` (tenant, webhook) өөр мөр рүү хуулахаас хамгаална.
const VERSION = 1;

export function seal(key: Buffer, plain: string, context: string): Buffer {
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', key, iv).setAAD(Buffer.from(context, 'utf8'));
  const data = Buffer.concat([c.update(plain, 'utf8'), c.final()]);
  return Buffer.concat([Buffer.from([VERSION]), iv, c.getAuthTag(), data]);
}

export function open(key: Buffer, box: Buffer, context: string): string {
  if (box.length < 29 || box[0] !== VERSION) throw new Error('шифрлэсэн түлхүүрийн хэлбэр буруу');
  const d = createDecipheriv('aes-256-gcm', key, box.subarray(1, 13), { authTagLength: 16 })
    .setAAD(Buffer.from(context, 'utf8'))
    .setAuthTag(box.subarray(13, 29));
  return Buffer.concat([d.update(box.subarray(29)), d.final()]).toString('utf8');
}

export const webhookContext = (tenantId: string, webhookId: string): string => `webhook:${tenantId}:${webhookId}`;
