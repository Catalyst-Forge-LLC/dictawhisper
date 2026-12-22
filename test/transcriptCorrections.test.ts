import test from 'node:test';
import assert from 'node:assert/strict';
import { displayedTranscriptPassages, transcriptCorrectionProjection, type PassageSource } from '../src/shared/passageReference.ts';
import { buildTranscriptCorrection, type TranscriptCorrection } from '../src/shared/transcriptCorrections.ts';
import type { PlaybackCue, TranscriptionDocument } from '../src/types/transcription.ts';

function cue(text: string, start: number | null = null, end: number | null = null): PlaybackCue {
  return { text, start, end };
}

function correction(source: PassageSource, passage: PlaybackCue, replacement: string, id = 'edit-one'): TranscriptCorrection {
  const edit = buildTranscriptCorrection(source, passage, replacement);
  assert.ok(edit);
  return { ...edit, id, createdAt: '2026-12-21T12:00:00.000Z' };
}

test('human edits on raw-only recordings display in Readable with the original timing and unchanged machine text', () => {
  const source = cue('Call Katherine about the Red Barn.', 8, 12);
  const edit = correction('original', source, 'Call Katerina about the Red Barn.');
  const json: TranscriptionDocument = { text: source.text,
    segments: [{ text: source.text, start: 8, end: 12 }], transcriptCorrections: [edit] };
  assert.equal(edit.before, 'Katherine');
  assert.equal(edit.after, 'Katerina');
  assert.deepEqual(transcriptCorrectionProjection(json), {
    passages: [cue('Call Katerina about the Red Barn.', 8, 12)],
    corrections: [{ id: edit.id, state: 'applied', cueIndex: 0 }],
  });
  assert.equal(displayedTranscriptPassages(json, true)[0].text, source.text);
  assert.equal(json.text, source.text);
});

test('a correction follows the matching words when cleanup moves them into another cue', () => {
  const source = cue('On Thursday I met Roberto downtown.', 24, 29);
  const edit = correction('readable', source, 'On Thursday I met Roberta downtown.');
  const json: TranscriptionDocument = { cleanedTranscription: 'Schedules changed.\n\nOn Thursday I met Roberto downtown. The rest of the afternoon was quiet.',
    playbackCues: [cue('Schedules changed.', 0, 2), cue('On Thursday I met  Roberto downtown. The rest of the afternoon was quiet.', 20, 34)],
    transcriptCorrections: [edit] };
  const { passages, corrections } = transcriptCorrectionProjection(json);
  assert.equal(passages[1].text, 'On Thursday I met  Roberta downtown. The rest of the afternoon was quiet.');
  assert.deepEqual(corrections, [{ id: edit.id, state: 'applied', cueIndex: 1 }]);
  assert.match(json.cleanedTranscription!, /Roberto/);
});

test('a precise multiword correction can cross two adjacent reprocessed cues', () => {
  const source = cue('We will meet at cloud coffee tomorrow.', 10, 15);
  const edit = correction('readable', source, 'We will meet at Cloud Cafe tomorrow.');
  const json: TranscriptionDocument = { cleanedTranscription: 'We will meet at cloud\n\ncoffee tomorrow.',
    playbackCues: [cue('We will meet at cloud', 10, 12), cue('coffee tomorrow.', 12, 15)], transcriptCorrections: [edit] };
  const { passages, corrections } = transcriptCorrectionProjection(json);
  assert.deepEqual(passages.map(item => item.text.trim()), ['We will meet at Cloud Cafe', 'tomorrow.']);
  assert.deepEqual(corrections, [{ id: edit.id, state: 'applied', cueIndex: 0 }]);
  assert.equal(passages[1].start, 12);
});

test('timing disambiguates identical phrases and untimed ambiguity retains the edit for review', () => {
  const repeated = 'Call Davyd tomorrow.';
  const timed = correction('readable', cue(repeated, 24, 28), 'Call David tomorrow.');
  const doc = { cleanedTranscription: `${repeated}\n\n${repeated}`, playbackCues: [cue(repeated, 2, 6), cue(repeated, 24, 28)] };
  assert.deepEqual(transcriptCorrectionProjection({ ...doc, transcriptCorrections: [timed] }).passages.map(row => row.text),
    [repeated, 'Call David tomorrow.']);
  const untimed = correction('readable', cue(repeated), 'Call David tomorrow.');
  const { passages, corrections } = transcriptCorrectionProjection({ ...doc, transcriptCorrections: [untimed] });
  assert.deepEqual(passages.map(row => row.text), [repeated, repeated]);
  assert.deepEqual(corrections, [{ id: untimed.id, state: 'needs_review', cueIndex: null }]);
});

test('corrections do not attach to a different word or to another occurrence outside the original passage', () => {
  const edit = correction('original', cue('Tell Ann about it.', 3, 5), 'Tell Anne about it.');
  const later = [cue('Tell Annie about it.', 3, 5), cue('Tell Ann about it.', 43, 45)];
  const stable = transcriptCorrectionProjection({ cleanedTranscription: later.map(row => row.text).join('\n\n'),
    playbackCues: later, transcriptCorrections: [edit] });
  assert.deepEqual(stable.passages, later);
  assert.deepEqual(stable.corrections, [{ id: edit.id, state: 'needs_review', cueIndex: null }]);
});

test('an already-corrected model cue is recognized and human edits can build on an earlier one', () => {
  const raw = cue('Talk to Ren.', 2, 5);
  const first = correction('readable', raw, 'Talk to Renee.');
  assert.deepEqual(transcriptCorrectionProjection({ cleanedTranscription: 'Talk to Renee.', transcriptCorrections: [first] }).corrections,
    [{ id: first.id, state: 'present', cueIndex: 0 }]);
  const second = correction('readable', cue('Talk to Renee.', 2, 5), 'Talk to Renée.', 'edit-two');
  const overlay = transcriptCorrectionProjection({ cleanedTranscription: raw.text, playbackCues: [raw], transcriptCorrections: [first, second] });
  assert.equal(overlay.passages[0].text, 'Talk to Renée.');
  assert.deepEqual(overlay.corrections.map(row => row.state), ['applied', 'applied']);
});

test('insertions, deletions, and Unicode text retain usable offsets', () => {
  const raw = cue('Hello 𝓐da today.', 2, 5);
  const first = correction('readable', raw, 'Hello Ada today.');
  assert.equal(first.before, '𝓐da');
  const second = correction('readable', cue('Hello Ada today.', 2, 5), 'Hello Ada.');
  const third = correction('readable', cue('Hello Ada.', 2, 5), 'Hello to Ada.');
  assert.equal(transcriptCorrectionProjection({ cleanedTranscription: raw.text, playbackCues: [raw],
    transcriptCorrections: [first, second, third] }).passages[0].text, 'Hello to Ada.');
  assert.equal(buildTranscriptCorrection('readable', raw, 'Hello   𝓐da today.'), null);
});
