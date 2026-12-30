// Нэвтрэх оролдлогын үр дүнгийн текст. Админ вэб мөн ашиглана.
import { t } from '@/i18n/t';
const FAILURE: Record<string, string> = {
  locked: t('Олон буруу оролдлогоос түр түгжигдсэн'),
  disabled: t('Бүртгэл хаалттай'),
};
/** `pin` — жолооч, суурилуулагч: нууц үгийн оронд PIN. */
export const loginResult = (failure: string | null, pin: boolean): string => {
  if (failure === null) return t('Нэвтэрсэн');
  if (failure === 'credentials') return pin ? t('PIN буруу') : t('Нууц үг эсвэл код буруу');
  return FAILURE[failure] ?? t('Нэвтэрч чадаагүй');
};
