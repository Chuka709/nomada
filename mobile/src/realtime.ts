// Чатын дохио (ADR-0022 §6): агуулгагүй «шинэчил» гэсэн мэдэгдэл. Ирэхгүй байсан ч асуулгаар нөхөгдөнө.
import { Centrifuge, UnauthorizedError } from 'centrifuge';
import { ApiError, getRealtimeToken } from './api';

export async function connectSignals(onSignal: () => void, onLive: (live: boolean) => void): Promise<() => void> {
  const first = await getRealtimeToken();
  const client = new Centrifuge(first.url, {
    token: first.token,
    name: 'nomada-driver',
    getToken: async () => {
      try {
        return (await getRealtimeToken()).token;
      } catch (err) {
        if (err instanceof ApiError && (err.kind === 'signed_out' || err.kind === 'blocked'))
          throw new UnauthorizedError(err.message);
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
  client.on('publication', onSignal);
  client.connect();
  return () => {
    client.removeAllListeners();
    client.disconnect();
  };
}
