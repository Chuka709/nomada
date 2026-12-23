import { describe, expect, it, vi } from 'vitest';
import {
  apiMessage,
  availableCommands,
  cancelCommand,
  canSendCommands,
  CommandsError,
  isOpen,
  listCommands,
  RESPONSE_WINDOW_MS,
  sendCommand,
  type DeviceCommand,
} from '@/commands/commands-api';
import { pollDelay } from '@/commands/CommandPanel';
import { AuthRequiredError } from '@/units/load-states';

const U = '019b76f9-2c8a-7e49-b8ff-0b45b9b2a706';
const json = (status: number, body: unknown): Response =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

const cmd = (over: Partial<DeviceCommand> = {}): DeviceCommand => ({
  id: 'c1',
  command: 'location',
  text: 'getgps',
  status: 'queued',
  created_at: '2026-12-16T10:00:00Z',
  expires_at: '2026-12-17T10:00:00Z',
  sent_at: null,
  responded_at: null,
  response: null,
  error: null,
  ...over,
});

/** Замаар хариу өгнө; дуудлагыг бүртгэнэ. */
const routes = (table: Record<string, Response | (() => Response)>) =>
  vi.fn<typeof fetch>((input) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    const r = table[url];
    if (!r) return Promise.resolve(json(404, { message: 'not found' }));
    return Promise.resolve(typeof r === 'function' ? r() : r.clone());
  });

describe('commands-api', () => {
  it('commands.send эрхийг /me-ээс', async () => {
    const can = (permissions: string[], modules: string[]) =>
      canSendCommands(routes({ '/api/v1/me': json(200, { permissions, modules }) }));
    expect(await can(['units.read', 'commands.send'], ['commands'])).toBe(true);
    expect(await can(['units.read'], ['commands'])).toBe(false);
    expect(await can(['commands.send'], ['reports'])).toBe(false);
  });

  it('идэвхтэй төхөөрөмжийн загварын уншдаг командууд; загваргүй бол хоосон', async () => {
    const f = routes({
      [`/api/v1/units/${U}/devices`]: json(200, {
        data: [
          { removed_at: '2026-01-01T00:00:00Z', model_id: 'concox-gt06n' },
          { removed_at: null, model_id: 'teltonika-fmb920' },
        ],
      }),
      '/api/v1/device-models/teltonika-fmb920': json(200, {
        name: 'FMB920',
        commands: { version: 'getver', location: 'getgps', reboot: 'cpureset' },
      }),
    });
    // reboot нь API-д хараахан алга (P2, MFA) — товч болохгүй.
    expect(await availableCommands(U, f)).toEqual(['location', 'version']);
    const none = routes({ [`/api/v1/units/${U}/devices`]: json(200, { data: [{ removed_at: null, model_id: null }] }) });
    expect(await availableCommands(U, none)).toEqual([]);
  });

  it('илгээх: POST JSON; API-ийн алдааны текстийг харуулна; 401 → нэвтрэх', async () => {
    const ok = routes({ [`/api/v1/units/${U}/commands`]: json(201, cmd()) });
    expect((await sendCommand(U, 'location', ok)).id).toBe('c1');
    const init = ok.mock.calls[0]?.[1];
    expect(init?.method).toBe('POST');
    expect(init?.body).toBe('{"command":"location"}');

    const busy = routes({
      [`/api/v1/units/${U}/commands`]: json(409, { message: 'өмнөх команд хүлээгдэж байна', statusCode: 409 }),
    });
    await expect(sendCommand(U, 'location', busy)).rejects.toThrow(/өмнөх команд хүлээгдэж байна/);
    const auth = routes({ [`/api/v1/units/${U}/commands`]: json(401, {}) });
    await expect(sendCommand(U, 'location', auth)).rejects.toBeInstanceOf(AuthRequiredError);
  });

  it('түүх: хэлбэр буруу бол алдаа; цуцлах: DELETE, 204', async () => {
    const bad = routes({ [`/api/v1/units/${U}/commands?limit=10`]: json(200, { data: [{ id: 1 }] }) });
    await expect(listCommands(U, bad)).rejects.toBeInstanceOf(CommandsError);
    const del = routes({ [`/api/v1/units/${U}/commands/c1`]: () => new Response(null, { status: 204 }) });
    await cancelCommand(U, 'c1', del);
    expect(del.mock.calls[0]?.[1]?.method).toBe('DELETE');
  });

  it('isOpen: queued хугацаандаа, sent 5 минутын цонхонд', () => {
    const now = Date.parse('2026-12-16T12:00:00Z');
    expect(isOpen(cmd(), now)).toBe(true);
    expect(isOpen(cmd({ expires_at: '2026-12-16T11:59:59Z' }), now)).toBe(false);
    const sentAt = new Date(now - RESPONSE_WINDOW_MS + 1000).toISOString();
    expect(isOpen(cmd({ status: 'sent', sent_at: sentAt }), now)).toBe(true);
    expect(isOpen(cmd({ status: 'sent', sent_at: '2026-12-16T11:00:00Z' }), now)).toBe(false);
    expect(isOpen(cmd({ status: 'responded' }), now)).toBe(false);
  });

  it('apiMessage: Nest ба BFF хэлбэр', () => {
    expect(apiMessage({ message: 'a' })).toBe('a');
    expect(apiMessage({ message: ['a', 'b'] })).toBe('a, b');
    expect(apiMessage({ error: { code: 'x', message: 'b' } })).toBe('b');
    expect(apiMessage('nope')).toBeNull();
  });

  it('pollDelay: sent эсвэл шинэ queued → 2 сек, удаан queued → 15 сек', () => {
    const now = Date.parse('2026-12-16T12:00:00Z');
    expect(pollDelay([cmd({ created_at: '2026-12-16T11:59:50Z' })], now)).toBe(2_000);
    expect(pollDelay([cmd({ created_at: '2026-12-16T11:00:00Z' })], now)).toBe(15_000);
    expect(pollDelay([cmd({ status: 'sent', sent_at: '2026-12-16T11:59:00Z' })], now)).toBe(2_000);
  });
});
