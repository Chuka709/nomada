// Газрын зураг руу машинаар нь орох холбоос: машин дээр төвлөрч самбар нь нээгдэнэ; `track` бол өнөөдрийн зам шууд зурагдана.
export const mapLink = (unitId: string, view?: 'track'): string =>
  `/map?unit=${encodeURIComponent(unitId)}${view ? `&view=${view}` : ''}`;
