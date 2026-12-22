import { FastifyAdapter } from '@nestjs/platform-fastify';
import { IMAGE_TYPES, MAX_IMAGE_BYTES } from './image';

/** Fastify ба `application/merge-patch+json` (RFC 7396, OpenAPI гэрээ) — энгийн JSON-той ижил уншина.
 * Зургийн бие (`image/*`) Buffer болно. */
export function createHttpAdapter(): FastifyAdapter {
  const adapter = new FastifyAdapter();
  const fastify = adapter.getInstance();
  fastify.addContentTypeParser(
    'application/merge-patch+json',
    { parseAs: 'string' },
    fastify.getDefaultJsonParser('error', 'error'),
  );
  fastify.addContentTypeParser([...IMAGE_TYPES], { parseAs: 'buffer', bodyLimit: MAX_IMAGE_BYTES }, (_req, body, done) => {
    done(null, body);
  });
  return adapter;
}
