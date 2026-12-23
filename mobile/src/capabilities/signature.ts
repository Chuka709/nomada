export interface SignatureProps {
  /** Зурсны дараа зургийг нь авах функц; арилгавал `null`. */
  onChange: (get: (() => Promise<Blob>) | null) => void;
}
