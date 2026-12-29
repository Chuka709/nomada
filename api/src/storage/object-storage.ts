// Объект сан (ADR-0007): зөвхөн S3 API, бүтээгдэхүүний онцлог функцгүй. Дуудлага бүр нийт хугацааны хязгаартай.
import { addAbortSignal, Readable } from 'node:stream';
import { buffer } from 'node:stream/consumers';
import {
  CreateBucketCommand,
  DeleteObjectsCommand,
  GetObjectCommand,
  ListObjectsV2Command,
  NoSuchKey,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import { Inject, Injectable, Logger, type OnModuleDestroy } from '@nestjs/common';
import { ENV } from '../config/config.module';
import type { Env } from '../config/env';

/** Объект сан хүрэхгүй эсвэл алдаа буцаасан — дуудагч 503 болгоно. */
export class StorageUnavailableError extends Error {
  constructor(options?: { cause?: unknown }) {
    super('Объект сан боломжгүй', options);
    this.name = 'StorageUnavailableError';
  }
}

/** S3 DeleteObjects-ийн нэг хүсэлтийн дээд тоо. */
const DELETE_CHUNK = 1000;

export type StorageEnv = Pick<
  Env,
  'S3_ENDPOINT' | 'S3_REGION' | 'S3_BUCKET' | 'S3_ACCESS_KEY_ID' | 'S3_SECRET_ACCESS_KEY' | 'S3_TIMEOUT_MS' | 'S3_CREATE_BUCKET'
>;

@Injectable()
export class ObjectStorage implements OnModuleDestroy {
  readonly #logger = new Logger('ObjectStorage');
  readonly #s3: S3Client;
  #bucketReady: Promise<void> | undefined;

  constructor(@Inject(ENV) private readonly env: StorageEnv) {
    this.#s3 = new S3Client({
      endpoint: env.S3_ENDPOINT,
      region: env.S3_REGION,
      forcePathStyle: true,
      credentials: { accessKeyId: env.S3_ACCESS_KEY_ID, secretAccessKey: env.S3_SECRET_ACCESS_KEY },
      maxAttempts: 2,
      // AWS-ийн шинэ checksum header-ийг бусад S3 сан бүр дэмждэггүй.
      requestChecksumCalculation: 'WHEN_REQUIRED',
      responseChecksumValidation: 'WHEN_REQUIRED',
    });
  }

  onModuleDestroy(): void {
    this.#s3.destroy();
  }

  async put(key: string, body: Buffer, contentType: string): Promise<void> {
    try {
      await this.#ensureBucket();
      await this.#s3.send(
        new PutObjectCommand({ Bucket: this.env.S3_BUCKET, Key: key, Body: body, ContentType: contentType }),
        { abortSignal: this.#deadline() },
      );
    } catch (err) {
      throw new StorageUnavailableError({ cause: err });
    }
  }

  /** Объект байхгүй бол `null`. */
  async get(key: string): Promise<Buffer | null> {
    const signal = this.#deadline();
    try {
      const res = await this.#s3.send(new GetObjectCommand({ Bucket: this.env.S3_BUCKET, Key: key }), {
        abortSignal: signal,
      });
      if (!(res.Body instanceof Readable)) throw new Error('S3 GetObject: body алга');
      return await buffer(addAbortSignal(signal, res.Body));
    } catch (err) {
      if (err instanceof NoSuchKey) return null;
      throw new StorageUnavailableError({ cause: err });
    }
  }

  /**
   * Сангийн бүртгэл устсаны дараа дуудна. Амжилтгүй бол алдаа шидэхгүй, түлхүүрийг логлоно: бүртгэлгүй объект
   * хэрэглэгчид харагдахгүй, зөвхөн зай эзэлнэ.
   */
  async removeQuietly(keys: readonly string[]): Promise<void> {
    for (let i = 0; i < keys.length; i += DELETE_CHUNK) {
      const chunk = keys.slice(i, i + DELETE_CHUNK);
      try {
        const res = await this.#s3.send(
          new DeleteObjectsCommand({
            Bucket: this.env.S3_BUCKET,
            Delete: { Objects: chunk.map((Key) => ({ Key })), Quiet: true },
          }),
          { abortSignal: this.#deadline() },
        );
        if (res.Errors?.length) throw new Error(res.Errors.map((e) => `${String(e.Key)}: ${String(e.Code)}`).join('; '));
      } catch (err) {
        this.#logger.error(`Объект устгагдсангүй (өнчин үлдэнэ): ${chunk.join(', ')} — ${String(err)}`);
      }
    }
  }

  /** Угтварын бүх түлхүүр. */
  async names(prefix: string): Promise<string[]> {
    const keys: string[] = [];
    let next: string | undefined;
    try {
      do {
        const page = await this.#s3.send(new ListObjectsV2Command({ Bucket: this.env.S3_BUCKET, Prefix: prefix, ContinuationToken: next }), { abortSignal: this.#deadline() });
        keys.push(...(page.Contents ?? []).flatMap((o) => (o.Key === undefined ? [] : [o.Key])));
        next = page.IsTruncated ? page.NextContinuationToken : undefined;
      } while (next !== undefined);
      return keys;
    } catch (err) {
      throw new StorageUnavailableError({ cause: err });
    }
  }

  /** Угтварын бүх объектыг устгаж тоог нь буцаана. Амжилтгүй бол алдаа шиднэ: дуудагч дараа дахин оролдоно. */
  async removePrefix(prefix: string): Promise<number> {
    let removed = 0;
    try {
      for (;;) {
        const page = await this.#s3.send(new ListObjectsV2Command({ Bucket: this.env.S3_BUCKET, Prefix: prefix }), { abortSignal: this.#deadline() });
        const keys = (page.Contents ?? []).flatMap((o) => (o.Key === undefined ? [] : [{ Key: o.Key }]));
        if (keys.length === 0) return removed;
        const res = await this.#s3.send(new DeleteObjectsCommand({ Bucket: this.env.S3_BUCKET, Delete: { Objects: keys, Quiet: true } }), {
          abortSignal: this.#deadline(),
        });
        if (res.Errors?.length) throw new Error(res.Errors.map((e) => `${String(e.Key)}: ${String(e.Code)}`).join('; '));
        removed += keys.length;
      }
    } catch (err) {
      throw new StorageUnavailableError({ cause: err });
    }
  }

  #deadline(): AbortSignal {
    return AbortSignal.timeout(this.env.S3_TIMEOUT_MS);
  }

  /** Local/тест: анхны бичилтээс өмнө нэг удаа. Амжилтгүй бол дараагийн бичилтэд дахин оролдоно. */
  #ensureBucket(): Promise<void> {
    if (!this.env.S3_CREATE_BUCKET) return Promise.resolve();
    this.#bucketReady ??= this.#s3
      .send(new CreateBucketCommand({ Bucket: this.env.S3_BUCKET }), { abortSignal: this.#deadline() })
      .then(
        () => undefined,
        (err: unknown) => {
          const name = err instanceof Error ? err.name : '';
          if (name === 'BucketAlreadyOwnedByYou' || name === 'BucketAlreadyExists') return;
          this.#bucketReady = undefined;
          throw err;
        },
      );
    return this.#bucketReady;
  }
}
