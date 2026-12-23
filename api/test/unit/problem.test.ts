import {
  BadRequestException,
  ConflictException,
  HttpException,
  NotFoundException,
  ServiceUnavailableException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { describe, expect, it } from 'vitest';
import { toProblem } from '../../src/common/problem.filter';

const T = '00000000-0000-4000-8000-000000000001';

describe('toProblem (RFC 9457)', () => {
  it('энгийн 4xx: статусаас code, message → detail', () => {
    expect(toProblem(new NotFoundException('машин олдсонгүй'), T)).toEqual({
      type: 'about:blank',
      title: 'Not Found',
      status: 404,
      detail: 'машин олдсонгүй',
      code: 'not_found',
      trace_id: T,
    });
    // message-гүй бол detail-гүй (Nest-ийн анхдагч «Bad Request» давтахгүй).
    expect(toProblem(new BadRequestException(), T)).not.toHaveProperty('detail');
  });

  it('PostgreSQL-ийн 22021 (тэг байт) → 400', () => {
    const err = Object.assign(new Error('invalid byte sequence'), { code: '22021' });
    expect(toProblem(err, T)).toMatchObject({ status: 400, code: 'bad_request' });
  });

  it('body-ийн code-ийг хадгална; буруу хэлбэрийн code → статусаас', () => {
    const blocked = new HttpException({ code: 'tenant_soft_blocked', message: 'төлбөр хоцорсон' }, 402);
    expect(toProblem(blocked, T)).toMatchObject({ status: 402, code: 'tenant_soft_blocked', title: 'Payment Required' });
    expect(toProblem(new ConflictException({ code: 'Bad Code!' }), T).code).toBe('conflict');
  });

  it('errors массивыг field/code-тэй болгоно, нэмэлт талбар (line) үлдэнэ', () => {
    const p = toProblem(
      new UnprocessableEntityException({
        message: 'CSV буруу',
        errors: [
          { line: 3, field: 'replace', message: 'true/false' },
          { line: 1, field: null, message: 'мөр алга' },
        ],
      }),
      T,
    );
    expect(p.code).toBe('unprocessable_entity');
    expect(p.errors).toEqual([
      { line: 3, field: 'replace', code: 'invalid', message: 'true/false' },
      { line: 1, field: '', code: 'invalid', message: 'мөр алга' },
    ]);
  });

  it('5xx ба танихгүй алдаа дотоод текстийг задруулахгүй', () => {
    expect(toProblem(new ServiceUnavailableException('pg: connection refused 10.0.0.5'), T)).toEqual({
      type: 'about:blank',
      title: 'Service Unavailable',
      status: 503,
      code: 'service_unavailable',
      trace_id: T,
    });
    expect(toProblem(new Error('secret stack'), T)).toEqual({
      type: 'about:blank',
      title: 'Internal Server Error',
      status: 500,
      code: 'internal',
      trace_id: T,
    });
  });
});
