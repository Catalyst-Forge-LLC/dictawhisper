export const CLEAN_PROMPT_VERSION = 4;

export type MayDoStatus = 'suggested' | 'selected' | 'done' | 'dismissed';
export type MayDo = {
  id: string;
  title: string;
  verb: string;
  sourceQuote: string;
  start: number | null;
  end: number | null;
  status: MayDoStatus;
  createdAt: string;
  updatedAt: string;
};
export type MayDoExtraction = {
  version: number;
  sourceHash: string;
  sourceKind?: 'original' | 'readable';
  createdAt: string;
  model?: string;
  host?: string;
};

export type WhisperWord = {
  word: string;
  start: number;
  end: number;
  probability?: number | null;
};

export type WhisperSegment = {
  id?: number;
  start: number;
  end: number;
  text: string;
  words?: WhisperWord[];
  avg_logprob?: number;
  compression_ratio?: number;
  no_speech_prob?: number;
};

export type PlaybackCue = {
  start: number | null;
  end: number | null;
  text: string;
};

/** How one cleanup pass was produced. Current text is also in `cleanedTranscription`. */
export type CleanupRecord = {
  text: string;
  versionId?: string;
  createdAt?: string;
  model?: string;
  host?: string;
  backend?: 'ollama' | 'openai';
  promptVersion?: number;
  dictawhisperVersion?: string;
};

/** Sidecar JSON next to a recording. Disk is the source of truth. */
export type AsrRecord = { engine: string; model: string; revision: string; comparisonOnly?: boolean; timing: string; warnings: string[]; windows: {start:number;end:number;text:string}[]; durationSec: number; totalSeconds: number; loadSeconds: number; inferenceSeconds: number; audioSha256: string; device: string; dtype: string; runtime: string; chunkSeconds: number };
export type TranscriptionDocument = {
  asr?: AsrRecord;
  /** Legacy Bark candidates are upgraded when reviewed and accepted. */
  asrExperiment?: AsrRecord;
  entryId?: string;
  followUp?: import('../shared/followUp.ts').FollowUpLink;
  savedMoments?: import('../shared/savedMomentState.ts').SavedMoment[];
  transcriptCorrections?: import('../shared/transcriptCorrections.ts').TranscriptCorrection[];
  transcriptCorrectionsRevision?: string;
  transcriptCorrectionReapplyUndo?: import('../shared/transcriptCorrections.ts').TranscriptCorrectionReapplyUndo;
  recordedDate?: string;
  recordedAt?: string;
  recordedAtSource?: string;
  originalFilename?: string;
  displayTitle?: string;
  tagsEditedAt?: string;
  text?: string;
  cleanedTranscription?: string;
  tags?: string[];
  mayDos?: MayDo[];
  mayDoExtraction?: MayDoExtraction;
  mayDoError?: string;
  segments?: WhisperSegment[];
  language?: string;
  elapsed?: string;
  thinking?: string;
  meta?: Record<string, unknown>;
  whisper?: Record<string, unknown>;
  playbackCues?: PlaybackCue[];
  playbackCuesSource?: string;
  cleanup?: CleanupRecord;
  cleanupHistory?: CleanupRecord[];
  cleanupError?: string;
  cleanupAttempts?: number;
  cleanupSkipped?: boolean;
  /** ffmpeg/preprocess could not read the audio. Do not retry until force. */
  audioError?: string;
  /** Immutable enhanced sibling; the UUID travels with the entry bundle. */
  audioEnhancement?: { versionId: string; preset: string; model: string; appliedAt: string };
  transcriptionQuality?: import('../lib/transcriptionQualityLib.ts').TranscriptionQuality;
  starred?: boolean;
  promptVersion?: number;
};
