// Жишээ хүсэлт, хариу: local туршилтын байгууллагаас авсан, зохиомол өгөгдөл. Хариу гэрээтэй таарахыг
// `test/api-docs.test.ts` шалгана.
import type { Call } from './samples';
import data from './examples.json';

export type Example = Pick<Call, 'params' | 'query' | 'body' | 'file'> & { response?: unknown };
export const EXAMPLES: Partial<Record<string, Example>> = data;
