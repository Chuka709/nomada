'use client';
/* eslint-disable @next/next/no-img-element -- зураг session cookie-той proxy-гоор ирдэг, илгээхдээ багасгасан: next/image-ийн optimizer хэрэггүй */
// Цэг, машины зураг: жижиг зургууд, нэмэх (олон файл, утсанд камер), дарж томруулах, устгах.
import { t } from '@/i18n/t';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { GeofencesError } from '@/geofences/geofence-api';
import { toLogin } from '@/shell/to-login';
import { PhotoViewer } from '@/ui/PhotoViewer';
import { TenantBlockedError } from '@/units/load-states';
import {
  addPhoto,
  deletePhoto,
  listPhotos,
  MAX_PHOTOS,
  type Photo,
  type PhotoOwner,
  photoUrl,
  shrink,
} from './photos-api';

const messageOf = (err: unknown): string => {
  if (err instanceof GeofencesError) {
    if (err.status === 401) toLogin();
    if (err.status === 503) return t('Зургийн сан түр ажиллахгүй байна. Дараа дахин оролдоно уу');
    return err.message;
  }
  return err instanceof TenantBlockedError
    ? t('Байгууллагын эрх хаагдсан байна')
    : t('Алдаа гарлаа. Дахин оролдоно уу');
};

export function Photos({
  kind,
  id,
  name,
  canEdit,
  limit = MAX_PHOTOS,
}: PhotoOwner & {
  name: string;
  canEdit: boolean;
  /** Жагсаалтад харуулах тоо; бусдыг нь томруулах цонхонд гүйлгэж үзнэ. */
  limit?: number;
}) {
  const of = useMemo(() => ({ kind, id }), [kind, id]);
  const [photos, setPhotos] = useState<Photo[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [progress, setProgress] = useState<string | null>(null);
  const [viewing, setViewing] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);

  useEffect(() => {
    let cancelled = false;
    listPhotos(of).then(
      (l) => {
        if (!cancelled) setPhotos(l);
      },
      (err: unknown) => {
        if (!cancelled) setError(messageOf(err));
      },
    );
    return () => {
      cancelled = true;
    };
  }, [of]);

  const add = async (files: File[]) => {
    const room = MAX_PHOTOS - (photos?.length ?? 0);
    const problems: string[] = [];
    if (files.length > room)
      problems.push(t('{0} хүртэл зураг оруулна: эхний {1}-г нэмлээ', String(MAX_PHOTOS), String(room)));
    const list = files.slice(0, room);
    setError(null);
    for (const [i, f] of list.entries()) {
      setProgress(
        list.length > 1 ? t('Илгээж байна {0}/{1}…', String(i + 1), String(list.length)) : t('Илгээж байна…'),
      );
      try {
        const made = await addPhoto(of, await shrink(f));
        setPhotos((p) => [...(p ?? []), made]);
      } catch (err) {
        problems.push(messageOf(err));
        // Файлын өөрийн алдаа (status 0-ээс бусад нь сервер, эрх, хязгаар) биш бол үлдсэнийг оролдохгүй.
        if (!(err instanceof GeofencesError) || err.status !== 0) break;
      }
    }
    setProgress(null);
    if (problems.length > 0) setError(problems.join('. '));
  };

  const index = photos?.findIndex((p) => p.id === viewing) ?? -1;
  const close = useCallback(() => {
    setViewing(null);
  }, []);
  const remove = async (id: string): Promise<void> => {
    await deletePhoto(of, id);
    const rest = (photos ?? []).filter((p) => p.id !== id);
    setPhotos(rest);
    setViewing(rest[Math.min(index, rest.length - 1)]?.id ?? null);
  };
  if (photos?.length === 0 && !canEdit) return null;
  return (
    <div className="photos">
      {photos && photos.length > 0 && (
        <ul className="photos__grid">
          {photos.slice(0, limit).map((p, i) => (
            <li key={p.id}>
              <button
                type="button"
                aria-label={t('{0}: зураг {1}-г томруулах', name, String(i + 1))}
                onClick={() => {
                  setViewing(p.id);
                }}
              >
                <img src={photoUrl(of, p.id)} alt="" loading="lazy" decoding="async" />
                {i === limit - 1 && photos.length > limit && (
                  <span className="photos__more nm-num">+{photos.length - limit}</span>
                )}
              </button>
            </li>
          ))}
        </ul>
      )}
      {canEdit && photos && photos.length < MAX_PHOTOS && (
        <>
          <input
            ref={input}
            type="file"
            accept="image/jpeg,image/png,image/webp"
            multiple
            hidden
            onChange={(e) => {
              const files = [...(e.target.files ?? [])];
              // Ижил файлыг дахин сонгоход ч `change` ирнэ.
              e.target.value = '';
              if (files.length > 0) void add(files);
            }}
          />
          <button
            type="button"
            className="nm-btn nm-btn--secondary nm-btn--sm"
            disabled={progress !== null}
            onClick={() => input.current?.click()}
          >
            {progress ?? t('Зураг нэмэх')}
          </button>
        </>
      )}
      {error && (
        <p className="nm-field__error" role="alert">
          {error}
        </p>
      )}
      {photos && index >= 0 && (
        <PhotoViewer
          photos={photos.map((p) => ({ id: p.id, src: photoUrl(of, p.id) }))}
          index={index}
          name={name}
          onClose={close}
          onShow={setViewing}
          onError={messageOf}
          {...(canEdit && { remove })}
        />
      )}
    </div>
  );
}
