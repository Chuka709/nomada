// Дээд цэсний тэмдэг, цонх ба төвийн хуудас нэг таб дотор бие биенээ мэдээлнэ.
/** Шинэ анхааруулга ирсэн: төв жагсаалтаа шинэчилнэ. */
export const ARRIVED = 'nomada:alert-arrived';
/** Хэрэглэгч хүлээн авсан: `detail` — id-ууд; тэмдэг тоогоо шинэчилж, цонхыг нь хаана. */
export const HANDLED = 'nomada:alerts-handled';

export const announceArrived = (): void => {
  window.dispatchEvent(new Event(ARRIVED));
};
export const announceHandled = (ids: string[]): void => {
  window.dispatchEvent(new CustomEvent<string[]>(HANDLED, { detail: ids }));
};
