import { ROUTE_STATUS, type Route } from './routes-api';

/** Захиалгын төлвийн тэмдэгтэй ижил хэлбэр, өнгө. */
const AS_ORDER = { planned: 'assigned', in_progress: 'in_progress', done: 'delivered' } as const;
export const RouteStatus = ({ status }: { status: Route['status'] }) => (
  <span className="ord-status" data-status={AS_ORDER[status]}>
    {ROUTE_STATUS[status]}
  </span>
);
