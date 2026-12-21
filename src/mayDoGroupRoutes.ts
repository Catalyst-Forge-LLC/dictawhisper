import type { Request, Response } from 'express';
import { JournalEntryLinkError } from './lib/journalEntryLinkLib.ts';
import { changeMayDoGroup, MayDoGroupsError, openMayDoGroup } from './lib/mayDoGroupsLib.ts';
import { MayDoWorklistError } from './lib/mayDoWorklistLib.ts';

function respond(res: Response, operation: () => unknown) {
  res.set('Cache-Control', 'no-store');
  try {
    res.json(operation());
  } catch (error) {
    if (error instanceof MayDoGroupsError) {
      res.status(error.status).json({ code: error.code, error: error.message });
    } else if (error instanceof JournalEntryLinkError || error instanceof MayDoWorklistError) {
      res.status(error.status).json({ error: error.message });
    } else {
      res.status(500).json({ error: 'The MayDo group could not be opened or saved. Try again.' });
    }
  }
}

export const mayDoGroupRoutes = [
  {
    path: '/notes/may-dos/group',
    method: 'GET',
    handler: (req: Request, res: Response) => respond(res, () => openMayDoGroup(req.query)),
  },
  {
    path: '/notes/may-dos/group',
    method: 'POST',
    handler: (req: Request, res: Response) => respond(res, () => changeMayDoGroup(req.body)),
  },
];
