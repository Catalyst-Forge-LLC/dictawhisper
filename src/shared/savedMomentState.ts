import type { PassageReference } from './passageReference.ts';

/** The reference and label are human-owned sidecar data. */
export type SavedMoment = {
  id: string;
  label?: string;
  createdAt: string;
  reference: PassageReference;
};

export const savedMomentIdPattern = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
export const savedMomentDatePattern = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

export function isSavedMoment(value: unknown): value is SavedMoment {
  if (!value || typeof value !== 'object') return false;
  const row = value as SavedMoment;
  const ref = row.reference;
  return typeof row.id === 'string' && savedMomentIdPattern.test(row.id)
    && typeof row.createdAt === 'string' && savedMomentDatePattern.test(row.createdAt)
    && (row.label === undefined || typeof row.label === 'string')
    && Boolean(ref && typeof ref.entryId === 'string' && ref.entryId.length < 129
      && (ref.source === 'original' || ref.source === 'readable')
      && typeof ref.transcriptRevision === 'string' && typeof ref.quoteFingerprint === 'string'
      && Number.isSafeInteger(ref.cueIndex) && ref.cueIndex >= 0
      && Number.isSafeInteger(ref.from) && ref.from >= 0 && Number.isSafeInteger(ref.to) && ref.to > ref.from
      && typeof ref.quote === 'string' && Boolean(ref.quote.trim())
      && (ref.start === null || (Number.isFinite(ref.start) && ref.start >= 0))
      && (ref.end === null || (Number.isFinite(ref.end) && ref.end >= 0))
      && ['exact', 'estimated', 'unavailable'].includes(ref.timing)
      && (ref.audioRevision === null || typeof ref.audioRevision === 'string'));
}

export function validSavedMoments(rows: unknown): SavedMoment[] {
  return Array.isArray(rows) ? rows.filter(isSavedMoment) : [];
}
