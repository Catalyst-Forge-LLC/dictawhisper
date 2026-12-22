import fs from 'node:fs';
import path from 'node:path';
import type { MayDoWorkIdentity, MayDoWorkItem, MayDoWorklistPage } from '../shared/mayDoWorklist.ts';
import type { PassageReference, PassageSource } from '../shared/passageReference.ts';
import type { MayDo, PlaybackCue, TranscriptionDocument } from '../types/transcription.ts';
import { isSkippedWatchPath } from './fileSettleLib.ts';
import { getJournalIndex, type JournalIndex, type MayDoWorkPageOptions } from './journalIndexLib.ts';
import { knownRecordingDay } from './journalQueryLib.ts';
import { MAY_DO_VERSION, mayDoDuplicateScore, mayDoSourceHash, mayDoSourceKind, mayDoSourceText, validMayDos } from './mayDoLib.ts';
import { MAX_PASSAGE_QUOTE, passageQuoteRange, passagesForSource, referenceForPassage } from './passageEvidenceLib.ts';
import { resolveAllowedPath } from './pathAllowLib.ts';

const CANDIDATES_TO_CHECK = 48;
const MAX_DUPLICATE_RESULTS = 12;
const WORD = /[\p{L}\p{M}\p{N}]+/gu;

export class MayDoWorklistError extends Error {
  readonly status: number;
  readonly code: string;
  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

type Token = { word: string; cue: number; from: number; to: number };
type SourceEvidence = { passages: PlaybackCue[]; tokens: Token[] };
type WorkEntry = { file: string; json: TranscriptionDocument; actions: MayDo[]; passages: Map<PassageSource, SourceEvidence> };

function journal(): JournalIndex {
  const index = getJournalIndex();
  if (!index) throw new MayDoWorklistError(503, 'index_unavailable', 'The journal index is still loading. Try again shortly.');
  return index;
}

function readEntry(index: JournalIndex, file: string) {
  if (!path.isAbsolute(file) || !/\.json$/i.test(file) || isSkippedWatchPath(file)) return null;
  const allowed = resolveAllowedPath(file);
  if (!allowed.ok || isSkippedWatchPath(allowed.path) || !/\.json$/i.test(allowed.path)) return null;
  const metadata = index.mayDoWorkEntry(path.resolve(file));
  if (!metadata || (metadata.entryId && index.entryFilesById(metadata.entryId).length !== 1)) return null;
  try {
    const before = fs.statSync(allowed.path);
    if (!before.isFile() || before.mtimeMs !== metadata.mtime) return null;
    const json = JSON.parse(fs.readFileSync(allowed.path, 'utf8')) as TranscriptionDocument;
    const after = fs.statSync(allowed.path);
    if (!json || typeof json !== 'object' || Array.isArray(json) || before.mtimeMs !== after.mtimeMs
      || before.size !== after.size || (json.entryId || '') !== metadata.entryId) return null;
    return { file: path.resolve(file), json, actions: validMayDos(json.mayDos), passages: new Map() } satisfies WorkEntry;
  } catch {
    // A moving or partially synced sidecar can lag the index. Keep the page usable.
    return null;
  }
}

function tokensOf(text: string, cue: number): Token[] {
  return [...text.matchAll(WORD)].map(({ 0: word, index: from }) => ({
    word: word.normalize('NFKC').toLowerCase(), cue, from, to: from + word.length,
  }));
}

function locateQuote(entry: WorkEntry, source: PassageSource, quote: Token[]) {
  let evidence = entry.passages.get(source);
  if (!evidence) {
    const passages = passagesForSource(entry.json, source);
    const tokens = passages.flatMap((part, cue) => typeof part?.text === 'string' ? tokensOf(part.text, cue) : []);
    evidence = { passages, tokens };
    entry.passages.set(source, evidence);
  }
  const { passages, tokens } = evidence;
  let match = -1;
  for (let index = 0; index <= tokens.length - quote.length; index++) {
    if (!quote.every((token, offset) => tokens[index + offset].word === token.word)) continue;
    if (match !== -1) return null;
    match = index;
  }
  if (match < 0) return null;
  const start = tokens[match];
  const end = tokens[match + quote.length - 1];
  // The quote can span short ASR segments. The first matching cue is a valid start.
  const first = passages[start.cue];
  const through = Math.min(start.from + MAX_PASSAGE_QUOTE, end.cue === start.cue ? end.to : first.text.length);
  const range = passageQuoteRange(first.text, start.from, through);
  return referenceForPassage(entry.file, entry.json, source, start.cue, range, passages);
}

function mayDoReference(entry: WorkEntry, action: MayDo): PassageReference | null {
  const extraction = entry.json.mayDoExtraction;
  const source = extraction?.sourceKind || mayDoSourceKind(entry.json);
  if (extraction && (!['original', 'readable'].includes(source) || extraction.version !== MAY_DO_VERSION
    || !mayDoSourceText(entry.json, source) || mayDoSourceHash(mayDoSourceText(entry.json, source)) !== extraction.sourceHash)) return null;
  const quote = tokensOf(action.sourceQuote.slice(0, 2000), 0);
  if (!quote.length || quote.map(token => token.word).join(' ').length < 8) return null;
  // Older sidecars can still identify an exact current quotation but lack a known extraction source revision.
  try {
    if (extraction) return locateQuote(entry, source, quote);
    const current = locateQuote(entry, source, quote) || locateQuote(entry, source === 'original' ? 'readable' : 'original', quote);
    return current ? { ...current, start: null, end: null, timing: 'unavailable', audioRevision: null } : null;
  } catch {
    return null;
  }
}

function project(entry: WorkEntry, action: MayDo): MayDoWorkItem {
  const base = path.basename(entry.file, path.extname(entry.file));
  return {
    file: entry.file, entryId: entry.json.entryId || undefined, id: action.id,
    title: action.title.trim().slice(0, 300) || 'Untitled action', status: action.status,
    recordingTitle: (String(entry.json.displayTitle || '').trim() || base).slice(0, 240),
    day: knownRecordingDay(base, entry.json), sourceQuote: action.sourceQuote.trim().slice(0, 480),
    reference: mayDoReference(entry, action),
  };
}

function resolveAction(index: JournalIndex, identity: MayDoWorkIdentity, cache: Map<string, WorkEntry | null>) {
  let file = identity.file;
  if (identity.entryId) {
    const files = index.entryFilesById(identity.entryId);
    if (files.length !== 1) return null;
    file = files[0];
  }
  if (!file || !identity.id) return null;
  if (!cache.has(file)) cache.set(file, readEntry(index, file));
  const entry = cache.get(file);
  if (!entry || (identity.entryId && entry.json.entryId !== identity.entryId)) return null;
  const matches = entry.actions.filter(action => action.id === identity.id);
  return matches.length === 1 ? { entry, action: matches[0] } : null;
}

export function resolveMayDoWorkItem(identity: MayDoWorkIdentity): MayDoWorkItem | null {
  const resolved = resolveAction(journal(), identity, new Map());
  return resolved && project(resolved.entry, resolved.action);
}

export function resolveMayDoWorkItems(identities: MayDoWorkIdentity[]): (MayDoWorkItem | null)[] {
  const index = journal();
  const cache = new Map<string, WorkEntry | null>();
  return identities.map(identity => {
    const resolved = resolveAction(index, identity, cache);
    return resolved && project(resolved.entry, resolved.action);
  });
}

export function listMayDoWorklist(options: MayDoWorkPageOptions): MayDoWorklistPage {
  const index = journal();
  const { rows, status, total, counts, nextCursor } = index.mayDoWorkPage(options);
  const cache = new Map<string, WorkEntry | null>();
  const items = rows.flatMap(row => {
    const resolved = resolveAction(index, row, cache);
    return resolved?.action.status === status ? [project(resolved.entry, resolved.action)] : [];
  });
  return { items, total, counts, nextCursor };
}

export function listMayDoDuplicates(identity: MayDoWorkIdentity): { anchor: MayDoWorkItem; candidates: MayDoWorkItem[] } {
  const index = journal();
  const cache = new Map<string, WorkEntry | null>();
  const anchor = resolveAction(index, identity, cache);
  if (!anchor) throw new MayDoWorklistError(404, 'maydo_unavailable', 'This MayDo is no longer available. Refresh the worklist and try again.');
  const candidates: MayDoWorkItem[] = [];
  const { title, verb } = anchor.action;
  for (const row of index.possibleMayDoDuplicates({ file: anchor.entry.file, entryId: anchor.entry.json.entryId, title, verb }, CANDIDATES_TO_CHECK)) {
    const resolved = resolveAction(index, row, cache);
    if (!resolved) continue;
    const match = mayDoDuplicateScore(title, verb, resolved.action.title, resolved.action.verb);
    if (!match) continue;
    const reason = match === 100 ? 'Same action title' : 'Same action verb and similar wording';
    candidates.push({ ...project(resolved.entry, resolved.action), reason });
    if (candidates.length === MAX_DUPLICATE_RESULTS) break;
  }
  return { anchor: project(anchor.entry, anchor.action), candidates };
}
