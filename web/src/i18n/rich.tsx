// Дундаа элементтэй өгүүлбэр: `rich(t('Дараа нь {0} ба PIN-ээрээ нэвтэрнэ.'), <b>{login}</b>)`. `t`-д утга өгөхгүй тул
// `{0}` хэвээр ирж, элементээр солигдоно: үгийн дараалал хэл бүрд өөр байж болно.
import { Fragment, type ReactNode } from 'react';

export const rich = (text: string, ...nodes: readonly ReactNode[]): ReactNode =>
  text
    .split(/(\{\d\})/)
    .map((part, i) => <Fragment key={i}>{/^\{\d\}$/.test(part) ? nodes[Number(part[1])] : part}</Fragment>);
