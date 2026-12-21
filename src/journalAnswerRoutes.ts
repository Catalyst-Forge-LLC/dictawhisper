import type { Request, Response } from 'express';
import { setTimeout as delay } from 'node:timers/promises';
import { z } from 'zod';
import {
  JournalAnswerEvidenceError, revalidateAnswerSources, selectAnswerEvidence,
  type AnswerEvidenceScope,
} from './lib/journalAnswerEvidenceLib.ts';
import { JournalAnswerModelError, resolveJournalAnswerModel } from './lib/journalAnswerModelLib.ts';
import { noteSearchOptions } from './lib/noteSearchParams.ts';
import { MAX_PASSAGE_QUOTE } from './lib/passageEvidenceLib.ts';
import { beginInteractiveModelWork, q } from './lib/queueLib.ts';
import type { JournalAnswer } from './shared/journalAnswer.ts';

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
  destination: z.object({ model: z.string().min(1).max(256), host: z.string().min(1).max(1024) }).strict(),
}).strict();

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

function sendAnswerError(res: Response, error: unknown) {
  if (error instanceof JournalAnswerModelError) {
    if (error.code === 'invalid_response') {
      sendError(res, 502, error.code, 'The model returned an answer without verifiable citations. Try asking again or narrow the question.');
    } else {
      sendError(res, 503, error.code, error.message);
    }
    return;
  }
  if (error instanceof JournalAnswerEvidenceError) {
    sendError(res, error.code === 'stale_sources' ? 409 : 400, error.code, error.message);
    return;
  }
  sendError(res, 500, 'unexpected_error', 'DictaWhisper could not finish the answer. Try again.');
}

export function createJournalAnswerRoutes() {
  let answerInProgress = false;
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
        if (answerInProgress) {
          sendError(res, 409, 'busy', 'DictaWhisper is answering another question. Try again when it finishes.');
          return;
        }
        answerInProgress = true;
        const releasePriority = beginInteractiveModelWork();
        const { signal, release } = disconnectSignal(res);
        try {
          const { model, host, generate } = await resolveJournalAnswerModel(signal);
          signal.throwIfAborted();
          if (model !== destination.model || host !== destination.host) {
            sendError(res, 409, 'destination_changed', 'The answer model or host changed. Review the new destination and ask again.');
            return;
          }
          if (!await waitForProcessing(signal)) {
            sendError(res, 409, 'busy', 'DictaWhisper is processing audio. Ask again after the current work finishes.');
            return;
          }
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
            sendError(res, 409, 'busy', 'DictaWhisper is processing audio. Ask again after the current work finishes.');
            return;
          }
          const valid = () => revalidateAnswerSources(evidence.sources).length === evidence.sources.length;
          if (!valid()) {
            sendError(res, 409, 'stale_sources', 'A source passage changed. Ask again to use the current transcript.');
            return;
          }
          const answer = await generate({ question, sources: evidence.sources.map(({ id, title, day, reference }) => (
            { id, title, day, quote: reference.quote }
          )) }, signal);
          signal.throwIfAborted();
          if (!valid()) {
            sendError(res, 409, 'stale_sources', 'A source passage changed while answering. Ask again to use the current transcript.');
            return;
          }
          const claims = answer.status === 'answered' ? answer.claims : [];
          const cited = new Set(claims.flatMap(claim => claim.sourceIds));
          const sources = answer.status === 'answered' ? evidence.sources.filter(source => cited.has(source.id)) : evidence.sources;
          res.json({ ...base, status: answer.status, claims, sources } satisfies JournalAnswer);
        } catch (error) {
          if (!signal.aborted) sendAnswerError(res, error);
        } finally {
          release();
          releasePriority();
          answerInProgress = false;
        }
      },
    },
  ];
}
