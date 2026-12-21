import type { Request, Response } from 'express';
import { setTimeout as delay } from 'node:timers/promises';
import { z } from 'zod';
import {
  JournalAnswerEvidenceError, revalidateAnswerSources, selectAnswerEvidence,
  type AnswerEvidenceScope,
} from './lib/journalAnswerEvidenceLib.ts';
import { JournalAnswerModelError, resolveJournalAnswerModel, type JournalAnswerModel } from './lib/journalAnswerModelLib.ts';
import { journalReviewOverview, revalidateReviewSources, selectReviewEvidence } from './lib/journalReviewEvidenceLib.ts';
import { revalidateThreadChangeEvidence, selectThreadChangeEvidence } from './lib/journalThreadEvidenceLib.ts';
import { JournalThreadError } from './lib/journalThreadLib.ts';
import { noteSearchOptions } from './lib/noteSearchParams.ts';
import { MAX_PASSAGE_QUOTE } from './lib/passageEvidenceLib.ts';
import { beginInteractiveModelWork, q } from './lib/queueLib.ts';
import type { JournalAnswer, JournalAnswerDestination, JournalAnswerSource } from './shared/journalAnswer.ts';
import { isJournalReviewDay, isJournalReviewRange, type JournalReviewResult } from './shared/journalReview.ts';
import type { JournalThreadChanges } from './shared/journalThreadChanges.ts';

const hash = z.string().regex(/^[a-f0-9]{64}$/);
const cueSchema = z.object({
  source: z.enum(['original', 'readable']),
  cueIndex: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
  transcriptRevision: hash,
});
const passageSchema = z.union([
  cueSchema.strict(),
  cueSchema.extend({
    entryId: z.string().min(1).max(128).optional(),
    from: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
    to: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
    quoteFingerprint: hash,
    audioRevision: hash.nullable(),
  }).strict().refine(value => value.to > value.from && value.to - value.from <= MAX_PASSAGE_QUOTE),
]);
const destinationSchema = z.object({ model: z.string().min(1).max(256), host: z.string().min(1).max(1024) }).strict();
const answerRequest = z.object({
  question: z.string().trim().min(1).max(500),
  scope: z.discriminatedUnion('kind', [
    z.object({
      kind: z.literal('recording'),
      file: z.string().min(1).max(4096),
      passages: z.array(passageSchema).min(1).max(12).optional(),
    }).strict(),
    z.object({ kind: z.literal('results'), search: z.string().min(1).max(8192) }).strict(),
  ]),
  destination: destinationSchema,
}).strict();
const rangeSchema = z.object({ since: z.string().length(10), until: z.string().length(10) }).strict().refine(isJournalReviewRange);
const reviewRequest = z.object({ range: rangeSchema, destination: destinationSchema }).strict();
const threadChangesRequest = z.object({
  threadId: z.string().uuid(),
  revision: z.string().uuid(),
  itemIds: z.array(z.string().uuid()).min(1).max(200).refine(ids => new Set(ids).size === ids.length).optional(),
  destination: destinationSchema,
}).strict();
const invalidRange = 'Choose a valid start and end date. The start must come before or match the end.';

const searchFields = new Set([
  'page', 'limit', 'q', 'mode', 'sort', 'folder', 'year', 'month', 'since', 'until',
  'tag', 'mayDos', 'mayDoStatus', 'unreadable', 'starred', 'attention',
]);
const multipleValues = new Set(['tag', 'mayDoStatus']);

function searchScope(serialized: string): AnswerEvidenceScope {
  const query = Object.create(null) as Record<string, string | string[]>;
  for (const [key, value] of new URLSearchParams(serialized)) {
    if (!searchFields.has(key) || value.length > 500) throw new Error('Search scope is outside the supported limits.');
    if (multipleValues.has(key)) {
      const values = (query[key] ??= []) as string[];
      if (values.length >= 50) throw new Error('Search scope is outside the supported limits.');
      values.push(value);
    } else {
      if (key in query) throw new Error('Search scope contains a repeated filter.');
      query[key] = value;
    }
  }
  const search = noteSearchOptions(query);
  if (!search.query?.trim()) throw new Error('Search for recordings first, then ask about the results.');
  if ((query.folder && !search.folder) || (query.mode && !search.mode) || (query.sort && !search.sort)
    || (query.mayDos && !search.mayDos)
    || ['starred', 'attention', 'unreadable'].some(key => query[key] !== undefined && !['1', 'true'].includes(query[key] as string))) {
    throw new Error('The search filters changed. Refresh the results before asking again.');
  }
  return { kind: 'results', search };
}

function sendError(res: Response, status: number, code: string, error: string) {
  res.status(status).json({ code, error });
}

function disconnectSignal(res: Response) {
  const controller = new AbortController();
  const abort = () => controller.abort();
  res.once('close', abort);
  return { signal: controller.signal, release: () => res.off('close', abort) };
}

function processingActive() {
  return [q.transcription, q.processing].some(queue => queue && !queue.idle());
}

async function waitForProcessing(signal: AbortSignal) {
  const deadline = Date.now() + 8_000;
  while (processingActive() && Date.now() < deadline) await delay(250, undefined, { signal });
  return !processingActive();
}

const taskMessages = {
  answer: {
    invalid: 'The model returned an answer without verifiable citations. Try asking again or narrow the question.',
    failure: 'DictaWhisper could not finish the answer. Try again.',
    processing: 'DictaWhisper is processing audio. Ask again after the current work finishes.',
    changed: 'The answer model or host changed. Review the new destination and ask again.',
  },
  review: {
    invalid: 'The model returned a recap without verifiable citations. Try again or shorten the date range.',
    failure: 'DictaWhisper could not finish the review. Try again.',
    processing: 'DictaWhisper is processing audio. Try the review again after it finishes.',
    changed: 'The model or host changed. Review the new destination and try again.',
  },
  threadChanges: {
    invalid: 'The model returned a comparison without verifiable earlier and later citations. Try again or select fewer items.',
    failure: 'DictaWhisper could not finish the thread comparison. Try again.',
    processing: 'DictaWhisper is processing audio. Try the comparison again after it finishes.',
    changed: 'The model or host changed. Review the new destination before comparing again.',
  },
};
type GenerationTask = keyof typeof taskMessages;

function sendAnswerError(res: Response, error: unknown, task: GenerationTask = 'answer') {
  if (error instanceof JournalAnswerModelError) {
    if (error.code === 'invalid_response') {
      sendError(res, 502, error.code, taskMessages[task].invalid);
    } else {
      sendError(res, 503, error.code, error.message);
    }
    return;
  }
  if (error instanceof JournalAnswerEvidenceError) {
    const status = error.code === 'stale_sources' ? 409 : task !== 'answer' && error.code === 'index_unavailable' ? 503 : 400;
    sendError(res, status, error.code, error.message);
    return;
  }
  if (error instanceof JournalThreadError) {
    const code = error.status === 409 ? 'stale_sources' : error.status === 404 ? 'thread_unavailable'
      : error.status === 400 ? 'invalid_request' : 'unexpected_error';
    sendError(res, error.status, code, error.message);
    return;
  }
  sendError(res, 500, 'unexpected_error', taskMessages[task].failure);
}

function modelSources(sources: JournalAnswerSource[]) {
  return sources.map(({ id, title, day, reference }) => ({ id, title, day, quote: reference.quote }));
}

export function createJournalAnswerRoutes() {
  let generationInProgress = false;
  async function runGeneration(
    res: Response,
    destination: JournalAnswerDestination,
    task: GenerationTask,
    generate: (runner: JournalAnswerModel, signal: AbortSignal) => Promise<void>,
  ) {
    if (generationInProgress) {
      sendError(res, 409, 'busy', 'An answer or review is already running. Try again when it finishes.');
      return;
    }
    generationInProgress = true;
    const releasePriority = beginInteractiveModelWork();
    const { signal, release } = disconnectSignal(res);
    try {
      const runner = await resolveJournalAnswerModel(signal);
      signal.throwIfAborted();
      if (runner.model !== destination.model || runner.host !== destination.host) {
        sendError(res, 409, 'destination_changed', taskMessages[task].changed);
        return;
      }
      if (!await waitForProcessing(signal)) {
        sendError(res, 409, 'busy', taskMessages[task].processing);
        return;
      }
      await generate(runner, signal);
    } catch (error) {
      if (!signal.aborted) sendAnswerError(res, error, task);
    } finally {
      release();
      releasePriority();
      generationInProgress = false;
    }
  }

  return [
    {
      path: '/notes/ask',
      method: 'GET',
      handler: async (_req: Request, res: Response) => {
        res.set('Cache-Control', 'no-store');
        const { signal, release } = disconnectSignal(res);
        try {
          const { model, host } = await resolveJournalAnswerModel(signal);
          if (!signal.aborted) res.json({ model, host });
        } catch (error) {
          if (!signal.aborted) sendAnswerError(res, error);
        } finally {
          release();
        }
      },
    },
    {
      path: '/notes/ask',
      method: 'POST',
      handler: async (req: Request, res: Response) => {
        res.set('Cache-Control', 'no-store');
        const parsed = answerRequest.safeParse(req.body);
        if (!parsed.success) {
          sendError(res, 400, 'invalid_request', 'Enter a question of up to 500 characters and choose the recordings to ask.');
          return;
        }
        const { question, scope: requestScope, destination } = parsed.data;
        let scope: AnswerEvidenceScope;
        try {
          scope = requestScope.kind === 'results' ? searchScope(requestScope.search) : requestScope;
        } catch (error) {
          sendError(res, 400, 'invalid_request', error instanceof Error ? error.message : 'Choose a valid search.');
          return;
        }
        await runGeneration(res, destination, 'answer', async ({ model, host, generate }, signal) => {
          const evidence = await selectAnswerEvidence(scope, question, signal);
          signal.throwIfAborted();
          const base = {
            model, host, entryCount: evidence.entryCount, narrowed: evidence.narrowed,
            passageCount: evidence.sources.length,
            reviewedEntryCount: new Set(evidence.sources.map(source => source.file)).size,
          };
          if (!evidence.sources.length) {
            res.json({ ...base, status: 'insufficient', claims: [], sources: [] } satisfies JournalAnswer);
            return;
          }
          if (!await waitForProcessing(signal)) {
            sendError(res, 409, 'busy', taskMessages.answer.processing);
            return;
          }
          const valid = () => revalidateAnswerSources(evidence.sources).length === evidence.sources.length;
          if (!valid()) {
            sendError(res, 409, 'stale_sources', 'A source passage changed. Ask again to use the current transcript.');
            return;
          }
          const answer = await generate({ question, sources: modelSources(evidence.sources) }, signal);
          signal.throwIfAborted();
          if (!valid()) {
            sendError(res, 409, 'stale_sources', 'A source passage changed while answering. Ask again to use the current transcript.');
            return;
          }
          const claims = answer.status === 'answered' ? answer.claims : [];
          const cited = new Set(claims.flatMap(claim => claim.sourceIds));
          const sources = answer.status === 'answered' ? evidence.sources.filter(source => cited.has(source.id)) : evidence.sources;
          res.json({ ...base, status: answer.status, claims, sources } satisfies JournalAnswer);
        });
      },
    },
    {
      path: '/notes/review',
      method: 'GET',
      handler: (req: Request, res: Response) => {
        res.set('Cache-Control', 'no-store');
        const range = rangeSchema.safeParse(req.query);
        if (!range.success) {
          sendError(res, 400, 'invalid_request', invalidRange);
          return;
        }
        try {
          res.json(journalReviewOverview(range.data));
        } catch (error) {
          sendAnswerError(res, error, 'review');
        }
      },
    },
    {
      path: '/notes/review',
      method: 'POST',
      handler: async (req: Request, res: Response) => {
        res.set('Cache-Control', 'no-store');
        const parsed = reviewRequest.safeParse(req.body);
        if (!parsed.success) {
          const destinationInvalid = parsed.error.issues.some(issue => issue.path[0] === 'destination');
          sendError(res, 400, 'invalid_request', destinationInvalid ? 'Check the model destination before generating a recap.' : invalidRange);
          return;
        }
        const { range, destination } = parsed.data;
        await runGeneration(res, destination, 'review', async ({ model, host, review }, signal) => {
          const evidence = await selectReviewEvidence(range, signal);
          signal.throwIfAborted();
          const base = {
            range, model, host, passageCount: evidence.sources.length, recordingCount: evidence.recordingCount,
            reviewedRecordingCount: new Set(evidence.sources.map(source => source.file)).size, narrowed: evidence.narrowed,
          };
          if (!evidence.sources.length) {
            res.json({ ...base, decisions: [], openQuestions: [], sources: [] } satisfies JournalReviewResult);
            return;
          }
          if (!await waitForProcessing(signal)) {
            sendError(res, 409, 'busy', taskMessages.review.processing);
            return;
          }
          const valid = () => revalidateReviewSources(evidence.sources).length === evidence.sources.length;
          if (!valid()) {
            sendError(res, 409, 'stale_sources', 'A source passage changed. Generate the review again to use the current transcript.');
            return;
          }
          const result = await review(modelSources(evidence.sources), signal);
          signal.throwIfAborted();
          if (!valid()) {
            sendError(res, 409, 'stale_sources', 'A source passage changed during the review. Generate it again to use the current transcript.');
            return;
          }
          const cited = new Set([...result.decisions, ...result.openQuestions].flatMap(claim => claim.sourceIds));
          const sources = evidence.sources.filter(source => cited.has(source.id));
          res.json({ ...base, ...result, sources } satisfies JournalReviewResult);
        });
      },
    },
    {
      path: '/notes/threads/changes',
      method: 'POST',
      handler: async (req: Request, res: Response) => {
        res.set('Cache-Control', 'no-store');
        const parsed = threadChangesRequest.safeParse(req.body);
        if (!parsed.success) {
          sendError(res, 400, 'invalid_request', 'Reopen the thread and check the selected items and model destination.');
          return;
        }
        const { destination, ...scope } = parsed.data;
        await runGeneration(res, destination, 'threadChanges', async ({ model, host, compareThread }, signal) => {
          const { sources, ...coverage } = await selectThreadChangeEvidence(scope, signal);
          signal.throwIfAborted();
          const base = { threadId: scope.threadId, revision: scope.revision, model, host, ...coverage };
          const dayByRecording = new Map(sources.filter(source => isJournalReviewDay(source.day)).map(source => [source.file, source.day]));
          if (new Set(dayByRecording.values()).size < 2) {
            res.json({ ...base, status: 'insufficient', passageCount: 0, decisionChanges: [], questionChanges: [], sources: [] } satisfies JournalThreadChanges);
            return;
          }
          if (!await waitForProcessing(signal)) {
            sendError(res, 409, 'busy', taskMessages.threadChanges.processing);
            return;
          }
          const stillCurrent = () => revalidateThreadChangeEvidence(scope, sources);
          if (!stillCurrent()) {
            sendError(res, 409, 'stale_sources', 'The thread or a source passage changed. Refresh the thread before comparing again.');
            return;
          }
          const result = await compareThread(modelSources(sources), signal);
          signal.throwIfAborted();
          if (!stillCurrent()) {
            sendError(res, 409, 'stale_sources', 'The thread or a source passage changed during the comparison. Refresh the thread before comparing again.');
            return;
          }
          const cited = new Set([...result.decisionChanges, ...result.questionChanges].flatMap(({ before, after }) => [...before.sourceIds, ...after.sourceIds]));
          res.json({ ...base, status: 'reviewed', passageCount: sources.length, ...result,
            sources: sources.filter(source => cited.has(source.id)),
          } satisfies JournalThreadChanges);
        });
      },
    },
  ];
}
