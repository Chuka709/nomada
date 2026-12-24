// Токены `purpose`-ийн сувагт холбогдож мессежийг дамжуулна: анхааруулга, чат. Газрын зургийн холболтоос тусдаа, бүх
// хуудсанд ажиллана. Баталгаагүй суваг тул дуудагч алдагдсаныг асуулгаар нөхнө.
import { AuthRequiredError } from '@/units/load-states';
import { reconnectIfAsked } from './kick';
import { fetchRealtimeToken, RealtimeForbiddenError } from './realtime-token';

export async function connectChannel(
  purpose: 'alerts' | 'chat',
  onData: (data: unknown) => void,
  onLive: (live: boolean) => void,
): Promise<() => void> {
  const token = () => fetchRealtimeToken(fetch, undefined, purpose);
  const first = await token();
  const { Centrifuge, UnauthorizedError } = await import('centrifuge');
  const client = new Centrifuge(first.url, {
    token: first.token,
    name: `nomada-web-${purpose}`,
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
  client.on('disconnected', (ctx) => {
    onLive(false);
    reconnectIfAsked(client, ctx.code);
  });
  client.on('publication', (ctx) => {
    onData(ctx.data);
  });
  client.connect();
  return () => {
    client.removeAllListeners();
    client.disconnect();
  };
}
