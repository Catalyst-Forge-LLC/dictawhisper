export const passageStateLabel = {
  idle: 'Ready to build',
  building: 'Indexing passages',
  paused: 'Paused',
  ready: 'Ready',
  offline: 'Model unavailable',
  disabled: 'Turned off',
  empty: 'Waiting for transcripts',
};

export function passageCountLabel(coverage) {
  const { ready, total, unplannedNotes = 0 } = coverage;
  if (unplannedNotes > 0) {
    return `${ready.toLocaleString()} passages indexed · ${unplannedNotes.toLocaleString()} recordings still to check`;
  }
  return `${ready.toLocaleString()} of ${total.toLocaleString()} passages indexed`;
}

export function passageSearchNotice(coverage, mode, requestedMode, settingsChanged) {
  if (requestedMode === 'lex') return 'Showing word matches.';
  if (settingsChanged) return 'Passage indexing changed. Refresh matches to use the current index.';
  const { state, ready, total } = coverage;
  const wordsOnly = mode === 'lex';
  if (state === 'idle') return 'Build the passage index to jump to matches by meaning.';
  if (state === 'offline') return wordsOnly
    ? 'Meaning search is unavailable. Showing word matches.'
    : 'Indexing is waiting for the embedding model.';
  if (state === 'disabled') return 'Meaning search is turned off. Showing word matches.';
  if (state === 'empty') return 'Meaning search is waiting for transcripts.';
  if (state === 'building' || state === 'paused') {
    const progress = total > 0 ? passageCountLabel(coverage) + '.' : '';
    const stateLabel = state === 'building' ? 'Indexing passages.' : 'Passage indexing is paused.';
    return [stateLabel, progress, wordsOnly ? 'Showing word matches.' : ''].filter(Boolean).join(' ');
  }
  if (wordsOnly) return 'Meaning search did not respond. Showing word matches.';
  return ready > 0 ? `Meaning search · ${passageCountLabel(coverage)}` : 'Meaning search';
}
