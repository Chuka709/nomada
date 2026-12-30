import { HttpException, HttpStatus, ServiceUnavailableException, UnprocessableEntityException } from '@nestjs/common';
import { ClickHouseLimitError, type ClickHouseUnavailableError } from '../clickhouse/clickhouse-client';

const BUSY_RETRY_S = 5;
/** Квотын цонх хэзээ дуусахыг API мэдэхгүй: арван минут тутам дахин оролдоход хангалттай. */
const QUOTA_RETRY_S = 600;

/** Түүх уншихад гарсан алдаа → хэрэглэгчийн хариу: хязгаар 429/422, бусад нь 503. */
export function historyError(err: ClickHouseUnavailableError, log: { warn(message: string): void }): HttpException {
  log.warn(`ClickHouse: ${(err.cause as Error | undefined)?.message ?? err.message}`);
  if (!(err instanceof ClickHouseLimitError)) return new ServiceUnavailableException();
  switch (err.limit) {
    case 'quota':
      return new HttpException(
        {
          code: 'history_quota',
          message: 'Танай байгууллагын түүх унших хэмжээ түр дууслаа. Хэсэг хугацааны дараа дахин оролдоно уу',
          retry_after: QUOTA_RETRY_S,
        },
        HttpStatus.TOO_MANY_REQUESTS,
      );
    case 'busy':
      return new HttpException(
        {
          code: 'history_busy',
          message: 'Танай байгууллага олон түүх зэрэг уншиж байна. Хэдэн секундийн дараа дахин оролдоно уу',
          retry_after: BUSY_RETRY_S,
        },
        HttpStatus.TOO_MANY_REQUESTS,
      );
    case 'size':
      return new UnprocessableEntityException({ code: 'history_too_large', message: 'Энэ хугацаанд хэт олон цэг байна. Хугацааг богиносгоно уу' });
  }
}
