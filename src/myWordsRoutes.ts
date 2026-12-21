import type { Request, Response } from 'express';
import { MyWordsError, readMyWords, updateMyWords } from './lib/myWordsLib.ts';

function respond(res: Response, operation: () => unknown) {
  res.set('Cache-Control', 'no-store');
  try {
    res.json(operation());
  } catch (error) {
    if (error instanceof MyWordsError) res.status(error.status).json({ error: error.message });
    else res.status(500).json({ error: 'My Words could not be opened. Try again.' });
  }
}

export const myWordsRoutes = [
  {
    path: '/settings/my-words',
    method: 'GET',
    handler: (_req: Request, res: Response) => respond(res, readMyWords),
  },
  {
    path: '/settings/my-words',
    method: 'POST',
    handler: (req: Request, res: Response) => respond(res, () => updateMyWords(req.body)),
  },
];
