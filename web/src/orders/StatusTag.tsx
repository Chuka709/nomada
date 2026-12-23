import { OPEN, type Order, STATUS_LABEL } from './orders-api';

/** Хугацаа нь өнгөрсөн, дуусаагүй захиалга. */
export const isLate = (o: Pick<Order, 'status' | 'dropoff'>, now: number): boolean =>
  OPEN.includes(o.status) && o.dropoff.to !== null && Date.parse(o.dropoff.to) < now;

export const StatusTag = ({ order }: { order: Pick<Order, 'status'> }) => (
  <span className="ord-status" data-status={order.status}>
    {STATUS_LABEL[order.status]}
  </span>
);
