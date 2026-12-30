'use client';
import { t } from '@/i18n/t';
import { useCallback, useState } from 'react';
import { GeofencesError } from '@/geofences/geofence-api';
import { toLogin } from '@/shell/to-login';
import { type TenantBlock, TenantBlockedError } from '@/units/load-states';

/** Тохиргооны хуудсуудын нийтлэг алдаа: гацсан байгууллага, дууссан нэвтрэлт, хүний үгтэй текст. */
export function useSettingsErrors(): { block: TenantBlock | null; handle: (err: unknown) => string } {
  const [block, setBlock] = useState<TenantBlock | null>(null);
  const handle = useCallback((err: unknown): string => {
    if (err instanceof TenantBlockedError) {
      setBlock(err.block);
      return '';
    }
    if (err instanceof GeofencesError) {
      if (err.status === 401) toLogin();
      return err.message;
    }
    return t('Алдаа гарлаа. Дахин оролдоно уу');
  }, []);
  return { block, handle };
}
