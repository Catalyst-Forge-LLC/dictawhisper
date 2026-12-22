import assert from 'node:assert/strict';
import { test } from 'node:test';
import { correctionCandidates, nearbyOriginalCue, savedWordingSelection } from '../client/src/lib/correctionReview.js';

test('correction review suggests current cues near the saved time and can still find a distant or untimed passage', () => {
  const nearby = { text: 'I checked the drain slope.', start: 44, end: 50 };
  const distant = { text: 'I fitted the nickelplate bracket.', start: 130, end: 135 };
  const untimed = { text: 'The supplier checked stock.', start: null, end: null };
  const edit = { before: 'nickelplate bracket', start: 45 };
  assert.deepEqual(correctionCandidates([distant, untimed, nearby], edit).map(row => row.index), [2, 0, 1]);
  assert.deepEqual(correctionCandidates([distant, untimed, nearby], edit, 'supplier stock').map(row => row.index), [1]);
  assert.equal(nearbyOriginalCue([distant, untimed, nearby], edit.start), nearby);
  assert.equal(nearbyOriginalCue([distant, untimed], edit.start), null);
});

test('saved wording replacement is offered for an explicit selection or one exact earlier phrase', () => {
  assert.deepEqual(savedWordingSelection('Order the coper bracket.', 'coper', 0, 0), { from: 10, to: 15, explicit: false });
  assert.equal(savedWordingSelection('The word coper appears twice: coper.', 'coper', 0, 0), null);
  assert.equal(savedWordingSelection('Order the copperplate.', 'copper', 0, 0), null);
  assert.equal(savedWordingSelection('The new bracket is ready.', 'coper', 0, 0), null);
  assert.deepEqual(savedWordingSelection('The new bracket is ready.', 'coper', 4, 7), { from: 4, to: 7, explicit: true });
});
