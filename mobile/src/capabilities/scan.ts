/** Камераар баркод, QR, DataMatrix унших талбар. Код бүрийг `onRead`-д өгнө: `true` буцаавал зогсоно. */
export interface ScannerProps {
  onRead: (text: string) => boolean;
  /** `denied` — камер зөвшөөрөөгүй, `failed` — камер эсвэл уншигч ажиллахгүй. */
  onFail: (reason: 'denied' | 'failed') => void;
}
