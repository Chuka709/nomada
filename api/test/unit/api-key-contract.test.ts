// Гэрээний `x-api-key-scope` нь `@AllowApiKey`-тэй яг таарна: хөгжүүлэгчийн баримт (`/developers`) түүнээс үүсдэг.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { API_KEY_SCOPES } from '../../src/auth/api-key';
import { declaredRoutes } from '../int/helpers/routes';

function documented(): Record<string, string> {
  const lines = readFileSync(join(__dirname, '../../../schemas/openapi/v1/openapi.yaml'), 'utf8').split('\n');
  const out: Record<string, string> = {};
  let path = '';
  let method = '';
  for (const l of lines) {
    path = /^ {2}(\/\S*):$/.exec(l)?.[1] ?? path;
    method = /^ {4}(get|post|put|patch|delete):$/.exec(l)?.[1] ?? method;
    const scope = /^ {6}x-api-key-scope: (\S+)$/.exec(l)?.[1];
    if (scope) out[`${method.toUpperCase()} /v1${path.replace(/\{(\w+)\}/g, ':$1')}`] = scope;
  }
  return out;
}

it('түлхүүрт нээлттэй endpoint бүр гэрээнд ижил scope-той', () => {
  const open = Object.fromEntries(declaredRoutes().flatMap((r) => (r.keyScope ? [[`${r.method} ${r.path}`, r.keyScope]] : [])));
  expect(documented()).toEqual(open);
  expect(new Set(Object.values(open))).toEqual(new Set(API_KEY_SCOPES));
});
