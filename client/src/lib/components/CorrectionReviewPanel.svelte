<script>
  import { onMount, tick } from 'svelte';
  import AppIcon from './AppIcon.svelte';
  import { MAX_TRANSCRIPT_CORRECTION_TEXT } from '../../../../src/shared/transcriptCorrections.ts';
  import { correctionCandidates, correctionCueHasTime, nearbyOriginalCue, savedWordingSelection } from '../correctionReview.js';
  import { requestJournalLinks } from '../journalLinks.js';

  export let edit;
  export let file;
  export let passages;
  export let originalPassages;
  export let transcriptRevision;
  export let audioRevision;
  export let correctionRevision;
  export let pending;
  export let connected;
  export let unavailable;
  export let formatTime;
  export let play;
  export let refresh;
  export let applied;
  export let close;

  const pageSize = 5;
  let heading;
  let finder;
  let editor;
  let target;
  let drafts = new Map();
  let draft = '';
  let earlierDraft = '';
  let from = 0;
  let to = 0;
  let query = '';
  let limit = pageSize;
  let saving = false;
  let refreshing = false;
  let conflict = false;
  let error = '';

  $: candidates = correctionCandidates(passages, edit, query);
  $: hasPreviousCue = correctionCueHasTime(edit);
  $: originalCue = audioRevision && nearbyOriginalCue(originalPassages, edit.start);
  $: stale = Boolean(conflict || (target && (target.transcriptRevision !== transcriptRevision
    || target.correctionRevision !== correctionRevision || target.audioRevision !== audioRevision)));
  $: insertion = savedWordingSelection(draft, edit.before, from, to);
  $: canChoose = pending && !saving && !stale && Boolean(transcriptRevision);
  $: ready = Boolean(canChoose && connected && !unavailable && target && draft.trim() && draft.trim() !== target.text);

  onMount(() => { heading?.focus(); });

  function captureSelection() {
    from = editor?.selectionStart ?? 0;
    to = editor?.selectionEnd ?? 0;
  }

  async function choose(candidate) {
    if (!canChoose || candidate.text.length > MAX_TRANSCRIPT_CORRECTION_TEXT) return;
    if (target) drafts.set(target.index, draft);
    target = { ...candidate, transcriptRevision, audioRevision, correctionRevision };
    draft = drafts.get(candidate.index) ?? candidate.text;
    from = to = 0; error = '';
    await tick();
    editor?.focus();
  }

  async function useSavedWording() {
    const range = insertion;
    if (!range) return;
    const wording = range.explicit ? edit.after.trim() : edit.after;
    const next = draft.slice(0, range.from) + wording + draft.slice(range.to);
    if (next.length > MAX_TRANSCRIPT_CORRECTION_TEXT) {
      error = 'The updated passage is too long. Shorten it before using the saved wording.';
      return;
    }
    draft = next;
    from = to = range.from + wording.length;
    error = '';
    await tick();
    editor?.focus();
    editor?.setSelectionRange(from, to);
  }

  async function save() {
    if (!ready) return;
    saving = true; error = '';
    try {
      const result = await requestJournalLinks('/notes/transcript-corrections/reapply', {
        body: {
          file, id: edit.id, cueIndex: target.index, transcriptRevision: target.transcriptRevision,
          audioRevision: target.audioRevision ?? null, expectedRevision: target.correctionRevision,
          replacement: draft.trim(),
        },
      });
      if (!result?.note?.jsonFile || result?.correction?.id !== edit.id) throw new Error('DictaWhisper could not confirm the reapplied correction. Your draft is kept.');
      await applied(result);
    } catch (failure) {
      error = failure.message || 'Could not reapply the correction. Your draft is kept.';
      if (['stale_passage', 'stale_corrections', 'correction_not_pending'].includes(failure.code)) {
        conflict = true;
        try { await refresh?.(); } catch { /* Keep the current draft available. */ }
      }
    } finally { saving = false; }
  }

  async function reviewLatest() {
    if (refreshing) return;
    refreshing = true; error = '';
    try { await refresh?.(); }
    catch {
      error = 'Could not load the current passages. Your draft is kept.';
      return;
    } finally { refreshing = false; }
    if (target && draft.trim() !== target.text) earlierDraft = draft;
    target = null; draft = ''; drafts = new Map(); from = to = 0; limit = pageSize;
    conflict = false;
    await tick();
    finder?.focus();
  }
</script>

<section class="correction-panel" aria-labelledby="review-saved-correction">
  <header class="panel-header">
    <h3 id="review-saved-correction" bind:this={heading} tabindex="-1">Review saved correction</h3>
    <button type="button" class="dw-btn-secondary dw-btn-compact dw-with-icon" disabled={saving} on:click={close}><AppIcon name="close" size={16}/>Close review</button>
  </header>

  <div class="comparison-grid">
    <div class="reading">
      <h4>Saved correction</h4>
      {#if hasPreviousCue}<p class="dw-muted">Previous cue {formatTime(edit.start)}</p>{/if}
      {#if edit.before}<div class="wording"><span class="dw-muted">Earlier wording</span><blockquote>{edit.before}</blockquote></div>{/if}
      <div class="wording"><span class="dw-muted">Your wording</span><blockquote>{edit.after || 'Remove this wording'}</blockquote></div>
    </div>

    <div class="reading">
      <h4>Current Readable</h4>
      {#if !pending}<p role="status">This correction has already been resolved.{#if target} Your draft is available below.{/if}</p>{/if}
      {#if stale && pending}<p role="status">The transcript or audio changed. Review the current passages before reapplying.</p>
        <button type="button" class="dw-btn-secondary dw-btn-compact" disabled={!connected || refreshing} on:click={reviewLatest}>{refreshing ? 'Loading passages…' : 'Review updated passages'}</button>
      {/if}

      {#if pending}
        <label class="field">Find a current passage<input type="search" class="dw-input" bind:this={finder} bind:value={query} on:input={() => { limit = pageSize; }} disabled={saving || stale}/></label>
        {#if candidates.length}
          <ul class="candidates" aria-label="Current Readable passages">
            {#each candidates.slice(0, limit) as candidate (candidate.index)}
              <li>
                <button type="button" class="candidate" aria-label={`Choose passage ${candidate.index + 1}`}
                  aria-pressed={target?.index === candidate.index} disabled={!canChoose || candidate.text.length > MAX_TRANSCRIPT_CORRECTION_TEXT}
                  on:click={() => choose(candidate)}>
                  <span>Passage {candidate.index + 1}{#if correctionCueHasTime(candidate.cue)} · {formatTime(candidate.cue.start)}{/if}{#if candidate.near && !query.trim()} · Near previous cue{/if}</span>
                  <span>{candidate.text.length > 170 ? candidate.text.slice(0, 170) + '…' : candidate.text}</span>
                </button>
                {#if audioRevision && correctionCueHasTime(candidate.cue) && target?.index !== candidate.index}
                  <button type="button" class="dw-text-btn dw-with-icon" aria-label={`Listen to passage ${candidate.index + 1}`}
                    disabled={stale || saving} on:click={event => play(event, candidate.cue)}><AppIcon name="play" size={15}/>Listen</button>
                {/if}
              </li>
            {/each}
          </ul>
          {#if candidates.length > limit}
            <button type="button" class="dw-btn-secondary dw-btn-compact" disabled={saving || stale} on:click={() => { limit += pageSize; }}>Show more passages</button>
          {/if}
        {:else}<p class="dw-muted">{query.trim() ? 'No current passages match that search.' : 'No current passages are available.'}</p>{/if}
      {/if}

      {#if target}
        <div class="wording current"><span class="dw-muted">Selected passage {target.index + 1}</span><blockquote>{target.text}</blockquote></div>
        {#if audioRevision && correctionCueHasTime(target.cue) && !stale}
          <button type="button" class="dw-btn-secondary dw-btn-compact dw-with-icon" on:click={event => play(event, target.cue)}><AppIcon name="play" size={16}/>Play current passage</button>
        {/if}
      {/if}
      {#if originalCue && (!target || !correctionCueHasTime(target.cue)) && !stale}
        <div class="wording"><span class="dw-muted">Nearby current Original audio · {formatTime(originalCue.start)}</span>
          <blockquote>{originalCue.text}</blockquote>
          <button type="button" class="dw-btn-secondary dw-btn-compact dw-with-icon" on:click={event => play(event, originalCue)}><AppIcon name="play" size={16}/>Play nearby Original</button>
        </div>
      {:else if target && (!audioRevision || !correctionCueHasTime(target.cue)) && !stale}
        <p class="dw-muted">{audioRevision ? 'Use the audio player to listen when the passage has no time.' : 'Audio is unavailable for this recording.'}</p>
      {/if}
    </div>
  </div>

  {#if target}
    <form class="reapply-form" on:submit|preventDefault={save}>
      <label class="field">Updated passage text<textarea class="dw-input" bind:this={editor} bind:value={draft}
        maxlength={MAX_TRANSCRIPT_CORRECTION_TEXT} rows="4" readonly={saving}
        on:select={captureSelection} on:keyup={captureSelection} on:click={captureSelection} on:input={captureSelection}></textarea></label>
      {#if pending && !stale}
        <p class="dw-muted">{insertion ? 'Use your saved wording or edit the passage directly.' : 'Select the words to replace, or edit the passage directly.'}</p>
        {#if !connected}<p class="dw-muted">Reconnect to reapply this correction.</p>
        {:else if unavailable}<p class="dw-muted">Wait for the recording update to finish before reapplying.</p>{/if}
        <div class="panel-actions">
          <button type="button" class="dw-btn-secondary dw-btn-compact" disabled={!insertion || saving} on:click={useSavedWording}>Use saved wording</button>
          <button type="submit" class="dw-btn-primary dw-btn-compact" disabled={!ready}>{saving ? 'Reapplying…' : 'Reapply correction'}</button>
        </div>
      {/if}
    </form>
  {/if}
  {#if earlierDraft}<details class="old-draft"><summary>Draft from earlier version</summary><textarea class="dw-input" aria-label="Draft from earlier version" rows="3" readonly value={earlierDraft}></textarea></details>{/if}
  {#if error}<p class="dw-error" role="alert">{error}</p>{/if}
</section>

<style>
  .correction-panel { display: grid; gap: 12px; margin: 8px 0 14px; padding: 12px; border: 1px solid var(--dw-border); border-radius: 8px; min-width: 0; overflow-wrap: anywhere; }
  .panel-header, .panel-actions { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
  .panel-header { justify-content: space-between; }
  .panel-header h3, h4, p { margin: 0; }
  .comparison-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 10px; align-items: start; }
  .reading { background: var(--dw-surface-raised); border: 1px solid var(--dw-border); border-radius: 6px; display: grid; gap: 7px; min-width: 0; padding: 10px; }
  .wording { display: grid; gap: 4px; min-width: 0; }
  .wording span, .candidate span:first-child { font-size: .78rem; font-weight: 600; }
  blockquote { margin: 0; white-space: pre-wrap; min-width: 0; overflow-wrap: anywhere; }
  .current { border-top: 1px solid var(--dw-border); padding-top: 7px; }
  .field, .reapply-form { display: grid; gap: 6px; min-width: 0; }
  .field { font-size: .82rem; font-weight: 600; }
  .field input, textarea { width: 100%; min-width: 0; box-sizing: border-box; }
  textarea { resize: vertical; font-weight: 400; font-size: 1rem; }
  .candidates { display: grid; gap: 5px; list-style: none; padding: 0; margin: 0; }
  .candidates li { display: flex; align-items: center; gap: 6px; min-width: 0; }
  .candidate { display: grid; gap: 2px; min-width: 0; flex: 1; text-align: left; padding: 6px 8px; border: 1px solid var(--dw-border); border-radius: 5px; color: inherit; background: transparent; cursor: pointer; overflow-wrap: anywhere; }
  .candidate[aria-pressed=true] { border-color: var(--dw-accent); }
  .candidate span:last-child { font-size: .8rem; }
  .candidates li > .dw-text-btn { flex-shrink: 0; }
  .reading > button, .wording button { justify-self: start; }
  .old-draft summary { cursor: pointer; }
  @media (max-width: 600px) { .comparison-grid { grid-template-columns: 1fr; } }
  @media (hover: none), (pointer: coarse), (max-width: 959px) { button { min-height: 44px; } }
</style>
