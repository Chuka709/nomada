// Төхөөрөмжийг тохируулах заавар: командыг хуулж, төхөөрөмжийн SIM рүү мессежээр илгээнэ. Апп өөрөө илгээхгүй.
import { type Href, useLocalSearchParams } from 'expo-router';
import { useCallback, useEffect, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { errorText } from '@/api';
import { capabilities } from '@/capabilities';
import { type DeviceSetup, getSetup } from '@/install/api';
import { readyCommand, stepTitle, validApn } from '@/install/setup';
import { usePalette } from '@/theme';
import { Button, Card, ErrorNote, Input, Loading, Screen, T } from '@/ui';
import { t } from '@/i18n/t';

/** Нэг оператортой олон машинд дараалан ажиллахад дахин бичихгүй. */
const LAST_APN = 'install/last-apn';

export default function SetupGuide() {
  const { model, job, unit, phone } = useLocalSearchParams<{
    model: string;
    job?: string;
    unit?: string;
    phone?: string;
  }>();
  const [setup, setSetup] = useState<DeviceSetup | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [apn, setApn] = useState('');
  const load = useCallback(() => {
    getSetup(model).then(
      (v) => {
        setSetup(v);
        setError(null);
      },
      (err: unknown) => {
        setError(errorText(err));
      },
    );
  }, [model]);
  useEffect(load, [load]);
  useEffect(() => {
    capabilities.store.get(LAST_APN).then(
      (v) => {
        if (typeof v === 'string') setApn((now) => now || v);
      },
      () => undefined,
    );
  }, []);
  const back: Href = job && unit ? { pathname: '/install/unit/[job]/[unit]', params: { job, unit } } : '/install/jobs';
  if (!setup) {
    if (!error) return <Loading />;
    return (
      <Screen back={t('Тохируулах заавар')} fallback={back}>
        <ErrorNote>{error}</ErrorNote>
        <Button label={t('Дахин оролдох')} onPress={load} />
      </Screen>
    );
  }
  const { server, steps } = setup;
  const address = server.host ?? server.ip;
  return (
    <Screen back={setup.model} fallback={back}>
      <View style={{ gap: 4 }}>
        <T size="small" tone="muted">
          {t('Серверийн хаяг, порт')}
        </T>
        <T selectable size="lead">
          {address ? `${address} : ${server.port}` : t('Порт {0}', server.port)}
        </T>
        {server.host && server.ip ? (
          <T selectable size="small" tone="muted">
            {t('IP хаяг {0}', server.ip)}
          </T>
        ) : null}
        {address ? null : (
          <T size="small" tone="warning">
            {t('Серверийн хаяг тохируулаагүй байна. Ажил өгсөн хүндээ хэлнэ үү.')}
          </T>
        )}
      </View>
      {steps.length === 0 ? (
        <T>
          {t('Энэ загварын командыг хараахан оруулаагүй. Дээрх хаяг, портыг үйлдвэрлэгчийн зааврын дагуу бичнэ үү.')}
        </T>
      ) : (
        <>
          <T>
            {phone
              ? t(
                  'Командуудыг төхөөрөмж дэх SIM {0} руу дарааллаар нь мессежээр илгээнэ. Хариу ирсний дараа дараагийнхыг илгээнэ.',
                  phone,
                )
              : t(
                  'Командуудыг төхөөрөмж дэх SIM-ийн дугаар руу дарааллаар нь мессежээр илгээнэ. Хариу ирсний дараа дараагийнхыг илгээнэ.',
                )}
          </T>
          <View style={{ gap: 6 }}>
            <Input
              label={t('Операторын APN')}
              value={apn}
              maxLength={63}
              autoComplete="off"
              autoCapitalize="none"
              autoCorrect={false}
              onChangeText={(v) => {
                setApn(v);
                if (validApn(v)) void capabilities.store.set(LAST_APN, v.trim()).catch(() => undefined);
              }}
            />
            {apn.trim() && !validApn(apn) ? (
              <T size="small" tone="danger" role="status">
                {t('Латин үсэг, тоо, цэг, зураас')}
              </T>
            ) : null}
          </View>
          <View role="list" style={{ gap: 20 }}>
            {steps.map((s, i) => (
              <Step key={s.key} n={i + 1} title={stepTitle(s.key)} command={s.command} apn={apn} />
            ))}
          </View>
          {setup.leading_spaces > 0 ? (
            <T size="small" tone="muted">
              {t(
                'Команд {0} хоосон зайгаар эхэлнэ. Илгээхийн өмнө мессежид зай нь үлдсэн эсэхийг шалгаарай. SMS-ийн нэвтрэх нэр, нууц үг тавьсан бол зайн оронд «нэр нууц үг » гэж бичнэ.',
                setup.leading_spaces,
              )}
            </T>
          ) : null}
          {setup.factory_password ? (
            <T size="small" tone="muted">
              {t('Командад үйлдвэрийн нууц үг {0} орсон. Сольсон бол өөрийнхөөр нь бичнэ.', setup.factory_password)}
            </T>
          ) : null}
          {setup.confirmed ? null : (
            <Card>
              <T size="small">
                {t('Командыг нийтийн баримтаас авсан. Төхөөрөмж хариу өгөхгүй бол үйлдвэрлэгчийн зааврыг үзнэ үү.')}
              </T>
            </Card>
          )}
        </>
      )}
    </Screen>
  );
}

function Step({ n, title, command, apn }: { n: number; title: string; command: string | null; apn: string }) {
  const c = usePalette();
  /** Сүүлд хуулсан бичвэр: APN өөрчлөгдвөл «Хуулсан» хүчингүй. */
  const [copied, setCopied] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const ready = readyCommand(command, apn);
  return (
    <View role="listitem" style={{ gap: 8 }}>
      <T style={{ fontWeight: '600' }}>
        {n}. {title}
      </T>
      {command === null ? (
        <T size="small" tone="muted">
          {t('Серверийн хаяг тохируулаагүй тул команд бэлэн биш')}
        </T>
      ) : (
        <>
          <View style={[styles.command, { backgroundColor: c.sunken }]}>
            <T selectable tone={ready === null ? 'muted' : 'ink'} style={styles.code}>
              {ready ?? command.replace('{apn}', 'APN')}
            </T>
          </View>
          {ready === null ? (
            <T size="small" tone="muted">
              {t('Эхлээд APN-ээ бичнэ үү')}
            </T>
          ) : (
            <Button
              kind="secondary"
              label={copied === ready ? t('Хуулсан') : t('Хуулах')}
              onPress={() => {
                capabilities.copy(ready).then(
                  () => {
                    setCopied(ready);
                    setFailed(false);
                  },
                  () => {
                    setFailed(true);
                  },
                );
              }}
            />
          )}
          {failed ? <ErrorNote>{t('Хуулж чадсангүй. Командыг удаан дарж сонгоод хуулна уу')}</ErrorNote> : null}
        </>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  command: { padding: 14, borderRadius: 10 },
  code: { fontVariant: ['tabular-nums'] },
});
