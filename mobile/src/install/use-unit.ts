// Нэг машины байдал: шалгалтыг автоматаар шинэчилнэ. Өөрчлөлтийн үеэр ирсэн хуучин хариу шинийг дарахгүй.
import { useFocusEffect } from 'expo-router';
import { useCallback, useRef, useState } from 'react';
import { ApiError } from '@/api';
import { capabilities } from '@/capabilities';
import { getUnit, type InstallerUnit } from './api';
import { waitedMin } from './checks';
import { t } from '@/i18n/t';

const FAST_MS = 5_000;
const SLOW_MS = 20_000;

const asError = (err: unknown): ApiError =>
  err instanceof ApiError ? err : new ApiError('server', t('Алдаа гарлаа. Дахин оролдоно уу'));

export interface UnitState {
  unit: InstallerUnit | null;
  error: ApiError | null;
  load: () => Promise<void>;
  /** Өөрчлөлт хийж, хариуг нь харуулна. Алдааг дамжуулна. */
  change: (run: () => Promise<InstallerUnit>) => Promise<InstallerUnit>;
}

export function useUnit(job: string, id: string): UnitState {
  const [unit, setUnit] = useState<InstallerUnit | null>(null);
  const [error, setError] = useState<ApiError | null>(null);
  const epoch = useRef(0);
  const load = useCallback(async () => {
    const mine = ++epoch.current;
    try {
      const u = await getUnit(job, id);
      if (mine !== epoch.current) return;
      setUnit(u);
      setError(null);
    } catch (err) {
      if (mine === epoch.current) setError(asError(err));
    }
  }, [job, id]);
  const change = useCallback(async (run: () => Promise<InstallerUnit>) => {
    epoch.current++;
    try {
      const u = await run();
      setUnit(u);
      setError(null);
      return u;
    } finally {
      epoch.current++;
    }
  }, []);

  // Шалгалт бүрэн болсны дараа ч хүчдэл, мессеж шинэчлэгдсээр байна, зөвхөн удаан.
  const slow = !unit?.checks || unit.checks.complete || unit.finished_at !== null || waitedMin(unit.checks) >= 10;
  // Нээлттэй дэлгэцэд л асууна: төхөөрөмж уншуулах хуудас дээр нь гарахад зогсож, буцаж ирэхэд шууд шинэчилнэ.
  useFocusEffect(
    useCallback(() => {
      void load();
      return capabilities.onWake(() => void load());
    }, [load]),
  );
  useFocusEffect(
    useCallback(() => {
      let live = true;
      const every = slow ? SLOW_MS : FAST_MS;
      const tick = async () => {
        if (capabilities.visible()) await load();
        if (live) timer = setTimeout(() => void tick(), every);
      };
      let timer = setTimeout(() => void tick(), every);
      return () => {
        live = false;
        clearTimeout(timer);
      };
    }, [load, slow]),
  );
  return { unit, error, load, change };
}
