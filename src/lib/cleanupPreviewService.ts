import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { z } from 'zod';
import { config } from '../config.ts';
import {
  MAX_CLEANUP_PREVIEW_RECORDINGS, type CleanupPreviewDestination, type CleanupPreviewJob,
} from '../shared/cleanupPreview.ts';
import { CleanupPreviewModelError, resolveCleanupPreviewModel, type CleanupPreviewModel } from './cleanupPreviewModelLib.ts';
import {
  CleanupPreviewStorageError, readCleanupPreviewEntry, saveCleanupPreview,
} from './cleanupPreviewStorageLib.ts';
import { previewModelShouldWait } from './queueLib.ts';

export const cleanupPreviewDestinationSchema = z.object({
  model: z.string().trim().min(1).max(256),
  host: z.string().min(1).max(1024),
  backend: z.enum(['ollama', 'openai']),
}).strict();

const savedJobSchema = z.object({
  version: z.literal(1),
  id: z.string().uuid(),
  state: z.enum(['queued', 'running', 'paused', 'completed']),
  createdAt: z.string().datetime(),
  destination: cleanupPreviewDestinationSchema,
  rows: z.array(z.object({
    file: z.string().min(1).max(4096),
    title: z.string(),
    day: z.string(),
    revision: z.string().min(1),
    status: z.enum(['queued', 'waiting', 'running', 'ready', 'failed']),
    candidateId: z.string().uuid().optional(),
    error: z.string().optional(),
  })).min(1).max(MAX_CLEANUP_PREVIEW_RECORDINGS),
});

type SavedJob = z.infer<typeof savedJobSchema>;
type SavedRow = SavedJob['rows'][number];
type Control = 'pause' | 'resume' | 'retry' | 'end';

export class CleanupPreviewJobError extends Error {
  readonly code: string;
  readonly status: number;

  constructor(code: string, message: string, status = 409) {
    super(message);
    this.name = 'CleanupPreviewJobError';
    this.code = code;
    this.status = status;
  }
}

function pending(row: SavedRow) {
  return row.status !== 'ready' && row.status !== 'failed';
}

function sameDestination(a: CleanupPreviewDestination, b: CleanupPreviewDestination) {
  return a.host === b.host && a.model === b.model && a.backend === b.backend;
}

function paused(job: SavedJob): SavedJob {
  return {
    ...job, state: 'paused',
    rows: job.rows.map(row => pending(row) ? { ...row, status: 'queued' } : row),
  };
}

function failureMessage(error: unknown) {
  if (error instanceof CleanupPreviewModelError || error instanceof CleanupPreviewStorageError
    || error instanceof CleanupPreviewJobError) return error.message;
  return 'This cleanup preview could not be prepared. Retry this recording or try another one.';
}

/** One explicit sample at a time. Work resumes only on user action after a restart. */
export class CleanupPreviewService {
  private job: SavedJob | null = null;
  private worker: { cancel: AbortController; done: Promise<void> } | null = null;
  private changing = false;
  private unreadableProgress = false;
  problem = '';
  private readonly file: string;

  constructor(file: string) {
    this.file = file;
    if (!fs.existsSync(file)) return;
    try {
      this.job = savedJobSchema.parse(JSON.parse(fs.readFileSync(file, 'utf8')));
    } catch {
      this.unreadableProgress = true;
      this.problem = 'Saved cleanup preview progress could not be read. Existing comparisons are still available from their recordings.';
      return;
    }
    if (this.job.state === 'running' || this.job.state === 'queued') this.job = paused(this.job);
  }

  snapshot(): CleanupPreviewJob | null {
    if (!this.job) return null;
    const { id, state, destination, rows, createdAt } = this.job;
    return { id, state, destination, createdAt, rows: rows.map(({ revision: _revision, ...row }) => row) };
  }

  private commit(job: SavedJob) {
    const temp = this.file + '.' + randomUUID() + '.tmp';
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      fs.writeFileSync(temp, JSON.stringify(job), { flag: 'wx' });
      fs.renameSync(temp, this.file);
    } catch {
      throw new CleanupPreviewJobError('progress_unavailable', 'Preview progress could not be saved. Ready comparisons are still available.', 503);
    } finally {
      if (fs.existsSync(temp)) fs.unlinkSync(temp);
    }
    this.job = job;
    this.problem = '';
  }

  private checkAvailable() {
    if (this.unreadableProgress) throw new CleanupPreviewJobError('progress_unavailable', this.problem, 503);
    if (this.changing) throw new CleanupPreviewJobError('busy', 'The cleanup preview queue is being updated. Try again in a moment.');
  }

  async start(files: string[], destination: CleanupPreviewDestination, signal?: AbortSignal) {
    this.checkAvailable();
    if (this.job && this.job.state !== 'completed') {
      throw new CleanupPreviewJobError('busy', 'Finish or end the current preview batch before starting another one.');
    }
    if (!files.length || files.length > MAX_CLEANUP_PREVIEW_RECORDINGS) {
      throw new CleanupPreviewJobError('invalid_request', 'Choose one to five recordings to preview.', 400);
    }
    this.changing = true;
    try {
      const rows = files.map(file => {
        const entry = readCleanupPreviewEntry(file);
        return { file: entry.file, title: entry.title, day: entry.day, revision: entry.revision, status: 'queued' as const };
      });
      if (new Set(rows.map(row => row.file)).size !== rows.length) {
        throw new CleanupPreviewJobError('invalid_request', 'Choose each recording once.', 400);
      }
      const runner = await this.approvedRunner(destination, signal);
      await this.worker?.done;
      signal?.throwIfAborted();
      this.commit({ version: 1, id: randomUUID(), state: 'queued', createdAt: new Date().toISOString(), destination, rows });
      this.launch(runner);
      return this.snapshot()!;
    } finally {
      this.changing = false;
    }
  }

  async control(id: string, action: Control, file?: string, signal?: AbortSignal) {
    this.checkAvailable();
    const job = this.job;
    if (!job || job.id !== id) throw new CleanupPreviewJobError('stale_job', 'This batch is no longer current. Refresh the preview.');
    if (action === 'pause') {
      if (job.state === 'running' || job.state === 'queued') {
        this.commit(paused(job));
        this.worker?.cancel.abort();
      }
      return this.snapshot()!;
    }
    if (action === 'end') {
      if (job.state !== 'paused') throw new CleanupPreviewJobError('busy', 'Pause this preview batch before ending it.');
      const rows = job.rows.map(row => pending(row)
        ? { ...row, status: 'failed' as const, error: 'Batch ended before this preview was ready.' }
        : row);
      this.commit({ ...job, state: 'completed', rows });
      return this.snapshot()!;
    }
    if (action === 'resume' && job.state !== 'paused') throw new CleanupPreviewJobError('busy', 'Only a paused batch can resume.');
    if (action === 'retry' && (job.state !== 'completed' || !job.rows.some(row => row.file === file && row.status === 'failed'))) {
      throw new CleanupPreviewJobError('stale_job', 'Select a failed recording from the completed batch.');
    }
    this.changing = true;
    try {
      const runner = await this.approvedRunner(job.destination, signal);
      await this.worker?.done;
      signal?.throwIfAborted();
      const rows = action === 'retry'
        ? job.rows.map(row => row.file === file ? { ...row, status: 'queued' as const, error: undefined } : row)
        : job.rows;
      this.commit({ ...job, state: 'queued', rows });
      this.launch(runner);
      return this.snapshot()!;
    } finally {
      this.changing = false;
    }
  }

  private async approvedRunner(destination: CleanupPreviewDestination, signal?: AbortSignal) {
    const model = await resolveCleanupPreviewModel(destination.model, signal);
    if (!sameDestination(model, destination)) {
      throw new CleanupPreviewJobError('destination_changed', 'The model or host changed. Check the destination before starting a new preview.');
    }
    return model;
  }

  private launch(runner: CleanupPreviewModel) {
    const cancel = new AbortController();
    const jobId = this.job!.id;
    const done = this.run(jobId, runner, cancel.signal).catch(error => {
      if (cancel.signal.aborted || this.job?.id !== jobId) return;
      this.job = paused(this.job);
      this.problem = failureMessage(error);
    }).finally(() => { this.worker = null; });
    this.worker = { cancel, done };
  }

  private updateRow(index: number, fields: Partial<SavedRow>) {
    const current = this.job!;
    this.commit({
      ...current, state: 'running',
      rows: current.rows.map((row, i) => i === index ? { ...row, ...fields } : row),
    });
  }

  private async run(id: string, runner: CleanupPreviewModel, signal: AbortSignal) {
    await delay(0, undefined, { signal });
    for (;;) {
      if (signal.aborted || this.job?.id !== id || this.job.state === 'paused') return;
      const index = this.job.rows.findIndex(pending);
      if (index === -1) {
        this.commit({ ...this.job, state: 'completed' });
        return;
      }
      const row = this.job.rows[index];
      if (previewModelShouldWait()) {
        this.updateRow(index, { status: 'waiting' });
        while (previewModelShouldWait()) await delay(350, undefined, { signal });
      }
      signal.throwIfAborted();
      this.updateRow(index, { status: 'running' });
      try {
        const entry = readCleanupPreviewEntry(row.file);
        if (entry.revision !== row.revision) {
          throw new CleanupPreviewJobError('stale_baseline', 'The transcript changed after selection. Start a fresh preview for this recording.');
        }
        const output = await runner.generate(entry.original, signal);
        signal.throwIfAborted();
        const comparison = saveCleanupPreview(entry, this.job.destination, output);
        signal.throwIfAborted();
        this.updateRow(index, { status: 'ready', candidateId: comparison.id, error: undefined });
      } catch (error) {
        if (signal.aborted) return;
        this.updateRow(index, { status: 'failed', error: failureMessage(error) });
      }
    }
  }
}

let activeService: { file: string; service: CleanupPreviewService } | undefined;

export function getCleanupPreviewService() {
  const file = path.join(path.dirname(config.journal.index), '.dictawhisper', 'cleanup-preview-job.json');
  if (activeService?.file !== file) activeService = { file, service: new CleanupPreviewService(file) };
  return activeService.service;
}
