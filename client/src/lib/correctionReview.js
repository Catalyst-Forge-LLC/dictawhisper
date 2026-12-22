const isTime = value => Number.isFinite(value) && value >= 0;
const word = /[\p{L}\p{M}\p{N}\p{Pc}]/u;

export function correctionCueHasTime(cue) { return isTime(cue?.start); }

// Times suggest a place to listen in the current transcript, with no claim that
// the saved correction still refers to those words.
function distanceFromCue(cue, seconds) {
  if (!isTime(seconds) || !correctionCueHasTime(cue)) return Infinity;
  const end = isTime(cue.end) && cue.end > cue.start ? cue.end : cue.start;
  return Math.max(cue.start - seconds, seconds - end, 0);
}

function words(text) {
  return (text.toLowerCase().match(/[\p{L}\p{M}\p{N}]+/gu) || []).filter(word => word.length >= 3);
}

export function correctionCandidates(passages, edit, query = '') {
  const filters = query.trim().toLowerCase().split(/\s+/u).filter(Boolean);
  const earlier = new Set(words([edit.prefix, edit.before, edit.suffix, edit.after].filter(Boolean).join(' ')));
  const candidates = passages.flatMap((cue, index) => {
    const text = typeof cue?.text === 'string' ? cue.text.trim() : '';
    if (!text || !filters.every(term => text.toLowerCase().includes(term))) return [];
    const distance = distanceFromCue(cue, edit.start);
    const shared = new Set(words(text).filter(word => earlier.has(word))).size;
    return [{ cue, index, text, distance, shared, near: distance <= 8 }];
  });
  if (filters.length) return candidates;
  return candidates.sort((a, b) => Number(b.near) - Number(a.near) || (a.near && b.near ? a.distance - b.distance : 0)
    || b.shared - a.shared || a.index - b.index);
}

export function nearbyOriginalCue(passages, time) {
  let candidate = null;
  let closest = 8;
  for (const cue of passages) {
    const distance = distanceFromCue(cue, time);
    if (distance <= closest && (!candidate || distance < closest)) {
      closest = distance;
      candidate = cue;
    }
  }
  return candidate;
}

export function savedWordingSelection(text, earlier, from, to) {
  if (Number.isInteger(from) && Number.isInteger(to) && from >= 0 && to > from && to <= text.length) {
    return { from, to, explicit: true };
  }
  if (!earlier) return null;
  let match;
  for (let index = text.indexOf(earlier); index >= 0; index = text.indexOf(earlier, index + 1)) {
    const end = index + earlier.length;
    if (word.test(earlier[0]) && word.test(text[index - 1] || '')) continue;
    if (word.test(earlier.at(-1)) && word.test(text[end] || '')) continue;
    if (match) return null;
    match = { from: index, to: end, explicit: false };
  }
  return match || null;
}
