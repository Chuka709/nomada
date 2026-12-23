import { FastifyAdapter } from '@nestjs/platform-fastify';
import { actorScope } from './actor';
import { IMAGE_TYPES, MAX_IMAGE_BYTES } from './image';

/** Fastify ба `application/merge-patch+json` (RFC 7396, OpenAPI гэрээ) — энгийн JSON-той ижил уншина.
 * Зургийн бие (`image/*`) Buffer болно. `X-Forwarded-For`-д зөвхөн `trustedProxies`-оос ирсэн үед итгэнэ: бусад тохиолдолд
 * API түлхүүрийн IP хязгаарыг толгой бичээд тойрох болно. */
export function createHttpAdapter(trustedProxies: readonly string[] = []): FastifyAdapter {
  const adapter = new FastifyAdapter({ trustProxy: trustedProxies.length > 0 ? [...trustedProxies] : false });
  const fastify = adapter.getInstance();
  fastify.addContentTypeParser(
    'application/merge-patch+json',
    { parseAs: 'string' },
    fastify.getDefaultJsonParser('error', 'error'),
  );
  fastify.addContentTypeParser([...IMAGE_TYPES], { parseAs: 'buffer', bodyLimit: MAX_IMAGE_BYTES }, (_req, body, done) => {
    done(null, body);
  });
  // Биеийг уншсаны дараа: stream-ийн callback нь AsyncLocalStorage-ийн орчныг алдаж болно.
  fastify.addHook('preValidation', (_req, _reply, done) => {
    actorScope(done);
  });
  return adapter;
}
