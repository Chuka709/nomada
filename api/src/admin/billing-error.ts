import { BadRequestException, ConflictException, ForbiddenException, NotFoundException } from '@nestjs/common';

/** 22023, 55000-ийн текст нь бидний RAISE: ажилтанд шууд ойлгомжтой. */
export function dbError(err: unknown): unknown {
  const e = err as { code?: unknown; message?: unknown };
  const text = typeof e.message === 'string' ? e.message.replace(/^\w+: /, '') : '';
  switch (e.code) {
    case '42501':
      return new ForbiddenException();
    case 'P0002':
      return new NotFoundException(text);
    case '22023':
      return new BadRequestException(text);
    case '23514':
      return new BadRequestException('утга хязгаараас гадуур');
    case '55000':
      return new ConflictException(text);
    default:
      return err;
  }
}
