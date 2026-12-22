<script>
  import { createEventDispatcher, onDestroy, tick } from 'svelte';
  import { JOURNAL_BRIEF_TITLE_LIMIT } from '../../../../src/shared/journalBrief.ts';
  import { JOURNAL_THREAD_TITLE_LIMIT } from '../../../../src/shared/journalThread.ts';
  import AppIcon from './AppIcon.svelte';
  import { requestJournalLinks } from '../journalLinks.js';

  export let target = null;
  export let connected = false;
  export let headingId = 'thread-picker-heading';

  const dispatch = createEventDispatcher();
  let dialog;
  let priorFocus;
  let closeButton;
  let selector;
  let titleInput;
  let openThreadButton;
  let activeTarget;
  let revision;
  let threads = [];
  let chosen = '';
  let title = '';
  let briefTitle = '';
  let selectedClaims = [];
  let briefAttempt;
  let error = '';
  let loading;
  let saving = false;
  let saved;

  $: if (dialog) syncDialog(target);
  $: if (target && connected && activeTarget === target && revision === undefined && !loading && !error) void loadThreads();
  $: isNew = !chosen;
  $: brief = target?.brief;
  $: claimsToSave = brief?.claims.filter((_, index) => selectedClaims.includes(index)) || [];
  $: ready = Boolean(connected && !saving && !loading && revision !== undefined
    && (!isNew || title.trim()) && (!brief || (briefTitle.trim() && claimsToSave.length)));

  function syncDialog(next) {
    if (next && next !== activeTarget) {
      activeTarget = next;
      priorFocus = next.trigger || document.activeElement;
      revision = undefined;
      threads = [];
      chosen = '';
      title = '';
      briefTitle = next.brief?.title || '';
      selectedClaims = next.brief?.claims.map((_, index) => index) || [];
      briefAttempt = null;
      error = '';
      saved = null;
      if (!dialog.open) dialog.showModal();
    } else if (!next && dialog.open) {
      activeTarget = null;
      loading?.abort();
      loading = null;
      dialog.close();
      if (priorFocus?.isConnected && priorFocus.getClientRects().length) priorFocus.focus({ preventScroll: true });
      else {
        const fallback = [...document.querySelectorAll('.detail-pane h2, .search input')].find(element => element.getClientRects().length);
        fallback?.focus({ preventScroll: true });
      }
    }
  }

  async function loadThreads(refresh = false) {
    if (!connected || !target || loading) return;
    const current = loading = new AbortController();
    try {
      const response = await requestJournalLinks('/notes/threads', { signal: current.signal });
      if (loading !== current) return;
      revision = response.revision;
      threads = response.threads;
      if (!refresh) chosen = threads[0]?.id || '';
      else if (chosen && !threads.some(thread => thread.id === chosen)) chosen = '';
      if (!refresh) {
        await tick();
        if (loading === current && [dialog, closeButton].includes(document.activeElement)) (selector || titleInput)?.focus();
      }
    } catch (failure) {
      if (!current.signal.aborted) error = failure.message;
    } finally {
      if (loading === current) loading = null;
    }
  }

  function close() {
    if (!saving) target = null;
  }

  function briefUpdate() {
    const used = new Set(claimsToSave.flatMap(claim => claim.sourceIds));
    const update = {
      action: 'create-brief',
      ...(isNew ? { newThreadTitle: title.trim() } : { threadId: chosen }),
      title: briefTitle.trim(),
      claims: claimsToSave,
      sources: brief.sources.filter(source => used.has(source.id)),
    };
    const signature = JSON.stringify(update);
    // Retry the same save after a lost response. HTTP on a LAN also supports getRandomValues.
    if (briefAttempt?.signature !== signature) {
      const bytes = crypto.getRandomValues(new Uint8Array(16));
      bytes[6] = (bytes[6] & 15) | 64;
      bytes[8] = (bytes[8] & 63) | 128;
      const hex = Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');
      briefAttempt = { signature, id: `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}` };
    }
    return { ...update, requestId: briefAttempt.id };
  }

  async function add() {
    if (!target || !ready) return;
    const { file, entryId, momentId } = target;
    const item = { file, entryId, momentId };
    saving = true;
    error = '';
    try {
      const update = brief ? briefUpdate() : isNew ? { action: 'create', title: title.trim(), item } : { action: 'add', threadId: chosen, item };
      const data = await requestJournalLinks('/notes/threads', { body: { ...update, revision } });
      if (brief && (!data.thread?.id || !data.briefId)) throw new Error('DictaWhisper could not confirm the saved brief. You can retry this save.');
      saved = { threadId: data.thread.id, title: data.thread.title, ...(brief && { briefId: data.briefId }) };
      dispatch('saved', saved);
      await tick();
      openThreadButton?.focus();
    } catch (failure) {
      error = failure.message;
      if (failure.status === 409) await loadThreads(true);
    } finally {
      saving = false;
    }
  }

  function openSavedThread() {
    const destination = saved;
    close();
    dispatch('openthread', { threadId: destination.threadId, ...(destination.briefId && { briefId: destination.briefId, title: destination.title }) });
  }

  onDestroy(() => loading?.abort());
</script>

<dialog bind:this={dialog} aria-labelledby={headingId} on:cancel|preventDefault={close}>
  <header class="picker-header">
    <h2 class="dw-with-icon" id={headingId}><AppIcon name={brief ? 'bookmark' : 'link'}/>{brief ? 'Save brief to thread' : 'Add to thread'}</h2>
    {#if !saved}<button type="button" class="dw-btn-secondary dw-btn-compact dw-with-icon" bind:this={closeButton} disabled={saving} on:click={close}><AppIcon name="close" size={16}/>Close</button>{/if}
  </header>
  {#if saved}
    <p role="status" class="dw-with-icon"><AppIcon name="check" size={16}/>{saved.briefId ? 'Brief saved to' : 'Added to'} {saved.title}</p>
    <div class="actions">
      <button type="button" class="dw-btn-primary" bind:this={openThreadButton} on:click={openSavedThread}>{saved.briefId ? 'Open saved brief' : 'Open thread'}</button>
      <button type="button" class="dw-btn-secondary" on:click={close}>Done</button>
    </div>
  {:else}
    {#if target?.title && !brief}<p class="selection dw-muted">{target.title}</p>{/if}
    {#if error}
      <p class="dw-error" role="alert">{error}</p>
      {#if revision === undefined}<button type="button" class="dw-text-btn" disabled={!connected || Boolean(loading)} on:click={() => { error = ''; void loadThreads(); }}>Retry loading threads</button>{/if}
    {:else if !connected}<p role="status" class="dw-muted">{brief ? 'Reconnect to DictaWhisper to save your brief.' : 'Reconnect to DictaWhisper to add to a thread.'}</p>
    {:else if loading && revision === undefined}<p role="status" class="dw-muted">Loading threads…</p>{/if}
    {#if revision !== undefined}
      <form on:submit|preventDefault={add}>
        {#if brief}
          <label>Brief title<input class="dw-input" bind:value={briefTitle} maxlength={JOURNAL_BRIEF_TITLE_LIMIT} required disabled={saving}/></label>
          <fieldset class="brief-claims">
            <legend>Findings to save</legend>
            {#each brief.claims as claim, index}
              <label>
                <input type="checkbox" bind:group={selectedClaims} value={index} disabled={saving}/>
                <span>{claim.text}<small class="dw-muted">{claim.sourceIds.length} {claim.sourceIds.length === 1 ? 'source' : 'sources'}</small></span>
              </label>
            {/each}
          </fieldset>
        {/if}
        {#if threads.length}
          <label>Thread
            <select class="dw-input dw-select" bind:this={selector} bind:value={chosen} disabled={saving}>
              {#each threads as thread (thread.id)}
                <option value={thread.id}>{thread.title}{#if thread.briefCount}{#if thread.itemCount} · {thread.itemCount} {thread.itemCount === 1 ? 'item' : 'items'}{/if} · {thread.briefCount} {thread.briefCount === 1 ? 'brief' : 'briefs'}{/if}</option>
              {/each}
              <option value="">New thread</option>
            </select>
          </label>
        {/if}
        {#if isNew}<label>New thread name<input class="dw-input" bind:this={titleInput} bind:value={title} maxlength={JOURNAL_THREAD_TITLE_LIMIT} required disabled={saving}/></label>{/if}
        <button type="submit" class="dw-btn-primary dw-with-icon" disabled={!ready}><AppIcon name={brief ? 'bookmark' : 'link'} size={16}/>{brief ? (saving ? 'Saving…' : isNew ? 'Create thread and save' : 'Save brief') : (saving ? 'Adding…' : isNew ? 'Create thread and add' : 'Add to thread')}</button>
      </form>
    {/if}
  {/if}
</dialog>

<style>
  dialog { position: fixed; inset: 0; margin: auto; border: 1px solid var(--dw-border); border-radius: 14px; padding: 16px; width: min(30rem, calc(100vw - 24px)); max-height: calc(100dvh - 32px); overflow: auto; color: var(--dw-text); background: var(--dw-surface); }
  dialog::backdrop { background: #0009; }
  .picker-header, .actions { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
  .picker-header { justify-content: space-between; margin-bottom: 8px; }
  h2 { margin: 0; font-size: 1.05rem; }
  p { margin: 0 0 10px; overflow-wrap: anywhere; }
  label { display: grid; gap: 4px; min-width: 0; font-size: .875rem; margin: 0 0 12px; }
  select, input { width: 100%; min-width: 0; }
  .brief-claims { margin: 0 0 12px; padding: 6px 0 0; border: 0; min-width: 0; }
  .brief-claims legend { padding: 0; font-size: .875rem; font-weight: 600; }
  .brief-claims label { grid-template-columns: auto minmax(0, 1fr); align-items: start; gap: 8px; padding: 6px 0; margin: 0; overflow-wrap: anywhere; cursor: pointer; }
  .brief-claims small { display: block; margin-top: 2px; }
  .brief-claims input { width: auto; min-height: auto; margin: 3px 0 0; }
  @media (max-width: 959px), (pointer: coarse) { input, select, button { min-height: 44px; } }
</style>
