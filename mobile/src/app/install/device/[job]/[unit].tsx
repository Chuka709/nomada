// Төхөөрөмж уншуулж холбох, солих (ADR-0023 §3, §5). Камергүй бол гараар.
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useCallback, useEffect, useState } from 'react';
import { View } from 'react-native';
import { type ApiError, errorText } from '@/api';
import { capabilities, Scanner } from '@/capabilities';
import { type DeviceModel, getUnit, installDevice, type InstallerUnit, listModels } from '@/install/api';
import { Choice } from '@/install/Choice';
import { checkSerial, imeiFrom, spaced } from '@/install/serial';
import { Button, Card, ErrorNote, Input, Loading, Screen, T } from '@/ui';
import { t } from '@/i18n/t';

const LAST_MODEL = 'install/last-model';
const NO_CAMERA = {
  denied: t('Камер ашиглах зөвшөөрөл өгөөгүй байна. Хөтчийн тохиргооноос зөвшөөрөх эсвэл дугаарыг гараар бичнэ үү.'),
  failed: t('Камер ажиллахгүй байна. Дугаарыг гараар бичнэ үү.'),
};

export default function DeviceForm() {
  const { job, unit: id } = useLocalSearchParams<{ job: string; unit: string }>();
  const [data, setData] = useState<{ unit: InstallerUnit; models: DeviceModel[]; model: string | null } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(() => {
    Promise.all([getUnit(job, id), listModels(), capabilities.store.get(LAST_MODEL).catch(() => null)]).then(
      ([unit, models, last]) => {
        setData({ unit, models, model: models.find((m) => m.id === last)?.id ?? null });
        setError(null);
      },
      (err: unknown) => {
        setError(errorText(err));
      },
    );
  }, [job, id]);
  useEffect(load, [load]);
  const back = { pathname: '/install/unit/[job]/[unit]', params: { job, unit: id } } as const;
  if (!data) {
    if (!error) return <Loading />;
    return (
      <Screen back={t('Төхөөрөмж')} fallback={back}>
        <ErrorNote>{error}</ErrorNote>
        <Button label={t('Дахин оролдох')} onPress={load} />
      </Screen>
    );
  }
  return <Form job={job} {...data} reload={load} />;
}

function Form({
  job,
  unit,
  models,
  model: last,
  reload,
}: {
  job: string;
  unit: InstallerUnit;
  models: DeviceModel[];
  model: string | null;
  reload: () => void;
}) {
  const router = useRouter();
  const [scanning, setScanning] = useState(true);
  const [camera, setCamera] = useState<'denied' | 'failed' | null>(null);
  const [serial, setSerial] = useState('');
  const [scanned, setScanned] = useState(false);
  const [model, setModel] = useState(last);
  const [phone, setPhone] = useState('');
  const [iccid, setIccid] = useState('');
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  /** Эргэлзээтэй ч зөв гэж баталсан дугаар. */
  const [sure, setSure] = useState<string | null>(null);
  const back = { pathname: '/install/unit/[job]/[unit]', params: { job, unit: unit.id } } as const;
  const plate = unit.plate_number ?? unit.name;
  const old = unit.device;

  if (scanning) {
    return (
      <Screen
        back={t('{0} · Уншуулах', plate)}
        fallback={back}
        footer={
          <Button
            kind="secondary"
            label={t('Гараар бичих')}
            onPress={() => {
              setScanning(false);
            }}
          />
        }
      >
        <Scanner
          onRead={(text) => {
            const imei = imeiFrom(text);
            if (!imei) return false;
            setSerial(imei);
            setScanned(true);
            setSure(null);
            setProblem(null);
            setScanning(false);
            return true;
          }}
          onFail={(reason) => {
            setCamera(reason);
            setScanning(false);
          }}
        />
        <View style={{ gap: 4 }}>
          <T size="lead">{t('Төхөөрөмжийн шошгыг хүрээнд оруулна уу')}</T>
          <T tone="muted">{t('IMEI-тэй баркод эсвэл QR. Олдмогц өөрөө уншина.')}</T>
        </View>
      </Screen>
    );
  }

  const value = serial.replace(/\s/g, '');
  const check = value ? checkSerial(value) : null;
  const doubt = check && 'doubt' in check && sure !== value ? check.doubt : null;
  const save = async () => {
    setProblem(null);
    if (!value) {
      setProblem(t('Төхөөрөмжийн дугаар оруулна уу'));
      return;
    }
    if (check && 'error' in check) {
      setProblem(check.error);
      return;
    }
    if (!model) {
      setProblem(t('Загвараа сонгоно уу'));
      return;
    }
    if (doubt) {
      setSure(value);
      return;
    }
    setBusy(true);
    try {
      await installDevice(job, unit.id, {
        device_identifier: value,
        model_id: model,
        ...(phone.trim() ? { sim_phone: phone.trim() } : {}),
        ...(iccid.trim() ? { sim_iccid: iccid.trim() } : {}),
        ...(old ? { replaces: old.id } : {}),
      });
      await capabilities.store.set(LAST_MODEL, model).catch(() => undefined);
      if (router.canGoBack()) router.back();
      else router.replace(back);
    } catch (err) {
      setProblem(errorText(err));
      setBusy(false);
      if ((err as Partial<ApiError>).code === 'device_changed') reload();
    }
  };

  return (
    <Screen
      back={t('{0} · Төхөөрөмж', plate)}
      fallback={back}
      footer={
        <>
          {problem ? <ErrorNote>{problem}</ErrorNote> : null}
          <Button label={old ? t('Салгаад шинийг холбох') : t('Холбох')} busy={busy} onPress={() => void save()} />
        </>
      }
    >
      {camera ? (
        <Card tone="warning">
          <T size="small">{NO_CAMERA[camera]}</T>
        </Card>
      ) : null}
      {old ? (
        <Card tone="warning">
          <T style={{ fontWeight: '600' }}>{t('Энэ машинд төхөөрөмж бүртгэлтэй')}</T>
          <T size="small">
            {t(
              '{0}. Шинийг холбоход энэ нь салж, дараа өөр машинд холбож болно.',
              [old.model, spaced(old.identifier)].filter(Boolean).join(' · '),
            )}
          </T>
        </Card>
      ) : null}
      <View style={{ gap: 8 }}>
        <Input
          label={t('Төхөөрөмжийн дугаар (IMEI)')}
          value={serial}
          maxLength={40}
          autoComplete="off"
          autoCapitalize="none"
          autoCorrect={false}
          onChangeText={(v) => {
            setSerial(v);
            setScanned(false);
            setProblem(null);
          }}
        />
        {scanned ? (
          <T size="small" tone="brand">
            {t('Уншлаа. Шошготой тулгана уу: {0}', spaced(value))}
          </T>
        ) : null}
        {check && 'doubt' in check ? (
          <T size="small" tone="warning" role="status">
            {check.doubt}
            {sure === value ? t('. Энэ дугаараар холбох бол дахин дарна уу') : ''}
          </T>
        ) : null}
        <Button
          kind="secondary"
          label={value ? t('Дахин уншуулах') : t('Камераар уншуулах')}
          onPress={() => {
            setCamera(null);
            setScanning(true);
          }}
        />
      </View>
      <Choice
        label={t('Загвар')}
        value={model}
        options={models.map((m) => ({ key: m.id, label: `${m.vendor} ${m.name}` }))}
        onChange={(m) => {
          setModel(m);
          setProblem(null);
        }}
      />
      <Input
        label={t('SIM-ийн утасны дугаар (заавал биш)')}
        value={phone}
        maxLength={20}
        inputMode="tel"
        autoComplete="off"
        onChangeText={setPhone}
      />
      <Input
        label={t('SIM картын ICCID (заавал биш)')}
        value={iccid}
        maxLength={30}
        autoComplete="off"
        autoCapitalize="characters"
        onChangeText={setIccid}
      />
    </Screen>
  );
}
