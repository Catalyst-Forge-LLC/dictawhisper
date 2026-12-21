import type { Request, Response } from 'express';
import { JournalEntryLinkError } from './lib/journalEntryLinkLib.ts';
import { buildMayDoHandoff, MayDoHandoffError } from './lib/mayDoHandoffLib.ts';
import { MayDoWorklistError } from './lib/mayDoWorklistLib.ts';

export const mayDoHandoffRoutes = [{
  path: '/notes/may-dos/handoff',
  method: 'POST',
  handler: (req: Request, res: Response) => {
    res.set('Cache-Control', 'no-store');
    try {
      res.json(buildMayDoHandoff(req.body));
    } catch (error) {
      if (error instanceof MayDoHandoffError || error instanceof MayDoWorklistError) {
        res.status(error.status).json({ code: error.code, error: error.message });
      } else if (error instanceof JournalEntryLinkError) {
        res.status(error.status).json({ code: 'invalid_source', error: error.message });
      } else {
        res.status(500).json({ code: 'handoff_unavailable', error: 'The MayDo handoff could not be prepared. Try again.' });
      }
    }
  },
}];
