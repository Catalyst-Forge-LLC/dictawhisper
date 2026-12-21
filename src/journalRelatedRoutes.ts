import type { Request, Response } from 'express';
import { JournalEntryLinkError } from './lib/journalEntryLinkLib.ts';
import { JournalRelatedError, relatedRecordings, updateRelatedDismissal } from './lib/journalRelatedLib.ts';

function respond(res: Response, operation: () => unknown) {
  res.set('Cache-Control', 'no-store');
  try {
    res.json(operation());
  } catch (error) {
    if (error instanceof JournalRelatedError || error instanceof JournalEntryLinkError) {
      res.status(error.status).json({ error: error.message });
    } else {
      res.status(500).json({ error: 'Related recordings are unavailable. Try again.' });
    }
  }
}

export const journalRelatedRoutes = [
  {
    path: '/notes/related',
    method: 'GET',
    handler: (req: Request, res: Response) => respond(res, () => relatedRecordings(req.query.file)),
  },
  {
    path: '/notes/related',
    method: 'POST',
    handler: (req: Request, res: Response) => respond(res, () => updateRelatedDismissal(req.body)),
  },
];
