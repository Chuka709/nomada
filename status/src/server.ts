import { readFile } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import type { Config } from './config.ts';
import type { History } from './history.ts';
import type { Note } from './notes.ts';
import { isStale, renderPage, summary } from './page.ts';

export interface Source {
  history: History;
  notes: () => Promise<Note[]>;
}

const PUBLIC = new URL('../public/', import.meta.url);
const FONT = /^\/fonts\/(ibm-plex-sans-(?:cyrillic-ext|cyrillic|latin)-(?:400|600)-normal\.woff2)$/;
const HEADERS = {
  'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; font-src 'self'; img-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
};

export async function serve(config: Pick<Config, 'host' | 'port' | 'webUrl' | 'intervalS'>, source: Source, now = Date.now): Promise<Server> {
  const answer = async (path: string): Promise<[status: number, type: string, body: string | Buffer, cache: string]> => {
    const h = source.history;
    const short = 'public, max-age=15';
    if (path === '/') return [200, 'text/html; charset=utf-8', renderPage(h, await source.notes(), config, now()), short];
    if (path === '/status.json') return [200, 'application/json; charset=utf-8', JSON.stringify(summary(h, config, now())), short];
    if (path === '/healthz') return isStale(h, config, now()) ? [503, 'text/plain; charset=utf-8', 'шалгалт зогссон\n', 'no-store'] : [200, 'text/plain', 'ok\n', 'no-store'];
    if (path === '/icon.svg') return [200, 'image/svg+xml', await readFile(new URL('icon.svg', PUBLIC)), 'public, max-age=86400'];
    const font = FONT.exec(path)?.[1];
    if (font) return [200, 'font/woff2', await readFile(new URL(`fonts/${font}`, PUBLIC)), 'public, max-age=31536000, immutable'];
    return [404, 'text/plain; charset=utf-8', 'Хуудас алга\n', 'no-store'];
  };
  const server = createServer((req, res) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405, { allow: 'GET, HEAD' }).end();
      return;
    }
    answer((req.url ?? '/').split('?', 1)[0] ?? '/').then(
      ([status, type, body, cache]) => {
        res.writeHead(status, { ...HEADERS, 'content-type': type, 'cache-control': cache }).end(req.method === 'HEAD' ? undefined : body);
      },
      (err: unknown) => {
        console.error(err);
        res.writeHead(500, { 'content-type': 'text/plain; charset=utf-8' }).end('Алдаа гарлаа\n');
      },
    );
  });
  server.requestTimeout = 10_000;
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(config.port, config.host, resolve);
  });
  return server;
}
