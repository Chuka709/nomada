// Нэвтрэх оролдлогын үр дүнгийн текст. Админ вэб мөн ашиглана.
const FAILURE: Record<string, string> = {
  locked: 'Олон буруу оролдлогоос түр түгжигдсэн',
  disabled: 'Бүртгэл хаалттай',
};
/** `pin` — жолооч, суурилуулагч: нууц үгийн оронд PIN. */
export const loginResult = (failure: string | null, pin: boolean): string => {
  if (failure === null) return 'Нэвтэрсэн';
  if (failure === 'credentials') return pin ? 'PIN буруу' : 'Нууц үг эсвэл код буруу';
  return FAILURE[failure] ?? 'Нэвтэрч чадаагүй';
};
