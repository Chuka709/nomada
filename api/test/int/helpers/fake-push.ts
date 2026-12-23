// Хөтчийн push үйлчилгээний орлуулагч ба хөтчийн тал: RFC 8291-ээр тайлна. Гадагш юу ч явахгүй.
import { createDecipheriv, createECDH, hkdfSync, randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';

export interface Browser {
  endpoint: string;
  p256dh: string;
  auth: string;
  open: (body: Buffer) => string;
}
export function decryptPush(body: Buffer, privateKey: Buffer, auth: Buffer): string {
  const ecdh = createECDH('prime256v1');
  ecdh.setPrivateKey(privateKey);
  const salt = body.subarray(0, 16);
  const sender = body.subarray(21, 21 + body.readUInt8(20));
  const sealed = body.subarray(21 + sender.length);
  const info = Buffer.concat([Buffer.from('WebPush: info\0'), ecdh.getPublicKey(), sender]);
  const ikm = Buffer.from(hkdfSync('sha256', ecdh.computeSecret(sender), auth, info, 32));
  const key = Buffer.from(hkdfSync('sha256', ikm, salt, 'Content-Encoding: aes128gcm\0', 16));
  const nonce = Buffer.from(hkdfSync('sha256', ikm, salt, 'Content-Encoding: nonce\0', 12));
  const d = createDecipheriv('aes-128-gcm', key, nonce);
  d.setAuthTag(sealed.subarray(-16));
  const plain = Buffer.concat([d.update(sealed.subarray(0, -16)), d.final()]);
  if (plain.at(-1) !== 2) throw new Error('төгсгөл буруу');
  return plain.subarray(0, -1).toString('utf8');
}

export interface PushHit {
  path: string;
  headers: Record<string, unknown>;
  body: Buffer;
}
export async function startFakePush() {
  const hits: PushHit[] = [];
  const reply = { status: 201, headers: {} as Record<string, string> };
  const server = createServer((req, res) => {
    const parts: Buffer[] = [];
    req.on('data', (c: Buffer) => parts.push(c));
    req.on('end', () => {
      hits.push({ path: req.url ?? '', headers: req.headers, body: Buffer.concat(parts) });
      res.writeHead(reply.status, reply.headers).end();
    });
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const base = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`;
  return {
    base,
    hits,
    reply,
    browser(name: string): Browser {
      const ecdh = createECDH('prime256v1');
      const pub = ecdh.generateKeys();
      const auth = randomBytes(16);
      return {
        endpoint: `${base}/${name}`,
        p256dh: pub.toString('base64url'),
        auth: auth.toString('base64url'),
        open: (body) => decryptPush(body, ecdh.getPrivateKey(), auth),
      };
    },
    close: () => new Promise((done) => server.close(done)),
  };
}
