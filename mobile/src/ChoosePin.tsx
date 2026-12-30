// Холбоосоор нээсэн хүн 6 оронтой PIN-ээ тавина: жолооч, суурилуулагч ижил.
import { useState } from 'react';
import { TextInput, View } from 'react-native';
import { ApiError, errorText } from '@/api';
import { PIN_LENGTH, pinProblem } from '@/pin';
import { FONT, usePalette } from '@/theme';
import { Button, ErrorNote, Screen, T, Title } from '@/ui';
import { LanguagePicker } from '@/LanguagePicker';
import { t } from '@/i18n/t';

export function ChoosePin({
  invite,
  submitPin,
  onDone,
  onGone,
}: {
  invite: { name: string; organization: string; login: string };
  submitPin: (pin: string) => Promise<{ login: string }>;
  onDone: (login: string) => void;
  onGone: (text: string) => void;
}) {
  const [pin, setPin] = useState('');
  const [again, setAgain] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // Бичиж дуусмагц хэлнэ, дундуур нь биш.
  const live = pin.length === PIN_LENGTH ? pinProblem(pin, invite.login) : null;
  const differs = again.length === PIN_LENGTH && again !== pin ? t('Хоёр PIN таарахгүй байна') : null;

  const submit = () => {
    const problem = pinProblem(pin, invite.login) ?? (again === pin ? null : t('Хоёр PIN таарахгүй байна'));
    setError(problem);
    if (problem) return;
    setBusy(true);
    submitPin(pin)
      .then(
        (r) => {
          onDone(r.login);
        },
        (err: unknown) => {
          if (err instanceof ApiError && err.kind === 'gone') onGone(err.message);
          else setError(errorText(err));
        },
      )
      .finally(() => {
        setBusy(false);
      });
  };
  return (
    <Screen footer={<Button label={t('PIN тавих')} busy={busy} onPress={submit} />}>
      <LanguagePicker />
      <View style={{ gap: 4 }}>
        <T size="small" tone="muted">
          {invite.organization}
        </T>
        <Title>{t('Сайн байна уу, {0}', invite.name)}</Title>
      </View>
      <T tone="muted">
        {t('Аппад нэвтрэх 6 оронтой PIN-ээ сонгоно уу. Төрсөн өдөр, утасны дугаараас өөр тоо байвал найдвартай.')}
      </T>
      <PinField
        label="PIN"
        value={pin}
        problem={live}
        autoFocus
        onChange={(v) => {
          setPin(v);
          setError(null);
        }}
      />
      <PinField
        label={t('PIN-ээ давтах')}
        value={again}
        problem={differs}
        onChange={(v) => {
          setAgain(v);
          setError(null);
        }}
        onSubmit={submit}
      />
      {error && error !== live && error !== differs ? <ErrorNote>{error}</ErrorNote> : null}
    </Screen>
  );
}

function PinField({
  label,
  value,
  problem,
  autoFocus = false,
  onChange,
  onSubmit,
}: {
  label: string;
  value: string;
  problem: string | null;
  autoFocus?: boolean;
  onChange: (v: string) => void;
  onSubmit?: () => void;
}) {
  const c = usePalette();
  const [focused, setFocused] = useState(false);
  return (
    <View style={{ gap: 6 }}>
      <T size="small" style={{ fontWeight: '600' }}>
        {label}
      </T>
      <TextInput
        aria-label={label}
        value={value}
        onChangeText={(v) => {
          onChange(v.replace(/\D/g, '').slice(0, PIN_LENGTH));
        }}
        onSubmitEditing={onSubmit}
        inputMode="numeric"
        autoComplete="new-password"
        secureTextEntry
        autoFocus={autoFocus}
        maxLength={PIN_LENGTH}
        onFocus={() => {
          setFocused(true);
        }}
        onBlur={() => {
          setFocused(false);
        }}
        style={{
          height: 60,
          paddingHorizontal: 16,
          borderWidth: focused ? 2 : 1,
          borderColor: problem ? c.danger : focused ? c.brand : c.borderStrong,
          borderRadius: 10,
          color: c.ink,
          backgroundColor: c.surface,
          fontFamily: FONT,
          fontSize: 28,
          letterSpacing: 14,
          textAlign: 'center',
          // Хөтчийн `outline: auto` нь өргөн 0 үед ч зурагддаг.
          outlineStyle: 'solid',
          outlineWidth: 0,
        }}
      />
      {problem ? (
        <T size="small" tone="danger" role="alert">
          {problem}
        </T>
      ) : null}
    </View>
  );
}
