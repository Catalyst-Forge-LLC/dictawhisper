import { createHash } from 'node:crypto';
import { setImmediate, setTimeout } from 'node:timers/promises';
import { config } from '../config.ts';
import {
  getJournalIndex,
  JournalIndex,
  openJournalIndex,
  setJournalIndex,
  type IndexListOptions,
  type EntryPageOptions,
  type EntryPage,
  type IndexSearchHit,
  type PassageEmbeddingSpace,
  PASSAGE_CHUNK_VERSION,
  isFilenameQuery,
} from './journalIndexLib.ts';
import {
  embedHostMode,
  embedSettingsFromConfig,
  resolveEmbedClient,
  type EmbedClient,
  type EmbedResolution,
  type EmbedSettings,
} from './journalEmbedLib.ts';
import { readMyWordsEntriesForUse } from './myWordsLib.ts';

const EMBED_RETRY_MS = 60_000;
const MODEL_INVENTORY_TTL_MS = 10_000;
const PASSAGE_CONTROL_KEY = 'passage_embedding_control';
const PASSAGE_BATCH_SIZE = 6;
const PASSAGE_DESTINATION_REQUIRED = 'Choose this computer or a named embedding host before building the passage index.';

let rebuilding = false;

type Destination = { settings: string; baseUrl: string; model: string; host: string };
type PassageControl = { enabled: boolean; approved: Destination | null };
type WorkerState = {
  run?: Promise<number>;
  cancel?: AbortController;
  retry?: ReturnType<typeof globalThis.setTimeout>;
  controlSequence: number;
  failure?: { settings: string; reason: string; until: number };
  probeDimensions?: boolean;
  interactive: number;
};

export type PassageCoverage = {
  state: 'ready' | 'building' | 'offline' | 'disabled' | 'empty' | 'idle' | 'paused';
  ready: number;
  total: number;
  unplannedNotes: number;
  eligibleNotes: number;
  readyNotes: number;
  unavailableNotes: number;
  reason: string;
  model: string;
  host: string;
  destination: string;
  enabled: boolean;
};

const passageWorkers = new WeakMap<JournalIndex, WorkerState>();
let embedResolution: { key: string; at: number; result: EmbedResolution } | undefined;
let pendingResolution: { key: string; promise: Promise<EmbedResolution> } | undefined;

function getWorker(index: JournalIndex): WorkerState {
  let worker = passageWorkers.get(index);
  if (!worker) {
    worker = { controlSequence: 0, interactive: 0 };
    passageWorkers.set(index, worker);
  }
  return worker;
}

function settingsKey(settings: EmbedSettings): string {
  return JSON.stringify([embedHostMode(settings), settings.embedModel.trim()]);
}

function indexingDisabled(settings: EmbedSettings): string {
  const mode = embedHostMode(settings);
  if (mode.kind === 'off') return mode.reason;
  return mode.kind === 'any' ? PASSAGE_DESTINATION_REQUIRED : '';
}

function readPassageControl(index: JournalIndex): PassageControl {
  const value = index.meta(PASSAGE_CONTROL_KEY);
  if (value) {
    try {
      const control = JSON.parse(value) as PassageControl;
      const approved = control.approved;
      if (approved && typeof approved.settings === 'string' && typeof approved.baseUrl === 'string'
        && typeof approved.model === 'string' && typeof approved.host === 'string') {
        return { enabled: control.enabled === true, approved };
      }
    } catch {
      // An unreadable approval never authorizes a corpus upload.
    }
  }
  return { enabled: false, approved: null };
}

function approvedClient(approved: Destination, client: EmbedClient): boolean {
  return approved.baseUrl === client.baseUrl && approved.model === client.model;
}

function embeddingKey(client: EmbedClient): string {
  return createHash('sha256')
    .update(JSON.stringify([PASSAGE_CHUNK_VERSION, client.baseUrl, client.model, client.digest || '']))
    .digest('hex');
}

export function journalIndexPath(): string {
  return config.journal.index;
}

export function journalReady(): boolean {
  return Boolean(getJournalIndex());
}

export function journalRebuilding(): boolean {
  return rebuilding;
}

export function initJournalIndex(): JournalIndex {
  const existing = getJournalIndex();
  if (existing) return existing;
  const index = openJournalIndex(journalIndexPath());
  setJournalIndex(index);
  return index;
}

export function requireJournal(): JournalIndex {
  return getJournalIndex() || initJournalIndex();
}

export { getJournalIndex };

export async function startJournalIndex(roots: string[]): Promise<void> {
  const index = initJournalIndex();
  const stats = index.stats();
  if (stats.notes === 0) {
    console.log('[journal-index] empty; rebuilding FTS from disk');
    await rebuildJournalIndex(roots, { embed: false });
    void ensureEmbeddings(index);
    return;
  }
  console.log(
    `[journal-index] ${stats.notes} notes at ${stats.path}`,
  );
  void ensureEmbeddings(index);
}

export async function rebuildJournalIndex(
  roots: string[],
  options: { embed?: boolean } = {},
): Promise<{ upserted: number; removed: number; embedded: number }> {
  const index = requireJournal();
  rebuilding = true;
  try {
    const result = index.rebuildFromRoots(roots);
    console.log(`[journal-index] rebuilt upserted=${result.upserted} removed=${result.removed}`);
    let embedded = 0;
    if (options.embed !== false) {
      embedded = await ensureEmbeddings(index);
    }
    return { ...result, embedded };
  } finally {
    rebuilding = false;
  }
}

export function indexSidecar(jsonFile: string) {
  try {
    const index = getJournalIndex();
    if (!index) return;
    const result = index.upsertSidecar(jsonFile);
    if (result?.passagesChanged) void ensureEmbeddings(index);
  } catch (error) {
    console.warn(`[journal-index] upsert failed: ${error instanceof Error ? error.message : error}`);
  }
}

export function dropSidecar(jsonFile: string) {
  try {
    getJournalIndex()?.removeSidecar(jsonFile);
  } catch (error) {
    console.warn(`[journal-index] remove failed: ${error instanceof Error ? error.message : error}`);
  }
}

export async function getEmbedResolution(
  settings = embedSettingsFromConfig(),
  refresh = false,
): Promise<EmbedResolution> {
  const key = settingsKey(settings);
  const ttl = embedResolution?.result.client ? MODEL_INVENTORY_TTL_MS : EMBED_RETRY_MS;
  if (!refresh && embedResolution?.key === key && Date.now() - embedResolution.at < ttl) {
    return embedResolution.result;
  }
  if (!refresh && pendingResolution?.key === key) return pendingResolution.promise;
  const promise = resolveEmbedClient(settings);
  pendingResolution = { key, promise };
  try {
    const result = await promise;
    if (pendingResolution?.promise === promise) embedResolution = { key, at: Date.now(), result };
    return result;
  } finally {
    if (pendingResolution?.promise === promise) pendingResolution = undefined;
  }
}

function approvedSettings(settings: EmbedSettings, approved: Destination): EmbedSettings {
  return { ...settings, embedModel: approved.model };
}

function coverage(index: JournalIndex): PassageCoverage {
  const settings = embedSettingsFromConfig();
  const disabled = indexingDisabled(settings);
  const key = settingsKey(settings);
  const { approved, enabled } = readPassageControl(index);
  const { space, ready, total, unplannedNotes, eligibleNotes, readyNotes, unavailableNotes } = index.passageEmbeddingState();
  const worker = getWorker(index);
  const matchesSettings = approved?.settings === key;
  const cachedClient = matchesSettings && embedResolution?.key === settingsKey(approvedSettings(settings, approved))
    ? embedResolution?.result.client : null;
  const compatible = !disabled && matchesSettings && !worker.probeDimensions
    && (!cachedClient || (approvedClient(approved, cachedClient) && space?.key === embeddingKey(cachedClient)));
  const data = {
    ready: compatible ? ready : 0, total, unplannedNotes, eligibleNotes, unavailableNotes,
    readyNotes: compatible ? readyNotes : 0,
    model: matchesSettings ? approved.model : settings.embedModel.trim(),
    host: matchesSettings ? approved.host : '',
    destination: matchesSettings ? approved.baseUrl : '',
    enabled: enabled && matchesSettings && !disabled,
  };
  if (disabled) return { ...data, state: 'disabled', reason: disabled };
  if (approved && !matchesSettings) {
    return { ...data, state: 'paused', reason: 'Embedding settings changed. Resume to approve this configuration.' };
  }
  if (worker.failure?.settings === key) {
    return { ...data, state: 'offline', reason: worker.failure.reason };
  }
  if (!eligibleNotes || (eligibleNotes === unavailableNotes && !unplannedNotes)) {
    return { ...data, state: 'empty', reason: 'No eligible transcript passages to index.' };
  }
  if (!approved) return { ...data, state: 'idle', reason: 'Build the passage index to search by meaning.' };
  if (!enabled) return { ...data, state: 'paused', reason: 'Passage indexing paused.' };
  if (!unplannedNotes && data.ready === total) return { ...data, state: 'ready', reason: '' };
  return { ...data, state: 'building', reason: 'Indexing passages in the background.' };
}

/** Last known semantic-search state, without probing hosts. */
export function embedStatus(index = requireJournal()) {
  const passageCoverage = coverage(index);
  return {
    semantic: passageCoverage.ready > 0 && passageCoverage.state !== 'offline',
    embedHost: config.journal.embedHost,
    host: passageCoverage.host,
    reason: passageCoverage.reason,
    mode: config.journal.search,
    passageCoverage,
  };
}

export async function setPassageIndexEnabled(enabled: boolean): Promise<PassageCoverage> {
  const index = requireJournal();
  const state = getWorker(index);
  const sequence = ++state.controlSequence;
  state.cancel?.abort();
  globalThis.clearTimeout(state.retry);
  state.retry = undefined;
  state.failure = undefined;

  const control = readPassageControl(index);
  index.setMeta(PASSAGE_CONTROL_KEY, JSON.stringify({ ...control, enabled: false }));
  if (!enabled) return coverage(index);

  const settings = embedSettingsFromConfig();
  if (indexingDisabled(settings)) return coverage(index);
  const key = settingsKey(settings);
  const { client, reason } = await getEmbedResolution(settings, true);
  if (sequence !== state.controlSequence || key !== settingsKey(embedSettingsFromConfig())) return coverage(index);
  if (!client) {
    recordFailure(index, state, key, reason, false);
    return coverage(index);
  }

  const approved: Destination = { settings: key, baseUrl: client.baseUrl, model: client.model, host: client.host };
  index.setMeta(PASSAGE_CONTROL_KEY, JSON.stringify({ enabled, approved }));
  if (state.run) await state.run;
  void ensureEmbeddings(index);
  return coverage(index);
}

function recordFailure(index: JournalIndex, state: WorkerState, key: string, reason: string, retry = true) {
  state.failure = { settings: key, reason, until: Date.now() + EMBED_RETRY_MS };
  globalThis.clearTimeout(state.retry);
  state.retry = undefined;
  if (!retry || !readPassageControl(index).enabled) return;
  state.retry = globalThis.setTimeout(() => {
    state.retry = undefined;
    void ensureEmbeddings(index);
  }, EMBED_RETRY_MS);
  state.retry.unref();
}

export async function ensureEmbeddings(index: JournalIndex = requireJournal()): Promise<number> {
  const state = getWorker(index);
  if (state.run) return state.run;
  const settings = embedSettingsFromConfig();
  const key = settingsKey(settings);
  const { enabled, approved } = readPassageControl(index);
  if (!enabled || !approved || approved.settings !== key || indexingDisabled(settings)) return 0;
  if (state.failure?.settings === key && Date.now() < state.failure.until) return 0;
  const cancel = new AbortController();
  state.cancel = cancel;
  state.run = buildPassages(index, state, settings, approved, cancel.signal).finally(() => {
    state.run = undefined;
    state.cancel = undefined;
  });
  return state.run;
}

async function buildPassages(
  index: JournalIndex,
  state: WorkerState,
  settings: EmbedSettings,
  approved: Destination,
  signal: AbortSignal,
): Promise<number> {
  let done = 0;
  const stillApproved = () => {
    if (signal.aborted || approved.settings !== settingsKey(embedSettingsFromConfig())) return false;
    const current = readPassageControl(index);
    return current.enabled && current.approved?.settings === approved.settings
      && current.approved.baseUrl === approved.baseUrl && current.approved.model === approved.model;
  };
  try {
    if (!index.passageEmbeddingState().eligibleNotes) return 0;
    while (stillApproved()) {
      const { client, reason } = await getEmbedResolution(approvedSettings(settings, approved));
      if (!stillApproved()) break;
      if (!client) {
        recordFailure(index, state, approved.settings, reason);
        break;
      }
      if (!approvedClient(approved, client)) {
        recordFailure(index, state, approved.settings, 'Embedding destination changed. Resume to approve this destination.', false);
        break;
      }
      state.failure = undefined;
      const key = embeddingKey(client);
      let space = index.passageSpace();
      if (space?.key !== key || state.probeDimensions) {
        const vector = await client.embed('Passage index', signal);
        if (!stillApproved()) break;
        space = { key, model: client.model, dimension: vector.length };
        index.setPassageEmbeddingSpace(space);
        state.probeDimensions = false;
      }

      const jobs = index.nextPassageEmbeddings(PASSAGE_BATCH_SIZE);
      if (!jobs.length) {
        if (!index.passageEmbeddingState().unplannedNotes) break;
        await setImmediate(undefined, { signal });
        continue;
      }
      // Let interactive requests run between background batches.
      await setImmediate(undefined, { signal });
      while (state.interactive && stillApproved()) await setTimeout(25, undefined, { signal });
      if (!stillApproved()) break;
      const vectors = await client.embedMany(jobs.map(job => job.text), signal);
      if (!stillApproved()) break;
      const dimension = space.dimension;
      if (vectors.some(vector => vector.length !== dimension)) {
        state.probeDimensions = true;
        throw new Error('Embedding dimension changed');
      }
      done += index.putPassageEmbeddings(jobs, vectors, space);
    }
  } catch (error) {
    if (stillApproved()) {
      const reason = state.probeDimensions
        ? 'The embedding model changed. The passage index will rebuild when it is available.'
        : 'The passage index could not continue. DictaWhisper will retry with the configured model.';
      recordFailure(index, state, approved.settings, reason);
      console.warn('[journal-index] passage indexing interrupted', error instanceof Error ? error.name : '');
    }
  }
  return done;
}

export async function searchJournalIndex(options: EntryPageOptions): Promise<IndexSearchHit[]> {
  const resolved = await resolvePageSearch(options);
  return requireJournal().search(resolved);
}

export async function searchJournalPage(options: EntryPageOptions, signal?: AbortSignal): Promise<EntryPage & { passageCoverage: PassageCoverage | null }> {
  const index = requireJournal();
  const resolved = await resolvePageSearch(options, signal);
  const query = String(resolved.query || '').trim();
  const needsCoverage = !options.cursor && Boolean(query) && !isFilenameQuery(query);
  return { ...index.searchPage(resolved), passageCoverage: needsCoverage ? coverage(index) : null };
}

async function resolvePageSearch(options: EntryPageOptions, signal?: AbortSignal): Promise<EntryPageOptions> {
  signal?.throwIfAborted();
  const query = String(options.query || '').trim();
  const requested = isFilenameQuery(query) ? 'lex' : options.mode || config.journal.search;
  const resolved = { ...options, mode: requested, queryEmbedding: null, passageEmbeddingSpace: null,
    synonyms: config.whisper.promptTerms,
    myWords: query && !isFilenameQuery(query) ? readMyWordsEntriesForUse() : [] };
  // Continuation reads a stable snapshot; it must never make another model call.
  if (options.cursor || requested === 'lex' || !query) return resolved;
  const index = requireJournal();
  const compatible = await queryPassages(index, query, signal);
  return compatible ? { ...resolved, ...compatible } : resolved;
}

async function queryPassages(index: JournalIndex, query: string, signal?: AbortSignal): Promise<{
  queryEmbedding: number[];
  passageEmbeddingSpace: PassageEmbeddingSpace;
} | null> {
  const settings = embedSettingsFromConfig();
  const key = settingsKey(settings);
  const { approved } = readPassageControl(index);
  if (!approved || approved.settings !== key || indexingDisabled(settings)) return null;

  const state = getWorker(index);
  if (state.failure?.settings === key && Date.now() < state.failure.until) return null;
  const space = index.passageSpace();
  if (!space || !index.hasPassageVectors(space) || state.probeDimensions) return null;

  const control = state.controlSequence;
  const stillConfigured = () => state.controlSequence === control && settingsKey(embedSettingsFromConfig()) === key;
  state.interactive += 1;
  try {
    const { client, reason } = await getEmbedResolution(approvedSettings(settings, approved));
    signal?.throwIfAborted();
    if (!stillConfigured()) return null;
    if (!client) {
      recordQueryFailure(state, key, reason);
      return null;
    }
    if (!approvedClient(approved, client)) {
      recordQueryFailure(state, key, 'Embedding destination changed. Resume to approve this destination.');
      return null;
    }
    if (space.key !== embeddingKey(client)) {
      recordQueryFailure(state, key, 'The embedding model changed. Resume to rebuild the passage index.');
      return null;
    }
    const queryEmbedding = await client.embed(query, signal);
    signal?.throwIfAborted();
    if (!stillConfigured()) return null;
    if (queryEmbedding.length !== space.dimension) {
      state.probeDimensions = true;
      recordQueryFailure(state, key, 'The embedding model changed. Resume to rebuild the passage index.');
      return null;
    }
    state.failure = undefined;
    return { queryEmbedding, passageEmbeddingSpace: space };
  } catch {
    signal?.throwIfAborted();
    if (stillConfigured()) recordQueryFailure(state, key, 'The embedding model is unavailable. Try again or check Settings.');
    return null;
  } finally {
    state.interactive -= 1;
  }
}

function recordQueryFailure(state: WorkerState, settings: string, reason: string) {
  state.failure = { settings, reason, until: Date.now() + EMBED_RETRY_MS };
}

export function notesIndexReload() {
  return { paged: true, reload: true as const, indexing: rebuilding };
}

export function listInboxNotes(options: IndexListOptions = {}) {
  return requireJournal().list(options).map(toInboxSummary);
}

export function notesIndexPayload(fallback: () => unknown[]) {
  const index = getJournalIndex();
  if (index && index.stats().notes > 0) {
    return { notes: index.list().map(toInboxSummary), paged: true, indexing: rebuilding };
  }
  return { notes: fallback(), paged: false, indexing: rebuilding };
}

export function journalYears() {
  return requireJournal().years();
}

export function journalTags(options: { includeSingletons?: boolean; limit?: number } = {}) {
  return requireJournal().tags(options);
}

export function journalStats() {
  const index = requireJournal();
  return { ...index.stats(), indexing: rebuilding, vec: index.hasVec() || index.hasPassageVectors(), search: embedStatus(index) };
}

export function recentJournalIndex(options: {
  limit?: number;
  tags?: string[];
  since?: string;
  until?: string;
} = {}) {
  return requireJournal().recent(options);
}

export function toInboxSummary(hit: {
  entryId?: string;
  displayTitle?: string;
  jsonFile: string;
  basename: string;
  day?: string;
  tags: string[];
  preview: string;
  hasCleaned: boolean;
  audioError: string | null;
  starred?: boolean;
  mayDoTotalCount?: number;
  mayDoStatusCounts?: Record<string, number>;
  mayDoCount?: number;
  mayDoActiveCount?: number;
  mayDoStatuses?: string[];
}) {
  return {
    jsonFile: hit.jsonFile,
    basename: hit.basename,
    day: hit.day || '',
    transcriptionJson: {
      entryId: hit.entryId,
      displayTitle: hit.displayTitle,
      tags: hit.tags,
      preview: hit.preview,
      hasCleaned: hit.hasCleaned,
      audioError: hit.audioError,
      starred: Boolean(hit.starred),
      mayDoTotalCount: hit.mayDoTotalCount ?? hit.mayDoCount ?? 0,
      mayDoStatusCounts: hit.mayDoStatusCounts,
      mayDoCount: hit.mayDoCount || 0,
      mayDoActiveCount: hit.mayDoActiveCount || 0,
      mayDoStatuses: hit.mayDoStatuses || [],
      _partial: true,
    },
  };
}
