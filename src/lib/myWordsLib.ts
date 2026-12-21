import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { config } from '../config.ts';
import {
  MY_WORD_ALIAS_LIMIT, MY_WORD_ENTRY_LIMIT, MY_WORD_LENGTH_LIMIT, myWordKey,
  type MyWordEntry, type MyWordsSnapshot,
} from '../shared/myWords.ts';

const uuid = z.string().uuid();
const revision = z.union([z.literal('empty'), uuid]);
const spelling = z.string().trim().min(1).max(MY_WORD_LENGTH_LIMIT).refine(value => {
  const key = myWordKey(value);
  return !!key && key.split(' ').length <= 6 && !/[\p{Cc}\p{Zl}\p{Zp}]/u.test(value);
});
const term = z.object({
  spelling,
  aliases: z.array(spelling).max(MY_WORD_ALIAS_LIMIT),
}).strict();
const entry = term.extend({ id: uuid });
const changeSchema = z.discriminatedUnion('action', [
  z.object({
    action: z.literal('save'),
    revision,
    word: term.extend({ id: uuid.optional(), aliases: z.array(spelling).max(MY_WORD_ALIAS_LIMIT).default([]) }),
  }).strict(),
  z.object({ action: z.literal('remove'), revision, id: uuid }).strict(),
]);
const storedSchema = z.object({
  version: z.literal(1),
  revision: uuid,
  entries: z.array(entry).max(MY_WORD_ENTRY_LIMIT),
});

export class MyWordsError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.name = 'MyWordsError';
    this.status = status;
  }
}

function glossaryPath() {
  return path.join(path.dirname(config.journal.index), '.dictawhisper', 'my-words.json');
}

function conflicts(entries: MyWordEntry[]) {
  const owners = new Map<string, MyWordEntry>();
  for (const word of entries) {
    for (const name of [word.spelling, ...word.aliases]) {
      const key = myWordKey(name);
      const existing = owners.get(key);
      if (existing && existing.id !== word.id) return existing;
      owners.set(key, word);
    }
  }
  return null;
}

function read(file: string): MyWordsSnapshot {
  let data: ReturnType<typeof storedSchema.parse>;
  try {
    data = storedSchema.parse(JSON.parse(fs.readFileSync(file, 'utf8')));
    if (new Set(data.entries.map(word => word.id)).size !== data.entries.length || conflicts(data.entries)) {
      throw new Error('Invalid glossary entries');
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { revision: 'empty', entries: [] };
    throw new MyWordsError(500, 'My Words could not be read. Its saved entries were kept.');
  }
  return { revision: data.revision, entries: data.entries };
}

export function readMyWords() {
  return read(glossaryPath());
}

/** An unavailable glossary should not block word search or recording. */
export function readMyWordsEntriesForUse(): MyWordEntry[] {
  try { return readMyWords().entries; }
  catch { return []; }
}

function exactKey(value: string) {
  return value.normalize('NFKC').trim().replace(/\s+/g, ' ').toLowerCase();
}

function normalizedEntry(input: z.infer<typeof term>, id: string): MyWordEntry {
  const seen = new Set([exactKey(input.spelling)]);
  const aliases = input.aliases.filter(value => {
    const key = exactKey(value);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  return { id, spelling: input.spelling, aliases };
}

function write(file: string, snapshot: MyWordsSnapshot) {
  const temporary = file + '.' + randomUUID() + '.tmp';
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(temporary, JSON.stringify({ version: 1, ...snapshot }, null, 2) + '\n', { flag: 'wx' });
    fs.renameSync(temporary, file);
  } catch {
    throw new MyWordsError(500, 'My Words could not be saved. Try again after checking journal storage.');
  } finally {
    if (fs.existsSync(temporary)) {
      try { fs.unlinkSync(temporary); } catch { /* Preserve the acknowledged glossary if cleanup fails. */ }
    }
  }
}

/** The read, revision comparison and replacement run synchronously in one server turn. */
export function updateMyWords(input: unknown): MyWordsSnapshot {
  const parsed = changeSchema.safeParse(input);
  if (!parsed.success) {
    throw new MyWordsError(400, 'Use a spelling and up to eight aliases. Each can contain up to six words and 80 characters.');
  }
  const change = parsed.data;
  const file = glossaryPath();
  const before = read(file);
  if (change.revision !== before.revision) {
    throw new MyWordsError(409, 'My Words changed since you opened it. Refresh the list before saving.');
  }
  const id = change.action === 'remove' ? change.id : change.word.id;
  const old = id ? before.entries.find(word => word.id === id) : undefined;
  if (id && !old) throw new MyWordsError(404, 'This word is no longer in your glossary.');
  const entries = before.entries.filter(word => word.id !== id);
  if (change.action === 'save') {
    if (entries.length >= MY_WORD_ENTRY_LIMIT) throw new MyWordsError(409, 'My Words can hold up to 100 entries.');
    const next = normalizedEntry(change.word, id || randomUUID());
    if (old && old.spelling === next.spelling && JSON.stringify(old.aliases) === JSON.stringify(next.aliases)) return before;
    // Insert last to name the existing owner in the conflict message.
    const existing = conflicts([...entries, next]);
    if (existing) throw new MyWordsError(409, `That spelling or alias is already assigned to “${existing.spelling}”.`);
    entries.push(next);
  }
  entries.sort((a, b) => a.spelling.localeCompare(b.spelling) || a.id.localeCompare(b.id));
  const snapshot = { revision: randomUUID(), entries };
  write(file, snapshot);
  return snapshot;
}
