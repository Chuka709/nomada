// Дээд цэсний ганц холболт ↔ чатын хуудас.
/** Аль нэг яриа өөрчлөгдсөн байж болзошгүй: жагсаалтаа дахин уншина. */
export const CHANGED = 'nomada:chat-changed';
/** Энэ хуудас уншсан, бичсэн: цэсний тоог шинэчилнэ. */
export const TOUCHED = 'nomada:chat-touched';
export const announce = (name: typeof CHANGED | typeof TOUCHED): void => {
  window.dispatchEvent(new Event(name));
};
