// Хэрэглэгчийн хувийн анхааруулгын суваг (`alerts:<tenant>:<user>`, ADR-0019 §7). Газрын зургийн холболтоос тусдаа: бүх
// хуудсанд ажиллана.
import { fetchRealtimeToken, RealtimeForbiddenError } from '@/realtime/realtime-token';
import { AuthRequiredError } from '@/units/load-states';
import { type Incoming, parsePopup } from './popups';

export async function connectAlerts(
  onAlert: (a: Incoming) => void,
  onLive: (live: boolean) => void,
): Promise<() => void> {
  const token = () => fetchRealtimeToken(fetch, undefined, 'alerts');
  const first = await token();
  const { Centrifuge, UnauthorizedError } = await import('centrifuge');
  const client = new Centrifuge(first.url, {
    token: first.token,
    name: 'nomada-web-alerts',
    getToken: async () => {
      try {
        return (await token()).token;
      } catch (err) {
        if (err instanceof RealtimeForbiddenError || err instanceof AuthRequiredError) {
          throw new UnauthorizedError(err.message);
        }
        throw err;
      }
    },
  });
  client.on('connected', () => {
    onLive(true);
  });
  client.on('connecting', () => {
    onLive(false);
  });
  client.on('disconnected', () => {
    onLive(false);
  });
  client.on('publication', (ctx) => {
    const a = parsePopup(ctx.data);
    if (a) onAlert(a);
  });
  client.connect();
  return () => {
    client.removeAllListeners();
    client.disconnect();
  };
}
