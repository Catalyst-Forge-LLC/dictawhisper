export type MayDoSourceIdentity = { entryId: string; id: string };

function validId(value: unknown, max: number): value is string {
  return typeof value === 'string' && Boolean(value.trim()) && value.length <= max && !/[\p{Cc}\p{Cs}]/u.test(value);
}

export function isMayDoSourceIdentity(value: { entryId?: unknown; id?: unknown }): value is MayDoSourceIdentity {
  return validId(value.entryId, 128) && validId(value.id, 200);
}

export function parseMayDoSourceOrigin(raw: unknown): string | null {
  if (typeof raw !== 'string' || !/^https?:\/\/[^/?#@\\]+\/?$/i.test(raw.trim()) || /\p{Cc}/u.test(raw)) return null;
  try {
    const url = new URL(raw.trim());
    return url.href === `${url.origin}/` ? url.origin : null;
  } catch {
    return null;
  }
}

export function parseMayDoSourceParams(params: URLSearchParams): MayDoSourceIdentity | null {
  if (params.getAll('sourceEntry').length !== 1 || params.getAll('sourceMayDo').length !== 1) return null;
  const identity = { entryId: params.get('sourceEntry'), id: params.get('sourceMayDo') };
  return isMayDoSourceIdentity(identity) ? identity : null;
}

export function mayDoSourceUrl(origin: unknown, identity: MayDoSourceIdentity): string | null {
  const verifiedOrigin = parseMayDoSourceOrigin(origin);
  if (!verifiedOrigin || !isMayDoSourceIdentity(identity)) return null;
  const params = new URLSearchParams({ view: 'maydos', sourceEntry: identity.entryId, sourceMayDo: identity.id });
  return `${verifiedOrigin}/?${params}`;
}
