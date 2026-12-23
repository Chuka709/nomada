import { ServiceUnavailableException } from '@nestjs/common';
import { StorageUnavailableError } from './object-storage';

/** `storage.put(…).catch(unavailable)`: сан унтарсан бол 503. */
export function unavailable(err: unknown): never {
  if (err instanceof StorageUnavailableError) throw new ServiceUnavailableException('Объект сан боломжгүй', { cause: err });
  throw err;
}
