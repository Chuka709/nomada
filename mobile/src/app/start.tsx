// Диспетчерийн өгсөн нэг удаагийн холбоос: PIN тавих.
import { useEffect, useState } from 'react';
import { TextInput, View } from 'react-native';
import { activate, ApiError, checkInvite, type Invite } from '@/api';
import { capabilities } from '@/capabilities';
import { PIN_LENGTH, pinProblem } from '@/pin';
import { FONT, usePalette } from '@/theme';
import { Button, ErrorNote, Loading, Screen, T, Title } from '@/ui';

const messageOf = (err: unknown): string => (err instanceof ApiError ? err.message : 'Алдаа гарлаа. Дахин оролдоно уу');

export default function Start() {
  const [token] = useState(() => capabilities.inviteToken());
  const [attempt, setAttempt] = useState(0);
  const [invite, setInvite] = useState<Invite | null>(null);
  const [failure, setFailure] = useState<{ text: string; retry: boolean } | null>(null);
  const [ready, setReady] = useState<string | null>(null);
  useEffect(() => {
    if (!token) return;
    let cancelled = false;
    checkInvite(token).then(
      (i) => {
        if (!cancelled) setInvite(i);
      },
      (err: unknown) => {
        if (!cancelled) setFailure({ text: messageOf(err), retry: !(err instanceof ApiError && err.kind === 'gone') });
      },
    );
    return () => {
      cancelled = true;
    };
  }, [token, attempt]);

  const signIn = () => {
    capabilities.signIn(capabilities.lastLogin.get());
  };
  if (ready) {
    return (
      <Screen footer={<Button label="Нэвтрэх" onPress={signIn} />}>
        <View style={{ flex: 1, justifyContent: 'center', gap: 16 }}>
          <Title>PIN бэлэн боллоо</Title>
          <T>
            Нэвтрэх нэр: <T style={{ fontWeight: '600' }}>{ready}</T>
          </T>
          <T tone="muted">PIN-ээ хэнд ч бүү хэлээрэй. Диспетчер ч асуухгүй.</T>
        </View>
      </Screen>
    );
  }
  if (!token || failure) {
    return (
      <Screen
        footer={
          <>
            {failure?.retry ? (
              <Button
                label="Дахин оролдох"
                onPress={() => {
                  setFailure(null);
                  setAttempt((n) => n + 1);
                }}
              />
            ) : null}
            <Button label="PIN-тэй бол нэвтрэх" kind="secondary" onPress={signIn} />
          </>
        }
      >
        <View style={{ flex: 1, justifyContent: 'center', gap: 16 }}>
          <Title>Холбоос нээгдсэнгүй</Title>
          <T tone="muted">{failure?.text ?? 'Холбоос бүрэн биш байна. QR-ыг дахин уншуулна уу.'}</T>
        </View>
      </Screen>
    );
  }
  if (!invite) return <Loading />;
  return (
    <ChoosePin
      invite={invite}
      token={token}
      onDone={(login) => {
        capabilities.lastLogin.set(login);
        capabilities.clearInvite();
        setReady(login);
      }}
      onGone={(text) => {
        setFailure({ text, retry: false });
      }}
    />
  );
}

function ChoosePin({
  invite,
  token,
  onDone,
  onGone,
}: {
  invite: Invite;
  token: string;
  onDone: (login: string) => void;
  onGone: (text: string) => void;
}) {
  const [pin, setPin] = useState('');
  const [again, setAgain] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // Бичиж дуусмагц хэлнэ, дундуур нь биш.
  const live = pin.length === PIN_LENGTH ? pinProblem(pin, invite.login) : null;
  const differs = again.length === PIN_LENGTH && again !== pin ? 'Хоёр PIN таарахгүй байна' : null;

  const submit = () => {
    const problem = pinProblem(pin, invite.login) ?? (again === pin ? null : 'Хоёр PIN таарахгүй байна');
    setError(problem);
    if (problem) return;
    setBusy(true);
    activate(token, pin)
      .then(
        (r) => {
          onDone(r.login);
        },
        (err: unknown) => {
          if (err instanceof ApiError && err.kind === 'gone') onGone(err.message);
          else setError(messageOf(err));
        },
      )
      .finally(() => {
        setBusy(false);
      });
  };
  return (
    <Screen footer={<Button label="PIN тавих" busy={busy} onPress={submit} />}>
      <View style={{ gap: 4 }}>
        <T size="small" tone="muted">
          {invite.organization}
        </T>
        <Title>Сайн байна уу, {invite.name}</Title>
      </View>
      <T tone="muted">
        Аппад нэвтрэх 6 оронтой PIN-ээ сонгоно уу. Төрсөн өдөр, утасны дугаараас өөр тоо байвал найдвартай.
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
        label="PIN-ээ давтах"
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
