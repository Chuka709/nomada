// Дүрмийн ачааллын түвшин, текст.
import type { RuleLoad } from './rules-api';

export const loadLevel = ({ cost, limit }: RuleLoad): 'ok' | 'near' | 'over' =>
  cost >= limit ? 'over' : cost >= limit * 0.8 ? 'near' : 'ok';
export const costText = (n: number): string => n.toLocaleString('en-US').replaceAll(',', ' ');
export const loadText = ({ cost, limit }: RuleLoad): string => `${costText(cost)} / ${costText(limit)}`;
