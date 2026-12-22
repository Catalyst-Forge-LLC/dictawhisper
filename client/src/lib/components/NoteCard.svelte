<script>
  import AppIcon from './AppIcon.svelte';
  import TranscriptionQuality from './TranscriptionQuality.svelte';
  import { afterUpdate, createEventDispatcher, onDestroy, onMount, tick } from 'svelte';
  import { displayName, markPreview } from '../markPreview.js';
  import MayDoReview from './MayDoReview.svelte';
  import AudioImprovementDialog from './AudioImprovementDialog.svelte';
  import CleanupPreviewDialog from './CleanupPreviewDialog.svelte';
  import PassageCorrectionEditor from './PassageCorrectionEditor.svelte';
  import CorrectionReviewPanel from './CorrectionReviewPanel.svelte';
  import RecordingChapters from './RecordingChapters.svelte';
  import RelatedRecordings from './RelatedRecordings.svelte';
  import { audioReviews } from '../audioReviewState.js';
  export let connected = false, saveMayDoStatus, extractMayDos;
  import { stageCopy } from '../activityState.js';
  import { MY_WORD_LENGTH_LIMIT, myWordKey } from '../../../../src/shared/myWords.ts';
  import { transcriptCorrectionProjection } from '../../../../src/shared/passageReference.ts';
  import { MAX_TRANSCRIPT_CORRECTION_TEXT } from '../../../../src/shared/transcriptCorrections.ts';
  import { requestJournalLinks } from '../journalLinks.js';

  import { entryPresentation, transcriptPassages, transcriptCopyText, activeMayDoCount, mayDoCounts, markEntryMatch, markEntryRanges, copyTranscriptText, selectedPassageText } from '../entryPresentation.js';
  export let saveDisplayTitle;
  export let transcription;
  export let variant = 'note';
  export let activityItem = null;
  export let query = '';
  export let selectedTags = [];
  export let expanded = false;
  export let selected = false;
  export let showRaw = false;
  export let busy = false;
  export let playing = false;
  export let disambiguate = false;
  export let landCue = null;
  export let passageRequest = null;
  export let saveMoment = null;
  export let refreshTranscript = null;
  export let reviewCorrectionRequest = null;
  export let askEnabled = false;

  const dispatch = createEventDispatcher();
  let tagDraft = '';
  export let detailTab = 'transcript';
  export let savedTime = 0;
  let audioElement;
  let audioRestored = false;
  let card;
  let landedFor = '';
  let landedRequest = null;
  let sourceNotice = '';
  let momentFeedback = '';
  let momentError = '';
  let momentSaving = false;
  let correctionEditor = null;
  let correctionDraft = '';
  let correctionSaving = false;
  let correctionError = '';
  let correctionNotice = '';
  let correctionConflict = false;
  let correctionUndo = null;
  let correctionReview;
  let reviewingCorrection = null;
  let correctionReviewTrigger = null;
  let handledCorrectionRequest;
  let resumeAt = null;
  let playAttempt = 0;
  let copiedSegment = '';
  let copyError = '';
  let copyTimer;
  let playTime;
  let audioDuration;
  let playError = '';
  let pendingSeek = null;
  let playWaitTimer;
  let speed = '1';
  let followAudio = false;
  let lastFollow = -1;
  let findOpen = false;
  let findQuery = '';
  let findInput;
  let matchCursor = -1;
  let searchCursor = -1;
  let titleEditing = false;
  let titleInput;
  let titleDraft = '';
  let titleError = '';
  let titleSaving = false;
  let moreOpen = false;
  let improveAudioOpen = false;
  let compareCleanupOpen = false;
  let reviewAttemptId = '', reviewTrigger;
  $: review = $audioReviews[transcription.jsonFile];
  $: pendingVersions = review?.pending || [];
  $: onlyBarkComparisons = pendingVersions.length > 0 && pendingVersions.every(candidate => candidate.model === 'bark-pro');
  onMount(() => audioReviews.watch(transcription.jsonFile));
  function openAudioReview(event, id = '') {
    reviewTrigger = event.currentTarget;
    reviewAttemptId = id; audioElement?.pause(); improveAudioOpen = true;
  }
  let lastAudioVersion = null;
  $: audioVersion = transcription.transcriptionJson?.audioEnhancement?.versionId || 'source';
  $: if (lastAudioVersion !== audioVersion) {
    if (lastAudioVersion !== null) {
      audioElement?.pause(); audioRestored = false; savedTime = 0; playTime = 0;
      clearTimeout(playWaitTimer); pendingSeek = null; resumeAt = null; playAttempt += 1;
    }
    lastAudioVersion = audioVersion;
  }
  let moreButton;
  let morePanel;
  function closeActions() {
    moreOpen = false;
    moreButton?.focus({ preventScroll: true });
  }
  function fitMore() {
    if (!moreOpen || !morePanel) return;
    const readerBottom = card?.closest('.detail-scroll')?.getBoundingClientRect().bottom ?? window.innerHeight;
    const available = Math.min(window.innerHeight, readerBottom) - morePanel.getBoundingClientRect().top - 8;
    morePanel.style.maxHeight = `${Math.max(0, Math.min(620, available))}px`;
  }
  let findButton;
  let selectedPassages = [];
  let selectingPassages = false;
  let selectionSource = '';
  let wordSelection = '';
  let selectionFallback = '';
  let copyingSelection = false;
  let copiedSelectionCount = 0;
  $: passageSource = JSON.stringify([transcription.jsonFile, original, passages.map(row => [row.text, row.start, row.end])]);
  $: if (selectionSource !== passageSource) {
    if (selectionFallback) copyError = '';
    selectionSource = passageSource; selectedPassages = []; selectingPassages = false; selectionFallback = ''; wordSelection = '';
    if (copiedSegment === 'selected') copiedSegment = '';
  }
  $: selectedText = selectedPassageText(passages, selectedPassages);
  function selectPassage(index, checked) {
    selectingPassages = true;
    selectedPassages = checked ? [...new Set([...selectedPassages, index])] : selectedPassages.filter(value => value !== index);
    selectionFallback = ''; copyError = ''; copiedSegment = '';
  }

  function readWordSelection() {
    const selection = window.getSelection();
    if (!selection?.rangeCount) return;
    const range = selection.getRangeAt(0);
    const cue = node => (node.nodeType === Node.ELEMENT_NODE ? node : node.parentElement)?.closest('.cue-text');
    const from = cue(range.startContainer), to = cue(range.endContainer);
    if (from && from === to && card?.contains(from)) wordSelection = selection.toString().trim();
  }

  function rememberSpelling() {
    readWordSelection();
    const selectedCue = selectedPassages.length === 1 ? passages[selectedPassages[0]]?.text?.trim() : '';
    const excerpt = wordSelection || selectedCue || '';
    const key = myWordKey(excerpt);
    const alias = key && excerpt.length <= MY_WORD_LENGTH_LIMIT && !/[\r\n]/.test(excerpt) && key.split(' ').length <= 6 ? excerpt : '';
    if (moreOpen) closeActions();
    dispatch('rememberspelling', { excerpt: excerpt.length > 280 ? excerpt.slice(0, 280) + '…' : excerpt, alias });
  }

  onMount(() => {
    if (variant !== 'detail') return;
    document.addEventListener('selectionchange', readWordSelection);
    return () => document.removeEventListener('selectionchange', readWordSelection);
  });

  const selectedAskLimit = 12;
  function askSelected(event) {
    const transcriptRevision = transcription.passageContext?.[activeSource];
    if (!transcriptRevision || !selectedPassages.length || selectedPassages.length > selectedAskLimit) return;
    const selectors = [...selectedPassages].sort((a, b) => a - b)
      .map(cueIndex => ({ source: activeSource, cueIndex, transcriptRevision }));
    dispatch('ask', { trigger: event.currentTarget, selectors });
  }
  async function beginPassageSelection() {
    selectingPassages = true; moreOpen = false; await tick();
    card?.querySelector('.passage-select input')?.focus({preventScroll:true});
  }
  async function clearPassageSelection() {
    selectedPassages = []; selectingPassages = false; selectionFallback = ''; copyError = ''; copiedSegment = '';
    await tick(); moreButton?.focus({preventScroll:true});
  }
  async function copySelectedPassages() {
    if (!selectedText || copyingSelection) return;
    const text = selectedText, count = selectedPassages.length, source = selectionSource;
    copyingSelection = true;
    try {
      const result = await copyTranscriptText(text, navigator.clipboard);
      if (selectionSource !== source) return;
      selectionFallback = result.error ? text : '';
      copyError = result.error ? 'Could not copy. Select the combined text below and copy it manually.' : '';
      copiedSelectionCount = count; copiedSegment = result.error ? '' : 'selected';
      clearTimeout(copyTimer); if (!result.error) copyTimer = setTimeout(() => copiedSegment = '', 1500);
    } finally { copyingSelection = false; }
  }
  $: presentation = entryPresentation(transcription);
  $: savedCorrections = Array.isArray(transcription.transcriptionJson?.transcriptCorrections) ? transcription.transcriptionJson.transcriptCorrections : [];
  $: correctionStates = savedCorrections.length ? transcriptCorrectionProjection(transcription.transcriptionJson).corrections : [];
  $: correctionsToReview = savedCorrections.filter(edit => correctionStates.some(state => state.id === edit.id && state.state === 'needs_review'));
  $: readableReviewPassages = reviewingCorrection ? transcriptPassages(transcription.transcriptionJson) : [];
  $: originalReviewPassages = reviewingCorrection ? transcriptPassages(transcription.transcriptionJson, true) : [];
  $: correctedPassages = new Set(correctionStates.filter(state => state.cueIndex !== null && state.state !== 'needs_review').map(state => state.cueIndex));
  $: correctionRevision = transcription.transcriptionJson?.transcriptCorrectionsRevision || '';
  $: if (expanded && detailTab === 'transcript' && transcription.passageContext?.readable && reviewCorrectionRequest
    && reviewCorrectionRequest.requestId !== handledCorrectionRequest && !correctionEditor && !correctionSaving && !reviewingCorrection) {
    handledCorrectionRequest = reviewCorrectionRequest.requestId;
    const pendingCorrection = correctionsToReview.find(edit => edit.id === reviewCorrectionRequest.id);
    if (pendingCorrection) beginCorrectionReview(pendingCorrection);
  }
  $: hasReadable = Boolean(cleaned || (savedCorrections.length && transcription.passageContext?.readable));
  $: original = correctionEditor ? correctionEditor.source === 'original' : !hasReadable || showRaw;
  $: correctionStale = Boolean(correctionEditor && (correctionConflict
    || correctionEditor.transcriptRevision !== transcription.passageContext?.[correctionEditor.source]
    || correctionEditor.audioRevision !== (transcription.passageContext?.audioRevision ?? null)
    || correctionEditor.expectedRevision !== correctionRevision));
  $: cleanupSource = transcription.transcriptionJson;
  $: canPreviewCleanup = Boolean(typeof cleanupSource?.text === 'string' && cleanupSource.text.trim()
    || Array.isArray(cleanupSource?.segments) && cleanupSource.segments.some(segment => typeof segment?.text === 'string' && segment.text.trim()));
  $: cleanupRunning = ['queued_cleanup', 'cleaning'].includes(activityItem?.stage);
  $: cleanupFailed = Boolean(transcription.transcriptionJson?.cleanupError && transcription.transcriptionJson.cleanupError !== 'skipped');
  function createReadable() {
    if (busy || cleanupRunning) return;
    dispatch('raw', { jsonFile: transcription.jsonFile, show: false });
    dispatch('retry', transcription.jsonFile);
  }

  function beginCorrectionReview(edit, trigger = null) {
    if (correctionEditor || correctionSaving || reviewingCorrection) return;
    correctionReviewTrigger = trigger;
    correctionNotice = ''; correctionError = ''; followAudio = false;
    reviewingCorrection = edit;
  }

  async function closeCorrectionReview() {
    const trigger = correctionReviewTrigger;
    reviewingCorrection = null; correctionReviewTrigger = null;
    await tick();
    if (trigger?.isConnected) trigger.focus({ preventScroll: true });
    else if (correctionReview) {
      correctionReview.open = true;
      correctionReview.querySelector('summary')?.focus();
    } else card?.querySelector('.reader-controls .dw-segmented .is-on')?.focus();
  }

  async function reappliedCorrection(data) {
    const result = data.corrections?.find(row => row.id === data.correction.id);
    reviewingCorrection = null; correctionReviewTrigger = null;
    correctionNotice = 'Correction reapplied in Readable.';
    sourceNotice = '';
    correctionUndo = data.canUndoReapply ? { id: data.correction.id, revision: data.revision, operation: 'reapply' } : null;
    dispatch('correctionchanged', data.note);
    dispatch('raw', { jsonFile: transcription.jsonFile, show: false });
    await tick();
    if (Number.isInteger(result?.cueIndex)) focusCorrection(result.cueIndex);
    else card?.querySelector('.reader-controls .dw-segmented .is-on')?.focus();
  }

  async function beginCorrection(event, cueIndex) {
    const cue = passages[cueIndex];
    const initial = String(cue?.text || '').trim();
    const transcriptRevision = transcription.passageContext?.[activeSource];
    if (!connected || busy || correctionEditor || reviewingCorrection || correctionSaving || !transcriptRevision || !initial || initial.length > MAX_TRANSCRIPT_CORRECTION_TEXT) return;
    correctionError = ''; correctionNotice = ''; correctionConflict = false;
    followAudio = false;
    correctionEditor = { cueIndex, initial, start: cueHasTime(cue) ? cue.start : null, source: activeSource,
      transcriptRevision, audioRevision: transcription.passageContext?.audioRevision ?? null, expectedRevision: correctionRevision,
      trigger: event.currentTarget };
    correctionDraft = initial;
    await tick();
    scrollPassage(cueIndex);
  }

  async function cancelCorrection() {
    const editor = correctionEditor;
    correctionEditor = null; correctionDraft = ''; correctionError = ''; correctionConflict = false;
    await tick();
    if (editor?.trigger.isConnected) editor.trigger.focus({ preventScroll: true });
    else card?.querySelector(`#cue-${editor?.cueIndex}`)?.focus({ preventScroll: true });
  }

  function correctionFailure(error) {
    correctionError = error?.message || 'Could not save the correction. Try again.';
    if (error?.code === 'stale_passage' || error?.code === 'stale_corrections') {
      correctionConflict = true;
      void Promise.resolve(refreshTranscript?.()).catch(() => {});
    }
  }

  function focusCorrection(cueIndex) {
    scrollPassage(cueIndex);
    card?.querySelector(`#cue-${cueIndex}`)?.focus({ preventScroll: true });
  }

  async function saveCorrection() {
    const editor = correctionEditor;
    const replacement = correctionDraft.trim();
    if (!editor || !connected || busy || correctionSaving || correctionStale || !replacement || replacement === editor.initial) return;
    correctionSaving = true; correctionError = '';
    try {
      const { cueIndex, source, transcriptRevision, audioRevision, expectedRevision, start } = editor;
      const data = await requestJournalLinks('/notes/transcript-corrections', {
        body: { file: transcription.jsonFile, cueIndex, source, transcriptRevision, audioRevision, expectedRevision, replacement },
      });
      if (!data?.note?.jsonFile || !data?.correction?.id) throw new Error('DictaWhisper did not confirm this correction. Your draft is kept.');
      correctionEditor = null; correctionDraft = ''; correctionConflict = false; sourceNotice = '';
      correctionUndo = { id: data.correction.id, revision: data.revision, cueIndex, source, start };
      const result = data.corrections?.find(row => row.id === data.correction.id);
      const applies = Number.isInteger(result?.cueIndex) && result.state !== 'needs_review';
      correctionNotice = applies ? 'Correction saved in Readable.' : 'Correction saved for review.';
      dispatch('correctionchanged', data.note);
      if (applies) dispatch('raw', { jsonFile: transcription.jsonFile, show: false });
      await tick();
      if (applies) focusCorrection(result.cueIndex);
      else if (correctionReview) {
        correctionReview.open = true;
        correctionReview.querySelector('summary')?.focus();
      }
    } catch (error) { correctionFailure(error); }
    finally { correctionSaving = false; }
  }

  async function removeCorrection(edit, undo = false) {
    if (!edit || !connected || busy || correctionSaving || correctionEditor || reviewingCorrection) return;
    correctionSaving = true; correctionError = '';
    try {
      const undoReapply = undo && edit.operation === 'reapply';
      const data = await requestJournalLinks(undoReapply ? '/notes/transcript-corrections/undo-reapply' : '/notes/transcript-corrections/remove', {
        body: { file: transcription.jsonFile, id: edit.id, expectedRevision: undo ? edit.revision : correctionRevision },
      });
      if (!data?.note?.jsonFile) throw new Error('DictaWhisper did not confirm removal. Try again.');
      if (correctionUndo?.id === edit.id) correctionUndo = null;
      correctionNotice = undoReapply ? 'Correction returned to review.' : undo ? 'Correction undone.' : 'Saved correction removed.';
      dispatch('correctionchanged', data.note);
      if (undo && edit.source === 'original') dispatch('raw', { jsonFile: transcription.jsonFile, show: true });
      await tick();
      if (undoReapply && correctionReview) {
        correctionReview.open = true;
        correctionReview.querySelector('summary')?.focus();
      } else if (undo) focusCorrection(edit.cueIndex);
      else if (correctionReview) correctionReview.querySelector('summary')?.focus({ preventScroll: true });
      else card?.querySelector('.reader-controls .dw-segmented .is-on')?.focus({ preventScroll: true });
    } catch (error) { correctionFailure(error); }
    finally { correctionSaving = false; }
  }
  $: passages = transcriptPassages(transcription.transcriptionJson, original);
  $: resultEvidence = transcription.evidence;
  $: resultReference = resultEvidence?.kind === 'passage' ? resultEvidence.reference : null;
  $: resultByMeaning = resultEvidence?.kind === 'passage' && resultEvidence.match === 'meaning';
  $: resultByMyWords = resultEvidence?.kind === 'passage' && resultEvidence.match === 'my-words';
  $: requestedReference = passageRequest?.reference;
  $: activeSource = original ? 'original' : 'readable';
  $: activePassage = matchPassage(passages, activeSource, requestedReference, transcription.passageContext, transcription.transcriptionJson?.entryId);
  $: activePlayback = activePassage >= 0 && canPlayReference(requestedReference, transcription.passageContext ?? null)
    ? requestedReference : null;
  $: if (matchCursor >= findMatches.length) matchCursor = -1;
  $: fullText = transcriptCopyText(transcription.transcriptionJson, original);
  $: findMatches = findQuery.trim() ? passages.flatMap((row, index) => {
    const text = String(row.text).toLowerCase(), term = findQuery.trim().toLowerCase();
    const matches = []; let at = text.indexOf(term);
    while (at >= 0) { matches.push({ index, at }); at = text.indexOf(term, at + term.length); }
    return matches;
  }) : [];
  $: searchMatches = query.trim() && !/^filename:/i.test(query) ? passages.map((row, index) => query.trim().split(/\s+/).filter(token => token.length > 1).some(token => String(row.text).toLowerCase().includes(token.toLowerCase())) ? index : -1).filter(index => index >= 0) : [];
  $: if (!titleEditing) titleDraft = transcription.transcriptionJson?.displayTitle || '';
  async function renameTitle() {
    titleError = ''; titleSaving = true;
    try { await saveDisplayTitle(transcription.jsonFile, titleDraft); titleEditing = false; await tick(); moreButton?.focus({ preventScroll: true }); }
    catch (error) { titleError = error.message || 'Could not save title. Your draft is kept.'; }
    finally { titleSaving = false; }
  }
  async function copyFull() {
    selectionFallback = "";
    const result = await copyTranscriptText(fullText, navigator.clipboard); copyError = result.error;
    if (!copyError) { copiedSegment = 'full'; clearTimeout(copyTimer); copyTimer = setTimeout(() => copiedSegment = '', 1500); }
  }
  async function openFind() { if (detailTab !== 'transcript') chooseTab('transcript'); findOpen = true; await tick(); findInput?.focus(); }
  async function beginTitleEdit() { titleEditing = true; moreOpen = false; await tick(); titleInput?.focus(); titleInput?.select(); }
  function scrollPassage(index) {
    followAudio = false;
    const node = card?.querySelector(`#cue-${index}`), reader = card?.closest('.detail-scroll');
    if (node && reader) reader.scrollTop += node.getBoundingClientRect().top - reader.getBoundingClientRect().top - (card.querySelector('.reader-controls')?.getBoundingClientRect().height || 0) - 8;
  }
  function stepMatch(direction) {
    if (!findMatches.length) return;
    matchCursor = (matchCursor + direction + findMatches.length) % findMatches.length;
    scrollPassage(findMatches[matchCursor].index);
  }
  function stepSearch(direction) {
    if (!searchMatches.length) return;
    searchCursor = (searchCursor + direction + searchMatches.length) % searchMatches.length;
    scrollPassage(searchMatches[searchCursor]);
  }
  function setSpeed(value) {
    speed = value; if (audioElement) audioElement.playbackRate = Number(speed);
    try { localStorage.setItem('dw.playback-speed.v1', speed); } catch { /* Browser storage is optional. */ }
  }
  function playbackFailed() { clearTimeout(playWaitTimer); pendingSeek = null; const code = audioElement?.error?.code; playError = code === 4 ? 'Audio is missing or unsupported. Reading and copying are still available.' : code === 3 ? 'This audio could not be decoded. Reading and copying are still available.' : code === 2 ? 'Audio could not load because of a network error. Reading and copying are still available.' : 'Audio could not play. Reading and copying are still available.'; }
  async function playAudio() {
    const attempt = ++playAttempt;
    try {
      playError = ''; await audioElement.play();
      if (attempt === playAttempt) resumeAt = null;
    } catch {
      if (attempt !== playAttempt) return;
      if (audioElement?.error) playbackFailed();
      else playError = 'Playback was blocked. Try Play audio or use the player controls.';
    }
  }
  function retryAudio() {
    if (resumeAt !== null) setAudioPosition(resumeAt, true);
    else void playAudio();
  }
  function updateAudio(event) {
    playTime = event.currentTarget.currentTime;
    if (audioRestored) dispatch('time', { item: transcription, event });
    if (!followAudio || event.currentTarget.paused) return;
    const index = passages.findIndex((cue, i) => cueActive(transcription, cue, i, playTime));
    if (index < 0 || index === lastFollow) return;
    lastFollow = index;
    const node = card?.querySelector(`#cue-${index}`), reader = card?.closest('.detail-scroll');
    if (node && reader) reader.scrollTop += node.getBoundingClientRect().top - reader.getBoundingClientRect().top - card.querySelector('.reader-controls').getBoundingClientRect().height - 8;
  }
  onMount(() => {
    if (!expanded) return;
    try { const saved = localStorage.getItem('dw.playback-speed.v1'); if (['0.75','1','1.25','1.5','2'].includes(saved)) speed = saved; } catch { /* Optional storage. */ }
    const reader = card.closest('.detail-scroll');
    const manual = () => followAudio = false;
    const pause = () => audioElement?.pause();
    const closeMore = event => { if (moreOpen && !card.querySelector('.more')?.contains(event.target)) moreOpen = false; };
    const escapeMore = event => { if (moreOpen && event.key === 'Escape' && card.contains(document.activeElement)) { moreOpen = false; moreButton?.focus(); } };
    window.addEventListener('pointerdown', closeMore); window.addEventListener('keydown', escapeMore);
    window.addEventListener('resize', fitMore);
    reader?.addEventListener('scroll', fitMore, { passive: true });
    reader?.addEventListener('wheel', manual, { passive: true });
    reader?.addEventListener('touchstart', manual, { passive: true });
    reader?.addEventListener('pointerdown', manual, { passive: true });
    reader?.addEventListener('keydown', manual);
    window.addEventListener('dw-recording-started', pause);
    return () => { window.removeEventListener('resize', fitMore); reader?.removeEventListener('scroll', fitMore); window.removeEventListener('pointerdown', closeMore); window.removeEventListener('keydown', escapeMore); reader?.removeEventListener('wheel', manual); reader?.removeEventListener('touchstart', manual); reader?.removeEventListener('pointerdown', manual); reader?.removeEventListener('keydown', manual); window.removeEventListener('dw-recording-started', pause); };
  });
  onDestroy(() => { clearTimeout(copyTimer); clearTimeout(playWaitTimer); playAttempt += 1; audioElement?.pause(); });
  function chooseTab(tab) { detailTab = tab; dispatch('tab', { file: transcription.jsonFile, tab }); }
  function selectEntry(event, tab) {
    dispatch('toggle', {
      file: transcription.jsonFile,
      keyboard: event.detail === 0,
      tab,
      reference: tab ? undefined : resultReference || undefined,
      correctionId: !tab && resultEvidence?.kind === 'correction' ? resultEvidence.correctionId : undefined,
    });
  }
  function playResult(event) {
    if (!event.isTrusted || !canPlayReference(resultReference)) return;
    dispatch('toggle', { file: transcription.jsonFile, keyboard: event.detail === 0, reference: resultReference, play: true });
  }
  function restoreAudio(event) {
    const audio = event.currentTarget;
    audio.playbackRate = Number(speed);
    audioDuration = Number.isFinite(audio.duration) ? audio.duration : null;
    if (!audioRestored) {
      audioRestored = true;
      audio.currentTime = Math.min(Math.max(0, savedTime), audioDuration ?? savedTime);
    }
    if (pendingSeek !== null) {
      const seek = pendingSeek;
      clearTimeout(playWaitTimer); pendingSeek = null;
      seekToMoment(seek);
    }
  }

  async function copySegment(text, key) {
    selectionFallback = "";
    const result = await copyTranscriptText(text, navigator.clipboard);
    copyError = result.error; copiedSegment = copyError ? '' : key;
    clearTimeout(copyTimer);
    if (!copyError) copyTimer = setTimeout(() => copiedSegment = '', 1500);
  }

  function tagsOf(item) {
    const tags = item.transcriptionJson?.tags;
    return Array.isArray(tags) ? tags.map((tag) => String(tag).trim()).filter(Boolean) : [];
  }

  function cleanedOf(item) {
    const json = item.transcriptionJson || {};
    if (json._partial) return json.hasCleaned ? String(json.preview || '').trim() : '';
    return String(json.cleanedTranscription || json.preview || '').trim();
  }

  function preview(text, limit = 200) {
    const oneLine = String(text || '').replace(/\s+/g, ' ').trim();
    if (oneLine.length <= limit) return oneLine;
    return `${oneLine.slice(0, limit)}…`;
  }

  function audioUrl(jsonFile, version = 'source', revision) {
    return `/audio?file=${encodeURIComponent(jsonFile)}&version=${version}${revision ? `&rev=${encodeURIComponent(revision)}` : ''}`;
  }

  function audioDownloadUrl(jsonFile) {
    return `/audio?file=${encodeURIComponent(jsonFile)}&download=1`;
  }

  function sidecarDownloadUrl(jsonFile) {
    return `/note?file=${encodeURIComponent(jsonFile)}&download=1`;
  }

  function cleanupLabel(json) {
    const row = json?.cleanup;
    if (!row || typeof row !== 'object') return '';
    const parts = [];
    if (row.createdAt) parts.push(String(row.createdAt).slice(0, 10));
    if (row.model) parts.push(row.model);
    if (row.host) parts.push(row.host);
    const earlier = Array.isArray(json.cleanupHistory) ? json.cleanupHistory.length : 0;
    if (earlier) parts.push(`${earlier} earlier`);
    return parts.join(' · ');
  }

  function formatTime(seconds) {
    const total = Math.max(0, Math.floor(Number(seconds) || 0));
    const minutes = Math.floor(total / 60);
    const rest = total % 60;
    return `${minutes}:${String(rest).padStart(2, '0')}`;
  }

  function cueHasTime(cue) {
    return typeof cue?.start === 'number' && Number.isFinite(cue.start);
  }

  function playCue(event, cue) {
    if (!event?.isTrusted || event.type !== 'click' || !cueHasTime(cue) || !audioElement) return;
    setAudioPosition(cue.start, true);
  }

  function setAudioPosition(seconds, play) {
    if (!audioElement || !Number.isFinite(seconds) || seconds < 0) return;
    clearTimeout(playWaitTimer); playAttempt += 1;
    if (!play) audioElement.pause();
    const seek = { seconds, play };
    playError = ''; pendingSeek = seek; resumeAt = play ? seconds : null; audioRestored = true;
    if (audioElement.readyState >= 1) { pendingSeek = null; seekToMoment(seek); }
    else { playWaitTimer = setTimeout(playbackFailed, 10000); audioElement.load(); }
  }

  function seekToMoment({ seconds, play }) {
    const duration = audioElement.duration;
    if (Number.isFinite(duration) && seconds >= duration) {
      playError = 'This moment is outside the available audio. Reading and copying are still available.';
      resumeAt = null;
      return;
    }
    audioElement.currentTime = seconds;
    if (play) void playAudio();
  }

  function canPlayReference(reference, context) {
    return !!reference?.audioRevision && cueHasTime(reference) && reference.start >= 0
      && (reference.timing === 'exact' || reference.timing === 'estimated')
      && (context === undefined || context?.audioRevision === reference.audioRevision);
  }

  function matchPassage(rows, source, reference, context, entryId) {
    if (!reference || reference.source !== source || (reference.entryId && reference.entryId !== entryId)) return -1;
    const currentRevision = context?.[source];
    if (context && currentRevision !== reference.transcriptRevision) return -1;
    const text = rows[reference.cueIndex]?.text;
    if (typeof text !== 'string' || !Number.isInteger(reference.from) || !Number.isInteger(reference.to)
      || reference.from < 0 || reference.to <= reference.from || reference.to > text.length) return -1;
    if (typeof reference.quote === 'string') {
      return text.slice(reference.from, reference.to) === reference.quote ? reference.cueIndex : -1;
    }
    return reference.transcriptRevision && currentRevision === reference.transcriptRevision ? reference.cueIndex : -1;
  }

  function passageMarkup(text, reference, find) {
    if (!reference) return markEntryMatch(text, find);
    const { from, to } = reference;
    return markEntryMatch(text.slice(0, from), '') + '<mark>' + markEntryMatch(text.slice(from, to), '') + '</mark>' + markEntryMatch(text.slice(to), '');
  }

  async function savePassage(index) {
    const text = String(passages[index]?.text || '');
    if (!saveMoment || momentSaving || !text.trim()) return;
    const reference = index === activePassage && requestedReference.quoteFingerprint
      ? { ...requestedReference, quote: text.slice(requestedReference.from, requestedReference.to) }
      : {
        source: activeSource,
        cueIndex: index,
        quote: text,
        transcriptRevision: transcription.passageContext?.[activeSource],
        audioRevision: transcription.passageContext?.audioRevision,
      };
    momentSaving = true;
    momentError = ''; momentFeedback = '';
    try {
      await saveMoment(transcription.jsonFile, reference);
      momentFeedback = 'Moment saved';
    } catch (error) { momentError = error?.message || 'Could not save this moment. Try again.'; }
    finally { momentSaving = false; }
  }

  function cueActive(item, cue, index, current) {
    if (!cueHasTime(cue)) return false;
    if (typeof current !== 'number') return false;
    const next = passages[index + 1];
    const end = cue.end > cue.start ? cue.end : next ? next.start : Infinity;
    return current >= cue.start && current < end;
  }

  function folderOf(jsonFile) {
    const norm = String(jsonFile || '').replace(/\\/g, '/');
    if (/\/_holding(?:\/|$)/i.test(norm)) return 'holding';
    if (/\/_unfiled(?:\/|$)/i.test(norm)) return 'unfiled';
    return '';
  }

  function hasDateName(jsonFile) {
    return /^\d{4}-\d{2}-\d{2}/.test(displayName(jsonFile));
  }

  function isStarred(item) {
    return Boolean(item.transcriptionJson?.starred);
  }

  function addTag() {
    const tag = tagDraft.trim();
    if (!tag) return;
    const next = [...tagsOf(transcription), tag];
    tagDraft = '';
    dispatch('savetags', { jsonFile: transcription.jsonFile, tags: next });
  }

  function removeTag(tag) {
    dispatch('savetags', {
      jsonFile: transcription.jsonFile,
      tags: tagsOf(transcription).filter((item) => item !== tag),
    });
  }

  function landTarget() {
    if (!expanded) return;
    if (!passageRequest && landedRequest) {
      if (pendingSeek !== null) {
        clearTimeout(playWaitTimer); pendingSeek = null; resumeAt = null;
      }
      landedRequest = null;
    }
    if (passageRequest) {
      if (landedRequest === passageRequest || detailTab !== 'transcript' || !card) return;
      const el = activePassage < 0 ? null : card.querySelector(`#cue-${activePassage}`);
      if (activePassage >= 0 && !el) return;
      landedRequest = passageRequest;
      momentFeedback = ''; momentError = '';
      sourceNotice = passageRequest.message || (requestedReference && !el
        ? 'This passage has changed. Open the recording or search again for the current text.' : '');
      if (el) {
        scrollPassage(activePassage);
        if (passageRequest.focus) el.focus({ preventScroll: true });
      }
      const playback = activePlayback || passageRequest.audioOnly;
      if (canPlayReference(playback, transcription.passageContext ?? null)) {
        setAudioPosition(playback.start, Boolean(passageRequest.play));
      } else {
        clearTimeout(playWaitTimer); pendingSeek = null; resumeAt = null;
        if (passageRequest.play) sourceNotice ||= 'Audio at this moment is unavailable. You can still read the recording.';
      }
      return;
    }
    if (landCue == null) return;
    const key = `${transcription.jsonFile}:${landCue}`;
    if (landedFor === key) return;
    const el = card?.querySelector(`#cue-${landCue}`);
    if (!el) return;
    landedFor = key;
    const reader = card.closest('.detail-scroll');
    if (reader) reader.scrollTop += el.getBoundingClientRect().top - reader.getBoundingClientRect().top - (card.querySelector('.reader-controls')?.getBoundingClientRect().height || 0) - 8;
  }

  afterUpdate(landTarget);

  $: cleaned = cleanedOf(transcription);
  $: cleanedBy = cleanupLabel(transcription.transcriptionJson);
  $: tags = tagsOf(transcription);
  $: starred = isStarred(transcription);
  $: holding = folderOf(transcription.jsonFile) === 'holding';
  $: unfiled = folderOf(transcription.jsonFile) === 'unfiled';
  $: tagFieldId = `tag-${String(transcription.jsonFile || '').replace(/[^a-zA-Z0-9_-]/g, '_')}`;
</script>

<article
  bind:this={card}
  data-entry-key={transcription.jsonFile}
  class={variant === "detail" ? "note reader-body" : "note dw-card"}
  class:is-open={expanded}
  class:is-selected={selected}
  class:is-playing={playing}
  class:is-hit={variant === 'hit'}
>
  {#if variant !== "detail"}
  <div class="note-top">
    <button
      type="button"
      class="note-head"
      title={transcription.jsonFile}
      aria-pressed={selected}
      on:click={selectEntry}
    >
      <span class="note-title">
        <span class="name">{presentation.title}</span>
        {#if presentation.dateLabel}<span class="day">{presentation.dateLabel}{disambiguate && presentation.sequence ? ` · recording ${presentation.sequence}` : ''}</span>{/if}
        {#if pendingVersions.length}<span class="review-badge"><AppIcon name="waveform" size={14}/>{onlyBarkComparisons ? 'Bark transcript ready' : 'New transcript ready'}{pendingVersions.length > 1 ? ` · ${pendingVersions.length}` : ''}</span>{/if}
        {#if activityItem && !['ready','raw_only'].includes(activityItem.stage)}
          <span class="status">{activityItem.stage.replaceAll('_',' ')}</span>
        {:else if transcription.transcriptionJson?.cleanupSkipped}
          <span class="status">original only</span>
        {:else if !cleaned}
          <span class="status">{transcription.transcriptionJson?.cleanupError ? 'cleanup failed' : 'raw only'}</span>
        {/if}
      </span>
      {#if !expanded}
        {#if resultReference}
          <span class="result-source">
            {#if resultByMeaning}Meaning match · {resultReference.source === 'original' ? 'Original' : 'Readable'}
            {:else if resultByMyWords}My Words match · {resultReference.source === 'original' ? 'Original' : 'Readable'}
            {:else}{resultReference.source === 'original' ? 'Original' : 'Readable'} match{/if} · Open passage
          </span>
        {:else if resultEvidence}
          <span class="result-source">{{ title: 'Title match', filename: 'Filename match', tags: 'Tag match', distributed: 'Matches across the entry', correction: 'Saved correction · Needs review' }[resultEvidence.kind] || 'Entry match'}</span>
        {/if}
        <span class="preview" class:source-preview={resultReference}>
          {#if resultReference && resultByMeaning}
            {resultReference.quote}
          {:else if resultReference && resultByMyWords}
            {@html markEntryRanges(resultReference.quote, resultEvidence.highlights)}
          {:else if resultReference}
            {@html markEntryMatch(resultReference.quote, query)}
          {:else if variant === 'hit' && query.trim()}
            {@html markPreview(
              preview(
                transcription.snippet ||
                  cleaned ||
                  transcription.transcriptionJson?.preview ||
                  transcription.transcriptionJson?.text ||
                  ''
              ),
              query
            )}
          {:else}
            {preview(cleaned || transcription.transcriptionJson?.preview || transcription.transcriptionJson?.text || '')}
          {/if}
        </span>
      {/if}
    </button>
    <button
      type="button"
      class="star"
      class:is-on={starred}
      aria-pressed={starred}
      aria-label={starred ? 'Unstar note' : 'Star note'}
      disabled={busy}
      on:click={() => dispatch('star', { jsonFile: transcription.jsonFile, starred: !starred })}
    >
      <AppIcon name="star" size={16} filled={starred}/>
    </button>
  </div>

  {#if !expanded && canPlayReference(resultReference)}
    <button type="button" class="dw-text-btn dw-with-icon result-play" data-play-match on:click={playResult}>
      <AppIcon name="play" size={16}/>Play {resultReference.timing === 'estimated' ? 'around ' : ''}{formatTime(resultReference.start)}
    </button>
  {/if}
  {/if}

  {#if !expanded && mayDoCounts(transcription.transcriptionJson).mayDoTotalCount}
    <button class="dw-chip maydo-badge" on:click={event => selectEntry(event, 'maydos')}>MayDos · {activeMayDoCount(transcription.transcriptionJson)} active / {mayDoCounts(transcription.transcriptionJson).mayDoTotalCount} saved</button>
  {/if}

  {#if tags.length && !expanded}
    <div class="note-tags">
      {#each (expanded ? tags : [...tags.filter(tag => selectedTags.includes(tag)), ...tags.filter(tag => !selectedTags.includes(tag))].slice(0, 2)) as tag}
        {#if expanded}
          <span class="dw-chip" class:is-active={selectedTags.includes(tag)}>
            <button type="button" class="chip-label" on:click={() => dispatch('tag', tag)}>{tag}</button>
            <button type="button" class="chip-x" aria-label={`Remove ${tag}`} disabled={busy} on:click={() => removeTag(tag)}>
              ×
            </button>
          </span>
        {:else}
          <button
            type="button"
            class="dw-chip"
            class:is-active={selectedTags.includes(tag)}
            on:click={() => dispatch('tag', tag)}
          >
            {tag}
          </button>
        {/if}
      {/each}
      {#if !expanded && tags.length > 2}<button class="dw-text-btn" on:click={event => selectEntry(event, 'tags')}>+{tags.length - 2} more</button>{/if}
    </div>
  {/if}

  {#if expanded}
    {#if variant==='detail' && activityItem && !['ready','raw_only'].includes(activityItem.stage)}<p class="dw-muted" role="status">{stageCopy[activityItem.stage]}{#if activityItem.error} · {activityItem.error}{/if}</p>{/if}
    {#if pendingVersions.length}
      <div class="version-notice" role="status">
        <div><strong>{onlyBarkComparisons ? `Bark transcript ready${pendingVersions.length > 1 ? ` · ${pendingVersions.length}` : ''}` : pendingVersions.length === 1 ? 'New transcript ready' : `${pendingVersions.length} new transcripts ready`}</strong><p>{onlyBarkComparisons ? 'New Bark transcript saved for review. Listen and compare before using it.' : 'You’re reading the saved version. Listen and compare the new transcript.'}</p></div>
        <button class="dw-btn-secondary dw-with-icon" on:click={event => openAudioReview(event, pendingVersions[0].id)}><AppIcon name="waveform" size={16}/>{onlyBarkComparisons ? 'Review Bark transcript' : 'Review new transcript'}</button>
      </div>
    {/if}
    {#if variant === 'detail' && review?.error}<p class="version-error" role="status">Version status unavailable{pendingVersions.length ? ' · showing last known status' : ''}. <button class="dw-text-btn" on:click={() => audioReviews.refresh()}>Retry version check</button></p>{/if}
    <div class="note-body">
      <div class="reader-controls">
      <div class="reader-command-row">
      <div class="detail-tabs" role="group" aria-label="Entry sections">
        <button class="dw-with-icon" class:is-on={detailTab === 'transcript'} aria-pressed={detailTab === 'transcript'} on:click={() => chooseTab('transcript')}><AppIcon name="transcript" size={16}/>Transcript</button>
        {#if fullText || detailTab === 'chapters'}
          <button class="dw-with-icon" class:is-on={detailTab === 'chapters'} aria-pressed={detailTab === 'chapters'} on:click={() => chooseTab('chapters')}><AppIcon name="list" size={16}/>Chapters</button>
        {/if}
        {#if variant === 'detail'}<button class="dw-with-icon" class:is-on={detailTab === 'related'} aria-pressed={detailTab === 'related'} data-related-tab on:click={() => chooseTab('related')}><AppIcon name="link" size={16}/>Related</button>{/if}
        <button class="dw-with-icon" class:is-on={detailTab === 'maydos'} aria-pressed={detailTab === 'maydos'} data-maydos-tab on:click={() => chooseTab('maydos')} title="Count of Suggested and Selected actions; all saved actions are available here"><AppIcon name="maydos" size={16}/>MayDos <span>{activeMayDoCount(transcription.transcriptionJson)} / {mayDoCounts(transcription.transcriptionJson).mayDoTotalCount}</span>{#if transcription.transcriptionJson?.mayDoError} !{/if}</button>
        <button class="dw-with-icon" class:is-on={detailTab === 'tags'} aria-pressed={detailTab === 'tags'} on:click={() => chooseTab('tags')}><AppIcon name="tags" size={16}/>Tags <span>{tags.length}</span></button>
      </div>

      <div class="reader-commands">
        {#if detailTab === 'transcript'}<div class="dw-segmented" role="group" aria-label="Transcript view"><button disabled={Boolean(correctionEditor) || (!hasReadable && (busy || cleanupRunning || !transcription.transcriptionJson?.text?.trim()))} aria-pressed={!original} class:is-on={!original} title={hasReadable ? 'Read the transcript with saved corrections' : 'Create punctuated paragraphs from this transcript; no retranscription needed'} on:click={() => hasReadable ? dispatch('raw', { jsonFile: transcription.jsonFile, show: false }) : createReadable()}>{hasReadable ? 'Readable' : cleanupRunning ? 'Creating readable…' : 'Create readable'}</button><button disabled={Boolean(correctionEditor)} aria-pressed={original} class:is-on={original} on:click={() => dispatch('raw', { jsonFile: transcription.jsonFile, show: true })}>Original</button></div>{/if}
        {#if detailTab !== 'related'}
          <button class="dw-text-btn dw-with-icon" aria-label="Copy full transcript" disabled={!fullText} on:click={copyFull}><AppIcon name="copy" size={16}/>Copy transcript</button>
          <button bind:this={findButton} class="dw-text-btn dw-with-icon" on:click={openFind}><AppIcon name="search" size={16}/>Find in entry</button>
          {#if askEnabled && fullText}
            <button class="dw-text-btn dw-with-icon" data-recording-ask on:click={event => dispatch('ask', { trigger: event.currentTarget })}><AppIcon name="sparkles" size={16}/>Ask this recording</button>
          {/if}
        {/if}
        <details bind:open={moreOpen} on:toggle={fitMore} class="more"><summary class="dw-with-icon" bind:this={moreButton}><AppIcon name="more"/>More</summary><div class="more-menu" bind:this={morePanel} aria-label="Entry actions">
          <div class="menu-group">
            {#if detailTab === 'transcript'}<button class="menu-action" disabled={!passages.length} on:click={beginPassageSelection}><AppIcon name="select"/><span>Select passages</span></button>{/if}
            <button class="menu-action" on:click={beginTitleEdit}><AppIcon name="rename"/><span>Rename display title</span></button>
            {#if variant === 'detail'}<button class="menu-action" disabled={busy || !connected} on:click={() => { closeActions(); dispatch('addtothread', { file: transcription.jsonFile, title: presentation.title }); }}><AppIcon name="link"/><span>Add recording to thread…</span></button>{/if}
            <a class="menu-action" href={audioDownloadUrl(transcription.jsonFile)}><AppIcon name="download"/><span>Download audio</span></a>
            <a class="menu-action" href={sidecarDownloadUrl(transcription.jsonFile)}><AppIcon name="json"/><span>Export entry JSON</span></a>
          </div>
          <div class="mobile-playback menu-group"><label class="speed">Speed<select value={speed} on:change={event => setSpeed(event.target.value)} aria-label="Playback speed">{#each ['0.75','1','1.25','1.5','2'] as value}<option value={value}>{value}×</option>{/each}</select></label><label class="follow"><input type="checkbox" bind:checked={followAudio} />Follow audio</label></div>
          {#if searchMatches.length}<div class="menu-group"><p>{searchMatches.length} matching passages</p><button class="menu-action" on:click={() => { stepSearch(-1); moreOpen = false; }}><AppIcon name="left"/><span>Previous search match</span></button><button class="menu-action" on:click={() => { stepSearch(1); moreOpen = false; }}><AppIcon name="chevron"/><span>Next search match</span></button></div>{/if}
          <div class="menu-group">
            <button class="menu-action" disabled={busy} on:click={event => { closeActions(); openAudioReview(event, pendingVersions[0]?.id || ''); reviewTrigger = moreButton; }}><AppIcon name="waveform"/><span>{onlyBarkComparisons ? 'Review Bark transcript…' : pendingVersions.length ? 'Review new transcript…' : 'Improve audio & retranscribe…'}</span></button>
            <button class="menu-action" disabled={busy || !connected || !canPreviewCleanup} on:click={() => { closeActions(); compareCleanupOpen = true; }}><AppIcon name="sparkles"/><span>Compare cleanup…</span></button>
            <button class="menu-action" disabled={!connected} on:click={rememberSpelling}><AppIcon name="transcript"/><span>Remember this spelling…</span></button>
            <button class="menu-action" disabled={busy || cleanupRunning} on:click={() => { closeActions(); createReadable(); }}><AppIcon name="refresh"/><span>{cleaned ? 'Reprocess readable transcript' : 'Create readable transcript'}</span></button>
            <button class="menu-action" disabled={busy} on:click={() => { closeActions(); dispatch('skip', transcription.jsonFile); }}><AppIcon name="skip"/><span>Skip cleanup</span></button>
            <details class="processing-details"><summary class="menu-action"><AppIcon name="info"/><span>Processing details</span><span class="disclosure-chevron"><AppIcon name="chevron" size={14}/></span></summary><div class="processing-content"><p>{presentation.path}</p><p>{presentation.dateLabel}{presentation.precision === 'month' ? ' · Month precision; no recording day is known.' : ''}</p>{#if presentation.sequence}<p>Recording {presentation.sequence}</p>{/if}{#if audioDuration != null}<p>Audio duration {formatTime(audioDuration)}</p>{/if}{#if transcription.transcriptionJson?.elapsed}<p>Processing time {transcription.transcriptionJson.elapsed}</p>{/if}{#if cleanedBy}<p>Cleaned {cleanedBy}</p>{/if}</div></details>
          </div>
          <div class="menu-group">
            {#if holding || (unfiled && hasDateName(transcription.jsonFile))}<button class="menu-action" disabled={busy} on:click={() => { closeActions(); dispatch('resolve', { jsonFile: transcription.jsonFile, action: 'rename' }); }}><AppIcon name="folder"/><span>Organize / resolve conflict…</span></button>{/if}
            {#if holding}<button class="menu-action" disabled={busy} on:click={() => { closeActions(); dispatch('resolve', { jsonFile: transcription.jsonFile, action: 'unfile' }); }}><AppIcon name="folder"/><span>Move to Unfiled</span></button>{/if}
            <button class="menu-action" disabled={busy} on:click={() => { closeActions(); dispatch('resolve', {jsonFile:transcription.jsonFile}); }}><AppIcon name="date"/><span>Assign recording date…</span></button>
          </div>
          <div class="menu-group"><button class="menu-action is-danger" disabled={busy} on:click={() => { closeActions(); dispatch('delete', transcription.jsonFile); }}><AppIcon name="trash"/><span>Move to Trash</span></button></div>
        </div></details>
      </div></div>
      <div class="player-row"><audio bind:this={audioElement} data-position-restored={audioRestored} controls preload="metadata" on:loadedmetadata={restoreAudio} on:error={playbackFailed} src={audioUrl(transcription.jsonFile, audioVersion, transcription.passageContext?.audioRevision)} on:timeupdate={updateAudio} on:play={() => { for (const audio of document.querySelectorAll('audio')) if (audio !== audioElement) audio.pause(); }}></audio>
      <label class="speed">Speed<select value={speed} on:change={event => setSpeed(event.target.value)} aria-label="Playback speed">{#each ['0.75','1','1.25','1.5','2'] as value}<option value={value}>{value}×</option>{/each}</select></label><label class="follow"><input type="checkbox" bind:checked={followAudio} />Follow audio</label></div>
      {#if playError}<p class="dw-error" role="alert">{playError} <button class="dw-text-btn" on:click={retryAudio}>Play audio</button></p>{/if}
      {#if passageRequest && sourceNotice}<p class="source-notice dw-muted" role="status">{sourceNotice}</p>{/if}
      {#if detailTab === 'transcript' && (correctionError || correctionNotice)}
        <div class="correction-feedback">
          {#if correctionError}<p class="dw-error" role="alert">{correctionError}</p>{:else}<p role="status">{correctionNotice}</p>{/if}
          {#if correctionUndo && correctionUndo.revision === correctionRevision}
            <button type="button" class="dw-text-btn dw-with-icon" disabled={!connected || busy || correctionSaving || Boolean(correctionEditor || reviewingCorrection)} on:click={() => removeCorrection(correctionUndo, true)}><AppIcon name="undo" size={16}/>{correctionUndo.operation === 'reapply' ? 'Undo reapply' : 'Undo correction'}</button>
          {/if}
        </div>
      {/if}
      {#if momentError || momentFeedback}<p class="source-notice" class:dw-error={momentError} role={momentError ? 'alert' : 'status'}>{momentError || momentFeedback}</p>{/if}
      {#if copiedSegment || copyError}<p role={copyError ? 'alert' : 'status'} class:dw-error={copyError} class:copy-success={!copyError}>{copyError || (copiedSegment === 'full' ? 'Transcript copied' : copiedSegment === 'selected' ? `${copiedSelectionCount} ${copiedSelectionCount === 1 ? 'passage' : 'passages'} copied` : 'Passage copied')}</p>{/if}
      {#if detailTab === 'transcript' && selectingPassages}<div class="passage-selection-bar" role="group" aria-label="Selected passages">
        <span role="status">{selectedPassages.length} selected</span>
        <button class="dw-btn-secondary dw-btn-compact" disabled={!selectedText || copyingSelection} on:click={copySelectedPassages}>{copyingSelection ? 'Copying…' : 'Copy selected'}</button>
        {#if askEnabled && transcription.passageContext?.[activeSource]}
          <button class="dw-text-btn dw-with-icon" disabled={!selectedText || selectedPassages.length > selectedAskLimit} on:click={askSelected}><AppIcon name="sparkles" size={16}/>Ask selected {selectedPassages.length === 1 ? 'passage' : 'passages'}</button>
          {#if selectedPassages.length > selectedAskLimit}<span class="dw-muted">Select up to {selectedAskLimit} passages to ask about.</span>{/if}
        {/if}
        {#if saveMoment && selectedPassages.length === 1}<button class="dw-text-btn dw-with-icon" disabled={busy || momentSaving} on:click={() => savePassage(selectedPassages[0])}><AppIcon name="bookmark" size={16}/>Save selected moment</button>{/if}
        {#if selectedPassages.length === 1}<button class="dw-text-btn dw-with-icon" disabled={!connected} on:click={rememberSpelling}><AppIcon name="transcript" size={16}/>Remember this spelling</button>{/if}
        <button class="dw-text-btn" disabled={selectedPassages.length === passages.length} on:click={() => { selectedPassages = passages.map((_, index) => index); selectionFallback = ''; copyError = ''; }}>Select all</button>
        <button class="dw-text-btn" on:click={clearPassageSelection}>Clear selection</button>
      </div>{/if}
      {#if selectionFallback && detailTab === 'transcript'}<label class="selection-fallback">Selected passage text<textarea readonly rows="4" value={selectionFallback} on:focus={event => event.currentTarget.select()}></textarea></label>{/if}
      {#if titleEditing}<form class="title-editor" on:submit|preventDefault={renameTitle}><label>Display title<input class="dw-input" maxlength="160" bind:this={titleInput} bind:value={titleDraft} placeholder={presentation.title} /></label><button class="dw-btn-secondary dw-btn-compact" disabled={titleSaving}>Save title</button><button type="button" class="dw-text-btn" on:click={() => titleEditing = false}>Cancel</button><p class="dw-muted">Leave blank to use the filename title. Files keep their names.</p>{#if titleError}<p class="dw-error" role="alert">{titleError}</p>{/if}</form>{/if}
      {#if findOpen && detailTab !== 'related'}<div class="find-bar"><label>Find in entry<input class="dw-input" bind:this={findInput} bind:value={findQuery} on:input={() => matchCursor = -1} on:keydown={event => { if (event.key === 'Enter') stepMatch(event.shiftKey ? -1 : 1); if (event.key === 'Escape') { findOpen = false; findButton?.focus(); } }} /></label><span role="status">{findMatches.length ? (matchCursor < 0 ? `${findMatches.length} matches` : `${matchCursor + 1} of ${findMatches.length} matches`) : '0 matches'}</span><button disabled={!findMatches.length} on:click={() => stepMatch(-1)}>Previous match</button><button disabled={!findMatches.length} on:click={() => stepMatch(1)}>Next match</button><button on:click={() => { findOpen = false; findButton?.focus(); }}>Close find</button></div>{/if}
      </div>

      {#if reviewingCorrection}
        <div hidden={detailTab !== 'transcript'}>
          <CorrectionReviewPanel edit={reviewingCorrection} file={transcription.jsonFile} passages={readableReviewPassages} originalPassages={originalReviewPassages}
            transcriptRevision={transcription.passageContext?.readable} audioRevision={transcription.passageContext?.audioRevision}
            {correctionRevision} pending={correctionsToReview.some(edit => edit.id === reviewingCorrection.id)} {connected} unavailable={busy}
            {formatTime} play={(event, cue) => { followAudio = false; playCue(event, cue); }}
            refresh={refreshTranscript} applied={reappliedCorrection} close={closeCorrectionReview}/>
        </div>
      {/if}

      {#if detailTab === 'transcript'}<TranscriptionQuality quality={transcription.transcriptionJson?.transcriptionQuality} segments={transcription.transcriptionJson?.segments || []} audio={audioElement} improve={openAudioReview} on:listen={() => { followAudio = false; pendingSeek = null; audioRestored = true; }}/>{/if}
      {#if detailTab === 'maydos'}
      <MayDoReview json={transcription.transcriptionJson} file={transcription.jsonFile} {connected} saveStatus={saveMayDoStatus} extract={extractMayDos} playSource={playCue} on:configure={() => dispatch('configurecleanup')} />
      {:else if detailTab === 'chapters'}
      {#key transcription.jsonFile}
        <RecordingChapters file={transcription.jsonFile} {connected} passageContext={transcription.passageContext}
          on:passage={event => dispatch('chapterpassage', event.detail)} on:configure={() => dispatch('configurecleanup')}/>
      {/key}
      {:else if detailTab === 'related'}
        <RelatedRecordings file={transcription.jsonFile} {connected} on:source on:addtothread />
      {:else if detailTab === 'tags'}
  {#if tags.length}
    <div class="note-tags">
      {#each (expanded ? tags : [...tags.filter(tag => selectedTags.includes(tag)), ...tags.filter(tag => !selectedTags.includes(tag))].slice(0, 2)) as tag}
        {#if expanded}
          <span class="dw-chip" class:is-active={selectedTags.includes(tag)}>
            <button type="button" class="chip-label" on:click={() => dispatch('tag', tag)}>{tag}</button>
            <button type="button" class="chip-x" aria-label={`Remove ${tag}`} disabled={busy} on:click={() => removeTag(tag)}>
              ×
            </button>
          </span>
        {:else}
          <button
            type="button"
            class="dw-chip"
            class:is-active={selectedTags.includes(tag)}
            on:click={() => dispatch('tag', tag)}
          >
            {tag}
          </button>
        {/if}
      {/each}
    </div>
  {/if}

      <form
        class="tag-edit"
        on:submit|preventDefault={addTag}
      >
        <label class="dw-eyebrow" for={tagFieldId}>Tags</label>
        <div class="tag-row">
          <input
            id={tagFieldId}
            class="dw-input"
            type="text"
            bind:value={tagDraft}
            placeholder="Add a tag"
            disabled={busy}
          />
          <button type="submit" class="dw-btn-secondary dw-btn-compact" disabled={busy || !tagDraft.trim()}>Add</button>
        </div>
      </form>
      {:else}
      {#if original}<div class="original-status dw-muted" role="status">
        {#if hasReadable}Original transcript · model wording.
        {:else if cleanupRunning}Creating readable text with punctuation and paragraphs. You can keep reading the original.
        {:else}<span>{cleanupFailed ? 'Readable cleanup failed.' : 'Original transcript · readable cleanup has not run.'} Create readable text to add punctuation, join fragments, and remove filler-only pauses.</span>
          <button class="dw-text-btn dw-with-icon" disabled={busy || !transcription.transcriptionJson?.text?.trim()} on:click={createReadable}><AppIcon name="refresh" size={16}/>{cleanupFailed ? 'Retry readable cleanup' : 'Create readable'}</button>
        {/if}
      </div>{/if}
      {#if correctionsToReview.length}
        <details class="correction-review" bind:this={correctionReview}>
          <summary>{correctionsToReview.length} saved {correctionsToReview.length === 1 ? 'correction needs' : 'corrections need'} review</summary>
          <ul>
            {#each correctionsToReview as edit (edit.id)}
              <li>
                <p>{edit.after ? 'Saved correction' : 'Saved removal'} <q>{edit.after || edit.before}</q></p>
                <div class="correction-review-actions">
                  <button type="button" class="dw-btn-secondary dw-btn-compact" disabled={correctionSaving || Boolean(correctionEditor || reviewingCorrection)} on:click={event => beginCorrectionReview(edit, event.currentTarget)}>Review correction</button>
                  <button type="button" class="dw-text-btn" disabled={!connected || busy || correctionSaving || Boolean(correctionEditor || reviewingCorrection)} on:click={() => removeCorrection(edit)}>Remove saved correction</button>
                </div>
              </li>
            {/each}
          </ul>
        </details>
      {/if}
      {#if correctionEditor && correctionStale}
        <div class="stale-correction"><PassageCorrectionEditor bind:value={correctionDraft} initial={correctionEditor.initial} stale
          {connected} busy={correctionSaving} save={saveCorrection} cancel={cancelCorrection}/></div>
      {/if}
      {#each passages as cue, index}
        {@const sourceMatch = index === activePassage}
        {@const playbackCue = sourceMatch && activePlayback ? activePlayback : cue}
        {@const editing = correctionEditor?.cueIndex === index && !correctionStale}
        {@const canCorrect = variant === 'detail' && transcription.passageContext?.[activeSource] && cue.text?.trim() && cue.text.trim().length <= MAX_TRANSCRIPT_CORRECTION_TEXT}
        <div class="cue-row" class:find-match={findMatches[matchCursor]?.index === index} class:source-match={sourceMatch} class:moment-actions={saveMoment && !sourceMatch} class:passage-selected={selectedPassages.includes(index)} class:selection-mode={selectingPassages} class:can-correct={canCorrect} class:correcting={editing}>
          <label class="passage-select" title={`Select passage ${index + 1}`} hidden={editing}><input type="checkbox" aria-label={`Select passage ${index + 1}`} checked={selectedPassages.includes(index)} on:change={event => selectPassage(index, event.currentTarget.checked)} /></label>
          <div id={`cue-${index}`} class="cue" class:is-active={cueActive(transcription, cue, index, playTime)} tabindex="-1">
            {#if sourceMatch ? activePlayback : cueHasTime(cue)}
              <button class="cue-time" aria-label={`Play passage ${playbackCue.timing === 'estimated' ? 'around' : 'at'} ${formatTime(playbackCue.start)}`} on:click={event => playCue(event, playbackCue)}>{playbackCue.timing === 'estimated' ? '≈' : ''}{formatTime(playbackCue.start)}</button>
            {:else}<span class="cue-time" aria-label="Playback at this passage is unavailable">—</span>{/if}
            {#if editing}
              <PassageCorrectionEditor bind:value={correctionDraft} initial={correctionEditor.initial} {connected}
                busy={correctionSaving} unavailable={busy} canPlay={cueHasTime(playbackCue) && Boolean(transcription.passageContext?.audioRevision)}
                play={event => playCue(event, playbackCue)} save={saveCorrection} cancel={cancelCorrection}/>
            {:else}
              <div class="cue-text">{@html passageMarkup(cue.text, sourceMatch ? requestedReference : null, findOpen ? findQuery : '')}
                {#if !original && correctedPassages.has(index)} <span class="correction-label">Corrected</span>{/if}
              </div>
            {/if}
          </div>
          {#if canCorrect}
            <button type="button" class="segment-copy segment-edit" hidden={editing} aria-label={`Correct passage ${index + 1}`} title="Correct passage" disabled={!connected || busy || correctionSaving || Boolean(correctionEditor || reviewingCorrection)} on:click={event => beginCorrection(event, index)}><AppIcon name="rename" size={16}/></button>
          {/if}
          {#if !editing && saveMoment && String(cue.text || '').trim()}
            {#if sourceMatch}
              <div class="source-actions"><button type="button" class="dw-text-btn dw-with-icon" disabled={busy || momentSaving} on:click={() => savePassage(index)}><AppIcon name="bookmark" size={16}/>Save moment</button></div>
            {:else}
              <button type="button" class="segment-copy segment-save" aria-label={`Save passage ${index + 1} as a moment`} title="Save moment" disabled={busy || momentSaving} on:click={() => savePassage(index)}><AppIcon name="bookmark" size={16}/></button>
            {/if}
          {/if}
          {#if !editing}<button class="segment-copy" aria-label="Copy passage" title="Copy passage" on:click={() => copySegment(cue.text, 'cue-' + index)}><AppIcon name={copiedSegment === 'cue-' + index ? 'check' : 'copy'} size={16}/></button>{/if}
        </div>
      {:else}<p class="dw-muted">No transcript text is available.</p>{/each}

      {/if}

    </div>
  {/if}
</article>
{#if expanded && improveAudioOpen}<AudioImprovementDialog file={transcription.jsonFile} initialAttemptId={reviewAttemptId} on:cleanup={createReadable} on:changed={() => { void audioReviews.refresh(); dispatch('versionchanged'); }} on:close={() => { improveAudioOpen = false; void audioReviews.refresh(); tick().then(() => (reviewTrigger?.isConnected ? reviewTrigger : moreButton)?.focus({ preventScroll: true })); }} />{/if}
{#if expanded && compareCleanupOpen}
  <CleanupPreviewDialog file={transcription.jsonFile} title={presentation.title} {connected}
    on:changed={() => dispatch('versionchanged')}
    on:close={() => compareCleanupOpen = false}
    on:settings={() => { compareCleanupOpen = false; dispatch('configurecleanup'); }}
    on:reviewmaydos={() => { compareCleanupOpen = false; chooseTab('maydos'); tick().then(() => card?.querySelector('[data-maydos-tab]')?.focus({ preventScroll: true })); }}/>
{/if}

<style lang="scss">
  .review-badge { display: inline-flex; align-items: center; gap: 5px; color: var(--dw-accent-bright); font-size: 12px; }
  .version-notice { display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 8px 16px; margin: 0 0 12px; padding: 10px 12px; border: 1px solid var(--dw-border); border-left: 3px solid var(--dw-accent); border-radius: 6px; background: rgb(245 158 11 / .06); font-size: 13px; }
  .version-notice p { color: var(--dw-text-muted); margin: 3px 0 0; }
  .version-notice button, .version-error button { min-height: 44px; }
  .version-error { color: var(--dw-text-muted); font-size: 13px; }
  .detail-tabs { display: flex; flex-wrap: wrap; gap: 0.3rem; margin-bottom: 0.45rem; }
  .detail-tabs button { flex-shrink: 0; white-space: nowrap; border: 1px solid transparent; border-radius: 0.4rem; background: transparent; color: var(--dw-text-muted); font: inherit; font-size: 0.8125rem; padding: 0.3rem 0.55rem; cursor: pointer; }
  .detail-tabs button.is-on { border-color: var(--dw-border); background: rgb(245 158 11 / 0.08); color: var(--dw-accent-bright); }
  .detail-tabs span { white-space: nowrap; font-size: 0.7rem; }
  .note.is-selected { border-color: var(--dw-accent); background: rgb(245 158 11 / 0.08); }
  .maydo-badge { margin-top: 0.45rem; color: var(--dw-accent-bright); }
  .result-source { display: block; margin: 6px 0 2px; color: var(--dw-text-muted); font-size: 11px; }
  .result-play { font-size: 12px; margin-block: 4px; min-height: 32px; }
  .source-match { outline: 1px solid var(--dw-accent); border-radius: 6px; }
  .source-notice { margin: 4px 0; font-size: 12px; }
  .source-actions { padding: 0 8px 4px; }
  .source-actions button { min-height: 36px; }
  .correction-feedback { display: flex; align-items: center; flex-wrap: wrap; gap: 4px 10px; margin-block: 4px; font-size: .82rem; }
  .correction-feedback p, .correction-review p { margin: 0; }
  .correction-feedback button, .correction-review button { min-height: 36px; }
  .correction-review, .stale-correction { margin: 8px 0; padding: 10px; border: 1px solid var(--dw-border); border-radius: 6px; font-size: .85rem; overflow-wrap: anywhere; }
  .correction-review summary { cursor: pointer; }
  .correction-review p { margin-block: 4px; }
  .correction-review ul { list-style: none; padding: 0; margin: 0; }
  .correction-review li { padding-block: 6px; border-top: 1px solid var(--dw-border); }
  .correction-review q { white-space: pre-wrap; }
  .correction-review-actions { display: flex; flex-wrap: wrap; align-items: center; gap: 4px 10px; }
  .correction-label { color: var(--dw-accent-bright); font-size: .73rem; }
  .cue-row { position: relative; padding-right: 76px; min-height: 44px; }
  .passage-select { position: absolute; right: 36px; top: 0.35rem; width: 32px; height: 32px; display: flex; align-items: center; justify-content: center; opacity: 0; cursor: pointer; border-radius: 6px; }
  .passage-select input { width: 18px; height: 18px; margin: 0; accent-color: var(--dw-accent); cursor: pointer; }
  .cue-row:hover .passage-select, .cue-row:focus-within .passage-select, .selection-mode .passage-select { opacity: 1; }
  .passage-select:focus-within { outline: 2px solid var(--dw-focus); outline-offset: 1px; }
  .passage-selected { background: rgb(245 158 11 / 0.08); border-radius: 6px; }
  .passage-selection-bar { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; padding: 6px 0; font-size: 12px; }
  .passage-selection-bar button { min-height: 36px; }
  .selection-fallback { display: block; font-size: 12px; }
  .selection-fallback textarea { display: block; width: 100%; color: var(--dw-text); background: #27272a; border: 1px solid var(--dw-border); padding: 8px; }
  @media (hover: none), (pointer: coarse), (max-width: 959px) { .cue-row { padding-right: 96px; } .passage-select { opacity: 1; right: 46px; width: 44px; height: 44px; } .passage-selection-bar button { min-height: 44px; } }
  .segment-copy { position: absolute; top: 0.45rem; right: 0; opacity: 0; background: rgb(39 39 42); color: var(--dw-text); border: 1px solid var(--dw-border); border-radius: 0.35rem; padding: 0.2rem 0.45rem; cursor: pointer; font-size: 1rem; }
  .cue-row.moment-actions { padding-right: 112px; }
  .cue-row.can-correct { padding-right: 112px; }
  .cue-row.can-correct.moment-actions { padding-right: 148px; }
  .cue-row.correcting { padding-right: 0; }
  .cue-row.correcting .passage-select, .cue-row.correcting .segment-edit { display: none; }
  .cue-row.correcting .cue { grid-template-columns: 3.2rem minmax(0, 1fr); }
  .segment-save { right: 72px; }
  .segment-edit { right: 72px; }
  .moment-actions .segment-edit { right: 108px; }
  .cue-row:hover .segment-copy, .cue-row:focus-within .segment-copy { opacity: 1; }
  @media (hover: none) { .segment-copy { opacity: 1; } }
  .note {
    position: relative;
    padding: 10px 12px;
    box-shadow: none; backdrop-filter: none; border-radius: 8px;
  }

  .note.is-open {
    padding-bottom: 1rem;
  }

  .note.is-hit,
  .note.is-playing {
    padding-left: 1.05rem;
  }

  .note.is-hit::before,
  .note.is-playing::before {
    content: '';
    position: absolute;
    left: 0;
    top: 0.7rem;
    bottom: 0.7rem;
    width: 3px;
    border-radius: 0 2px 2px 0;
    background: linear-gradient(180deg, #fcd34d, #f59e0b, #ea580c);
  }

  .note-top {
    display: flex;
    align-items: flex-start;
    gap: 0.45rem;
  }

  .note-head {
    display: block;
    flex: 1;
    min-width: 0;
    border: 0;
    background: transparent;
    color: inherit;
    cursor: pointer;
    font: inherit;
    padding: 0;
    text-align: left;
  }

  .note-title {
    display: flex;
    flex-wrap: wrap;
    align-items: baseline;
    gap: 0.45rem 0.6rem;
  }

  .name {
    font-weight: 500;
    color: rgb(250 250 250);
    overflow-wrap: anywhere;
  }

  .day,
  .status {
    font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
    font-size: 0.75rem;
    font-variant-numeric: tabular-nums;
    color: rgb(113 113 122);
  }

  .preview {
    display: -webkit-box;
    -webkit-box-orient: vertical;
    -webkit-line-clamp: 2;
    overflow: hidden;
    margin-top: 0.35rem;
    font-size: 0.875rem;
    line-height: 1.45;
    color: rgb(161 161 170);
  }
  .source-preview { -webkit-line-clamp: 3; }

  .star {
    flex-shrink: 0;
    border: 0;
    background: transparent;
    color: rgb(113 113 122);
    cursor: pointer;
    font-size: 1.05rem;
    line-height: 1;
    padding: 0.15rem 0.25rem;
    border-radius: 0.375rem;
  }

  .star:hover {
    background: rgb(245 158 11 / 0.12);
    color: rgb(253 230 138);
  }

  .star.is-on {
    color: var(--dw-accent-bright);
  }

  .note-tags {
    display: flex;
    flex-wrap: wrap;
    gap: 0.3rem;
    margin-top: 0.45rem;
  }

  .chip-label,
  .chip-x {
    border: 0;
    background: transparent;
    color: inherit;
    cursor: pointer;
    font: inherit;
    padding: 0;
  }

  .chip-x {
    margin-left: 0.15rem;
    opacity: 0.7;
  }

  .note-body {
    margin-top: 0.75rem;
    font-size: 0.9375rem;
    line-height: 1.55;
  }

  .note-body audio {
    width: 100%;
    height: 2.5rem;
    margin: 0 0 0.35rem;
    color-scheme: dark;
  }

  .cue {
    display: grid;
    grid-template-columns: 3.2rem 1fr;
    gap: 0.6rem;
    width: 100%;
    margin: 0 0 0.25rem;
    padding: 0.45rem 0.5rem;
    border: 0;
    border-left: 3px solid transparent;
    border-radius: 0 0.5rem 0.5rem 0;
    background: transparent;
    color: inherit;
    cursor: pointer;
    font: inherit;
    text-align: left;
  }

  .cue:hover {
    background: rgb(255 255 255 / 0.04);
  }

  .cue.is-active {
    background: rgb(245 158 11 / 0.1);
    border-left-color: var(--dw-accent);
  }




  .cue-time {
    padding-top: 0.15rem;
    color: var(--dw-accent);
    font-size: 0.75rem;
    font-variant-numeric: tabular-nums;
  }

  .cue-text {
    white-space: pre-wrap;
  }

  .dw-segmented {
    margin: 0.65rem 0 0.5rem;
  }

  .tag-edit {
    margin-top: 0.85rem;
  }

  .tag-row {
    display: flex;
    gap: 0.4rem;
    margin-top: 0.35rem;
  }





  .reader-body.note.is-open { border: 0; background: transparent; padding: 0; box-shadow: none; }
  .reader-body .note-body { margin-top: 0; }
  .reader-body .detail-tabs { margin-bottom: 2px; }
  .reader-body .note-body audio { margin-bottom: 0; }
  .reader-body .cue-row { max-width: 72ch; margin-inline: auto; }
  .note-title .name { display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; }
  .note.is-selected { border-color: rgb(245 158 11 / 0.6); background: rgb(245 158 11 / 0.04); }
  @media (max-width: 959px), (pointer: coarse) { .detail-tabs button { min-height: 44px; } }
  .reader-controls { position: sticky; top: -6px; z-index: 4; background: #121214; padding-bottom: 4px; }
  .reader-command-row, .reader-commands, .player-row { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
  .reader-command-row { justify-content: space-between; }
  .reader-commands { font-size: 12px; position: relative; }
  .reader-commands .dw-segmented { margin: 0; }
  .reader-commands .dw-segmented button { font-size: 12px; padding: 2px 4px; }
  .player-row { flex-wrap: nowrap; }
  .player-row audio { flex: 1; min-width: 80px; margin: 0; }
  .speed, .follow { display: flex; align-items: center; gap: 4px; font-size: 12px; white-space: nowrap; }
  .speed select { background: #27272a; color: inherit; border: 1px solid var(--dw-border); padding: 4px; border-radius: 4px; }
  .cue { cursor: text; }
  button.cue-time { border: 0; background: transparent; color: var(--dw-accent-bright); cursor: pointer; align-self: start; padding: 4px; font: inherit; font-size: 12px; }
  .cue-text { user-select: text; white-space: pre-wrap; }
  .more { position: static; }
  .more summary { cursor: pointer; list-style: none; }
  .more summary::-webkit-details-marker { display: none; }
  .more > summary { padding: 6px 8px; border-radius: 6px; color: var(--dw-text-muted); min-height: 36px; }
  .more[open] > summary, .more > summary:hover { color: var(--dw-text); background: var(--dw-bg-hover); }
  .mobile-playback { display: none; }
  .more-menu { position: absolute; right: 0; top: calc(100% + 4px); width: min(320px, calc(100vw - 40px)); max-height: min(620px, 55dvh); overflow-y: auto; overscroll-behavior: contain; border: 1px solid rgb(255 255 255 / 0.14); border-radius: 12px; background: #202023; padding: 6px; box-shadow: 0 12px 36px #0009, 0 2px 8px #0006; z-index: 6; overflow-wrap: anywhere; }
  .menu-group + .menu-group { border-top: 1px solid var(--dw-border); margin-top: 4px; padding-top: 4px; }
  .menu-action { display: grid; grid-template-columns: 18px minmax(0,1fr) auto; align-items: center; gap: 10px; width: 100%; min-height: 44px; padding: 10px; border: 0; border-radius: 6px; background: transparent; color: var(--dw-text); font: inherit; font-size: 13px; line-height: 1.35; text-align: left; text-decoration: none; cursor: pointer; }
  .menu-action :global(> .dw-icon) { color: var(--dw-text-muted); }
  .menu-action:hover:not(:disabled) { background: var(--dw-bg-hover); }
  .menu-action:disabled { opacity: .45; cursor: not-allowed; }
  .menu-action.is-danger, .menu-action.is-danger :global(.dw-icon) { color: var(--dw-danger); }
  .menu-action.is-danger:hover:not(:disabled) { background: rgb(248 113 113 / .09); }
  .menu-action:focus-visible, .more > summary:focus-visible { outline: 2px solid var(--dw-focus); outline-offset: -2px; }
  .processing-details[open] .disclosure-chevron { transform: rotate(90deg); }
  .processing-content { padding: 0 10px 10px 38px; color: var(--dw-text-muted); font-size: 12px; }
  .processing-content p + p { margin-top: 8px; }
  .mobile-playback { padding: 10px; }
  .more-menu summary, .more-menu p { white-space: normal; }
  .title-editor, .find-bar { padding: 8px 0; display: flex; gap: 8px; align-items: center; flex-wrap: wrap; font-size: 12px; }
  .title-editor label, .find-bar label { flex: 1; min-width: 140px; }
  .find-bar button { color: inherit; background: #27272a; border: 1px solid var(--dw-border); padding: 6px; border-radius: 4px; }
  .find-match { outline: 1px solid var(--dw-accent); border-radius: 4px; }
  .copy-success { position: absolute; right: 4px; top: 100%; background: #292922; padding: 4px 8px; border-radius: 4px; font-size: 12px; }
  .original-status { display: flex; flex-wrap: wrap; align-items: center; gap: 4px 12px; font-size: 12px; margin: 8px 0 12px; }
  .original-status span { flex: 1 1 280px; }
  .original-status button { min-height: 44px; }
  @media (hover: none), (pointer: coarse), (max-width: 959px) {
    .segment-copy { opacity: 1; }
    button.cue-time, .segment-copy { min-width: 44px; min-height: 44px; }
    .result-play, .source-actions button { min-height: 44px; }
    .cue-row.moment-actions { padding-right: 96px; }
    .cue-row.can-correct, .cue-row.can-correct.moment-actions { padding-right: 142px; }
    .cue-row.correcting { padding-right: 0; }
    .cue-row .segment-edit { right: 92px; }
    .moment-actions .segment-save { display: none; }
    .correction-feedback button, .correction-review button { min-height: 44px; }
    .reader-command-row { align-items: start; }
  }
  @media (max-width: 599px) {
    .detail-tabs { gap: 2px; }
    .detail-tabs button { gap: 4px; padding-inline: 6px; font-size: 12px; }
    .player-row > .speed, .player-row > .follow { display: none; }
    .mobile-playback { display: flex; flex-wrap: wrap; gap: 12px; }
    .reader-commands > button, .reader-commands .dw-segmented button, .more > summary, .mobile-playback select { min-height: 44px; }
    .more > summary { display: flex; align-items: center; }
    .more-menu { right: 0; }
    .cue-row.can-correct, .cue-row.can-correct.moment-actions { padding-right: 0; }
    .cue-row.can-correct .cue { grid-template-columns: minmax(0, 1fr); gap: 2px; }
    .cue-row.can-correct .cue-time { justify-self: start; min-height: 44px; }
    .cue-row.can-correct:not(.correcting) .cue-time { max-width: calc(100% - 140px); }
  }
</style>
