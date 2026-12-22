'use client';
/* eslint-disable @next/next/no-img-element -- зураг session cookie-той proxy-гоор ирдэг, илгээхдээ багасгасан: next/image-ийн optimizer хэрэггүй */
// Цэгийн зураг: жижиг зургууд, нэмэх (олон файл, утсанд камер), дарж томруулах, устгах.
import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { GeofencesError } from '@/geofences/geofence-api';
import { toLogin } from '@/shell/to-login';
import { useModal } from '@/ui/use-modal';
import { TenantBlockedError } from '@/units/load-states';
import { addPhoto, deletePhoto, listPhotos, MAX_PHOTOS, type Photo, photoUrl, shrink } from './photos-api';

const messageOf = (err: unknown): string => {
  if (err instanceof GeofencesError) {
    if (err.status === 401) toLogin();
    if (err.status === 503) return 'Зургийн сан түр ажиллахгүй байна. Дараа дахин оролдоно уу';
    return err.message;
  }
  return err instanceof TenantBlockedError ? 'Байгууллагын эрх хаагдсан байна' : 'Алдаа гарлаа. Дахин оролдоно уу';
};

export function PlacePhotos({ placeId, name, canEdit }: { placeId: string; name: string; canEdit: boolean }) {
  const [photos, setPhotos] = useState<Photo[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [progress, setProgress] = useState<string | null>(null);
  const [viewing, setViewing] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);

  useEffect(() => {
    let cancelled = false;
    listPhotos(placeId).then(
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
  }, [placeId]);

  const add = async (files: File[]) => {
    const room = MAX_PHOTOS - (photos?.length ?? 0);
    const problems: string[] = [];
    if (files.length > room)
      problems.push(`Нэг цэгт ${String(MAX_PHOTOS)} хүртэл зураг: эхний ${String(room)}-г нэмлээ`);
    const list = files.slice(0, room);
    setError(null);
    for (const [i, f] of list.entries()) {
      setProgress(list.length > 1 ? `Илгээж байна ${String(i + 1)}/${String(list.length)}…` : 'Илгээж байна…');
      try {
        const made = await addPhoto(placeId, await shrink(f));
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
  if (photos?.length === 0 && !canEdit) return null;
  return (
    <div className="photos">
      {photos && photos.length > 0 && (
        <ul className="photos__grid">
          {photos.map((p, i) => (
            <li key={p.id}>
              <button
                type="button"
                aria-label={`${name}: зураг ${String(i + 1)}-г томруулах`}
                onClick={() => {
                  setViewing(p.id);
                }}
              >
                <img src={photoUrl(placeId, p.id)} alt="" loading="lazy" decoding="async" />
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
            {progress ?? 'Зураг нэмэх'}
          </button>
        </>
      )}
      {error && (
        <p className="nm-field__error" role="alert">
          {error}
        </p>
      )}
      {photos && index >= 0 && (
        <Viewer
          photos={photos}
          index={index}
          placeId={placeId}
          name={name}
          canEdit={canEdit}
          onClose={close}
          onShow={setViewing}
          onDeleted={(id) => {
            const rest = photos.filter((p) => p.id !== id);
            setPhotos(rest);
            setViewing(rest[Math.min(index, rest.length - 1)]?.id ?? null);
          }}
        />
      )}
    </div>
  );
}

function Viewer({
  photos,
  index,
  placeId,
  name,
  canEdit,
  onClose,
  onShow,
  onDeleted,
}: {
  photos: readonly Photo[];
  index: number;
  placeId: string;
  name: string;
  canEdit: boolean;
  onClose: () => void;
  onShow: (id: string) => void;
  onDeleted: (id: string) => void;
}) {
  const ref = useModal(onClose);
  const closeButton = useRef<HTMLButtonElement>(null);
  // showModal() эхний товчийг («Устгах») фокуслодог: Enter-ээр санамсаргүй устгахаас сэргийлнэ.
  useEffect(() => {
    closeButton.current?.focus();
  }, []);
  const titleId = useId();
  const [confirming, setConfirming] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const photo = photos[index];
  if (!photo) return null;
  const go = (step: number) => {
    const next = photos[index + step];
    if (!next || busy) return;
    setConfirming(null);
    setError(null);
    onShow(next.id);
  };
  const asking = confirming === photo.id;
  return (
    <dialog
      ref={ref}
      className="nm-dialog photo-view"
      aria-labelledby={titleId}
      onKeyDown={(e) => {
        if (e.key === 'ArrowLeft') go(-1);
        if (e.key === 'ArrowRight') go(1);
      }}
    >
      <h2 className="photo-view__title" id={titleId}>
        {name}
        <span className="nm-muted nm-num">
          {index + 1} / {photos.length}
        </span>
      </h2>
      <img key={photo.id} src={photoUrl(placeId, photo.id)} alt={`${name}: зураг ${String(index + 1)}`} />
      {error && (
        <p className="nm-field__error photo-view__error" role="alert">
          {error}
        </p>
      )}
      <div className="nm-dialog__footer photo-view__foot">
        {canEdit && (
          <button
            type="button"
            className={`nm-btn nm-btn--sm ${asking ? 'nm-btn--danger' : 'nm-btn--ghost geo__del'}`}
            disabled={busy}
            onClick={() => {
              if (!asking) {
                setConfirming(photo.id);
                return;
              }
              setBusy(true);
              setError(null);
              deletePhoto(placeId, photo.id)
                .then(
                  () => {
                    onDeleted(photo.id);
                  },
                  (err: unknown) => {
                    setError(messageOf(err));
                  },
                )
                .finally(() => {
                  setBusy(false);
                });
            }}
          >
            {busy ? 'Устгаж байна…' : asking ? 'Тийм, устга' : 'Устгах'}
          </button>
        )}
        <span className="photo-view__gap" />
        {photos.length > 1 && (
          <>
            <button
              type="button"
              className="nm-btn nm-btn--secondary nm-btn--sm"
              disabled={index === 0}
              onClick={() => {
                go(-1);
              }}
            >
              Өмнөх
            </button>
            <button
              type="button"
              className="nm-btn nm-btn--secondary nm-btn--sm"
              disabled={index === photos.length - 1}
              onClick={() => {
                go(1);
              }}
            >
              Дараах
            </button>
          </>
        )}
        <button ref={closeButton} type="button" className="nm-btn nm-btn--primary nm-btn--sm" onClick={onClose}>
          Хаах
        </button>
      </div>
    </dialog>
  );
}
