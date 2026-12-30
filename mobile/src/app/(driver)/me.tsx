import { useState } from 'react';
import { View } from 'react-native';
import { clock } from '@/dates';
import { DriverTabs } from '@/DriverTabs';
import { InstallCard } from '@/InstallCard';
import { UpdateCard } from '@/Update';
import { PushSetting } from '@/push';
import { Button, Card, ErrorNote, Row, Screen, T, Title } from '@/ui';
import { useWork } from '@/work';
import { LanguageSetting } from '@/LanguagePicker';
import { t } from '@/i18n/t';

export default function Me() {
  const { profile, items, resend } = useWork();
  const [busy, setBusy] = useState(false);
  return (
    <Screen tabs={<DriverTabs active="me" />}>
      <View style={{ gap: 4 }}>
        <Title>{profile.name}</Title>
        <T tone="muted">
          {profile.login} · {profile.organization}
        </T>
      </View>
      {items.length > 0 ? (
        <View style={{ gap: 8 }}>
          <T size="lead">{t('Илгээгдээгүй: {0}', items.length)}</T>
          {items.map((i) => (
            <Card key={i.id}>
              <T>{i.label}</T>
              <T size="small" tone="muted">
                {clock(i.occurred_at, profile.timezone)}
              </T>
              {i.problem ? (
                <T size="small" tone="danger">
                  {i.problem}
                </T>
              ) : null}
            </Card>
          ))}
          {items.some((i) => i.problem) ? (
            <T size="small" tone="muted">
              {t('Улаанаар бичсэн шалтгаан давтагдвал диспетчертээ хэлээрэй. Үйлдэл тань утсанд хадгалагдсан хэвээр.')}
            </T>
          ) : null}
          <Button
            label={t('Одоо илгээх')}
            kind="secondary"
            busy={busy}
            onPress={() => {
              setBusy(true);
              void resend().finally(() => {
                setBusy(false);
              });
            }}
          />
        </View>
      ) : (
        <Card>
          <T size="small" tone="muted">
            {t('Бүх үйлдэл илгээгдсэн')}
          </T>
        </Card>
      )}
      <PushSetting />
      <UpdateCard />
      <InstallCard />
      <LanguageSetting />
      <View style={{ marginTop: 'auto' }}>
        <SignOut unsent={items.length} />
      </View>
    </Screen>
  );
}

function SignOut({ unsent }: { unsent: number }) {
  const { signOut } = useWork();
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const go = () => {
    setBusy(true);
    setFailed(false);
    void signOut().catch(() => {
      setFailed(true);
      setBusy(false);
    });
  };
  if (asking && unsent > 0) {
    return (
      <Card tone="warning">
        <T style={{ fontWeight: '600' }}>{t('{0} үйлдэл илгээгдээгүй байна', unsent)}</T>
        <T size="small">
          {t(
            'Гарсан ч утсанд үлдэж, дахин нэвтрэхэд илгээгдэнэ. Гэхдээ iPhone удаан ашиглаагүй аппын хадгалсныг устгаж болзошгүй тул эхлээд сүлжээнд орохыг зөвлөе.',
          )}
        </T>
        {failed ? <T tone="danger">{t('Гарч чадсангүй. Сүлжээгээ шалгана уу.')}</T> : null}
        <Row>
          <Button label={t('Гарах')} kind="secondary" grow={1} busy={busy} onPress={go} />
          <Button
            label={t('Үлдэх')}
            grow={1.4}
            onPress={() => {
              setAsking(false);
            }}
          />
        </Row>
      </Card>
    );
  }
  return (
    <View style={{ gap: 12 }}>
      {failed ? <ErrorNote>{t('Гарч чадсангүй. Сүлжээгээ шалгаад дахин оролдоно уу.')}</ErrorNote> : null}
      <Button
        label={t('Гарах')}
        kind="secondary"
        busy={busy}
        onPress={() => {
          if (unsent > 0) setAsking(true);
          else go();
        }}
      />
    </View>
  );
}
