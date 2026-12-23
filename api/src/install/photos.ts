import { NotFoundException, StreamableFile } from '@nestjs/common';
import type { ImageType } from '../common/image';
import { unavailable } from '../storage/http';
import type { ObjectStorage } from '../storage/object-storage';

/** Байрлал (заавал), холболт, улсын дугаар. */
export const PHOTO_KINDS = ['placement', 'wiring', 'plate'] as const;
export type PhotoKind = (typeof PHOTO_KINDS)[number];

export const installationPhotoKey = (tenant: string, job: string, photo: string): string =>
  `t/${tenant}/installations/${job}/${photo}`;

/** Дуудагч эрхийг шалгасан байна. */
export async function sendPhoto(
  storage: ObjectStorage,
  key: string,
  type: ImageType,
  res: { header(name: string, value: string): unknown },
): Promise<StreamableFile> {
  const file = await storage.get(key).catch(unavailable);
  if (!file) throw new NotFoundException();
  res.header('Content-Disposition', 'inline');
  return new StreamableFile(file, { type, length: file.length });
}
