import type { Request, Response } from 'express';
import { setTimeout as delay } from 'node:timers/promises';
import { z } from 'zod';
import { generateJournalChapters, getJournalChapterStatus, JournalChapterError } from './lib/journalChapterLib.ts';
import { beginInteractiveModelWork, previewModelShouldWait } from './lib/queueLib.ts';

const fileSchema = z.string().min(1).max(4096);
const generateRequest = z.object({
  file: fileSchema,
  destination: z.object({ model: z.string().min(1).max(256), host: z.string().min(1).max(1024) }).strict(),
}).strict();

function disconnectSignal(res: Response) {
  const controller = new AbortController();
  const abort = () => controller.abort();
  res.once('close', abort);
  return { signal: controller.signal, release: () => res.off('close', abort) };
}

function sendError(res: Response, error: unknown) {
  if (error instanceof JournalChapterError) {
    res.status(error.status).json({ code: error.code, error: error.message });
  } else {
    res.status(500).json({ code: 'unexpected_error', error: 'DictaWhisper could not prepare chapters. Try again.' });
  }
}

export function createJournalChapterRoutes() {
  let generating = false;
  return [
    {
      path: '/notes/chapters',
      method: 'GET',
      handler: async (req: Request, res: Response) => {
        res.set('Cache-Control', 'no-store');
        const file = fileSchema.safeParse(req.query.file);
        if (!file.success) {
          res.status(400).json({ code: 'invalid_request', error: 'Choose a recording to see its chapters.' });
          return;
        }
        const { signal, release } = disconnectSignal(res);
        try {
          const status = await getJournalChapterStatus(file.data, signal);
          if (!signal.aborted) res.json(status);
        } catch (error) {
          if (!signal.aborted) sendError(res, error);
        } finally {
          release();
        }
      },
    },
    {
      path: '/notes/chapters',
      method: 'POST',
      handler: async (req: Request, res: Response) => {
        res.set('Cache-Control', 'no-store');
        const request = generateRequest.safeParse(req.body);
        if (!request.success) {
          res.status(400).json({ code: 'invalid_request', error: 'Choose a recording and review the chapter model before generating.' });
          return;
        }
        if (generating) {
          res.status(409).json({ code: 'busy', error: 'DictaWhisper is generating chapters for another recording. Try again when it finishes.' });
          return;
        }
        generating = true;
        const { signal, release } = disconnectSignal(res);
        let releasePriority: (() => void) | undefined;
        try {
          const waitUntil = Date.now() + 8_000;
          while (previewModelShouldWait() && Date.now() < waitUntil) await delay(250, undefined, { signal });
          if (previewModelShouldWait()) {
            res.status(409).json({ code: 'busy', error: 'DictaWhisper is processing audio or answering a question. Try again after it finishes.' });
            return;
          }
          releasePriority = beginInteractiveModelWork();
          const { file, destination } = request.data;
          const chapters = await generateJournalChapters(file, destination, signal);
          if (!signal.aborted) res.json({ chapters });
        } catch (error) {
          if (!signal.aborted) sendError(res, error);
        } finally {
          releasePriority?.();
          release();
          generating = false;
        }
      },
    },
  ];
}
