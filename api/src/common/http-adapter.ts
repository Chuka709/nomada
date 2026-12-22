import { FastifyAdapter } from '@nestjs/platform-fastify';

/** Fastify ба `application/merge-patch+json` (RFC 7396, OpenAPI гэрээ) — энгийн JSON-той ижил уншина. */
export function createHttpAdapter(): FastifyAdapter {
  const adapter = new FastifyAdapter();
  const fastify = adapter.getInstance();
  fastify.addContentTypeParser(
    'application/merge-patch+json',
    { parseAs: 'string' },
    fastify.getDefaultJsonParser('error', 'error'),
  );
  return adapter;
}
