<script>
  import { createEventDispatcher, onDestroy, onMount, tick } from 'svelte';
  import { JOURNAL_BRIEF_CLAIM_COUNT_LIMIT, JOURNAL_BRIEF_CLAIM_LIMIT, JOURNAL_BRIEF_TITLE_LIMIT } from '../../../../src/shared/journalBrief.ts';
  import { calendarDayLabel, MONTHS } from '../calendar.js';
  import { passagePlayLabel, requestJournalLinks } from '../journalLinks.js';
  import AppIcon from './AppIcon.svelte';

  export let threadId;
  export let summary;
  export let connected = false;
  export let hidden = false;
  export let busy = false;
  export let editing = false;
  export let saving = false;

  const dispatch = createEventDispatcher();
  let mounted = false;
  let initialFocus = true;
  let panel;
  let heading;
  let titleInput;
  let addButton;
  let request;
  let brief;
  let revision;
  let draftTitle = '';
  let draftClaims = [];
  let paragraphId = 0;
  let editRevision;
  let originalDraft;
  let previousDraft = '';
  let conflict = false;
  let error = '';
  let message = '';

  $: if (mounted && connected && !hidden) void refresh();
  $: sourceById = new Map((brief?.sources || []).map(source => [source.id, source]));
  $: canSave = draftTitle.trim() && draftClaims.length && draftClaims.every(claim => claim.text.trim());

  async function refresh(keepError = false) {
    if (!connected) return;
    request?.abort();
    const operation = request = new AbortController();
    if (!keepError) error = '';
    let focusedCitation;
    try {
      const params = new URLSearchParams({ threadId, briefId: summary.id });
      const result = await requestJournalLinks(`/notes/threads/brief?${params}`, { signal: operation.signal });
      if (request !== operation) return;
      if (result.brief?.id !== summary.id || !Array.isArray(result.brief.claims) || !Array.isArray(result.brief.sources)) {
        throw new Error('Could not open this brief. Try again.');
      }
      const active = document.activeElement;
      if (active?.matches('.citations button') && panel?.contains(active)) focusedCitation = active;
      brief = result.brief;
      revision = result.revision;
      return true;
    } catch (failure) {
      if (!operation.signal.aborted) error = failure.message;
    } finally {
      if (request === operation) {
        request = null;
        if (initialFocus) {
          initialFocus = false;
          await tick();
          if (!hidden) focusPanel();
        } else if (focusedCitation) {
          await tick();
          if (!hidden && !focusedCitation.isConnected && document.activeElement === document.body) focusPanel();
        }
      }
    }
  }

  function comparable(value) {
    return JSON.stringify([value.title, value.claims.map(claim => [claim.text, claim.sourceIds])]);
  }

  function sourceDate(date) {
    if (date.length === 7) return `${MONTHS[Number(date.slice(5)) - 1]} ${date.slice(0, 4)}`;
    return calendarDayLabel(date);
  }

  async function startEditing() {
    if (!connected || !brief || busy || saving) return;
    editing = true;
    conflict = false;
    error = '';
    message = '';
    editRevision = revision;
    originalDraft = comparable(brief);
    draftTitle = brief.title;
    draftClaims = brief.claims.map(claim => ({ key: paragraphId++, text: claim.text, sourceIds: [...claim.sourceIds] }));
    await tick();
    titleInput?.focus();
  }

  async function cancelEditing() {
    editing = false;
    conflict = false;
    previousDraft = '';
    error = '';
    await tick();
    focusPanel();
  }

  async function addParagraph() {
    const key = paragraphId++;
    draftClaims = [...draftClaims, { key, text: '', sourceIds: [] }];
    await tick();
    document.getElementById(`brief-paragraph-${brief.id}-${key}`)?.focus();
  }

  async function removeParagraph(key) {
    const index = draftClaims.findIndex(claim => claim.key === key);
    draftClaims = draftClaims.filter(claim => claim.key !== key);
    await tick();
    const next = draftClaims[Math.min(index, draftClaims.length - 1)];
    (next && document.getElementById(`brief-paragraph-${brief.id}-${next.key}`) || addButton)?.focus();
  }

  function startFromCurrent() {
    previousDraft = [draftTitle, ...draftClaims.map(claim => claim.text)].join('\n\n');
    void startEditing();
  }

  async function save() {
    if (!connected || saving || busy || conflict || !canSave) return;
    saving = true;
    error = '';
    try {
      const claims = draftClaims.map(({ text, sourceIds }) => ({ text: text.trim(), sourceIds }));
      const result = await requestJournalLinks('/notes/threads', { body: {
        action: 'edit-brief', threadId, briefId: summary.id, revision: editRevision, title: draftTitle.trim(), claims,
      } });
      if (result.thread?.id !== threadId || result.briefId !== summary.id) throw new Error('The server did not confirm these changes. Refresh the brief before trying again.');
      brief = { ...brief, title: draftTitle.trim(), claims };
      revision = result.revision;
      editing = false;
      previousDraft = '';
      message = 'Brief saved.';
      dispatch('saved', result);
      void refresh();
      await tick();
      focusPanel();
    } catch (failure) {
      error = failure.message;
      if (failure.status === 409) {
        const refreshed = await refresh(true);
        if (refreshed && originalDraft === comparable(brief)) editRevision = revision;
        else conflict = true;
      }
    } finally {
      saving = false;
    }
  }

  function openSource(event, source, play) {
    const audioOnly = !source.reference && passagePlayLabel(source)
      ? { start: source.start, end: source.end, timing: source.timing, audioRevision: source.audioRevision }
      : undefined;
    dispatch('source', { source: { file: source.file, reference: source.reference, audioOnly }, play, trigger: event.currentTarget });
  }

  export function focusPanel() {
    heading?.focus({ preventScroll: false });
  }

  onMount(() => { mounted = true; });
  onDestroy(() => { request?.abort(); });
</script>

{#snippet citations(ids)}
  {#if ids.length}
    <ul class="citations" aria-label="Citations">
      {#each ids as id (id)}
        {@const source = sourceById.get(id)}
        {#if source}
          {@const listen = passagePlayLabel(source.reference || source)}
          <li>
            <p class="citation-meta"><strong>{source.title}</strong>{#if source.day}<time class="dw-muted" datetime={source.day}>{sourceDate(source.day)}</time>{/if}</p>
            <blockquote>{source.quote}</blockquote>
            {#if source.reason}<p class="dw-muted citation-status">{source.reason}</p>{/if}
            {#if source.file}
              <div class="actions">
                <button class="dw-btn-secondary dw-btn-compact dw-with-icon" type="button" aria-label={`Open ${source.reference ? 'passage' : 'recording'} in ${source.title}`} disabled={!connected} on:click={event => openSource(event, source, false)}><AppIcon name="transcript" size={15}/>{source.reference ? 'Open passage' : 'Open recording'}</button>
                {#if listen}<button class="dw-text-btn dw-with-icon" type="button" aria-label={`${listen}, ${source.title}`} disabled={!connected} on:click={event => openSource(event, source, true)}><AppIcon name="play" size={15}/>{listen}</button>{/if}
              </div>
            {/if}
          </li>
        {/if}
      {/each}
    </ul>
  {/if}
{/snippet}

<section class="saved-brief" aria-label="Saved brief" aria-busy={Boolean(request || saving)} bind:this={panel}>
  <header class="brief-head">
    <h4 tabindex="-1" bind:this={heading}>{brief?.title || summary.title}</h4>
    <div class="actions">
      {#if brief && !editing}<button class="dw-btn-secondary dw-btn-compact dw-with-icon" type="button" disabled={!connected || busy || saving} on:click={startEditing}><AppIcon name="rename" size={15}/>Edit brief</button>{/if}
      <button class="dw-text-btn" type="button" disabled={editing || saving} on:click={() => dispatch('close')}>Close brief</button>
    </div>
  </header>
  {#if !brief && request}<p class="dw-muted" role="status">Opening brief…</p>{/if}
  {#if error}<p class="dw-error" role="alert">{error}</p>{/if}
  {#if error && !editing}<button class="dw-text-btn" type="button" disabled={!connected || Boolean(request)} on:click={() => refresh()}>Refresh brief</button>{/if}
  {#if message}<p class="dw-muted" role="status">{message}</p>{/if}
  {#if brief && editing}
    <form class="brief-form" on:submit|preventDefault={save}>
      <label>Brief title<input class="dw-input" bind:this={titleInput} bind:value={draftTitle} maxlength={JOURNAL_BRIEF_TITLE_LIMIT} required disabled={saving}/></label>
      {#if previousDraft}
        <details class="previous-draft"><summary>Previous draft</summary><pre>{previousDraft}</pre></details>
      {/if}
      {#each draftClaims as claim, index (claim.key)}
        <div class="claim">
          <label>Paragraph {index + 1}<textarea id={`brief-paragraph-${brief.id}-${claim.key}`} class="dw-input" rows="3" maxlength={JOURNAL_BRIEF_CLAIM_LIMIT} required bind:value={claim.text} readonly={saving}></textarea></label>
          {@render citations(claim.sourceIds)}
          {#if draftClaims.length > 1}<button class="dw-text-btn" type="button" aria-label={`Remove paragraph ${index + 1}`} disabled={saving} on:click={() => removeParagraph(claim.key)}>Remove paragraph</button>{/if}
        </div>
      {/each}
      <div class="actions">
        {#if conflict}
          <button class="dw-btn-secondary dw-btn-compact" type="button" disabled={!connected || Boolean(request)} on:click={async () => { if (await refresh(true)) startFromCurrent(); }}>Edit latest version</button>
        {:else}
          <button class="dw-btn-primary dw-btn-compact" type="submit" disabled={!connected || busy || saving || !canSave}>{saving ? 'Saving…' : 'Save changes'}</button>
          <button class="dw-btn-secondary dw-btn-compact" type="button" bind:this={addButton} disabled={saving || draftClaims.length >= JOURNAL_BRIEF_CLAIM_COUNT_LIMIT} on:click={addParagraph}>Add paragraph</button>
        {/if}
        <button class="dw-text-btn" type="button" disabled={saving} on:click={cancelEditing}>Cancel</button>
      </div>
    </form>
  {:else if brief}
    <ol class="claims">
      {#each brief.claims as claim}
        <li><p class="claim-text">{claim.text}</p>{@render citations(claim.sourceIds)}</li>
      {/each}
    </ol>
  {/if}
</section>

<style>
  .saved-brief { display: grid; min-width: 0; gap: 8px; padding: 12px; margin-top: 10px; border: 1px solid var(--dw-border); border-radius: 8px; overflow-wrap: anywhere; }
  .brief-head, .actions, .citation-meta { display: flex; align-items: center; flex-wrap: wrap; gap: 6px 10px; }
  .brief-head { justify-content: space-between; }
  h4, p { margin: 0; }
  h4 { font-size: 1rem; }
  .claims, .citations { display: grid; gap: 8px; list-style: none; padding: 0; margin: 0; }
  .claims > li, .claim { display: grid; min-width: 0; gap: 8px; padding-top: 10px; border-top: 1px solid var(--dw-border); }
  .claim-text, blockquote, pre { white-space: pre-wrap; }
  .claim-text { line-height: 1.55; }
  .citations li { border-left: 2px solid var(--dw-border); padding: 4px 0 4px 8px; min-width: 0; }
  .citation-meta, .citation-status { font-size: .8125rem; }
  .citations blockquote { margin: 4px 0 6px; font-size: .875rem; }
  .brief-form { display: grid; gap: 10px; min-width: 0; }
  label { display: grid; gap: 4px; min-width: 0; font-size: .875rem; }
  input, textarea { box-sizing: border-box; width: 100%; min-width: 0; font: inherit; }
  textarea { resize: vertical; }
  .claim > button { justify-self: start; }
  .previous-draft pre { font: inherit; overflow-wrap: anywhere; }
  @media (max-width: 959px), (pointer: coarse) { button, input { min-height: 44px; } }
</style>
