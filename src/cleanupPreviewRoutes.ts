import type { Request, Response } from 'express';
import { z } from 'zod';
import { config } from './config.ts';
import { MAX_CLEANUP_PREVIEW_RECORDINGS } from './shared/cleanupPreview.ts';
import { CleanupPreviewModelError, resolveCleanupPreviewModel } from './lib/cleanupPreviewModelLib.ts';
import {
  CleanupPreviewJobError, cleanupPreviewDestinationSchema, getCleanupPreviewService,
} from './lib/cleanupPreviewService.ts';
import {
  CleanupPreviewStorageError, applyCleanupPreview, getCleanupPreview, undoCleanupPreview,
} from './lib/cleanupPreviewStorageLib.ts';

const filePath = z.string().trim().min(1).max(4096);
const id = z.string().uuid();
const selection = z.object({ file: filePath, id }).strict();
const start = z.object({
  files: z.array(filePath).min(1).max(MAX_CLEANUP_PREVIEW_RECORDINGS),
  destination: cleanupPreviewDestinationSchema,
}).strict();
const control = z.object({
  id, action: z.enum(['pause', 'resume', 'retry', 'end']), file: filePath.optional(),
}).strict();
const lookup = z.object({ file: filePath.optional(), id: id.optional(), candidate: id.optional() }).strict();
const modelQuery = z.object({ model: z.string().trim().min(1).max(256).optional() }).strict();

function readInput<T>(result: z.SafeParseReturnType<unknown, T>): T {
  if (result.success) return result.data;
  throw new CleanupPreviewJobError('invalid_request', 'Choose a valid recording, preview or model.', 400);
}

function handler(run: (req: Request, signal: AbortSignal) => unknown | Promise<unknown>) {
  return async (req: Request, res: Response) => {
    res.set('Cache-Control', 'no-store');
    const controller = new AbortController();
    const abort = () => controller.abort();
    res.once('close', abort);
    try {
      const result = await run(req, controller.signal);
      if (!controller.signal.aborted) res.json(result);
    } catch (error) {
      if (controller.signal.aborted) return;
      if (error instanceof CleanupPreviewJobError || error instanceof CleanupPreviewStorageError) {
        res.status(error.status).json({ code: error.code, error: error.message });
      } else if (error instanceof CleanupPreviewModelError) {
        res.status(error.code === 'invalid_response' ? 502 : 503).json({ code: error.code, error: error.message });
      } else {
        res.status(500).json({ code: 'unexpected_error', error: 'The cleanup comparison could not be completed. Try again.' });
      }
    } finally {
      res.off('close', abort);
    }
  };
}

export const cleanupPreviewRoutes = [
  {
    path: '/notes/cleanup-preview/model', method: 'GET',
    handler: handler(async (req, signal) => {
      const request = readInput(modelQuery.safeParse(req.query));
      const target = await resolveCleanupPreviewModel(request.model, signal);
      return { configuredModel: config.ollanet.cleanModel, model: target.model, host: target.host,
        backend: target.backend, models: target.models };
    }),
  },
  {
    path: '/notes/cleanup-preview', method: 'GET',
    handler: handler(req => {
      const request = readInput(lookup.safeParse(req.query));
      const service = getCleanupPreviewService();
      const current = service.snapshot();
      const job = request.id && current?.id !== request.id ? null : current;
      const row = job?.rows.find(item => item.file === request.file);
      const comparison = request.file && (request.candidate || !request.id || row?.candidateId)
        ? getCleanupPreview(request.file, request.candidate || (request.id ? row?.candidateId : undefined))
        : null;
      return { job, comparison, problem: service.problem || undefined };
    }),
  },
  {
    path: '/notes/cleanup-preview', method: 'POST',
    handler: handler(async (req, signal) => {
      const request = readInput(start.safeParse(req.body));
      return { job: await getCleanupPreviewService().start(request.files, request.destination, signal) };
    }),
  },
  {
    path: '/notes/cleanup-preview/control', method: 'POST',
    handler: handler(async (req, signal) => {
      const request = readInput(control.safeParse(req.body));
      return { job: await getCleanupPreviewService().control(request.id, request.action, request.file, signal) };
    }),
  },
  {
    path: '/notes/cleanup-preview/apply', method: 'POST',
    handler: handler(async req => {
      const request = readInput(selection.safeParse(req.body));
      return { comparison: await applyCleanupPreview(request.file, request.id) };
    }),
  },
  {
    path: '/notes/cleanup-preview/undo', method: 'POST',
    handler: handler(async req => {
      const request = readInput(selection.safeParse(req.body));
      return { comparison: await undoCleanupPreview(request.file, request.id) };
    }),
  },
];
