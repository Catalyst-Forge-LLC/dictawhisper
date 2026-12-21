export async function requestJournalLinks(url, { signal, body } = {}) {
  const response = await fetch(url, body === undefined ? { signal } : {
    signal, method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
  const data = await response.json().catch(() => null);
  if (!response.ok || !data) {
    const error = new Error(data?.error || 'Could not reach DictaWhisper. Try again.');
    error.status = response.status;
    error.code = data?.code;
    throw error;
  }
  return data;
}

export function passagePlayLabel(reference) {
  if (!reference?.audioRevision || !Number.isFinite(reference.start) || reference.start < 0
    || !['exact', 'estimated'].includes(reference.timing)) return '';
  const seconds = Math.floor(reference.start);
  const clock = `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
  return `${reference.timing === 'estimated' ? 'Play around' : 'Play'} ${clock}`;
}
