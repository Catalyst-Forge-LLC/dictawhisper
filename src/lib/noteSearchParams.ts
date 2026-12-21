import type { EntryPageOptions } from './journalIndexLib.ts';
import { parseMayDoFilter, parseMayDoStatusSet } from './mayDoLib.ts';

function queryList(value: unknown): string[] {
  if (Array.isArray(value)) return value.flatMap(queryList);
  return typeof value === 'string' && value.trim() ? [value.trim()] : [];
}

export function queryFlag(value: unknown): boolean {
  return value === '1' || value === 'true' || value === true;
}

export function noteSearchOptions(query: Record<string, unknown>): EntryPageOptions {
  const value = (key: string) => typeof query[key] === 'string' ? query[key] as string : '';
  const mode = value('mode').trim();
  const sort = value('sort').trim();
  const folder = value('folder');
  const limit = Number(query.limit);
  return {
    query: value('q'),
    tags: queryList(query.tag),
    since: value('since').trim() || undefined,
    until: value('until').trim() || undefined,
    year: value('year').trim() || undefined,
    month: value('month').trim() || undefined,
    mode: mode === 'lex' || mode === 'semantic' || mode === 'hybrid' ? mode : undefined,
    sort: sort === 'recent' || sort === 'oldest' || sort === 'relevance' ? sort : undefined,
    folder: folder === 'active' || folder === 'unfiled' || folder === 'holding' ? folder : undefined,
    limit: Number.isFinite(limit) ? limit : undefined,
    unreadable: queryFlag(query.unreadable),
    starred: queryFlag(query.starred),
    attention: queryFlag(query.attention),
    mayDos: parseMayDoStatusSet(query.mayDoStatus) || parseMayDoFilter(query.mayDos),
  };
}
