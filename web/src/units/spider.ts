// Яг нэг цэг дээрх машинуудыг (гарааш, зогсоол) хамгийн их zoom-д ч задлах боломжгүй — бөмбөлөг дээр дарахад
// төвийг тойруулж дэлгэнэ. Цөөн бол тойрог, олон бол спираль (тэмдэг давхцахгүй). Зөвхөн дэлгэцийн пикселийн
// офсет тооцно; газрын зургийн координат руу дуудагч хөрвүүлнэ.

/** Тойрогт багтаах дээд тоо — түүнээс олон бол спираль. */
export const CIRCLE_MAX = 9;
/** Нэг удаа дэлгэх дээд тоо (getClusterLeaves-ийн limit). */
export const SPIDER_MAX = 50;
/** Тэмдэг хоорондын зай (px) — «Төрөл» харагдацын дугуй ≈ 26 px. */
const GAP = 32;

/** Төвөөс дэлгэцийн пикселийн офсет [dx, dy] (y доошоо). Эхнийх нь дээд талд, цагийн зүүний дагуу. */
export function spiderOffsets(n: number): [number, number][] {
  if (n <= 0) return [];
  if (n <= CIRCLE_MAX) {
    // Тойргийн урт ≈ n × GAP; хамгийн багадаа GAP радиус.
    const r = Math.max(GAP, (n * GAP) / (2 * Math.PI));
    return Array.from({ length: n }, (_, i) => {
      const a = -Math.PI / 2 + (i / n) * Math.PI * 2;
      return [r * Math.cos(a), r * Math.sin(a)];
    });
  }
  // Архимедийн спираль: дараалсан тэмдэг хоорондын нумын урт ≈ GAP.
  const out: [number, number][] = [];
  let a = 0;
  let r = GAP;
  for (let i = 0; i < n; i += 1) {
    out.push([r * Math.cos(a - Math.PI / 2), r * Math.sin(a - Math.PI / 2)]);
    a += GAP / r;
    r = GAP + (GAP / (2 * Math.PI)) * a;
  }
  return out;
}
