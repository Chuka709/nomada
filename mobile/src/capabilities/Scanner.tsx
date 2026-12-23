import type { ScannerProps } from './scan';

/** Store-ийн хувилбарт (M10) системийн уншигчаар хэрэгжинэ. */
export const Scanner: (props: ScannerProps) => never = () => {
  throw new Error('Store-ийн хувилбар хараахан бэлэн биш (ADR-0017)');
};
