export const MAX_CLEANUP_PREVIEW_RECORDINGS = 5;

export type CleanupPreviewDestination = {
  model: string;
  host: string;
  backend: 'ollama' | 'openai';
};

export type CleanupPreviewIssue = {
  kind: 'names' | 'amounts' | 'dates' | 'negation' | 'omission';
  message: string;
  excerpt?: string;
};

export type CleanupPreviewOutput = {
  text: string;
  issues: CleanupPreviewIssue[];
  elapsedMs: number;
  promptVersion: number;
};

export type CleanupPreviewComparison = {
  id: string;
  file: string;
  title: string;
  day: string;
  status: 'ready' | 'applied' | 'undone' | 'stale';
  original: string;
  current: string;
  candidate: string;
  currentModel?: string;
  currentHost?: string;
  destination: CleanupPreviewDestination;
  issues: CleanupPreviewIssue[];
  elapsedMs: number;
  promptVersion: number;
  createdAt: string;
  canApply: boolean;
  canUndo: boolean;
  reason: string;
  audioRevision: string | null;
};

export type CleanupPreviewRow = {
  file: string;
  title: string;
  day: string;
  status: 'queued' | 'waiting' | 'running' | 'ready' | 'failed';
  candidateId?: string;
  error?: string;
};

export type CleanupPreviewJob = {
  id: string;
  state: 'queued' | 'running' | 'paused' | 'completed';
  destination: CleanupPreviewDestination;
  rows: CleanupPreviewRow[];
  createdAt: string;
};
