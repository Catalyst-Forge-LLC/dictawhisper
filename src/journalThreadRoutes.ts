import type { Request, Response } from 'express';
import { JournalEntryLinkError } from './lib/journalEntryLinkLib.ts';
import { changeJournalThread, JournalThreadError, listJournalThreads, openJournalBrief, openJournalThread } from './lib/journalThreadLib.ts';
import { SavedMomentError } from './lib/savedMomentLib.ts';

function respond(res: Response, operation: () => unknown) {
  res.set('Cache-Control', 'no-store');
  try { res.json(operation()); }
  catch (error) {
    if (error instanceof JournalThreadError || error instanceof JournalEntryLinkError || error instanceof SavedMomentError) {
      res.status(error.status).json({ error: error.message });
    } else {
      res.status(500).json({ error: 'Threads could not be opened or saved. Try again.' });
    }
  }
}

export const journalThreadRoutes = [
  {
    path: '/notes/threads',
    method: 'GET',
    handler: (_req: Request, res: Response) => respond(res, listJournalThreads),
  },
  {
    path: '/notes/threads/open',
    method: 'GET',
    handler: (req: Request, res: Response) => respond(res, () => openJournalThread(req.query.id)),
  },
  {
    path: '/notes/threads/brief',
    method: 'GET',
    handler: (req: Request, res: Response) => respond(res, () => openJournalBrief(req.query.threadId, req.query.briefId)),
  },
  {
    path: '/notes/threads',
    method: 'POST',
    handler: (req: Request, res: Response) => respond(res, () => changeJournalThread(req.body)),
  },
];
