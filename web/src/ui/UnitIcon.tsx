// Машины төрлийн icon (дизайн систем: UnitIcon). Өнгө нь `currentColor` — эцэг элементээс авна.
import { createElement } from 'react';
import { isUnitIconKey, UNIT_ICONS } from './unit-visuals';

export interface UnitIconProps {
  /** `UNIT_ICONS`-ийн түлхүүр. Танигдахгүй бол `pin`. */
  icon: string | null | undefined;
  size?: number;
}

export function UnitIcon({ icon, size = 16 }: UnitIconProps) {
  const def = UNIT_ICONS[icon && isUnitIconKey(icon) ? icon : 'pin'];
  return (
    <svg
      className="nm-ui"
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.75}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {def.nodes.map(([tag, attrs], i) => createElement(tag, { key: i, ...attrs }))}
    </svg>
  );
}
