import { readableParagraphs } from './readableParagraphs.ts';
import type { PlaybackCue, TranscriptionDocument } from '../types/transcription.ts';
import { projectTranscriptCorrections } from './transcriptCorrections.ts';

export type PassageSource = 'original' | 'readable';

export type PassageReference = {
  entryId?: string;
  source: PassageSource;
  transcriptRevision: string;
  /** Zero-based index in the reader's passage list, followed by UTF-16 offsets in that passage. */
  cueIndex: number;
  from: number;
  to: number;
  quote: string;
  quoteFingerprint: string;
  start: number | null;
  end: number | null;
  timing: 'exact' | 'estimated' | 'unavailable';
  audioRevision: string | null;
};

export type SearchEvidence =
  | { kind: 'passage'; reference: PassageReference; match?: 'meaning' }
  | { kind: 'passage'; reference: PassageReference; match: 'my-words'; highlights: Array<{ from: number; to: number }> }
  | { kind: 'correction'; correctionId: string; quote: string }
  | { kind: 'title' | 'filename' | 'tags' | 'distributed' };

export type PassageRevisions = {
  original: string;
  readable: string | null;
  audioRevision: string | null;
};

function modelTranscriptPassages(json: TranscriptionDocument | null | undefined, original = false): PlaybackCue[] {
  const cleaned = String(json?.cleanedTranscription || '').trim();
  if (original || !cleaned) {
    if (Array.isArray(json?.segments) && json.segments.length) return json.segments;
    return String(json?.text || '').split(/\n{2,}/)
      .filter(text => text.trim()).map(text => ({ text, start: null, end: null }));
  }
  if (Array.isArray(json?.playbackCues) && json.playbackCues.length) {
    return json.playbackCues.flatMap(cue => {
      const paragraphs = readableParagraphs(cue.text);
      // Split an old long cue without guessing the timing for its later pieces.
      return paragraphs.map((text, index) => ({
        text,
        start: index === 0 ? cue.start : null,
        end: paragraphs.length === 1 ? cue.end : null,
      }));
    });
  }
  return readableParagraphs(cleaned).map(text => ({ text, start: null, end: null }));
}

/** The human overlay is applied after paragraph layout and playback alignment. */
export function transcriptCorrectionProjection(json: TranscriptionDocument | null | undefined) {
  return projectTranscriptCorrections(modelTranscriptPassages(json), json?.transcriptCorrections);
}

/** The server and reader use the same passage breaks and ordinals. */
export function displayedTranscriptPassages(json: TranscriptionDocument | null | undefined, original = false): PlaybackCue[] {
  return original ? modelTranscriptPassages(json, true) : transcriptCorrectionProjection(json).passages;
}
