export const FOLLOW_UP_SUBJECT_LIMIT = 160;

/** Human-owned backlink. Source paths are deliberately absent so moving a recording cannot break it. */
export type FollowUpLink = {
  entryId: string;
  momentId?: string;
  subject?: string;
};

export type FollowUpIntent = {
  file?: string;
  entryId?: string;
  momentId?: string;
  subject?: string;
};
