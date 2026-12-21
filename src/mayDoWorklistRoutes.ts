import type { Request, Response } from 'express';
import z from 'zod';
import { MAY_DO_STATUSES } from './shared/mayDoState.ts';
import { isJournalReviewDay } from './shared/journalReview.ts';
import { isMayDoSourceIdentity } from './shared/mayDoSource.ts';
import { EntryCursorError } from './lib/journalIndexLib.ts';
import { findJournalLinkEntry, JournalEntryLinkError } from './lib/journalEntryLinkLib.ts';
import { describeMayDoGroups } from './lib/mayDoGroupsLib.ts';
import { listMayDoDuplicates, listMayDoWorklist, MayDoWorklistError, resolveMayDoWorkItem } from './lib/mayDoWorklistLib.ts';

const date = z.string().refine(isJournalReviewDay);
const tag = z.string().trim().min(1).max(240);
const worklistQuery = z.object({
  status: z.enum(MAY_DO_STATUSES).optional(),
  since: date.optional(), until: date.optional(),
  year: z.string().regex(/^[1-9]\d{3}$/).optional(), month: z.string().regex(/^(?:0[1-9]|1[0-2])$/).optional(),
  folder: z.enum(['active', 'unfiled', 'holding']).optional(),
  tag: z.union([tag, z.array(tag).min(1).max(40)]).optional(), cursor: z.string().min(1).max(2048).optional(),
  limit: z.string().regex(/^\d{1,2}$/).transform(Number).pipe(z.number().min(1).max(50)).optional(),
}).strict().refine(query => (!query.month || Boolean(query.year)) && (!query.since || !query.until || query.since <= query.until));

const duplicateQuery = z.object({
  file: z.string().min(1).max(4096).optional(), entryId: z.string().min(1).max(128).optional(),
  id: z.string().min(1).max(200),
}).strict().refine(value => Boolean(value.file || value.entryId));

const sourceQuery = z.object({ entryId: z.string(), id: z.string() }).strict().refine(isMayDoSourceIdentity);

function respond(res: Response, operation: () => unknown) {
  res.set('Cache-Control', 'no-store');
  try {
    res.json(operation());
  } catch (error) {
    if (error instanceof MayDoWorklistError) {
      res.status(error.status).json({ code: error.code, error: error.message });
    } else if (error instanceof JournalEntryLinkError) {
      res.status(error.status).json({ error: error.message });
    } else if (error instanceof EntryCursorError) {
      res.status(error.code === 'cursor_expired' ? 409 : 400).json({ code: error.code, error: error.message });
    } else {
      res.status(500).json({ code: 'unavailable', error: 'The MayDo worklist is unavailable. Try again.' });
    }
  }
}

export const mayDoWorklistRoutes = [
  {
    path: '/notes/may-dos/source',
    method: 'GET',
    handler: (req: Request, res: Response) => respond(res, () => {
      const parsed = sourceQuery.safeParse(req.query);
      if (!parsed.success) throw new MayDoWorklistError(400, 'invalid_source', 'This MayDo source link is incomplete or invalid.');
      const action = resolveMayDoWorkItem(parsed.data);
      if (action) return { file: action.file, reference: action.reference, issue: action.reference ? null : 'passage_unavailable' };
      const entry = findJournalLinkEntry(parsed.data.entryId);
      return { file: entry.file, reference: null, issue: 'maydo_unavailable' };
    }),
  },
  {
    path: '/notes/may-dos/worklist',
    method: 'GET',
    handler: (req: Request, res: Response) => respond(res, () => {
      const parsed = worklistQuery.safeParse(req.query);
      if (!parsed.success) throw new MayDoWorklistError(400, 'invalid_request', 'Check the worklist filters and try again.');
      const { tag, ...scope } = parsed.data;
      const page = listMayDoWorklist({ ...scope, tags: typeof tag === 'string' ? [tag] : tag });
      return { ...page, items: describeMayDoGroups(page.items) };
    }),
  },
  {
    path: '/notes/may-dos/duplicates',
    method: 'GET',
    handler: (req: Request, res: Response) => respond(res, () => {
      const parsed = duplicateQuery.safeParse(req.query);
      if (!parsed.success) throw new MayDoWorklistError(400, 'invalid_request', 'Choose a current MayDo from the worklist.');
      return listMayDoDuplicates(parsed.data);
    }),
  },
];
