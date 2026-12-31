// M09 хүлээн авах шалгуур (BOLA, OWASP API1): харилцагчийн API-ийн endpoint бүрийг өөр tenant-ийн ID-аар дуудахад
// 404 (байгаа эсэхийг задруулахгүй) эсвэл хоосон үр дүн, хохирогчийн өгөгдөл өөрчлөгдөхгүй.
// Халдагч — бүх эрхтэй tenant эзэн (эрхийн 403-д бус, tenant тусгаарлалтад тулгуурлана).
// Шинэ endpoint нэмбэл ROUTES-д бүртгэнэ: доорх тест controller-уудыг уншиж бүртгэлгүй замыг илрүүлнэ.
import { randomUUID } from 'node:crypto';
import type { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { chatPhotoKey } from '../../src/chat/chat-data';
import { createPool } from '../../src/db/pool';
import { installationPhotoKey } from '../../src/install/photos';
import { loadReportsEnv } from '../../src/reports/reports-env';
import { fileKey, pageKey } from '../../src/reports/result';
import { buildSeed, type SeedDevice, type SeedUnit, type TenantSeed, type SeedUser } from '../../src/seed/data';
import { runSeed } from '../../src/seed/seed';
import { ObjectStorage } from '../../src/storage/object-storage';
import { startApp, type TestApp } from './helpers/app';
import { declaredRoutes } from './helpers/routes';

const seedOpts = { appRole: 'gps_app', statementTimeoutMs: 60_000, lockTimeoutMs: 10_000, idleInTxTimeoutMs: 60_000 };
const [victim, attacker] = buildSeed() as [TenantSeed, TenantSeed, ...TenantSeed[]];
const NIL = '00000000-0000-4000-8000-000000000000';
const window = (): string => {
  const to = new Date(Date.now() + 60_000).toISOString();
  const from = new Date(Date.now() - 3600_000).toISOString();
  return `from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`;
};

let owner: Pool;
let app: TestApp;
let storage: ObjectStorage;
/** Халдагчид 404 өгсөн GET-ийг хохирогч тэр даруй давтана: ID нь үнэхээр байгааг батална (санамсаргүй ID ч 404 өгдөг). */
const seenByVictim = new Set<string>();

const ownerOf = (t: TenantSeed) => {
  const u = t.users.find((x) => x.email.startsWith('owner@'));
  if (!u) throw new Error('owner');
  return u;
};
const firstUnitWithDevice = (t: TenantSeed): { unit: SeedUnit; device: SeedDevice } => {
  for (const unit of t.units) {
    const device = t.devices.find((d) => d.unitId === unit.id);
    if (unit.status === 'active' && device) return { unit, device };
  }
  throw new Error('seed-д төхөөрөмжтэй машин алга');
};

/**
 * Харилцагчийн API-ийн бүх зам (admin-аас бусад). `tenant`: замын ID-аар tenant-ийн объектод хандана → BOLA тест;
 * `scoped`: ID авдаггүй, үр дүн токены tenant-аар шүүгдэнэ (тусдаа тестүүдэд шалгагдсан).
 */
const ROUTES: Record<string, 'tenant' | 'scoped'> = {
  'GET /healthz': 'scoped',
  // Нэвтрэлтгүй, байгууллагын өгөгдөлгүй (ADR-0028).
  'GET /v1/service-status': 'scoped',
  'GET /v1/me': 'scoped',
  'PUT /v1/me/preferences': 'tenant',
  // Бусдын session: me-sessions.int.test.ts (Keycloak-ийн орлуулагчтай).
  'GET /v1/me/mfa': 'tenant',
  'GET /v1/me/sessions': 'tenant',
  'PUT /v1/me/sessions/current': 'tenant',
  'PUT /v1/me/sessions/mail': 'tenant',
  'DELETE /v1/me/sessions': 'tenant',
  'DELETE /v1/me/sessions/:session_id': 'tenant',
  'POST /v1/realtime/token': 'scoped',
  // Бүх байгууллагад адил зарлал; уншсан тэмдэглэгээ: announcements.int.test.ts.
  'GET /v1/announcements': 'tenant',
  'GET /v1/announcements/active': 'tenant',
  'POST /v1/announcements/read': 'tenant',
  // Өөр байгууллагын өгөгдөл тоологдохгүй: onboarding.int.test.ts.
  'GET /v1/onboarding': 'tenant',
  // Бусдын хүсэлт: support-tickets.int.test.ts.
  'GET /v1/support/tickets': 'tenant',
  'POST /v1/support/tickets': 'tenant',
  'GET /v1/support/unread': 'tenant',
  'GET /v1/support/tickets/:ticket_id': 'tenant',
  'POST /v1/support/tickets/:ticket_id/messages': 'tenant',
  'POST /v1/support/tickets/:ticket_id/read': 'tenant',
  'POST /v1/support/tickets/:ticket_id/close': 'tenant',
  // Бусдын багц, холбоос: data-exports.int.test.ts.
  'GET /v1/data-exports': 'tenant',
  'POST /v1/data-exports': 'tenant',
  'GET /v1/data-exports/:export_id/file': 'tenant',
  // Холбоосын байгууллагаас өөрт нээгдэхгүй: support-view.int.test.ts.
  'POST /v1/support-view/open': 'tenant',
  'POST /v1/support-view/end': 'tenant',
  'POST /v1/data-export-links/check': 'tenant',
  'POST /v1/data-export-links/file': 'tenant',
  'GET /v1/share-links': 'tenant',
  'POST /v1/share-links': 'tenant',
  'DELETE /v1/share-links/:link_id': 'tenant',
  'POST /v1/shared-location': 'tenant',
  'GET /v1/device-models': 'scoped',
  'GET /v1/device-models/:model_id': 'scoped',
  'GET /v1/device-models/:model_id/setup': 'scoped',
  'GET /v1/states': 'tenant',
  'GET /v1/units/:unit_id/state': 'tenant',
  'GET /v1/groups': 'tenant',
  'GET /v1/groups/:group_id': 'tenant',
  'GET /v1/groups/:group_id/units': 'tenant',
  'POST /v1/groups': 'tenant',
  'PATCH /v1/groups/:group_id': 'tenant',
  'DELETE /v1/groups/:group_id': 'tenant',
  'POST /v1/groups/:group_id/units': 'tenant',
  'DELETE /v1/groups/:group_id/units/:unit_id': 'tenant',
  'GET /v1/states/at': 'tenant',
  'POST /v1/presence': 'tenant',
  'GET /v1/states/inactive': 'tenant',
  'POST /v1/devices/import': 'tenant',
  'GET /v1/units/:unit_id/devices': 'tenant',
  'POST /v1/units/:unit_id/devices': 'tenant',
  'PATCH /v1/units/:unit_id/devices/:device_id': 'tenant',
  'DELETE /v1/units/:unit_id/devices/:device_id': 'tenant',
  'GET /v1/units/:unit_id/sensors': 'tenant',
  'POST /v1/units/:unit_id/sensors': 'tenant',
  'PATCH /v1/units/:unit_id/sensors/:sensor_id': 'tenant',
  'DELETE /v1/units/:unit_id/sensors/:sensor_id': 'tenant',
  'GET /v1/units/:unit_id/sensors/suggestions': 'tenant',
  'POST /v1/units/:unit_id/sensors/preview': 'tenant',
  'GET /v1/units/:unit_id/sensors/:sensor_id/series': 'tenant',
  'GET /v1/units/:unit_id/commands': 'tenant',
  'POST /v1/units/:unit_id/commands': 'tenant',
  'DELETE /v1/units/:unit_id/commands/:command_id': 'tenant',
  'GET /v1/units/:unit_id/raw-packets': 'tenant',
  'GET /v1/units/:unit_id/connections': 'tenant',
  'GET /v1/units/:unit_id/track': 'tenant',
  'GET /v1/units/:unit_id/track/matched': 'tenant',
  'GET /v1/units/:unit_id/trips': 'tenant',
  'GET /v1/trips': 'tenant',
  'GET /v1/network/coverage': 'tenant',
  // Өөр байгууллагын машин хариунд орохгүй: network-gaps.int.test.ts.
  'GET /v1/network/gaps': 'tenant',
  'GET /v1/units/:unit_id/messages': 'tenant',
  'GET /v1/units/:unit_id/messages/params': 'tenant',
  'GET /v1/units/:unit_id/messages/series': 'tenant',
  'POST /v1/units/:unit_id/messages/exports': 'tenant',
  'GET /v1/units': 'tenant',
  'POST /v1/units': 'tenant',
  'POST /v1/units/batch': 'tenant',
  'GET /v1/units/tags': 'tenant',
  'POST /v1/units/tags': 'tenant',
  'GET /v1/units/:unit_id': 'tenant',
  'PATCH /v1/units/:unit_id': 'tenant',
  'DELETE /v1/units/:unit_id': 'tenant',
  'POST /v1/units/:unit_id/archive': 'tenant',
  'POST /v1/units/:unit_id/restore': 'tenant',
  'POST /v1/units/:unit_id/copy-settings': 'tenant',
  'GET /v1/unit-templates': 'tenant',
  'POST /v1/unit-templates': 'tenant',
  'GET /v1/unit-templates/:template_id': 'tenant',
  'PATCH /v1/unit-templates/:template_id': 'tenant',
  'DELETE /v1/unit-templates/:template_id': 'tenant',
  'POST /v1/unit-templates/:template_id/apply': 'tenant',
  'GET /v1/archived-units': 'tenant',
  'GET /v1/maintenance': 'tenant',
  'GET /v1/maintenance/summary': 'tenant',
  'POST /v1/maintenance': 'tenant',
  'PATCH /v1/maintenance/:plan_id': 'tenant',
  'DELETE /v1/maintenance/:plan_id': 'tenant',
  'POST /v1/maintenance/:plan_id/done': 'tenant',
  'GET /v1/maintenance-records': 'tenant',
  'DELETE /v1/maintenance-records/:record_id': 'tenant',
  'GET /v1/unit-documents': 'tenant',
  'GET /v1/unit-documents/summary': 'tenant',
  'POST /v1/units/:unit_id/documents': 'tenant',
  'GET /v1/units/:unit_id/photos': 'tenant',
  'POST /v1/units/:unit_id/photos': 'tenant',
  'GET /v1/units/:unit_id/photos/:photo_id': 'tenant',
  'DELETE /v1/units/:unit_id/photos/:photo_id': 'tenant',
  'PATCH /v1/unit-documents/:document_id': 'tenant',
  'DELETE /v1/unit-documents/:document_id': 'tenant',
  'POST /v1/unit-documents/:document_id/files': 'tenant',
  'GET /v1/unit-documents/:document_id/files/:file_id': 'tenant',
  'DELETE /v1/unit-documents/:document_id/files/:file_id': 'tenant',
  'POST /v1/addresses': 'tenant',
  'GET /v1/geofences': 'tenant',
  'GET /v1/geofences/:geofence_id': 'tenant',
  'POST /v1/geofences': 'tenant',
  'PATCH /v1/geofences/:geofence_id': 'tenant',
  'DELETE /v1/geofences/:geofence_id': 'tenant',
  'GET /v1/orders': 'tenant',
  'GET /v1/orders/summary': 'tenant',
  'GET /v1/orders/:order_id': 'tenant',
  'POST /v1/orders': 'tenant',
  'POST /v1/orders/batch': 'tenant',
  'PATCH /v1/orders/:order_id': 'tenant',
  'POST /v1/orders/:order_id/status': 'tenant',
  'POST /v1/orders/:order_id/files': 'tenant',
  'GET /v1/orders/:order_id/files/:file_id': 'tenant',
  'POST /v1/orders/:order_id/proofs': 'tenant',
  'GET /v1/routes': 'tenant',
  'GET /v1/routes/:route_id': 'tenant',
  'POST /v1/routes': 'tenant',
  'POST /v1/routes/preview': 'tenant',
  'PUT /v1/routes/:route_id': 'tenant',
  'DELETE /v1/routes/:route_id': 'tenant',
  'POST /v1/routes/:route_id/start': 'tenant',
  'POST /v1/routes/:route_id/plan': 'tenant',
  'PUT /v1/routes/:route_id/stops/:stop_id/visit': 'tenant',
  'GET /v1/places': 'tenant',
  'GET /v1/places/:place_id': 'tenant',
  'POST /v1/places': 'tenant',
  'POST /v1/places/batch': 'tenant',
  'POST /v1/geofences/batch': 'tenant',
  'GET /v1/me/notifications': 'tenant',
  'PUT /v1/me/notifications': 'tenant',
  'POST /v1/me/notifications/telegram-link': 'tenant',
  'DELETE /v1/me/notifications/telegram-link': 'tenant',
  'POST /v1/me/notifications/push-devices': 'tenant',
  'DELETE /v1/me/notifications/push-devices/:device_id': 'tenant',
  'POST /v1/me/notifications/test': 'tenant',
  'POST /v1/reports/runs': 'tenant',
  'GET /v1/reports/runs': 'tenant',
  'GET /v1/reports/runs/:run_id': 'tenant',
  'POST /v1/reports/runs/:run_id/cancel': 'tenant',
  'GET /v1/reports/runs/:run_id/tables/:table': 'tenant',
  'GET /v1/reports/runs/:run_id/file': 'tenant',
  'GET /v1/reports/runs/:run_id/map': 'tenant',
  'GET /v1/reports/recipients': 'tenant',
  'GET /v1/reports/schedules': 'tenant',
  'POST /v1/reports/schedules': 'tenant',
  'PUT /v1/reports/schedules/:schedule_id': 'tenant',
  'DELETE /v1/reports/schedules/:schedule_id': 'tenant',
  'DELETE /v1/reports/schedules/:schedule_id/recipients/me': 'tenant',
  'GET /v1/reports/templates': 'tenant',
  'POST /v1/reports/templates': 'tenant',
  'PUT /v1/reports/templates/:template_id': 'tenant',
  'DELETE /v1/reports/templates/:template_id': 'tenant',
  // Байгууллага нь зөвхөн токеноос: mfa-policy.int.test.ts.
  'GET /v1/mfa-policy': 'tenant',
  'PUT /v1/mfa-policy': 'tenant',
  'POST /v1/mfa-policy/apply': 'tenant',
  'GET /v1/users': 'tenant',
  'GET /v1/users/:user_id': 'tenant',
  'POST /v1/users': 'tenant',
  'PATCH /v1/users/:user_id': 'tenant',
  'DELETE /v1/users/:user_id': 'tenant',
  'POST /v1/users/:user_id/send-link': 'tenant',
  'POST /v1/users/:user_id/reset-mfa': 'tenant',
  'GET /v1/users/:user_id/sessions': 'tenant',
  'DELETE /v1/users/:user_id/sessions': 'tenant',
  'DELETE /v1/users/:user_id/sessions/:session_id': 'tenant',
  'GET /v1/audit-log': 'tenant',
  'GET /v1/login-events': 'tenant',
  // Өөр байгууллагын хүсэлт: modules.int.test.ts.
  'GET /v1/billing/modules': 'scoped',
  'POST /v1/billing/module-requests': 'scoped',
  'DELETE /v1/billing/module-requests/:request_id': 'tenant',
  // Өөр байгууллагын нэхэмжлэл: invoices.int.test.ts.
  'GET /v1/billing/invoices': 'scoped',
  'GET /v1/billing/invoices/:invoice_id': 'tenant',
  'GET /v1/billing/invoices/:invoice_id/file': 'tenant',
  'GET /v1/roles': 'tenant',
  'POST /v1/roles': 'tenant',
  'PATCH /v1/roles/:role_id': 'tenant',
  'DELETE /v1/roles/:role_id': 'tenant',
  'GET /v1/api-key-reads': 'tenant',
  'GET /v1/api-key-reads/:read_id/units': 'tenant',
  'GET /v1/api-keys': 'tenant',
  'POST /v1/api-keys': 'tenant',
  'GET /v1/api-keys/:key_id/usage': 'tenant',
  'PATCH /v1/api-keys/:key_id': 'tenant',
  'POST /v1/api-keys/:key_id/rotate': 'tenant',
  'DELETE /v1/api-keys/:key_id': 'tenant',
  'GET /v1/webhooks': 'tenant',
  'POST /v1/webhooks': 'tenant',
  'PATCH /v1/webhooks/:webhook_id': 'tenant',
  'DELETE /v1/webhooks/:webhook_id': 'tenant',
  'POST /v1/webhooks/:webhook_id/secret': 'tenant',
  'POST /v1/webhooks/:webhook_id/test': 'tenant',
  'GET /v1/webhooks/:webhook_id/deliveries': 'tenant',
  'POST /v1/webhooks/:webhook_id/deliveries/:delivery_id/retry': 'tenant',
  'GET /v1/alert-rules': 'tenant',
  'GET /v1/alert-rules/sensors': 'tenant',
  'POST /v1/alert-rules': 'tenant',
  'POST /v1/alert-rules/preview': 'tenant',
  'PATCH /v1/alert-rules/:rule_id': 'tenant',
  'DELETE /v1/alert-rules/:rule_id': 'tenant',
  'POST /v1/alert-rules/:rule_id/recompute': 'tenant',
  'GET /v1/alert-rules/:rule_id/recompute': 'tenant',
  'DELETE /v1/alert-rules/:rule_id/recompute': 'tenant',
  'GET /v1/alerts': 'tenant',
  'GET /v1/alerts/groups': 'tenant',
  'GET /v1/alerts/count': 'tenant',
  'POST /v1/alerts/acknowledge': 'tenant',
  'GET /v1/alerts/:alert_id': 'tenant',
  'POST /v1/alerts/:alert_id/comments': 'tenant',
  'PUT /v1/alerts/:alert_id/steps': 'tenant',
  'GET /v1/alerts/:alert_id/assignees': 'tenant',
  'PUT /v1/alerts/:alert_id/assignee': 'tenant',
  'GET /v1/geofence-groups': 'tenant',
  'POST /v1/geofence-groups': 'tenant',
  'PATCH /v1/geofence-groups/:group_id': 'tenant',
  'DELETE /v1/geofence-groups/:group_id': 'tenant',
  'PATCH /v1/places/:place_id': 'tenant',
  'DELETE /v1/places/:place_id': 'tenant',
  'GET /v1/places/:place_id/photos': 'tenant',
  'POST /v1/places/:place_id/photos': 'tenant',
  'GET /v1/places/:place_id/photos/:photo_id': 'tenant',
  'DELETE /v1/places/:place_id/photos/:photo_id': 'tenant',
  'GET /v1/place-fields': 'tenant',
  'POST /v1/place-fields': 'tenant',
  'PUT /v1/place-fields/order': 'tenant',
  'PATCH /v1/place-fields/:key': 'tenant',
  'DELETE /v1/place-fields/:key': 'tenant',
  'GET /v1/driver-fields': 'tenant',
  'POST /v1/driver-fields': 'tenant',
  'PUT /v1/driver-fields/order': 'tenant',
  'PATCH /v1/driver-fields/:key': 'tenant',
  'DELETE /v1/driver-fields/:key': 'tenant',
  'GET /v1/drivers': 'tenant',
  'POST /v1/drivers': 'tenant',
  'GET /v1/drivers/:driver_id': 'tenant',
  'PATCH /v1/drivers/:driver_id': 'tenant',
  'DELETE /v1/drivers/:driver_id': 'tenant',
  'GET /v1/drivers/:driver_id/photo': 'tenant',
  'PUT /v1/drivers/:driver_id/photo': 'tenant',
  'DELETE /v1/drivers/:driver_id/photo': 'tenant',
  'GET /v1/drivers/:driver_id/app-access': 'tenant',
  'POST /v1/drivers/:driver_id/app-access': 'tenant',
  'DELETE /v1/drivers/:driver_id/app-access': 'tenant',
  'POST /v1/drivers/:driver_id/app-access/logout': 'tenant',
  'POST /v1/drivers/:driver_id/app-access/unlock': 'tenant',
  'GET /v1/drivers/:driver_id/app-units': 'tenant',
  'PUT /v1/drivers/:driver_id/app-units': 'tenant',
  // Нэвтрэлтгүй: эрх нь 256 битийн холбоос (driver-app.int.test.ts).
  'POST /v1/driver-activation/check': 'scoped',
  'POST /v1/driver-activation': 'scoped',
  // Жолоочийн realm: зөвхөн token-ийн эзэн (driver-app.int.test.ts).
  'GET /v1/my/profile': 'scoped',
  'POST /v1/my/consent': 'scoped',
  // Зөвшөөрөөгүй, өөр байгууллагын машин: driver-unit.int.test.ts.
  'GET /v1/my/units': 'scoped',
  'POST /v1/my/unit': 'scoped',
  'POST /v1/my/unit/auto': 'scoped',
  'POST /v1/my/unit/leave': 'scoped',
  // Өөр жолооч, өөр байгууллагын захиалга, маршрут: driver-work.int.test.ts.
  'GET /v1/my/routes': 'scoped',
  'POST /v1/my/actions': 'scoped',
  'PUT /v1/my/orders/:order_id/files/:file_id': 'scoped',
  // Өөр жолоочийн яриа, зураг, захиалга: chat.int.test.ts.
  'GET /v1/my/messages': 'scoped',
  'POST /v1/my/messages': 'scoped',
  'POST /v1/my/messages/read': 'scoped',
  'PUT /v1/my/messages/:message_id': 'scoped',
  'GET /v1/my/messages/:message_id/photo': 'scoped',
  'GET /v1/my/messages/:message_id/file': 'scoped',
  'POST /v1/my/realtime/token': 'scoped',
  'GET /v1/my/push': 'scoped',
  'POST /v1/my/push/devices': 'scoped',
  'GET /v1/chats': 'tenant',
  'GET /v1/chats/unread': 'tenant',
  'GET /v1/chats/:driver_id/messages': 'tenant',
  'POST /v1/chats/:driver_id/messages': 'tenant',
  'PUT /v1/chats/:driver_id/messages/:message_id': 'tenant',
  'GET /v1/chats/:driver_id/messages/:message_id/photo': 'tenant',
  'GET /v1/chats/:driver_id/messages/:message_id/file': 'tenant',
  'POST /v1/chats/:driver_id/read': 'tenant',
  'GET /v1/driver-actions': 'tenant',
  'POST /v1/driver-actions/:action_id/resolve': 'tenant',
  // Өөр байгууллагын ажил, машин, холбоос: install.int.test.ts.
  'GET /v1/installation-jobs': 'tenant',
  'POST /v1/installation-jobs': 'tenant',
  'GET /v1/installation-jobs/:job_id': 'tenant',
  'PATCH /v1/installation-jobs/:job_id': 'tenant',
  'POST /v1/installation-jobs/:job_id/invite': 'tenant',
  'POST /v1/installation-jobs/:job_id/cancel': 'tenant',
  'GET /v1/installation-jobs/:job_id/result': 'tenant',
  'GET /v1/installation-jobs/:job_id/photos/:photo_id': 'tenant',
  'POST /v1/installer-activation/check': 'scoped',
  'POST /v1/installer-activation': 'scoped',
  'GET /v1/install/profile': 'scoped',
  'POST /v1/install/consent': 'scoped',
  'GET /v1/install/jobs': 'scoped',
  'POST /v1/install/jobs/accept': 'scoped',
  // Өөр суурилуулагч, өөр ажлын машин: install-work.int.test.ts.
  'GET /v1/install/models': 'scoped',
  'GET /v1/install/models/:model_id/setup': 'scoped',
  'POST /v1/install/jobs/:job_id/finish': 'scoped',
  'POST /v1/install/jobs/:job_id/units': 'scoped',
  'GET /v1/install/jobs/:job_id/units/:unit_id': 'scoped',
  'POST /v1/install/jobs/:job_id/units/:unit_id/device': 'scoped',
  'POST /v1/install/jobs/:job_id/units/:unit_id/device/remove': 'scoped',
  'POST /v1/install/jobs/:job_id/units/:unit_id/ignition': 'scoped',
  'POST /v1/install/jobs/:job_id/units/:unit_id/finish': 'scoped',
  'PUT /v1/install/jobs/:job_id/units/:unit_id/photos/:photo_id': 'scoped',
  'GET /v1/install/jobs/:job_id/units/:unit_id/photos/:photo_id': 'scoped',
  'POST /v1/install/jobs/:job_id/units/:unit_id/photos/:photo_id/remove': 'scoped',
  'GET /v1/driver-assignments': 'tenant',
  'POST /v1/driver-assignments': 'tenant',
  'POST /v1/driver-assignments/:assignment_id/end': 'tenant',
  'GET /v1/unit-fields': 'tenant',
  'POST /v1/unit-fields': 'tenant',
  'PUT /v1/unit-fields/order': 'tenant',
  'PATCH /v1/unit-fields/:key': 'tenant',
  'DELETE /v1/unit-fields/:key': 'tenant',
};

/** 404 өгдөггүй эсвэл энд дуудах боломжгүй зам, шалтгаантай. */
const ELSEWHERE: Record<string, string> = {
  'DELETE /v1/me/sessions/:session_id': 'Keycloak-ийн орлуулагч хэрэгтэй: me-sessions.int.test.ts',
  'DELETE /v1/me/notifications/push-devices/:device_id': 'идемпотент 204; хохирогчийн хөтөч хэвээр үлдсэнийг энд шалгасан',
};

const PREVIEW = { from: '2026-12-01T00:00:00Z', to: '2026-12-02T00:00:00Z', sources: [{ param: 'power' }] };

async function victimSnapshot(): Promise<unknown> {
  const { rows } = await owner.query(
    `SELECT (SELECT json_agg(d ORDER BY d.id) FROM devices d WHERE d.tenant_id = $1) AS devices,
            (SELECT count(*) FROM device_commands c WHERE c.tenant_id = $1) AS commands,
            (SELECT json_agg(s ORDER BY s.id) FROM unit_sensors s WHERE s.tenant_id = $1) AS sensors,
            (SELECT json_agg(u ORDER BY u.id) FROM units u WHERE u.tenant_id = $1) AS units`,
    [victim.tenant.id],
  );
  return rows[0];
}

beforeAll(async () => {
  owner = createPool({ connectionString: inject('ownerUrl'), max: 2, connectTimeoutMs: 10_000, applicationName: 't' });
  await runSeed(owner, seedOpts);
  storage = new ObjectStorage(loadReportsEnv({ REPORTS_DATABASE_URL: inject('reportsUrl'), S3_ENDPOINT: inject('s3Url'), S3_CREATE_BUCKET: 'true' }));
  const base = await startApp({ WEBHOOK_SECRET_KEY: Buffer.alloc(32, 5).toString('base64') });
  app = {
    ...base,
    async get(url, user, extra) {
      const res = await base.get(url, user, extra);
      if (user === ownerOf(attacker) && res.statusCode === 404) {
        const route = base.trace.at(-1)?.route ?? '';
        if ((await base.get(url, ownerOf(victim), extra)).statusCode !== 404) seenByVictim.add(route);
      }
      return res;
    },
  };
}, 300_000);

afterAll(async () => {
  await app.close();
  await owner.end();
});

describe('BOLA: өөр tenant-ийн ID', () => {
  it('controller-ийн зам бүр ROUTES-д бүртгэлтэй (шинэ endpoint BOLA тестгүй үлдэхгүй)', () => {
    // Дэд олонлог: ROUTES-д урьдчилан бүртгэсэн (өөр PR-д хэрэгжиж буй) зам байж болно — дуудахад 404.
    const declared = declaredRoutes().map((r) => `${r.method} ${r.path}`).sort();
    expect(declared.length).toBeGreaterThan(10);
    expect(declared.filter((r) => !(r in ROUTES))).toEqual([]);
  });

  it('машин/төхөөрөмж/командын зам → 404, хохирогчийн өгөгдөл өөрчлөгдөхгүй', async () => {
    const { unit: vu, device: vd } = firstUnitWithDevice(victim);
    const { unit: au } = firstUnitWithDevice(attacker);
    const a = ownerOf(attacker);
    const u = (unitId: string) => `/v1/units/${unitId}`;
    const sensor = { name: 'BOLA', kind: 'voltage', sources: [{ param: 'power' }] };
    const vs = (await app.post(`${u(vu.id)}/sensors`, ownerOf(victim), sensor)).json() as { id: string };
    const before = await victimSnapshot();

    const calls: [string, () => ReturnType<TestApp['get']>][] = [
      ['GET sensors', () => app.get(`${u(vu.id)}/sensors`, a)],
      ['POST sensor', () => app.post(`${u(vu.id)}/sensors`, a, { ...sensor, name: 'x' })],
      ['PATCH sensor', () => app.patch(`${u(vu.id)}/sensors/${vs.id}`, a, { name: 'hacked' })],
      ['PATCH sensor via own unit', () => app.patch(`${u(au.id)}/sensors/${vs.id}`, a, { name: 'hacked' })],
      ['DELETE sensor', () => app.delete(`${u(vu.id)}/sensors/${vs.id}`, a)],
      ['DELETE sensor via own unit', () => app.delete(`${u(au.id)}/sensors/${vs.id}`, a)],
      ['GET sensor suggestions', () => app.get(`${u(vu.id)}/sensors/suggestions`, a)],
      ['POST sensor preview', () => app.post(`${u(vu.id)}/sensors/preview`, a, { ...PREVIEW, calibrations: [{}] })],
      ['GET sensor series', () => app.get(`${u(vu.id)}/sensors/${vs.id}/series?${window()}`, a)],
      ['GET sensor series via own unit', () => app.get(`${u(au.id)}/sensors/${vs.id}/series?${window()}`, a)],
      ['GET unit', () => app.get(u(vu.id), a)],
      ['PATCH unit', () => app.patch(u(vu.id), a, { name: 'hacked', ignition_sensor: 'none' })],
      ['DELETE unit', () => app.delete(u(vu.id), a)],
      ['POST archive', () => app.post(`${u(vu.id)}/archive`, a, {})],
      ['POST restore', () => app.post(`${u(vu.id)}/restore`, a, {})],
      ['POST copy-settings', () => app.post(`${u(vu.id)}/copy-settings`, a, { unit_ids: [au.id], fields: ['type'] })],
      ['GET state', () => app.get(`${u(vu.id)}/state`, a)],
      ['GET devices', () => app.get(`${u(vu.id)}/devices`, a)],
      ['POST devices', () => app.post(`${u(vu.id)}/devices`, a, { device_identifier: '869999000000777', protocol: 'gt06' })],
      ['PATCH device', () => app.patch(`${u(vu.id)}/devices/${vd.id}`, a, { sim_operator: 'x' })],
      // Өөрийн машины замаар хохирогчийн төхөөрөмжид хүрэх оролдлого.
      ['PATCH device via own unit', () => app.patch(`${u(au.id)}/devices/${vd.id}`, a, { sim_operator: 'x' })],
      ['DELETE device', () => app.delete(`${u(vu.id)}/devices/${vd.id}`, a)],
      ['DELETE device via own unit', () => app.delete(`${u(au.id)}/devices/${vd.id}`, a)],
      ['GET commands', () => app.get(`${u(vu.id)}/commands`, a)],
      ['POST command', () => app.post(`${u(vu.id)}/commands`, a, { command: 'location' })],
      ['DELETE command', () => app.delete(`${u(vu.id)}/commands/${NIL}`, a)],
      ['GET raw-packets', () => app.get(`${u(vu.id)}/raw-packets?${window()}`, a)],
      ['GET connections', () => app.get(`${u(vu.id)}/connections?${window()}`, a)],
      ['GET track', () => app.get(`${u(vu.id)}/track?${window()}`, a)],
      ['GET trips', () => app.get(`${u(vu.id)}/trips?${window()}`, a)],
      ['GET matched track', () => app.get(`${u(vu.id)}/track/matched?${window()}`, a)],
      ['GET network coverage', () => app.get(`/v1/network/coverage?${window()}&unit_id=${vu.id}`, a)],
      ['GET messages', () => app.get(`${u(vu.id)}/messages?${window()}`, a)],
      ['GET message params', () => app.get(`${u(vu.id)}/messages/params?${window()}`, a)],
      ['POST message export', () => app.post(`${u(vu.id)}/messages/exports`, a, { from: '2026-12-01T00:00:00Z', to: '2026-12-02T00:00:00Z' })],
      ['GET message series', () => app.get(`${u(vu.id)}/messages/series?${window()}&name=pwr_ext`, a)],
    ];
    const got: Record<string, number> = {};
    for (const [name, call] of calls) got[name] = (await call()).statusCode;
    expect(got).toEqual(Object.fromEntries(calls.map(([name]) => [name, 404])));

    expect(await victimSnapshot()).toEqual(before);
  });

  it('төлөвийн жагсаалт: өөр tenant-ийн group_id → хоосон', async () => {
    const a = ownerOf(attacker);
    const g = victim.groups[0];
    if (!g) throw new Error('seed-д бүлэг алга');
    for (const path of ['/v1/states', '/v1/states/inactive?inactive_days=1&', `/v1/trips?${window()}&`]) {
      const sep = path.includes('?') ? '' : '?';
      const res = await app.get(`${path}${sep}group_id=${g.id}`, a);
      expect(res.statusCode, path).toBe(200);
      expect((res.json() as { data: unknown[] }).data, path).toEqual([]);
    }
  });

  it('машины загвар: өөр tenant-ийнх → 404, жагсаалтад гарахгүй, хохирогчийн машинд хүрэхгүй', async () => {
    const [a, v] = [ownerOf(attacker), ownerOf(victim)];
    const { unit: vu } = firstUnitWithDevice(victim);
    const { unit: au } = firstUnitWithDevice(attacker);
    const make = async (u: typeof a, unit_id: string) => (await app.post('/v1/unit-templates', u, { name: 'BOLA', from: { unit_id, fields: ['type'] } }));
    const vt = (await make(v, vu.id)).json() as { id: string };
    const at = (await make(a, au.id)).json() as { id: string };
    try {
      const p = `/v1/unit-templates/${vt.id}`;
      expect((await app.get(p, a)).statusCode).toBe(404);
      expect((await app.patch(p, a, { version: 1, name: 'hacked' })).statusCode).toBe(404);
      expect((await app.post(`${p}/apply`, a, { version: 1, unit_ids: [au.id] })).statusCode).toBe(404);
      expect((await app.delete(p, a)).statusCode).toBe(404);
      expect((await make(a, vu.id)).statusCode).toBe(400);
      expect((await app.post(`/v1/unit-templates/${at.id}/apply`, a, { version: 1, unit_ids: [vu.id] })).statusCode).toBe(400);
      const list = (await app.get('/v1/unit-templates', a)).json() as { data: { id: string }[] };
      expect(list.data.map((t) => t.id)).not.toContain(vt.id);
      expect((await app.get(p, v)).json()).toMatchObject({ name: 'BOLA', version: 1, units_total: 1 });
    } finally {
      await owner.query('DELETE FROM unit_templates WHERE id = ANY($1)', [[vt.id, at.id]]);
    }
  });

  it('бүлэг: өөр tenant-ийн бүлэг → 404, жагсаалтад гарахгүй', async () => {
    const a = ownerOf(attacker);
    const g = victim.groups[0];
    if (!g) throw new Error('seed-д бүлэг алга');
    expect((await app.get(`/v1/groups/${g.id}`, a)).statusCode).toBe(404);
    expect((await app.get(`/v1/groups/${g.id}/units`, a)).statusCode).toBe(404);
    const list = (await app.get('/v1/groups?limit=1000', a)).json() as { data: { id: string }[] };
    const mine = new Set(attacker.groups.map((x) => x.id));
    expect(list.data.every((x) => mine.has(x.id))).toBe(true);

    // Бичих: хохирогчийн бүлэг, машин, дээд бүлэг — бүгд хүрэхгүй, юу ч өөрчлөгдөхгүй.
    const snap = async (): Promise<unknown> =>
      (
        await owner.query(
          `SELECT (SELECT json_agg(g ORDER BY g.id) FROM unit_groups g WHERE g.tenant_id = $1) AS groups,
                  (SELECT json_agg(m ORDER BY m.group_id, m.unit_id) FROM unit_group_members m WHERE m.tenant_id = $1) AS m`,
          [victim.tenant.id],
        )
      ).rows[0];
    const before = await snap();
    const { unit: vu } = firstUnitWithDevice(victim);
    const { unit: au } = firstUnitWithDevice(attacker);
    const ag = attacker.groups[0];
    if (!ag) throw new Error('seed-д бүлэг алга');
    const codes = {
      patch: (await app.patch(`/v1/groups/${g.id}`, a, { name: 'hacked' })).statusCode,
      del: (await app.delete(`/v1/groups/${g.id}`, a)).statusCode,
      add: (await app.post(`/v1/groups/${g.id}/units`, a, { unit_ids: [au.id] })).statusCode,
      rm: (await app.delete(`/v1/groups/${g.id}/units/${vu.id}`, a)).statusCode,
      // Өөрийн бүлгээр хохирогчийн машин/бүлэгт хүрэх оролдлого.
      addVictimUnit: (await app.post(`/v1/groups/${ag.id}/units`, a, { unit_ids: [vu.id] })).statusCode,
      rmVictimUnit: (await app.delete(`/v1/groups/${ag.id}/units/${vu.id}`, a)).statusCode,
      underVictim: (await app.post('/v1/groups', a, { name: 'x', parent_id: g.id })).statusCode,
      moveUnderVictim: (await app.patch(`/v1/groups/${ag.id}`, a, { parent_id: g.id })).statusCode,
    };
    expect(codes).toEqual({
      patch: 404,
      del: 404,
      add: 404,
      rm: 404,
      addVictimUnit: 400,
      rmVictimUnit: 404,
      underVictim: 400,
      moveUnderVictim: 400,
    });
    expect(await snap()).toEqual(before);
  });

  it('геозон: өөр tenant-ийнх → 404, жагсаалтад гарахгүй; ижил external_id-г өөрийн tenant-д үүсгэж болно', async () => {
    const a = ownerOf(attacker);
    const g = victim.geofences[0];
    if (!g) throw new Error('seed-д геозон алга');
    const snap = async (): Promise<unknown> =>
      (await owner.query('SELECT json_agg(g ORDER BY g.id) AS g FROM geofences g WHERE tenant_id = $1', [victim.tenant.id]))
        .rows[0];
    const before = await snap();
    const path = `/v1/geofences/${g.id}`;
    expect((await app.get(path, a)).statusCode).toBe(404);
    expect((await app.patch(path, a, { name: 'hacked' })).statusCode).toBe(404);
    expect((await app.delete(path, a)).statusCode).toBe(404);
    const list = (await app.get('/v1/geofences?limit=1000', a)).json() as { data: { id: string }[] };
    expect(list.data.length).toBeGreaterThan(0);
    const theirs = new Set(victim.geofences.map((x) => x.id));
    expect(list.data.filter((x) => theirs.has(x.id))).toEqual([]);

    await app.post('/v1/geofences', ownerOf(victim), {
      name: 'v',
      kind: 'circle',
      external_id: 'bola-geo',
      geometry: { type: 'Point', coordinates: [106.9, 47.9] },
      radius_m: 10,
    });
    const own = await app.post('/v1/geofences', a, {
      name: 'a',
      kind: 'circle',
      external_id: 'bola-geo',
      geometry: { type: 'Point', coordinates: [106.9, 47.9] },
      radius_m: 10,
    });
    expect(own.statusCode).toBe(201);
    const byCode = (await app.get('/v1/geofences?external_id=bola-geo', a)).json() as { data: { name: string }[] };
    expect(byCode.data.map((x) => x.name)).toEqual(['a']);
    await owner.query(`DELETE FROM geofences WHERE external_id = 'bola-geo'`);
    expect(await snap()).toEqual(before);
  });

  it('геозоны бүлэг: өөр tenant-ийн бүлэг, геозоныг харахгүй, холбохгүй, өөрчлөхгүй', async () => {
    const [v, a] = [ownerOf(victim), ownerOf(attacker)];
    const [vg, ag] = [victim.geofences[0], attacker.geofences[0]];
    if (!vg || !ag) throw new Error('seed-д геозон алга');
    const mk = async (who: typeof v, geofence: string): Promise<{ id: string }> => {
      const r = await app.post('/v1/geofence-groups', who, { name: 'bola-бүлэг', geofence_ids: [geofence] });
      expect(r.statusCode).toBe(201);
      return r.json() as { id: string };
    };
    const vGroup = await mk(v, vg.id);
    const aGroup = await mk(a, ag.id);
    const snap = async (): Promise<unknown> =>
      (
        await owner.query(
          `SELECT (SELECT json_agg(x ORDER BY x.id) FROM geofence_groups x WHERE tenant_id = $1) AS g,
                  (SELECT json_agg(m ORDER BY m.group_id, m.geofence_id) FROM geofence_group_members m WHERE tenant_id = $1) AS m`,
          [victim.tenant.id],
        )
      ).rows[0];
    const before = await snap();
    const path = `/v1/geofence-groups/${vGroup.id}`;
    const list = (await app.get('/v1/geofence-groups', a)).json() as { data: { id: string }[] };
    expect(list.data.map((g) => g.id)).toEqual([aGroup.id]);
    const got = {
      patch: (await app.patch(path, a, { name: 'hacked' })).statusCode,
      add: (await app.patch(path, a, { add: [ag.id] })).statusCode,
      del: (await app.delete(path, a)).statusCode,
      addTheirs: (await app.patch(`/v1/geofence-groups/${aGroup.id}`, a, { add: [vg.id] })).statusCode,
      createTheirs: (await app.post('/v1/geofence-groups', a, { name: 'x', geofence_ids: [vg.id] })).statusCode,
      joinTheirs: (await app.patch(`/v1/geofences/${ag.id}`, a, { groups: [vGroup.id] })).statusCode,
      filter: ((await app.get(`/v1/geofences?group_id=${vGroup.id}`, a)).json() as { data: unknown[] }).data.length,
    };
    expect(got).toEqual({ patch: 404, add: 404, del: 404, addTheirs: 422, createTheirs: 422, joinTheirs: 422, filter: 0 });
    expect(await snap()).toEqual(before);
    await owner.query(`DELETE FROM geofence_groups WHERE name = 'bola-бүлэг'`);
  });

  it('анхааруулгын дүрэм: өөр tenant-ийн дүрэм, машин, бүлэг, геозоныг харахгүй, холбохгүй, туршихгүй', async () => {
    const [v, a] = [ownerOf(victim), ownerOf(attacker)];
    const [vg, vu, vGroup] = [victim.geofences[0], victim.units[0], victim.groups[0]];
    if (!vg || !vu || !vGroup) throw new Error('seed дутуу');
    const logic = {
      match: 'all',
      conditions: [{ type: 'speed', over_kmh: 80 }],
      scope: { all: true },
      schedule: null,
      min_duration_s: 30,
      cooldown_s: 900,
    };
    const rule = { ...logic, name: 'bola-дүрэм', severity: 'warning' };
    await owner.query(
      `INSERT INTO unit_sensors (tenant_id, unit_id, name, kind, sources, calibrations)
       VALUES ($1, $2, 'bola-мэдрэгч', 'voltage', '[{"param":"power","factor":1}]', '[{}]')`,
      [victim.tenant.id, vu.id],
    );
    const names = async (who: typeof a) =>
      ((await app.get('/v1/alert-rules/sensors', who)).json() as { data: { name: string }[] }).data.map((s) => s.name);
    expect(await names(v)).toContain('bola-мэдрэгч');
    expect(await names(a)).not.toContain('bola-мэдрэгч');
    await owner.query(`DELETE FROM unit_sensors WHERE name = 'bola-мэдрэгч'`);
    const made = await app.post('/v1/alert-rules', v, rule);
    expect(made.statusCode).toBe(201);
    const path = `/v1/alert-rules/${(made.json() as { id: string }).id}`;
    const theirs = [
      { scope: { all: false, unit_ids: [vu.id] } },
      { scope: { all: false, group_ids: [vGroup.id] } },
      { conditions: [{ type: 'geofence', state: 'inside', geofence_ids: [vg.id] }] },
    ];
    const got = {
      list: ((await app.get('/v1/alert-rules', a)).json() as { data: unknown[] }).data,
      patch: (await app.patch(path, a, { version: 1, name: 'hacked' })).statusCode,
      del: (await app.delete(path, a)).statusCode,
      recompute: [
        (await app.post(`${path}/recompute`, a, { version: 1, days: 1 })).statusCode,
        (await app.get(`${path}/recompute`, a)).statusCode,
        (await app.delete(`${path}/recompute`, a)).statusCode,
      ],
      create: [] as number[],
      preview: [] as unknown[],
    };
    for (const x of theirs) got.create.push((await app.post('/v1/alert-rules', a, { ...rule, ...x })).statusCode);
    // Машин, бүлэг: хүрээ хоосон (0 машин); геозон: 422 — хэзээ ч хохирогчийн түүхийг уншихгүй.
    for (const x of theirs) {
      const r = await app.post('/v1/alert-rules/preview', a, { ...logic, ...x });
      got.preview.push(r.statusCode === 200 ? (r.json() as { units_total: number }).units_total : r.statusCode);
    }
    expect(got).toEqual({ list: [], patch: 404, del: 404, recompute: [404, 404, 404], create: [422, 422, 422], preview: [0, 0, 422] });
    const kept = await owner.query<{ name: string }>('SELECT name FROM alert_rules WHERE tenant_id = $1', [victim.tenant.id]);
    expect(kept.rows).toEqual([{ name: 'bola-дүрэм' }]);
    await owner.query('DELETE FROM alert_rule_versions');
    await owner.query('DELETE FROM alert_rules');
  });

  it('анхааруулга: өөр tenant-ийнхыг харахгүй, тоонд орохгүй, хүлээн авахгүй, өөрчлөхгүй', async () => {
    const [v, a] = [ownerOf(victim), ownerOf(attacker)];
    const vu = victim.units[0];
    if (!vu) throw new Error('seed дутуу');
    const made = await app.post('/v1/alert-rules', v, {
      name: 'bola',
      severity: 'warning',
      match: 'all',
      conditions: [{ type: 'speed', over_kmh: 80 }],
      scope: { all: true },
      schedule: null,
      min_duration_s: 0,
      cooldown_s: 0,
    });
    const id = '0a1e0000-0000-4000-8000-00000000b01a';
    await owner.query(
      `INSERT INTO alerts (tenant_id, id, rule_id, rule_version, rule_name, severity, unit_id, started_at, fired_at,
                           latitude, longitude, late)
       VALUES ($1, $2, $3, 1, 'bola', 'warning', $4, now(), now(), 47.9, 106.9, false)`,
      [victim.tenant.id, id, (made.json() as { id: string }).id, vu.id],
    );
    const got = {
      list: ((await app.get('/v1/alerts', a)).json() as { data: unknown[] }).data,
      byUnit: ((await app.get(`/v1/alerts?unit_id=${vu.id}`, a)).json() as { data: unknown[] }).data,
      groups: ((await app.get('/v1/alerts/groups', a)).json() as { data: unknown[] }).data,
      count: (await app.get('/v1/alerts/count', a)).json(),
      ack: (await app.post('/v1/alerts/acknowledge', a, { ids: [id] })).json(),
      get: (await app.get(`/v1/alerts/${id}`, a)).statusCode,
      comment: (await app.post(`/v1/alerts/${id}/comments`, a, { comment: 'x' })).statusCode,
      step: (await app.put(`/v1/alerts/${id}/steps`, a, { step: 'x', done: true })).statusCode,
      people: (await app.get(`/v1/alerts/${id}/assignees`, a)).statusCode,
      assign: (await app.put(`/v1/alerts/${id}/assignee`, a, { user_id: a.id })).statusCode,
      // Өөрийн анхааруулгыг өөр tenant-ийн хүнд хариуцуулахгүй.
      assignTheirs: (await app.put(`/v1/alerts/${id}/assignee`, v, { user_id: a.id })).statusCode,
    };
    expect(got).toEqual({
      list: [],
      byUnit: [],
      groups: [],
      count: { count: 0, assigned: 0 },
      ack: { acknowledged_ids: [] },
      get: 404,
      comment: 404,
      step: 404,
      people: 404,
      assign: 404,
      assignTheirs: 422,
    });
    const kept = await owner.query('SELECT 1 FROM alerts WHERE acknowledged_at IS NULL AND assignee_id IS NULL');
    expect(kept.rowCount).toBe(1);
    expect((await owner.query('SELECT 1 FROM alert_actions')).rowCount).toBe(0);
    await owner.query('DELETE FROM alerts');
    await owner.query('DELETE FROM alert_rule_versions');
    await owner.query('DELETE FROM alert_rules');
  });

  it('хэрэглэгч, үүрэг: өөр tenant-ийнхыг харахгүй, өөрчлөхгүй, үүрэг, бүлгийг нь олгохгүй', async () => {
    const a = ownerOf(attacker);
    const v0 = ownerOf(victim);
    const v = victim.users.find((u) => u.email.startsWith('viewer@')) ?? v0;
    const custom = (
      await owner.query<{ id: string }>(`INSERT INTO roles (tenant_id, name) VALUES ($1, 'bola') RETURNING id::text AS id`, [victim.tenant.id])
    ).rows[0]?.id;
    const before = await owner.query('SELECT * FROM users WHERE tenant_id = $1 ORDER BY id', [victim.tenant.id]);
    const [user, role] = [`/v1/users/${v.id}`, `/v1/roles/${custom ?? ''}`];
    try {
      expect(JSON.stringify((await app.get('/v1/users', a)).json())).not.toContain(v.id);
      expect(JSON.stringify((await app.get('/v1/roles', a)).json())).not.toContain(custom);
      const mine = attacker.roles.find((r) => r.builtin === 'viewer')?.id;
      const invite = { email: 'bola@x.test', display_name: 'x', role_id: mine, group_ids: null };
      const calls = [
        app.get(user, a),
        app.patch(user, a, { status: 'disabled' }),
        app.delete(user, a),
        app.post(`${user}/send-link`, a, {}),
        app.post(`${user}/reset-mfa`, a, {}),
        app.get(`${user}/sessions`, a),
        app.delete(`${user}/sessions`, a),
        app.delete(`${user}/sessions/any`, a),
        app.patch(role, a, { name: 'y' }),
        app.delete(role, a),
      ];
      expect((await Promise.all(calls)).map((r) => r.statusCode)).toEqual(calls.map(() => 404));
      expect((await app.post('/v1/users', a, { ...invite, role_id: custom })).statusCode).toBe(400);
      expect((await app.post('/v1/users', a, { ...invite, group_ids: [victim.groups[0]?.id] })).statusCode).toBe(400);
      expect((await owner.query('SELECT * FROM users WHERE tenant_id = $1 ORDER BY id', [victim.tenant.id])).rows).toEqual(before.rows);
      expect((await owner.query('SELECT name FROM roles WHERE id = $1', [custom])).rows).toEqual([{ name: 'bola' }]);
      // Дээрх INSERT хохирогчийн үйлдлийн бүртгэлд орсон.
      const log = (q: string, u: SeedUser) => app.get(`/v1/audit-log?object_id=${custom ?? ''}${q}`, u);
      expect((await log('', v0)).json()).toMatchObject({ data: [{ object: { name: 'bola' } }] });
      expect((await log('', a)).json()).toMatchObject({ data: [], next_cursor: null });
      await owner.query(`INSERT INTO login_events (tenant_id, id, user_id, at, session_id) VALUES ($1, gen_random_uuid(), $2, now(), 'bola-login')`, [victim.tenant.id, v0.id]);
      const logins = (u: SeedUser) => app.get(`/v1/login-events?user_id=${v0.id}`, u);
      expect((await logins(v0)).json()).toMatchObject({ data: [{ user: { id: v0.id } }] });
      expect((await logins(a)).json()).toEqual({ data: [], next_cursor: null });
    } finally {
      await owner.query('DELETE FROM roles WHERE id = $1', [custom]);
      await owner.query(`DELETE FROM login_events WHERE session_id = 'bola-login'`);
    }
  });

  it('API түлхүүр: өөр tenant-ийнхыг харахгүй, өөрчлөхгүй; түлхүүр өөрийн байгууллагаас гарахгүй', async () => {
    const [a, v] = [ownerOf(attacker), ownerOf(victim)];
    const make = async (u: SeedUser, body: object = {}) =>
      (await app.post('/v1/api-keys', u, { name: 'bola', scopes: ['orders:read', 'orders:write'], ...body })).json() as {
        api_key: { id: string };
        key: string;
      };
    const theirs = await make(v);
    const mine = await make(a);
    const order = (await app.post('/v1/orders', v, { external_id: 'bola-key', dropoff: { address: 'x' } })).json() as { id: string };
    const path = `/v1/api-keys/${theirs.api_key.id}`;
    try {
      expect(JSON.stringify((await app.get('/v1/api-keys', a)).json())).not.toContain(theirs.api_key.id);
      expect((await app.get(`${path}/usage`, a)).statusCode).toBe(404);
      expect((await app.patch(path, a, { name: 'x' })).statusCode).toBe(404);
      expect((await app.post(`${path}/rotate`, a, {})).statusCode).toBe(404);
      expect((await app.delete(path, a)).statusCode).toBe(404);
      const group = victim.groups[0]?.id;
      expect((await app.post('/v1/api-keys', a, { name: 'g', scopes: ['orders:read'], group_ids: [group] })).statusCode).toBe(400);
      const key = { 'x-api-key': mine.key };
      expect((await app.get(`/v1/orders/${order.id}`, undefined, key)).statusCode).toBe(404);
      expect((await app.get('/v1/orders?external_id=bola-key', undefined, key)).json()).toMatchObject({ data: [] });
      expect((await app.post(`/v1/orders/${order.id}/status`, undefined, { status: 'cancelled' }, key)).statusCode).toBe(404);
      expect((await app.get(`/v1/orders/${order.id}`, undefined, { 'x-api-key': theirs.key })).statusCode).toBe(200);
      const read = '0a5e0000-0000-4000-8000-00000000b01a';
      await owner.query(
        `INSERT INTO api_key_reads (id, tenant_id, api_key_id, day, kind, first_at, last_at, requests, records)
         VALUES ($1, $2, $3, current_date, 'states', now(), now(), 1, 1)`,
        [read, victim.tenant.id, theirs.api_key.id],
      );
      expect(JSON.stringify((await app.get('/v1/api-key-reads', v)).json())).toContain(read);
      expect(JSON.stringify((await app.get('/v1/api-key-reads', a)).json())).not.toContain(theirs.api_key.id);
      expect((await app.get(`/v1/api-key-reads?api_key_id=${theirs.api_key.id}`, a)).json()).toEqual({ data: [], next_cursor: null });
      expect((await app.get(`/v1/api-key-reads/${read}/units`, v)).statusCode).toBe(200);
      expect((await app.get(`/v1/api-key-reads/${read}/units`, a)).statusCode).toBe(404);
    } finally {
      await owner.query('DELETE FROM order_events');
      await owner.query('DELETE FROM orders');
      await owner.query('DELETE FROM api_keys');
    }
  });

  it('webhook, мэдэгдлийн тохиргоо: өөр tenant-ийнхыг харахгүй, өөрчлөхгүй, илгээхгүй', async () => {
    const [v, a] = [ownerOf(victim), ownerOf(attacker)];
    const [hook, delivery] = ['0a3e0000-0000-4000-8000-00000000b01a', '0a4e0000-0000-4000-8000-00000000b01a'];
    await owner.query(
      `INSERT INTO webhooks (tenant_id, id, name, url, secret_encrypted, created_by)
       VALUES ($1, $2, 'bola', 'https://erp.example/hook', decode(repeat('ab', 40), 'hex'), $3)`,
      [victim.tenant.id, hook, v.id],
    );
    await owner.query(
      `INSERT INTO alert_deliveries (tenant_id, id, alert_started_at, channel, event, webhook_id, expires_at, status, finished_at)
       VALUES ($1, $2, now(), 'webhook', 'test', $3, now(), 'failed', now())`,
      [victim.tenant.id, delivery, hook],
    );
    await app.put('/v1/me/notifications', a, { email_enabled: true, telegram_enabled: false, min_severity: 'info', quiet_hours: null });
    const { rows: [device] } = await owner.query<{ id: string }>(
      `INSERT INTO user_push_devices (tenant_id, user_id, endpoint, p256dh, auth)
       VALUES ($1, $2, 'https://fcm.googleapis.com/bola', decode(repeat('04', 65), 'hex'), decode(repeat('01', 16), 'hex')) RETURNING id::text AS id`,
      [victim.tenant.id, v.id],
    );
    expect((await app.delete(`/v1/me/notifications/push-devices/${device?.id ?? ''}`, a)).statusCode).toBe(204);
    expect((await owner.query('DELETE FROM user_push_devices')).rowCount, 'өөр tenant-ийн хөтөч хэвээр').toBe(1);
    const path = `/v1/webhooks/${hook}`;
    expect({
      list: (await app.get('/v1/webhooks', a)).json(),
      patch: (await app.patch(path, a, { url: 'https://evil.example/' })).statusCode,
      secret: (await app.post(`${path}/secret`, a)).statusCode,
      test: (await app.post(`${path}/test`, a)).statusCode,
      log: (await app.get(`${path}/deliveries`, a)).statusCode,
      retry: (await app.post(`${path}/deliveries/${delivery}/retry`, a)).statusCode,
      del: (await app.delete(path, a)).statusCode,
      zone: (await app.put('/v1/me/preferences', a, { timezone: 'Asia/Tokyo' })).statusCode,
      victimSettings: ((await app.get('/v1/me/notifications', v)).json() as { email: { enabled: boolean } }).email.enabled,
    }).toEqual({ list: { data: [] }, patch: 404, secret: 404, test: 404, log: 404, retry: 404, del: 404, zone: 200, victimSettings: false });
    const zones = await owner.query<{ tenant_id: string }>('SELECT tenant_id::text FROM users WHERE timezone IS NOT NULL');
    expect(zones.rows, 'зөвхөн өөрийнх нь мөр').toEqual([{ tenant_id: attacker.tenant.id }]);
    await owner.query('UPDATE users SET timezone = NULL WHERE timezone IS NOT NULL');
    const kept = await owner.query('SELECT url FROM webhooks');
    expect(kept.rows).toEqual([{ url: 'https://erp.example/hook' }]);
    expect((await owner.query(`SELECT 1 FROM alert_deliveries WHERE status = 'failed'`)).rowCount).toBe(1);
    for (const t of ['alert_deliveries', 'webhooks', 'user_notification_settings']) await owner.query(`DELETE FROM ${t}`);
  });

  it('захиалга: харах, засах, төлөв, импорт — өөр tenant-ийнх 404, цэгийг нь ашиглахгүй', async () => {
    const [v, a] = [ownerOf(victim), ownerOf(attacker)];
    const dropoff = { address: 'bola' };
    const mine = (await app.post('/v1/orders', v, { external_id: 'bola-order', dropoff })).json() as { id: string };
    const place = (
      await app.post('/v1/places', v, { name: 'bola-order', location: { lat: 47.9, lon: 106.9 } })
    ).json() as { id: string };
    const path = `/v1/orders/${mine.id}`;
    expect((await app.get(path, a)).statusCode).toBe(404);
    expect((await app.patch(path, a, { note: 'x' })).statusCode).toBe(404);
    expect((await app.post(`${path}/status`, a, { status: 'cancelled' })).statusCode).toBe(404);
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const type = { 'content-type': 'image/png' };
    const file = ((await app.post(`${path}/files`, v, png, type)).json() as { id: string }).id;
    expect((await app.get(`${path}/files/${file}`, a)).statusCode).toBe(404);
    expect((await app.post(`${path}/files`, a, png, type)).statusCode).toBe(404);
    expect((await app.post(`${path}/proofs`, a, { recipient: 'x' })).statusCode).toBe(404);
    expect((await app.get('/v1/orders?external_id=bola-order', a)).json()).toMatchObject({ data: [] });
    expect((await app.get('/v1/orders/summary', a)).json()).toMatchObject({ counts: { new: 0 } });
    expect((await app.post('/v1/orders', a, { dropoff: { place_id: place.id } })).statusCode).toBe(400);
    // Хохирогчийн файлыг өөрийн захиалгад хавсаргахгүй.
    const own = (await app.post('/v1/orders', a, { external_id: 'bola-own', dropoff })).json() as { id: string };
    expect((await app.post(`/v1/orders/${own.id}/status`, a, { status: 'delivered', proof: { photos: [file] } })).statusCode).toBe(400);
    // Ижил external_id: хохирогчийнхыг шинэчлэхгүй, өөртөө үүсгэнэ.
    const batch = await app.post('/v1/orders/batch', a, { items: [{ external_id: 'bola-order', note: 'A', dropoff }] });
    expect(batch.json()).toMatchObject({ data: [{ result: 'created' }] });
    expect((await app.get(path, v)).json()).toMatchObject({ status: 'new', note: null });
    await owner.query(`DELETE FROM order_events WHERE order_id IN (SELECT id FROM orders WHERE external_id IN ('bola-order', 'bola-own'))`);
    await owner.query(`DELETE FROM orders WHERE external_id IN ('bola-order', 'bola-own')`);
    await owner.query(`DELETE FROM places WHERE name = 'bola-order'`);
  });

  it('чат: өөр tenant-ийн жолоочийн яриа, зураг харагдахгүй, бичихгүй', async () => {
    const [v, a] = [ownerOf(victim), ownerOf(attacker)];
    const [d, m] = [randomUUID(), randomUUID()];
    await owner.query(`INSERT INTO drivers (id, tenant_id, name) VALUES ($1, $2, 'bola-chat')`, [d, victim.tenant.id]);
    await owner.query('INSERT INTO chat_threads (tenant_id, driver_id, last_seq, last_driver_seq) VALUES ($1, $2, 1, 1)', [victim.tenant.id, d]);
    await owner.query(
      `INSERT INTO chat_messages (tenant_id, driver_id, seq, id, sender, body, written_at) VALUES ($1, $2, 1, $3, 'driver', 'нууц', now())`,
      [victim.tenant.id, d, m],
    );
    const T = victim.tenant.id;
    const [photo, file] = [randomUUID(), randomUUID()];
    await owner.query(
      `INSERT INTO chat_messages (tenant_id, driver_id, seq, id, sender, photo_id, photo_type, file_name, file_size, written_at)
       VALUES ($1, $2, 2, $3, 'driver', $3, 'image/png', NULL, NULL, now()), ($1, $2, 3, $4, 'driver', $4, 'application/pdf', 'нууц.pdf', 4, now())`,
      [T, d, photo, file],
    );
    await owner.query('UPDATE chat_threads SET last_seq = 3, last_driver_seq = 3 WHERE driver_id = $1', [d]);
    await storage.put(chatPhotoKey(T, d, photo), Buffer.from('png!'), 'image/png');
    await storage.put(chatPhotoKey(T, d, file), Buffer.from('%PDF'), 'application/pdf');
    const path = `/v1/chats/${d}`;
    expect((await app.get('/v1/chats', v)).json()).toMatchObject({ data: [{ driver: { id: d } }] });
    expect((await app.get('/v1/chats', a)).json()).toMatchObject({ data: [], next_cursor: null });
    expect((await app.get('/v1/chats/unread', a)).json()).toEqual({ count: 0 });
    expect((await app.get(`${path}/messages`, a)).statusCode).toBe(404);
    expect((await app.post(`${path}/messages`, a, { id: randomUUID(), body: 'x' })).statusCode).toBe(404);
    const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(64)]);
    expect((await app.put(`${path}/messages/${randomUUID()}`, a, png, { 'content-type': 'image/png' })).statusCode).toBe(404);
    expect((await app.get(`${path}/messages/${photo}/photo`, a)).statusCode).toBe(404);
    expect((await app.get(`${path}/messages/${file}/file`, a)).statusCode).toBe(404);
    expect((await app.post(`${path}/read`, a, { seq: 1 })).statusCode).toBe(404);
    expect((await owner.query('SELECT staff_read_seq::int AS n, last_seq::int AS l FROM chat_threads WHERE driver_id = $1', [d])).rows).toEqual([{ n: 0, l: 3 }]);
    await owner.query('DELETE FROM drivers WHERE id = $1', [d]);
  });

  it('жолоочийн зөрчилтэй тэмдэглэл: өөр tenant-ийнхыг харахгүй, шийдэхгүй', async () => {
    const [v, a] = [ownerOf(victim), ownerOf(attacker)];
    const order = (await app.post('/v1/orders', v, { external_id: 'bola-action', dropoff: { address: 'bola' } })).json() as { id: string };
    const id = '0199c000-0000-7000-8000-00000000b01a';
    await owner.query(
      `INSERT INTO driver_actions (tenant_id, id, kind, order_id, occurred_at, result, problem, details)
       VALUES ($1, $2, 'deliver', $3, now(), 'review', 'status', '{"proof":{"recipient":"x","note":null,"photos":[],"signature":null}}')`,
      [victim.tenant.id, id, order.id],
    );
    expect((await app.get('/v1/driver-actions', v)).json()).toMatchObject({ data: [{ id }] });
    expect((await app.get('/v1/driver-actions', a)).json()).toEqual({ data: [] });
    expect((await app.post(`/v1/driver-actions/${id}/resolve`, a, { resolution: 'dismissed' })).statusCode).toBe(404);
    expect((await owner.query('SELECT resolution FROM driver_actions WHERE id = $1', [id])).rows).toEqual([{ resolution: null }]);
    await owner.query('DELETE FROM driver_actions WHERE id = $1', [id]);
    await owner.query('DELETE FROM order_events WHERE order_id = $1', [order.id]);
    await owner.query('DELETE FROM orders WHERE id = $1', [order.id]);
  });

  it('маршрут: өөр tenant-ийнх 404; захиалга, машиныг нь ашиглахгүй', async () => {
    const [v, a] = [ownerOf(victim), ownerOf(attacker)];
    const make = async (u: typeof v) =>
      (
        await app.post('/v1/orders', u, { external_id: 'bola-route', dropoff: { address: 'bola', location: { lat: 47.9, lon: 106.9 } } })
      ).json() as { id: string };
    const unitOf = async (u: typeof v) =>
      ((await app.get('/v1/units?limit=1', u)).json() as { data: { id: string }[] }).data[0]?.id;
    const [vo, ao, vu, au] = [await make(v), await make(a), await unitOf(v), await unitOf(a)];
    const body = (unit_id: string | undefined, order_id: string) => ({
      unit_id, start_at: '2026-12-24T01:00:00Z', stops: [{ orders: [{ order_id, action: 'dropoff' }] }],
    });
    const mine = (await app.post('/v1/routes', v, body(vu, vo.id))).json() as { id: string };
    const path = `/v1/routes/${mine.id}`;
    const [stop] = ((await app.get(path, v)).json() as { stops: { id: string }[] }).stops;
    const visit = `${path}/stops/${stop?.id ?? ''}/visit`;
    expect((await app.put(visit, a, { arrived_at: null, departed_at: null })).statusCode).toBe(404);
    expect((await app.get(path, a)).statusCode).toBe(404);
    expect((await app.put(path, a, { ...body(au, ao.id), version: 1 })).statusCode).toBe(404);
    expect((await app.delete(path, a)).statusCode).toBe(404);
    expect((await app.post(`${path}/start`, a, {})).statusCode).toBe(404);
    expect((await app.post(`${path}/plan`, a, {})).statusCode).toBe(404);
    expect((await app.get('/v1/routes?date=2026-12-24', a)).json()).toEqual({ data: [], next_cursor: null });
    expect((await app.post('/v1/routes', a, body(vu, ao.id))).statusCode).toBe(400);
    expect((await app.post('/v1/routes', a, body(au, vo.id))).statusCode).toBe(400);
    expect((await app.post('/v1/routes/preview', a, { start_at: '2026-12-24T01:00:00Z', stops: body(au, vo.id).stops })).statusCode).toBe(400);
    expect((await app.get(path, v)).json()).toMatchObject({ status: 'planned', version: 1 });
    const orders = `(SELECT id FROM orders WHERE external_id = 'bola-route')`;
    for (const q of ['order_events WHERE order_id IN', 'route_stop_orders WHERE order_id IN']) await owner.query(`DELETE FROM ${q} ${orders}`);
    await owner.query(`DELETE FROM orders WHERE external_id = 'bola-route'`);
    await owner.query('DELETE FROM routes WHERE id = $1', [mine.id]);
  });

  it('цэг: өөр tenant-ийнх → 404, жагсаалтад гарахгүй, өөрчлөгдөхгүй; ижил external_id болно', async () => {
    const a = ownerOf(attacker);
    const body = { name: 'V', external_id: 'bola-place', location: { lat: 47.9, lon: 106.9 } };
    const made = await app.post('/v1/places', ownerOf(victim), body);
    expect(made.statusCode).toBe(201);
    const v = made.json() as { id: string };
    const path = `/v1/places/${v.id}`;
    expect((await app.get(path, a)).statusCode).toBe(404);
    expect((await app.patch(path, a, { name: 'hacked' })).statusCode).toBe(404);
    expect((await app.delete(path, a)).statusCode).toBe(404);
    expect((await app.post('/v1/places', a, { ...body, name: 'A' })).statusCode).toBe(201);
    const list = (await app.get('/v1/places?external_id=bola-place', a)).json() as { data: { name: string }[] };
    expect(list.data.map((x) => x.name)).toEqual(['A']);
    expect((await app.get(path, ownerOf(victim))).json()).toEqual(v);
    await owner.query(`DELETE FROM places WHERE external_id = 'bola-place'`);
  });

  it('геозон, цэгийн багц: зөвхөн өөрийн tenant-д бичнэ, өөр tenant-ийн external_id саад болохгүй', async () => {
    const at = { lat: 47.9, lon: 106.9 };
    const point = { type: 'Point', coordinates: [106.9, 47.9] };
    const cases = [
      ['/v1/places', { name: 'B', external_id: 'bola-batch', location: at }],
      ['/v1/geofences', { name: 'B', external_id: 'bola-batch', kind: 'circle', geometry: point, radius_m: 50 }],
    ] as const;
    for (const [path, item] of cases) {
      const [v, a] = [ownerOf(victim), ownerOf(attacker)];
      expect((await app.post(`${path}/batch`, v, { items: [item] })).statusCode).toBe(201);
      expect((await app.post(`${path}/batch`, a, { items: [item] })).statusCode).toBe(201);
      for (const who of [v, a]) {
        const r = (await app.get(`${path}?external_id=bola-batch`, who)).json() as { data: unknown[] };
        expect(r.data).toHaveLength(1);
      }
    }
    await owner.query(`DELETE FROM places WHERE external_id = 'bola-batch'`);
    await owner.query(`DELETE FROM geofences WHERE external_id = 'bola-batch'`);
  });

  it('машин бүртгэх: өөр tenant-ийн бүлэгт → 400, хохирогчийн өгөгдөл өөрчлөгдөхгүй', async () => {
    const before = await victimSnapshot();
    const g = victim.groups[0];
    if (!g) throw new Error('seed-д бүлэг алга');
    const res = await app.post('/v1/units', ownerOf(attacker), { name: 'bola-unit', group_ids: [g.id] });
    expect(res.statusCode).toBe(400);
    expect(await victimSnapshot()).toEqual(before);
    const left = await owner.query('SELECT 1 FROM units WHERE name = $1', ['bola-unit']);
    expect(left.rowCount).toBe(0);
  });

  it('нэмэлт талбар: өөр tenant-ийн key → 404/харагдахгүй; ижил key-ийг өөрийн tenant-д үүсгэнэ', async () => {
    const v = ownerOf(victim);
    const a = ownerOf(attacker);
    await owner.query(`DELETE FROM unit_field_defs WHERE key = 'bola_field'`);
    expect((await app.post('/v1/unit-fields', v, { key: 'bola_field', label: 'V', type: 'text' })).statusCode).toBe(201);

    expect((await app.patch('/v1/unit-fields/bola_field', a, { label: 'hacked' })).statusCode).toBe(404);
    expect((await app.delete('/v1/unit-fields/bola_field', a)).statusCode).toBe(404);
    const listed = (await app.get('/v1/unit-fields', a)).json() as { data: { key: string }[] };
    expect(listed.data.map((d) => d.key)).not.toContain('bola_field');
    // Хохирогчийн тодорхойлолтоор халдагчийн машинд утга бичигдэхгүй.
    const { unit: au } = firstUnitWithDevice(attacker);
    expect((await app.patch(`/v1/units/${au.id}`, a, { custom_fields: { bola_field: 'x' } })).statusCode).toBe(400);
    expect((await app.post('/v1/unit-fields', a, { key: 'bola_field', label: 'A', type: 'number' })).statusCode).toBe(201);

    const { rows } = await owner.query<{ tenant_id: string; label: string; type: string }>(
      `SELECT tenant_id::text, label, type FROM unit_field_defs WHERE key = 'bola_field' ORDER BY label`,
    );
    expect(rows).toEqual([
      { tenant_id: attacker.tenant.id, label: 'A', type: 'number' },
      { tenant_id: victim.tenant.id, label: 'V', type: 'text' },
    ]);
    await owner.query(`DELETE FROM unit_field_defs WHERE key = 'bola_field'`);
  });

  it('тайлан: өөр tenant-ийн машинаар захиалахгүй, тайланг харахгүй, татахгүй, цуцлахгүй', async () => {
    const [v, a] = [ownerOf(victim), ownerOf(attacker)];
    const { unit: vu } = firstUnitWithDevice(victim);
    const order = { tables: ['trips'], scope: { unit_ids: [vu.id] }, from_date: '2026-11-01', to_date: '2026-11-01' };
    const made = await app.post('/v1/reports/runs', v, order);
    expect(made.statusCode, JSON.stringify(made.json())).toBe(202);
    const { id: runId } = made.json() as { id: string };
    const path = `/v1/reports/runs/${runId}`;
    // Бэлэн болгоно: 409 биш 404 байх ёстой, файл нь үнэхээр байна.
    const result = {
      units: 1, units_hidden: 0, units_without_data: 0, map: true,
      tables: [{ key: 'trips', title: 'Аялал', columns: [], rows: 0, total: null }],
    };
    const { rows: [run] } = await owner.query<{ id: string; attempts: number }>(
      `UPDATE report_runs SET status = 'done', result = $1 WHERE id = $2 RETURNING id::text AS id, attempts`,
      [JSON.stringify(result), runId],
    );
    const ref = { tenant_id: victim.tenant.id, id: run?.id ?? '', attempt: run?.attempts ?? 0 };
    for (const key of [fileKey(ref, 'map.json'), fileKey(ref, 'report.xlsx'), pageKey(ref, 'trips', 1)]) {
      await storage.put(key, Buffer.from('[]'), 'application/json');
    }
    expect({
      order: (await app.post('/v1/reports/runs', a, order)).statusCode,
      list: (await app.get('/v1/reports/runs', a)).json(),
      get: (await app.get(path, a)).statusCode,
      table: (await app.get(`${path}/tables/trips`, a)).statusCode,
      file: (await app.get(`${path}/file?format=xlsx`, a)).statusCode,
      map: (await app.get(`${path}/map`, a)).statusCode,
      cancel: (await app.post(`${path}/cancel`, a)).statusCode,
    }).toEqual({ order: 422, list: { data: [] }, get: 404, table: 404, file: 404, map: 404, cancel: 404 });
    expect((await app.get(path, v)).statusCode).toBe(200);
    await owner.query('DELETE FROM report_runs');
  });

  it('тайлангийн загвар: өөр tenant-ийнхийг харахгүй, өөрчлөхгүй, устгахгүй', async () => {
    const [v, a] = [ownerOf(victim), ownerOf(attacker)];
    const body = { name: 'bola-загвар', period: 'week', tables: ['summary'], scope: { all: true } };
    const made = await app.post('/v1/reports/templates', v, body);
    expect(made.statusCode, JSON.stringify(made.json())).toBe(201);
    const path = `/v1/reports/templates/${(made.json() as { id: string }).id}`;
    expect({
      list: (await app.get('/v1/reports/templates', a)).json(),
      put: (await app.put(path, a, { ...body, name: 'x' })).statusCode,
      delete: (await app.delete(path, a)).statusCode,
    }).toEqual({ list: { data: [] }, put: 404, delete: 404 });
    expect((await app.get('/v1/reports/templates', v)).json()).toMatchObject({ data: [{ name: 'bola-загвар' }] });
    expect((await app.delete(path, v)).statusCode).toBe(204);
  });

  it('хуваарьт тайлан: өөр tenant-ийн хуваарь, загвар, хүн рүү хүрэхгүй', async () => {
    const [v, a] = [ownerOf(victim), ownerOf(attacker)];
    const template = async (who: SeedUser): Promise<string> =>
      ((await app.post('/v1/reports/templates', who, { name: 'bola', period: 'week', tables: ['summary'], scope: { all: true } })).json() as { id: string }).id;
    const [tv, ta] = [await template(v), await template(a)];
    const URL = '/v1/reports/schedules';
    const body = (template_id: string, who: SeedUser) => ({ template_id, frequency: 'daily', hour: 8, recipient_ids: [who.id] });
    const made = await app.post(URL, v, body(tv, v));
    expect(made.statusCode, JSON.stringify(made.json())).toBe(201);
    const path = `${URL}/${(made.json() as { id: string }).id}`;
    const people = ((await app.get('/v1/reports/recipients', a)).json() as { data: { id: string }[] }).data.map((x) => x.id);
    expect(people).toContain(a.id);
    expect(people).not.toContain(v.id);
    expect({
      list: (await app.get(URL, a)).json(),
      put: (await app.put(path, a, body(ta, a))).statusCode,
      delete: (await app.delete(path, a)).statusCode,
      leave: (await app.delete(`${path}/recipients/me`, a)).statusCode,
      template: (await app.post(URL, a, body(tv, a))).statusCode,
      person: (await app.post(URL, a, body(ta, v))).statusCode,
    }).toEqual({ list: { data: [] }, put: 404, delete: 404, leave: 404, template: 422, person: 422 });
    expect((await app.get(URL, v)).json()).toMatchObject({ data: [{ template_name: 'bola', recipients: [{ id: v.id }] }] });
    await owner.query('DELETE FROM report_schedules');
    await owner.query('DELETE FROM report_templates');
  });

  it('цэгийн зураг: өөр tenant-ийн цэг/зураг → 404, хохирогчийн зураг хэвээр', async () => {
    const v = ownerOf(victim);
    const a = ownerOf(attacker);
    const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]);
    const type = { 'content-type': 'image/jpeg' };
    const at = { lat: 47.9, lon: 106.9 };
    const made = (await app.post('/v1/places', v, { name: 'bola-photo', location: at })).json() as { id: string };
    const own = (await app.post('/v1/places', a, { name: 'bola-photo', location: at })).json() as { id: string };
    const base = `/v1/places/${made.id}/photos`;
    const photo = (await app.post(base, v, jpeg, type)).json() as { id: string };

    expect((await app.get(base, a)).statusCode).toBe(404);
    expect((await app.post(base, a, jpeg, type)).statusCode).toBe(404);
    for (const path of [`${base}/${photo.id}`, `/v1/places/${own.id}/photos/${photo.id}`]) {
      expect((await app.get(path, a)).statusCode).toBe(404);
      expect((await app.delete(path, a)).statusCode).toBe(404);
    }
    expect((await app.get(`${base}/${photo.id}`, v)).rawPayload.equals(jpeg)).toBe(true);
    await owner.query(`DELETE FROM places WHERE name = 'bola-photo'`);
  });

  it('машины зураг: өөр tenant-ийн машин, зураг → 404, хохирогчийн зураг хэвээр', async () => {
    const v = ownerOf(victim);
    const a = ownerOf(attacker);
    const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]);
    const type = { 'content-type': 'image/jpeg' };
    const unitOf = async (u: typeof v): Promise<string> =>
      ((await app.get('/v1/units?limit=1', u)).json() as { data: { id: string }[] }).data[0]?.id ?? '';
    const [vUnit, aUnit] = [await unitOf(v), await unitOf(a)];
    const base = `/v1/units/${vUnit}/photos`;
    const photo = (await app.post(base, v, jpeg, type)).json() as { id: string };

    expect((await app.get(base, a)).statusCode).toBe(404);
    expect((await app.post(base, a, jpeg, type)).statusCode).toBe(404);
    for (const path of [`${base}/${photo.id}`, `/v1/units/${aUnit}/photos/${photo.id}`]) {
      expect((await app.get(path, a)).statusCode).toBe(404);
      expect((await app.delete(path, a)).statusCode).toBe(404);
    }
    expect((await app.get(`${base}/${photo.id}`, v)).rawPayload.equals(jpeg)).toBe(true);
    expect((await app.delete(`${base}/${photo.id}`, v)).statusCode).toBe(204);
  });

  it('засвар үйлчилгээ: өөр tenant-ийн машин, төлөвлөгөө, тэмдэглэл → 404; жагсаалт, тоонд орохгүй', async () => {
    const v = ownerOf(victim);
    const a = ownerOf(attacker);
    const unitOf = async (u: typeof v): Promise<string> =>
      ((await app.get('/v1/units?limit=1', u)).json() as { data: { id: string }[] }).data[0]?.id ?? '';
    const [vUnit, aUnit] = [await unitOf(v), await unitOf(a)];
    const body = { unit_ids: [vUnit], name: 'bola', every_months: 1, done_on: '2020-01-01' };
    expect((await app.post('/v1/maintenance', v, body)).statusCode).toBe(201);
    const plan = ((await app.get(`/v1/maintenance?unit_id=${vUnit}&q=bola`, v)).json() as { data: { id: string }[] }).data[0]?.id ?? '';
    expect((await app.post(`/v1/maintenance/${plan}/done`, v, { done_on: '2020-03-01' })).statusCode).toBe(200);
    const record = ((await app.get(`/v1/maintenance-records?unit_id=${vUnit}`, v)).json() as { data: { id: string }[] }).data[0]?.id ?? '';

    expect((await app.post('/v1/maintenance', a, body)).statusCode).toBe(404);
    expect((await app.post('/v1/maintenance', a, { ...body, unit_ids: [aUnit, vUnit] })).statusCode).toBe(404);
    expect((await app.patch(`/v1/maintenance/${plan}`, a, { name: 'x' })).statusCode).toBe(404);
    expect((await app.post(`/v1/maintenance/${plan}/done`, a, { done_on: '2020-04-01' })).statusCode).toBe(404);
    expect((await app.delete(`/v1/maintenance/${plan}`, a)).statusCode).toBe(404);
    expect((await app.delete(`/v1/maintenance-records/${record}`, a)).statusCode).toBe(404);
    expect((await app.get(`/v1/maintenance?unit_id=${vUnit}`, a)).json()).toEqual({ data: [], next_cursor: null });
    expect((await app.get(`/v1/maintenance-records?unit_id=${vUnit}`, a)).json()).toEqual({ data: [], next_cursor: null });
    expect((await app.get('/v1/maintenance/summary', a)).json()).toEqual({ overdue: 0, soon: 0 });
    await owner.query(`DELETE FROM maintenance_records WHERE name = 'bola'`);
    await owner.query(`DELETE FROM maintenance_plans WHERE name = 'bola'`);
  });

  it('хуваалцах холбоос: өөр tenant-ийн машин, захиалга, холбоос → 404; жагсаалтад орохгүй; token өөр tenant руу заахгүй', async () => {
    const v = ownerOf(victim);
    const a = ownerOf(attacker);
    const unit = ((await app.get('/v1/units?limit=1', v)).json() as { data: { id: string }[] }).data[0]?.id ?? '';
    const order = ((await app.post('/v1/orders', v, { dropoff: { address: 'bola' } })).json() as { id: string }).id;
    const made = await app.post('/v1/share-links', v, { unit_id: unit, title: 'bola', hours: 1 });
    expect(made.statusCode).toBe(201);
    const link = made.json() as { id: string; token: string };

    expect((await app.post('/v1/share-links', a, { unit_id: unit, title: 'x', hours: 1 })).statusCode).toBe(404);
    expect((await app.post('/v1/share-links', a, { order_id: order, title: 'x', hours: 1 })).statusCode).toBe(404);
    expect((await app.delete(`/v1/share-links/${link.id}`, a)).statusCode).toBe(404);
    expect((await app.get(`/v1/share-links?unit_id=${unit}`, a)).json()).toEqual({ data: [], next_cursor: null });
    // Token доторх байгууллагын id-г солиход нууц хэсэг нь таарахгүй.
    const raw = Buffer.from(link.token.slice(4), 'base64url');
    Buffer.from(a.tenantId.replaceAll('-', ''), 'hex').copy(raw);
    expect((await app.post('/v1/shared-location', undefined, { token: `shr_${raw.toString('base64url')}` })).statusCode).toBe(410);
    expect((await app.post('/v1/shared-location', undefined, { token: link.token })).statusCode).toBe(200);
    await owner.query(`DELETE FROM share_links WHERE title = 'bola'`);
    await owner.query('DELETE FROM order_events WHERE order_id = $1', [order]);
    await owner.query('DELETE FROM orders WHERE id = $1', [order]);
  });

  it('машины баримт: өөр tenant-ийн машин, баримт, файл → 404; жагсаалт, тоонд орохгүй', async () => {
    const v = ownerOf(victim);
    const a = ownerOf(attacker);
    const pdf = Buffer.from('%PDF-1.7 bola');
    const type = { 'content-type': 'application/pdf' };
    const unitOf = async (u: typeof v): Promise<string> =>
      ((await app.get('/v1/units?limit=1', u)).json() as { data: { id: string }[] }).data[0]?.id ?? '';
    const [vUnit, aUnit] = [await unitOf(v), await unitOf(a)];
    const body = { kind: 'permit', title: 'bola', expires_on: '2020-01-01' };
    const made = (await app.post(`/v1/units/${vUnit}/documents`, v, body)).json() as { id: string };
    const own = (await app.post(`/v1/units/${aUnit}/documents`, a, { kind: 'other', title: 'bola' })).json() as { id: string };
    const base = `/v1/unit-documents/${made.id}`;
    const file = (await app.post(`${base}/files`, v, pdf, type)).json() as { id: string };

    expect((await app.post(`/v1/units/${vUnit}/documents`, a, body)).statusCode).toBe(404);
    expect((await app.patch(base, a, { number: 'x' })).statusCode).toBe(404);
    expect((await app.delete(base, a)).statusCode).toBe(404);
    expect((await app.post(`${base}/files`, a, pdf, type)).statusCode).toBe(404);
    for (const path of [`${base}/files/${file.id}`, `/v1/unit-documents/${own.id}/files/${file.id}`]) {
      expect((await app.get(path, a)).statusCode).toBe(404);
      expect((await app.delete(path, a)).statusCode).toBe(404);
    }
    expect((await app.get(`/v1/unit-documents?unit_id=${vUnit}`, a)).json()).toEqual({ data: [], next_cursor: null });
    expect((await app.get('/v1/unit-documents/summary', a)).json()).toEqual({ expired: 0, expiring: 0 });
    expect((await app.get(`${base}/files/${file.id}`, v)).rawPayload.equals(pdf)).toBe(true);
    await owner.query(`DELETE FROM unit_documents WHERE title = 'bola'`);
  });

  it('цэгийн нэмэлт талбар: өөр tenant-ийн key → 404/харагдахгүй; ижил key-ийг өөрийн tenant-д үүсгэнэ', async () => {
    const v = ownerOf(victim);
    const a = ownerOf(attacker);
    await owner.query(`DELETE FROM place_field_defs WHERE key = 'bola_field'`);
    expect((await app.post('/v1/place-fields', v, { key: 'bola_field', label: 'V', type: 'text' })).statusCode).toBe(201);

    expect((await app.patch('/v1/place-fields/bola_field', a, { label: 'hacked' })).statusCode).toBe(404);
    expect((await app.delete('/v1/place-fields/bola_field', a)).statusCode).toBe(404);
    const listed = (await app.get('/v1/place-fields', a)).json() as { data: { key: string }[] };
    expect(listed.data.map((d) => d.key)).not.toContain('bola_field');
    // Хохирогчийн тодорхойлолтоор халдагчийн цэгт утга бичигдэхгүй.
    const place = { name: 'bola-cf', location: { lat: 47.9, lon: 106.9 }, custom_fields: { bola_field: 'x' } };
    expect((await app.post('/v1/places', a, place)).statusCode).toBe(400);
    expect((await app.post('/v1/place-fields', a, { key: 'bola_field', label: 'A', type: 'number' })).statusCode).toBe(201);

    const { rows } = await owner.query<{ tenant_id: string; label: string; type: string }>(
      `SELECT tenant_id::text, label, type FROM place_field_defs WHERE key = 'bola_field' ORDER BY label`,
    );
    expect(rows).toEqual([
      { tenant_id: attacker.tenant.id, label: 'A', type: 'number' },
      { tenant_id: victim.tenant.id, label: 'V', type: 'text' },
    ]);
    await owner.query(`DELETE FROM place_field_defs WHERE key = 'bola_field'`);
  });

  it('жолооч, зураг, оноолт, нэмэлт талбар: өөр tenant-ийнх → 404/400/хоосон, өөрчлөгдөхгүй', async () => {
    const v = ownerOf(victim);
    const a = ownerOf(attacker);
    const vu = firstUnitWithDevice(victim).unit.id;
    const au = firstUnitWithDevice(attacker).unit.id;
    const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]);
    const type = { 'content-type': 'image/jpeg' };
    await owner.query(`DELETE FROM drivers WHERE external_id = 'bola-driver'`);
    await owner.query(`DELETE FROM driver_field_defs WHERE key = 'bola_field'`);
    const body = { name: 'V', phone: '99112233', external_id: 'bola-driver' };
    const d = (await app.post('/v1/drivers', v, body)).json() as { id: string };
    const own = (await app.post('/v1/drivers', a, { ...body, name: 'A' })).json() as { id: string };
    const path = `/v1/drivers/${d.id}`;
    expect((await app.put(`${path}/photo`, v, jpeg, type)).statusCode).toBe(200);
    const as = (await app.post('/v1/driver-assignments', v, { driver_id: d.id, unit_id: vu })).json() as { id: string };
    expect((await app.post('/v1/driver-fields', v, { key: 'bola_field', label: 'V', type: 'text' })).statusCode).toBe(201);
    const before = (await app.get(path, v)).json();

    expect((await app.get(path, a)).statusCode).toBe(404);
    expect((await app.patch(path, a, { name: 'hacked' })).statusCode).toBe(404);
    expect((await app.delete(path, a)).statusCode).toBe(404);
    expect((await app.get(`${path}/photo`, a)).statusCode).toBe(404);
    expect((await app.put(`${path}/photo`, a, jpeg, type)).statusCode).toBe(404);
    expect((await app.delete(`${path}/photo`, a)).statusCode).toBe(404);
    // Аппын эрх (ADR-0022): өөр байгууллагын жолоочид холбоос гаргах, PIN-ийг хүчингүй болгох боломжгүй.
    expect((await app.get(`${path}/app-access`, a)).statusCode).toBe(404);
    expect((await app.post(`${path}/app-access`, a, {})).statusCode).toBe(404);
    expect((await app.post(`${path}/app-access/logout`, a, {})).statusCode).toBe(404);
    expect((await app.post(`${path}/app-access/unlock`, a, {})).statusCode).toBe(404);
    expect((await app.delete(`${path}/app-access`, a)).statusCode).toBe(404);
    expect((await app.get(`${path}/app-units`, a)).statusCode).toBe(404);
    expect((await app.put(`${path}/app-units`, a, { unit_ids: [au] })).statusCode).toBe(404);
    expect((await app.put(`/v1/drivers/${own.id}/app-units`, a, { unit_ids: [vu] })).statusCode).toBe(400);
    expect((await app.post('/v1/driver-assignments', a, { driver_id: d.id, unit_id: au })).statusCode).toBe(404);
    expect((await app.post('/v1/driver-assignments', a, { driver_id: own.id, unit_id: vu })).statusCode).toBe(404);
    expect((await app.post(`/v1/driver-assignments/${as.id}/end`, a, {})).statusCode).toBe(404);
    for (const q of [`driver_id=${d.id}`, `unit_id=${vu}`]) {
      expect((await app.get(`/v1/driver-assignments?${q}`, a)).json()).toEqual({ data: [], next_cursor: null });
    }
    const list = (await app.get('/v1/drivers?q=bola-driver', a)).json() as { data: { name: string }[] };
    expect(list.data.map((x) => x.name)).toEqual(['A']);
    const g = victim.groups[0]?.id;
    expect((await app.patch(`/v1/drivers/${own.id}`, a, { group_id: g })).statusCode).toBe(400);
    expect((await app.patch('/v1/driver-fields/bola_field', a, { label: 'hacked' })).statusCode).toBe(404);
    expect((await app.delete('/v1/driver-fields/bola_field', a)).statusCode).toBe(404);
    expect((await app.put('/v1/driver-fields/order', a, { keys: ['bola_field'] })).statusCode).toBe(409);
    expect((await app.patch(`/v1/drivers/${own.id}`, a, { custom_fields: { bola_field: 'x' } })).statusCode).toBe(400);
    expect((await app.get(path, v)).json()).toEqual(before);
    await owner.query(`DELETE FROM drivers WHERE external_id = 'bola-driver'`);
    await owner.query(`DELETE FROM driver_field_defs WHERE key = 'bola_field'`);
  });

  it('машин бөөнөөр: өөр tenant-ийн бүлэг, танигч, ижил код/дугаар → хохирогчийн өгөгдөл өөрчлөгдөхгүй', async () => {
    const before = await victimSnapshot();
    const { unit: vu, device: vd } = firstUnitWithDevice(victim);
    const g = victim.groups[0];
    if (!g) throw new Error('seed-д бүлэг алга');
    for (const extra of [{ group_ids: [g.id] }, { device: { device_identifier: vd.deviceIdentifier, protocol: 'gt06' } }]) {
      const res = await app.post('/v1/units/batch', ownerOf(attacker), { items: [{ name: 'bola-batch-unit', ...extra }] });
      expect(res.statusCode).toBe(422);
      expect(JSON.stringify(res.json())).not.toContain(vu.id);
    }
    // Нөгөө байгууллагын ижил нэртэй машиныг «бүртгэлтэй» гэж таньж id-г нь буцаахгүй.
    const same = await app.post('/v1/units/batch', ownerOf(attacker), { items: [{ name: vu.name }], validate_only: true });
    expect(JSON.stringify(same.json())).not.toContain(vu.id);
    expect(await victimSnapshot()).toEqual(before);
    expect((await owner.query(`SELECT 1 FROM units WHERE name = 'bola-batch-unit'`)).rowCount).toBe(0);
  });

  it('CSV импорт: өөр tenant-ийн unit_id → машин олдсонгүй, юу ч бичигдэхгүй', async () => {
    const before = await victimSnapshot();
    const { unit: vu } = firstUnitWithDevice(victim);
    const csv = `unit_id,device_identifier,protocol,replace\n${vu.id},869999000000778,gt06,true\n`;
    for (const dryRun of [true, false]) {
      const res = await app.post('/v1/devices/import', ownerOf(attacker), { csv, dry_run: dryRun });
      expect(res.statusCode).toBe(422);
      expect(JSON.stringify(res.json())).toContain('машин олдсонгүй');
    }
    expect(await victimSnapshot()).toEqual(before);
  });

  it('дэмжлэгийн хүсэлт, багц, модулийн хүсэлт, нэхэмжлэл: өөр tenant-ийнх → 404, өөрчлөгдөхгүй', async () => {
    const [v, a] = [ownerOf(victim), ownerOf(attacker)];
    const [ticket, pack, request, invoice] = [randomUUID(), randomUUID(), randomUUID(), randomUUID()];
    const T = victim.tenant.id;
    const body = { id: ticket, subject: 'bola', category: 'problem', body: 'нууц' };
    expect((await app.post('/v1/support/tickets', v, body)).statusCode).toBe(200);
    await owner.query(
      `INSERT INTO data_exports (tenant_id, id, requested_by, status, bytes, finished_at, expires_at)
       VALUES ($1, $2, $3, 'ready', 1, now(), now() + interval '1 day')`,
      [T, pack, v.id],
    );
    await owner.query(`INSERT INTO module_requests (id, tenant_id, module, action) VALUES ($2, $1, 'alerts', 'cancel')`, [T, request]);
    const party = JSON.stringify({
      name: 'V', register_no: '1234567', address: null, phone: null, email: null, bank_name: 'B', bank_account: '1', vat_payer: false,
    });
    await owner.query(
      `INSERT INTO invoices (id, tenant_id, kind, status, number, issued_at, issued_on, due_on, seller, buyer, vat_rate, subtotal, vat, total)
       VALUES ($2, $1, 'manual', 'issued', 'BOLA-1', now(), current_date, current_date, $3, $3, 0, 100, 0, 100)`,
      [T, invoice, party],
    );

    const t = `/v1/support/tickets/${ticket}`;
    const i = `/v1/billing/invoices/${invoice}`;
    expect({
      ticket: (await app.get(t, a)).statusCode,
      reply: (await app.post(`${t}/messages`, a, { id: randomUUID(), body: 'x' })).statusCode,
      read: (await app.post(`${t}/read`, a)).statusCode,
      close: (await app.post(`${t}/close`, a)).statusCode,
      pack: (await app.get(`/v1/data-exports/${pack}/file`, a)).statusCode,
      request: (await app.delete(`/v1/billing/module-requests/${request}`, a)).statusCode,
      invoice: (await app.get(i, a)).statusCode,
      pdf: (await app.get(`${i}/file?format=xlsx`, a)).statusCode,
    }).toEqual({ ticket: 404, reply: 404, read: 404, close: 404, pack: 404, request: 404, invoice: 404, pdf: 404 });
    for (const [url, id] of [['/v1/support/tickets', ticket], ['/v1/data-exports', pack], ['/v1/billing/modules', request], ['/v1/billing/invoices', invoice]] as const) {
      expect((await app.get(url, v)).rawPayload.toString(), url).toContain(id);
      const theirs = await app.get(url, a);
      expect(theirs.statusCode, url).toBe(200);
      expect(theirs.rawPayload.toString(), url).not.toContain(id);
    }
    const { rows } = await owner.query(
      `SELECT (SELECT status FROM support_tickets WHERE id = $1) AS ticket, (SELECT count(*)::int FROM support_messages WHERE ticket_id = $1) AS messages,
              (SELECT status FROM module_requests WHERE id = $2) AS request`,
      [ticket, request],
    );
    expect(rows).toEqual([{ ticket: 'open', messages: 1, request: 'pending' }]);
    const c = await owner.connect();
    try {
      // Гарсан нэхэмжлэл устдаггүй (trigger): тестийн мөрийг л trigger-гүй цэвэрлэнэ.
      await c.query('BEGIN');
      await c.query('SET LOCAL session_replication_role = replica');
      await c.query('DELETE FROM invoices WHERE id = $1', [invoice]);
      await c.query('COMMIT');
    } finally {
      c.release();
    }
    await owner.query('DELETE FROM support_tickets WHERE id = $1', [ticket]);
    await owner.query('DELETE FROM data_exports WHERE id = $1', [pack]);
    await owner.query('DELETE FROM module_requests WHERE id = $1', [request]);
  });

  it('суурилуулалтын ажил: өөр tenant-ийнх → 404, холбоос гарахгүй, цуцлагдахгүй', async () => {
    const [v, a] = [ownerOf(victim), ownerOf(attacker)];
    const [job, photo] = [randomUUID(), randomUUID()];
    const ids = [victim.tenant.id, job, firstUnitWithDevice(victim).unit.id];
    await owner.query(
      `INSERT INTO installation_jobs (tenant_id, id, installer_name, installer_login, expires_at) VALUES ($1, $2, 'V', '99001122', now() + interval '1 day')`,
      ids.slice(0, 2),
    );
    await owner.query('INSERT INTO installation_job_units (tenant_id, job_id, unit_id) VALUES ($1, $2, $3)', ids);
    await owner.query(
      `INSERT INTO installation_photos (tenant_id, job_id, unit_id, id, kind, content_type, size_bytes) VALUES ($1, $2, $3, $4, 'plate', 'image/png', 1)`,
      [...ids, photo],
    );
    await storage.put(installationPhotoKey(victim.tenant.id, job, photo), Buffer.from('x'), 'image/png');
    const before = (await owner.query('SELECT * FROM installation_jobs WHERE id = $1', [job])).rows;
    const path = `/v1/installation-jobs/${job}`;
    expect({
      get: (await app.get(path, a)).statusCode,
      patch: (await app.patch(path, a, { expires_on: new Date(Date.now() + 5 * 86_400_000).toISOString().slice(0, 10) })).statusCode,
      invite: (await app.post(`${path}/invite`, a, {})).statusCode,
      cancel: (await app.post(`${path}/cancel`, a, {})).statusCode,
      result: (await app.get(`${path}/result`, a)).statusCode,
      photo: (await app.get(`${path}/photos/${photo}`, a)).statusCode,
    }).toEqual({ get: 404, patch: 404, invite: 404, cancel: 404, result: 404, photo: 404 });
    expect((await app.get('/v1/installation-jobs', v)).rawPayload.toString()).toContain(job);
    expect((await app.get('/v1/installation-jobs', a)).rawPayload.toString()).not.toContain(job);
    expect((await owner.query('SELECT * FROM installation_jobs WHERE id = $1', [job])).rows).toEqual(before);
    expect((await owner.query('SELECT 1 FROM installation_invites WHERE job_id = $1', [job])).rowCount).toBe(0);
    await owner.query('DELETE FROM installation_jobs WHERE id = $1', [job]);
  });

  // Сүүлд ажиллана: дээрх тестүүдийн бодит хүсэлтийг шалгана.
  describe('бүрэн байдал', () => {
    const withId = Object.entries(ROUTES).filter(([r]) => r.includes('/:'));

    it('ID авдаг зам бүрийг өөр tenant-ийн ID-аар бодитоор дуудаж 404 авсан', () => {
      const sub = ownerOf(attacker).idpSubject;
      const refused = new Set(app.trace.filter((c) => c.sub === sub && c.status === 404).map((c) => c.route));
      const missing = withId.filter(([r, kind]) => kind === 'tenant' && !refused.has(r) && !(r in ELSEWHERE)).map(([r]) => r);
      expect(missing, 'энэ файлд халдлагын тест нэмнэ').toEqual([]);
      expect(Object.keys(ELSEWHERE).filter((r) => refused.has(r)), 'шаардлагагүй болсон тайлбар').toEqual([]);
    });

    it('404 авсан GET зам бүрийн объект үнэхээр байсан (эзэнд нь 404 өгөөгүй)', () => {
      const unproven = withId.filter(([r, kind]) => kind === 'tenant' && r.startsWith('GET ') && !seenByVictim.has(r)).map(([r]) => r);
      expect(unproven).toEqual([]);
    });

    it('ID авдаг замыг scoped гэж тэмдэглэх нь зөвхөн жолооч, суурилуулагч, нийтийн лавлахад', () => {
      const odd = withId.filter(([r, kind]) => kind === 'scoped' && !/^\S+ \/v1\/(my|install|device-models)\//.test(r)).map(([r]) => r);
      expect(odd).toEqual([]);
    });
  });
});
