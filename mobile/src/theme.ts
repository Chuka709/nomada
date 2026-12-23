// Батлагдсан дизайн системийн өнгө (`web/src/styles/tokens.css`-тэй ижил).
import { useColorScheme } from 'react-native';

const light = {
  surface: '#ffffff',
  sunken: '#eceee9',
  border: '#dcdfd8',
  borderStrong: '#7d867f',
  ink: '#1a1f1c',
  muted: '#59615b',
  brand: '#0b6b61',
  brandFill: '#0b6b61',
  onBrand: '#ffffff',
  brandTint: '#e2f0ec',
  danger: '#b42318',
  dangerTint: '#fdeceb',
  warning: '#9a5300',
  warningTint: '#fef4e2',
  focus: '#1d4ed8',
};
export type Palette = typeof light;
const dark: Palette = {
  surface: '#171b19',
  sunken: '#232926',
  border: '#2b322e',
  borderStrong: '#6a756f',
  ink: '#e8ebe7',
  muted: '#a3aba5',
  brand: '#3fb7a6',
  brandFill: '#1d7a6d',
  onBrand: '#ffffff',
  brandTint: '#123029',
  danger: '#f97066',
  dangerTint: '#3a1714',
  warning: '#fdb022',
  warningTint: '#36280b',
  focus: '#8ab4ff',
};

export const usePalette = (): Palette => (useColorScheme() === 'dark' ? dark : light);
export const FONT = 'IBM Plex Sans';
