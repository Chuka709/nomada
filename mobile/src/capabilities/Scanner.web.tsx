// Камераар код унших. Хөтчийн `BarcodeDetector` шаардлагатай гурван хэлбэрийг дэмжвэл түүнийг, үгүй бол (iPhone) `zxing-wasm`-ийг
// энэ дэлгэц нээгдэхэд л татна. Зураг утаснаас гарахгүй.
import { useEffect, useRef, useState } from 'react';
import type { ScannerProps } from './scan';
import { t as tr } from '@/i18n/t';

type Read = (video: HTMLVideoElement) => Promise<string[]>;
interface Detector {
  detect(source: HTMLVideoElement): Promise<{ rawValue: string }[]>;
}
interface DetectorClass {
  new (o: { formats: string[] }): Detector;
  getSupportedFormats(): Promise<string[]>;
}
const FORMATS = ['code_128', 'qr_code', 'data_matrix'];
/** Багцын хувилбартай нэр: `scripts/export-web.mjs` хуулна. */
const WASM = `/m/assets/${process.env['EXPO_PUBLIC_ZXING_WASM'] ?? 'zxing_reader.wasm'}`;
const EVERY_MS = 120;
const MAX_SIDE = 1280;

async function reader(): Promise<Read> {
  const Native = (globalThis as { BarcodeDetector?: DetectorClass }).BarcodeDetector;
  if (Native) {
    const has = await Native.getSupportedFormats().catch((): string[] => []);
    if (FORMATS.every((f) => has.includes(f))) {
      const d = new Native({ formats: FORMATS });
      return async (video) => (await d.detect(video)).map((c) => c.rawValue);
    }
  }
  const { prepareZXingModule, readBarcodes } = await import('zxing-wasm/reader');
  await prepareZXingModule({ overrides: { locateFile: () => WASM }, fireImmediately: true });
  const canvas = document.createElement('canvas');
  const g = canvas.getContext('2d', { willReadFrequently: true });
  if (!g) throw new Error('canvas');
  return async (video) => {
    const k = Math.min(1, MAX_SIDE / Math.max(video.videoWidth, video.videoHeight));
    canvas.width = Math.round(video.videoWidth * k);
    canvas.height = Math.round(video.videoHeight * k);
    g.drawImage(video, 0, 0, canvas.width, canvas.height);
    const found = await readBarcodes(g.getImageData(0, 0, canvas.width, canvas.height), {
      formats: ['Code128', 'QRCode', 'DataMatrix'],
      tryHarder: true,
      maxNumberOfSymbols: 8,
    });
    return found.filter((c) => c.isValid).map((c) => c.text);
  };
}

export function Scanner({ onRead, onFail }: ScannerProps) {
  const video = useRef<HTMLVideoElement>(null);
  const track = useRef<MediaStreamTrack | null>(null);
  const [torch, setTorch] = useState<boolean | null>(null);
  const handlers = useRef({ onRead, onFail });
  useEffect(() => {
    handlers.current = { onRead, onFail };
  }, [onRead, onFail]);

  useEffect(() => {
    const el = video.current;
    if (!el) return;
    let live = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let stream: MediaStream | null = null;
    const stop = () => {
      live = false;
      clearTimeout(timer);
      for (const t of stream?.getTracks() ?? []) t.stop();
      track.current = null;
    };
    const run = async () => {
      // http, хуучин хөтөч: `mediaDevices` байхгүй.
      if (!('mediaDevices' in navigator)) throw new Error('mediaDevices');
      stream = await navigator.mediaDevices.getUserMedia({
        audio: false,
        video: { facingMode: 'environment', width: { ideal: 1920 }, height: { ideal: 1080 } },
      });
      if (!live) {
        stop();
        return;
      }
      el.srcObject = stream;
      const [t] = stream.getVideoTracks();
      track.current = t ?? null;
      if (t && 'getCapabilities' in t && 'torch' in t.getCapabilities()) setTorch(false);
      const [read] = await Promise.all([reader(), el.play()]);
      const next = async (): Promise<void> => {
        if (!live) return;
        const codes = el.videoWidth > 0 ? await read(el) : [];
        // `live` нь дээрх хүлээлтийн зуур өөрчлөгдөж болно.
        if (!(live as boolean)) return;
        if (codes.some((c) => handlers.current.onRead(c))) {
          stop();
          return;
        }
        timer = setTimeout(() => void next().catch(fail), EVERY_MS);
      };
      await next();
    };
    const fail = (err: unknown) => {
      if (!live) return;
      stop();
      handlers.current.onFail(err instanceof DOMException && err.name === 'NotAllowedError' ? 'denied' : 'failed');
    };
    run().catch(fail);
    return stop;
  }, []);

  return (
    <div
      style={{ position: 'relative', borderRadius: 12, overflow: 'hidden', background: '#000', aspectRatio: '4 / 3' }}
    >
      <video
        ref={video}
        muted
        playsInline
        aria-label={tr('Камерын дүрс')}
        style={{ width: '100%', height: '100%', objectFit: 'cover', display: 'block' }}
      />
      {/* Чиглүүлэх хүрээ: бүх талбайг уншдаг, зөвхөн онилоход. */}
      <div
        style={{
          position: 'absolute',
          inset: '28% 10%',
          border: '2px solid rgba(255,255,255,.9)',
          borderRadius: 10,
          boxShadow: '0 0 0 999px rgba(0,0,0,.35)',
          pointerEvents: 'none',
        }}
      />
      {torch === null ? null : (
        <button
          type="button"
          aria-pressed={torch}
          onClick={() => {
            const on = !torch;
            track.current
              ?.applyConstraints({ advanced: [{ torch: on } as MediaTrackConstraintSet] })
              .then(() => {
                setTorch(on);
              })
              .catch(() => {
                setTorch(null);
              });
          }}
          style={{
            position: 'absolute',
            right: 12,
            bottom: 12,
            minHeight: 48,
            padding: '0 16px',
            border: 0,
            borderRadius: 24,
            background: torch ? '#fff' : 'rgba(0,0,0,.6)',
            color: torch ? '#1a1f1c' : '#fff',
            font: '600 15px "IBM Plex Sans", sans-serif',
          }}
        >
          {torch ? tr('Гэрэл унтраах') : tr('Гэрэл асаах')}
        </button>
      )}
    </div>
  );
}
