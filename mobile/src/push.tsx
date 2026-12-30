// Апп хаалттай үед ирэх мэдэгдэл (ADR-0022 §7): зөвшөөрөл асуух, утсыг бүртгүүлэх, дарахад нээх, харсныг арилгах.
import { usePathname, useRouter } from 'expo-router';
import { createContext, type ReactNode, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { View } from 'react-native';
import { addPushDevice, getPushKey } from './api';
import { capabilities } from './capabilities';
import { Choice, choiceFor, NO_CHOICE, planPush, type PushStatus } from './push-plan';
import { Button, Card, ErrorNote, Row, T } from './ui';
import { t } from '@/i18n/t';

const KEY = 'push';
const PATHS = { message: '/chat', route: '/home' } as const;

interface PushState {
  status: PushStatus;
  /** Нүүр дэлгэцэд санал болгоно. */
  offer: boolean;
  busy: boolean;
  error: string | null;
  enable: () => void;
  disable: () => void;
  later: () => void;
}
const Context = createContext<PushState | null>(null);

const load = async (): Promise<Choice> => {
  const saved = Choice.safeParse(await capabilities.store.get(KEY).catch(() => null));
  return saved.success ? saved.data : NO_CHOICE;
};

export function PushProvider({ driver, children }: { driver: string; children: ReactNode }) {
  const router = useRouter();
  const path = usePathname();
  const [status, setStatus] = useState<PushStatus>('hidden');
  const [offer, setOffer] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const key = useRef<string | null>(null);
  const choice = useRef<Choice>(NO_CHOICE);

  const save = useCallback(async (c: Partial<Choice>) => {
    choice.current = { ...choice.current, ...c };
    await capabilities.store.set(KEY, choice.current);
  }, []);
  /** `false` — хэрэглэгч зөвшөөрөөгүй. */
  const join = useCallback(
    async (publicKey: string, fresh: boolean): Promise<boolean> => {
      const device = await capabilities.push.subscribe(publicKey, fresh);
      if (!device) return false;
      await addPushDevice(device);
      await save({ driver, off: false });
      return true;
    },
    [driver, save],
  );

  useEffect(() => {
    const life = { gone: false };
    let joined = false;
    const start = async () => {
      if (joined) return;
      choice.current = choiceFor(await load(), driver);
      const plan = planPush(capabilities.push.permission(), choice.current, driver);
      if (plan.status === 'hidden') return;
      const publicKey = await getPushKey();
      if (life.gone || !publicKey) return;
      key.current = publicKey;
      setStatus(plan.status);
      setOffer(plan.status === 'off' && !choice.current.off && !choice.current.later);
      if (!plan.join) return;
      // Хөтөч хаягаа сольсон, сервер мөрийг нь хассан байж болно: нээх бүрд дахин бүртгүүлнэ.
      if (!(await join(publicKey, plan.join.fresh))) return;
      joined = true;
      // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition -- await-ийн хооронд гарсан байж болно
      if (life.gone) return;
      setStatus('on');
      setOffer(false);
    };
    // Сүлжээгүй бол дараагийн сэрэлтэд дахин оролдоно.
    const quiet = () => void start().catch(() => undefined);
    quiet();
    const off = capabilities.onWake(quiet);
    return () => {
      life.gone = true;
      off();
    };
  }, [driver, join]);

  useEffect(
    () =>
      capabilities.push.onOpen((kind) => {
        router.navigate(PATHS[kind]);
      }),
    [router],
  );
  // Дэлгэц дээр нь харсан бол мэдэгдлийн самбарт үлдээхгүй.
  useEffect(() => {
    const clear = () => {
      if (!capabilities.visible()) return;
      if (path === PATHS.message) void capabilities.push.clear('message').catch(() => undefined);
      if (path === PATHS.route) void capabilities.push.clear('route').catch(() => undefined);
    };
    clear();
    return capabilities.onWake(clear);
  }, [path]);

  const run = useCallback((work: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    work()
      .catch(() => {
        setError(t('Болсонгүй. Сүлжээгээ шалгаад дахин оролдоно уу'));
      })
      .finally(() => {
        setBusy(false);
      });
  }, []);
  const value = useMemo<PushState>(
    () => ({
      status,
      offer,
      busy,
      error,
      enable() {
        const publicKey = key.current;
        if (!publicKey) return;
        run(async () => {
          const { driver: last } = choice.current;
          const ok = await join(publicKey, last !== null && last !== driver);
          setStatus(ok ? 'on' : capabilities.push.permission() === 'denied' ? 'denied' : 'off');
          if (ok) setOffer(false);
        });
      },
      disable() {
        run(async () => {
          await capabilities.push.unsubscribe();
          await save({ driver, off: true });
          setStatus('off');
          setOffer(false);
        });
      },
      later() {
        setOffer(false);
        void save({ driver, later: true }).catch(() => undefined);
      },
    }),
    [status, offer, busy, error, run, join, save, driver],
  );
  return <Context.Provider value={value}>{children}</Context.Provider>;
}

function usePush(): PushState {
  const c = useContext(Context);
  if (!c) throw new Error('PushProvider');
  return c;
}

const WHY = t('Диспетчер бичих, маршрут өөрчлөгдөхөд апп хаалттай байсан ч утсанд тань мэдэгдэнэ.');

/** Нүүр дэлгэц: нэг удаа санал болгоно. */
export function PushOffer() {
  const p = usePush();
  if (!p.offer) return null;
  return (
    <Card>
      <T size="lead">{t('Мэдэгдэл авах уу?')}</T>
      <T size="small" tone="muted">
        {p.status === 'denied' ? t('Хөтчийн тохиргоонд мэдэгдэл хаалттай байна.') : WHY}
      </T>
      {p.error ? <ErrorNote>{p.error}</ErrorNote> : null}
      <View style={{ marginTop: 8 }}>
        <Row>
          <Button label={t('Одоо биш')} kind="secondary" grow={1} onPress={p.later} />
          {p.status === 'denied' ? null : (
            <Button label={t('Мэдэгдэл авах')} grow={1.4} busy={p.busy} onPress={p.enable} />
          )}
        </Row>
      </View>
    </Card>
  );
}

/** «Би» дэлгэц: одоогийн төлөв, асаах, унтраах. */
export function PushSetting() {
  const p = usePush();
  if (p.status === 'hidden') return null;
  return (
    <Card>
      <T size="lead">{p.status === 'on' ? t('Мэдэгдэл: асаалттай') : t('Мэдэгдэл: унтраалттай')}</T>
      <T size="small" tone="muted">
        {p.status === 'denied'
          ? t('Утасны тохиргоонд энэ аппын мэдэгдлийг хаасан байна. Тохиргооноос нээгээд аппаа дахин нээнэ үү.')
          : WHY}
      </T>
      {p.error ? <ErrorNote>{p.error}</ErrorNote> : null}
      {p.status === 'denied' ? null : (
        <View style={{ marginTop: 8 }}>
          <Button
            label={p.status === 'on' ? t('Унтраах') : t('Мэдэгдэл авах')}
            kind="secondary"
            busy={p.busy}
            onPress={p.status === 'on' ? p.disable : p.enable}
          />
        </View>
      )}
    </Card>
  );
}
