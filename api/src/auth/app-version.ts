// Жолооч, суурилуулагчийн аппын хамгийн бага хувилбар (ADR-0037). Апп `x-app-version`-оо хүсэлт бүрд илгээнэ.
import { HttpException } from '@nestjs/common';

/**
 * Үүнээс хуучин апп ажиллахгүй, шинэчлэх дэлгэц гаргана. `mobile/src/version.ts`-ийн `APP_VERSION`-оос их байж болохгүй
 * (тест шалгана). Зөвхөн хуучин апп буруу ажиллах өөрчлөлтөд өсгөнө: жолооч сүлжээтэй үедээ заавал шинэчилнэ.
 */
export const MIN_APP_VERSION = 1;

/** Толгойгүй хүсэлт апп биш (вэб, API түлхүүр): шалгахгүй. */
export function requireAppVersion(header: string | string[] | undefined, min = MIN_APP_VERSION): void {
  if (typeof header !== 'string' || !/^\d{1,6}$/.test(header) || Number(header) >= min) return;
  throw new HttpException({ code: 'app_outdated', message: 'Аппаа шинэчилнэ үү' }, 426);
}
