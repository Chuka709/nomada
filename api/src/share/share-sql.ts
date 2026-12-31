// Холбоос (`l`) үүсгэгчийнхээ эрхээр амьдарна (ADR-0054 §5): жагсаалтын «зогссон», зочны нээлт хоёр ижил нөхцөлтэй.

/** Үүсгэгч идэвхтэй, хуваалцах эрхтэй. */
const CREATOR = `EXISTS (SELECT 1 FROM users cu WHERE cu.tenant_id = l.tenant_id AND cu.id = l.created_by AND cu.status = 'active'
      AND (SELECT count(*) FROM role_permissions rp WHERE rp.tenant_id = cu.tenant_id AND rp.role_id = cu.role_id
             AND rp.permission IN ('positions.view', 'orders.manage')) = 2)`;
/** Машин нь үүсгэгчид харагдсаар байгаа. Захиалгынх нь маршруттайгаа өөрчлөгдөж болох тул тусад нь (`route_visible`). */
const CREATOR_UNIT = `(l.unit_id IS NULL OR l.unit_id IN (SELECT cv.unit_id FROM app.visible_unit_ids(l.created_by) cv))`;
export const WORKS = `(${CREATOR} AND ${CREATOR_UNIT})`;
