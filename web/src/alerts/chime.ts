// Анхааруулгын дуу: файл татахгүй, хөтөч дээр нийлэгжүүлнэ. Хөтөч хүн хуудсанд нэг удаа дарах хүртэл дууг хориглодог.
let ctx: AudioContext | null = null;
let playing = 0;
const RESUME_MS = 500;

type Kind = 'soft' | 'urgent';
/** [давтамж Гц, эхлэх сек]: энгийнд хоёр намуухан, ноцтойд гурван хос өндөр дохио. */
const NOTES: Record<Kind, readonly (readonly [number, number])[]> = {
  soft: [
    [660, 0],
    [880, 0.16],
  ],
  urgent: [
    [880, 0],
    [1175, 0.13],
    [880, 0.42],
    [1175, 0.55],
    [880, 0.84],
    [1175, 0.97],
  ],
};
const NOTE_S = 0.22;
const GAIN: Record<Kind, number> = { soft: 0.18, urgent: 0.3 };

async function running(): Promise<AudioContext | null> {
  try {
    ctx ??= new AudioContext();
    // Хориотой үед resume() хэзээ ч дуусахгүй.
    await Promise.race([ctx.resume(), new Promise((r) => setTimeout(r, RESUME_MS))]);
    return ctx.state === 'running' ? ctx : null;
  } catch {
    return null;
  }
}
const rest = (): void => {
  // Дуугүй үед дууны төхөөрөмжийг эзлэхгүй.
  if (playing === 0) void ctx?.suspend().catch(() => undefined);
};

/** Хүний даралтын дотор дуудна: Safari зөвхөн ингэж нээдэг. */
export const unlockSound = (): Promise<void> => running().then(rest);
/** Энэ таб одоо дуу гаргаж чадах эсэх. */
export const canSound = async (): Promise<boolean> => (await running()) !== null;

/** Дуугарсан бол true; хөтөч хориглосон бол false. */
export async function chime(kind: Kind): Promise<boolean> {
  const c = await running();
  if (!c) return false;
  const t0 = c.currentTime + 0.02;
  for (const [freq, at] of NOTES[kind]) {
    const osc = c.createOscillator();
    const gain = c.createGain();
    osc.type = 'triangle';
    osc.frequency.value = freq;
    gain.gain.setValueAtTime(0.0001, t0 + at);
    gain.gain.exponentialRampToValueAtTime(GAIN[kind], t0 + at + 0.015);
    gain.gain.exponentialRampToValueAtTime(0.0001, t0 + at + NOTE_S);
    osc.connect(gain).connect(c.destination);
    playing += 1;
    osc.onended = () => {
      playing -= 1;
      rest();
    };
    osc.start(t0 + at);
    osc.stop(t0 + at + NOTE_S);
  }
  return true;
}
