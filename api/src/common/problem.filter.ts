import { randomUUID } from 'node:crypto';
import { type ArgumentsHost, BadRequestException, Catch, type ExceptionFilter, HttpException, HttpStatus, Logger } from '@nestjs/common';
import { acceptLanguage, translateError } from '../i18n/errors';
import type { Language } from '../i18n/t';

// Алдааны хариу бүр RFC 9457 problem details (OpenAPI `Problem`, schemas/openapi/v1/components/common.yaml):
// `{type, title, status, detail?, code, trace_id, errors?}`, Content-Type `application/problem+json`.
//   * `code` — тогтвортой, машинаар уншигдах. Exception-ий body-д `code` байвал түүнийг, үгүй бол статусаас.
//   * `detail` — хүнд уншигдах тайлбар (exception-ий message). 5xx-д дотоод мэдээлэл задруулахгүй.
//     `Accept-Language`-ийн хэлээр (mn, en, ru), үгүй бол монголоор; `errors[].message` ч мөн (ADR-0033).
//   * `trace_id` — дэмжлэгт өгөх дугаар; 5xx бүрийг энэ дугаартай логлоно.
//   * `errors` — талбар/мөр бүрийн алдаа (CSV импорт г.м.): `{field, code, message, ...}`.

export interface Problem {
  type: string;
  title: string;
  status: number;
  detail?: string;
  code: string;
  trace_id: string;
  errors?: ProblemError[];
}

export interface ProblemError {
  field: string;
  code: string;
  message?: string;
  [extra: string]: unknown;
}

const STATUS_CODE: Record<number, string> = {
  400: 'bad_request',
  401: 'unauthorized',
  402: 'payment_required',
  403: 'forbidden',
  404: 'not_found',
  405: 'method_not_allowed',
  409: 'conflict',
  413: 'payload_too_large',
  415: 'unsupported_media_type',
  422: 'unprocessable_entity',
  426: 'upgrade_required',
  429: 'too_many_requests',
  500: 'internal',
  502: 'bad_gateway',
  503: 'service_unavailable',
  504: 'gateway_timeout',
};

const CODE = /^[a-z][a-z0-9_]{0,63}$/;

function titleOf(status: number): string {
  // Nest-ийн жагсаалтад 426 байхгүй.
  const name: string | undefined = status === 426 ? 'UPGRADE_REQUIRED' : HttpStatus[status];
  if (!name) return 'Error';
  return name
    .toLowerCase()
    .split('_')
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join(' ');
}

function toErrors(value: unknown, lang: Language): ProblemError[] | undefined {
  if (!Array.isArray(value)) return undefined;
  return value.map((e: unknown) => {
    const o = typeof e === 'object' && e !== null ? (e as Record<string, unknown>) : {};
    const { field, code, message, ...rest } = o;
    return {
      ...rest,
      field: typeof field === 'string' ? field : '',
      code: typeof code === 'string' ? code : 'invalid',
      ...(typeof message === 'string' ? { message: translateError(lang, message) } : {}),
    };
  });
}

/** Exception → Problem. Цэвэр функц (unit тест). */
export function toProblem(raw: unknown, traceId: string, lang: Language = 'mn'): Problem {
  // PostgreSQL бичвэрт тэг байт (`\u0000`) хадгалдаггүй: 22021 нь серверийн биш, оролтын алдаа.
  const badText = raw instanceof Error && (raw as { code?: unknown }).code === '22021';
  const exception = badText ? new BadRequestException('Бичвэрт зөвшөөрөгдөхгүй тэмдэгт байна') : raw;
  if (!(exception instanceof HttpException)) {
    return { type: 'about:blank', title: titleOf(500), status: 500, code: 'internal', trace_id: traceId };
  }
  const status = exception.getStatus();
  const res = exception.getResponse();
  const body = typeof res === 'object' ? (res as Record<string, unknown>) : { message: res };
  const rawCode = body['code'];
  const code = typeof rawCode === 'string' && CODE.test(rawCode) ? rawCode : (STATUS_CODE[status] ?? `http_${String(status)}`);
  const msg = body['message'];
  // Nest-ийн ValidationPipe массив message өгдөг; 5xx-ийн текстийг гаргахгүй.
  const detail =
    status >= 500 ? undefined : typeof msg === 'string' ? msg : Array.isArray(msg) ? msg.map(String).join('; ') : undefined;
  const errors = toErrors(body['errors'], lang);
  return {
    type: 'about:blank',
    title: titleOf(status),
    status,
    ...(detail !== undefined && detail !== '' && detail !== titleOf(status) ? { detail: translateError(lang, detail) } : {}),
    code,
    trace_id: traceId,
    ...(errors ? { errors } : {}),
  };
}

interface Incoming {
  headers: Record<string, string | string[] | undefined>;
}

interface Reply {
  status(code: number): Reply;
  header(name: string, value: string): Reply;
  send(body: unknown): unknown;
}

@Catch()
export class ProblemFilter implements ExceptionFilter {
  readonly #logger = new Logger('Problem');

  catch(exception: unknown, host: ArgumentsHost): void {
    const traceId = randomUUID();
    const accept = host.switchToHttp().getRequest<Incoming>().headers['accept-language'];
    const problem = toProblem(exception, traceId, acceptLanguage(typeof accept === 'string' ? accept : undefined));
    if (problem.status >= 500) {
      const err = exception instanceof Error ? (exception.stack ?? exception.message) : String(exception);
      this.#logger.error(`trace_id=${traceId} ${err}`);
    }
    const body: unknown = exception instanceof HttpException ? exception.getResponse() : null;
    const retry = typeof body === 'object' && body !== null ? (body as { retry_after?: unknown }).retry_after : undefined;
    const reply = host.switchToHttp().getResponse<Reply>().status(problem.status);
    if (typeof retry === 'number') reply.header('Retry-After', String(retry));
    reply
      .header('Content-Type', 'application/problem+json; charset=utf-8')
      .send(problem);
  }
}
