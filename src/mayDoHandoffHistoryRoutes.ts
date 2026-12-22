import type { Request, Response } from 'express';
import { EntryCursorError } from './lib/journalIndexLib.ts';
import { listMayDoHandoffHistory, MayDoHandoffHistoryError, recordMayDoHandoffReceipt } from './lib/mayDoHandoffHistoryLib.ts';
import { MayDoWorklistError } from './lib/mayDoWorklistLib.ts';

function respond(res: Response, operation: () => unknown) {
  res.set('Cache-Control', 'no-store');
  try {
    res.json(operation());
  } catch (error) {
    if (error instanceof MayDoHandoffHistoryError || error instanceof MayDoWorklistError) {
      res.status(error.status).json({ code: error.code, error: error.message });
    } else if (error instanceof EntryCursorError) {
      res.status(error.code === 'cursor_expired' ? 409 : 400).json({ code: error.code, error: error.message });
    } else {
      res.status(500).json({ code: 'tracking_unavailable', error: 'Handoff history is unavailable. Try again.' });
    }
  }
}

export const mayDoHandoffHistoryRoutes = [
  {
    path: '/notes/may-dos/handoff/history', method: 'GET',
    handler: (req: Request, res: Response) => respond(res, () => listMayDoHandoffHistory(req.query)),
  },
  {
    path: '/notes/may-dos/handoff/receipt', method: 'POST',
    handler: (req: Request, res: Response) => respond(res, () => recordMayDoHandoffReceipt(req.body)),
  },
];
