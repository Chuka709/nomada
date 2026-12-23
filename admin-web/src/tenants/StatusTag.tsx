import { STATUS_LABEL } from './tenant-text';
import type { Status } from './tenants-api';

export function StatusTag({ status }: { status: Status }) {
  return <span className={`nm-tag ad-tag--${status}`}>{STATUS_LABEL[status]}</span>;
}
