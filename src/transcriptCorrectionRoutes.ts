import type { Request, Response } from 'express';
import { JournalEntryLinkError } from './lib/journalEntryLinkLib.ts';
import { removeTranscriptCorrection, saveTranscriptCorrection, TranscriptCorrectionError } from './lib/transcriptCorrectionLib.ts';

function respond(operation: (body: unknown) => unknown) {
  return (req: Request, res: Response) => {
    res.set('Cache-Control', 'no-store');
    try {
      res.json(operation(req.body));
    } catch (error) {
      if (error instanceof TranscriptCorrectionError) res.status(error.status).json({ code: error.code, error: error.message });
      else if (error instanceof JournalEntryLinkError) res.status(error.status).json({ error: error.message });
      else res.status(500).json({ code: 'corrections_unavailable', error: 'Could not update the transcript correction. Reopen the recording before retrying.' });
    }
  };
}

export const transcriptCorrectionRoutes = [
  { path: '/notes/transcript-corrections', method: 'POST', handler: respond(saveTranscriptCorrection) },
  { path: '/notes/transcript-corrections/remove', method: 'POST', handler: respond(removeTranscriptCorrection) },
];
