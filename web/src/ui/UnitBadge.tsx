// Машины тэмдэг (дизайн систем: UnitBadge, StatusGlyph).
// «Төрөл» харагдац: дугуйн өнгө = машины өнгө, icon = төрөл, булангийн тэмдэг = төлөв (хэлбэрээр — өнгөнд найдахгүй).
// «Төлөв» харагдац: зөвхөн StatusGlyph.
import type { CSSProperties } from 'react';
import { UnitIcon } from './UnitIcon';
import { UNIT_STATUS_LABEL, unitColor, type UnitStatus } from './unit-visuals';

type GlyphStyle = CSSProperties & { '--course'?: string };
type BadgeStyle = GlyphStyle & { '--unit-color': string; '--unit-ink': string };

export interface StatusGlyphProps {
  status: UnitStatus;
  /** Явж буй машины чиглэл, градус (0 = хойд). */
  course?: number;
}

/** Төлөвийн дүрс: явж буй — сум (чиглэлтэй), асаалттай — дугуй, зогссон — дөрвөлжин, GPS-гүй — хэрээс, холболтгүй — цагираг. */
export function StatusGlyph({ status, course = 0 }: StatusGlyphProps) {
  const style: GlyphStyle = { '--course': `${String(course)}deg` };
  return <span className="nm-glyph" data-status={status} style={style} aria-hidden="true" />;
}

export interface UnitBadgeProps {
  icon: string | null | undefined;
  color: string | null | undefined;
  /** Байхгүй бол төлөвийн тэмдэггүй (жишээ нь маягтын урьдчилсан харагдац). */
  status?: UnitStatus | undefined;
  course?: number;
  size?: 'sm' | 'lg' | 'xl';
  /** Дэлгэц уншигчид: тэмдэг ганцаараа утга илэрхийлэх үед (жагсаалтын мөрөнд нэр хажууд байвал хэрэггүй). */
  label?: string;
}

export function UnitBadge({ icon, color, status, course = 0, size, label }: UnitBadgeProps) {
  const c = unitColor(color);
  const style: BadgeStyle = { '--unit-color': c.hex, '--unit-ink': c.ink, '--course': `${String(course)}deg` };
  const a11y = label
    ? { role: 'img', 'aria-label': status ? `${label}, ${UNIT_STATUS_LABEL[status]}` : label }
    : { 'aria-hidden': true as const };
  return (
    <span
      className={size ? `nm-unitbadge nm-unitbadge--${size}` : 'nm-unitbadge'}
      data-color={c.key}
      data-status={status ?? 'none'}
      style={style}
      {...a11y}
    >
      <UnitIcon icon={icon} />
      {status ? (
        <span className="nm-unitbadge__st">
          <StatusGlyph status={status} course={course} />
        </span>
      ) : null}
    </span>
  );
}
