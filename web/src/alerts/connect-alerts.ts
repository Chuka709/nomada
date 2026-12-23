// Хэрэглэгчийн хувийн анхааруулгын суваг (`alerts:<tenant>:<user>`, ADR-0019 §7).
import { connectChannel } from '@/realtime/connect-channel';
import { type Incoming, parsePopup } from './popups';

export const connectAlerts = (onAlert: (a: Incoming) => void, onLive: (live: boolean) => void): Promise<() => void> =>
  connectChannel(
    'alerts',
    (data) => {
      const a = parsePopup(data);
      if (a) onAlert(a);
    },
    onLive,
  );
