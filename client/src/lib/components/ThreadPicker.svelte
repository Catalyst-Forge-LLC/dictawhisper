<script>
  import { createEventDispatcher, onDestroy, tick } from 'svelte';
  import { JOURNAL_THREAD_TITLE_LIMIT } from '../../../../src/shared/journalThread.ts';
  import AppIcon from './AppIcon.svelte';
  import { requestJournalLinks } from '../journalLinks.js';

  export let target = null;
  export let connected = false;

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
  let error = '';
  let loading;
  let saving = false;
  let saved;

  $: if (dialog) syncDialog(target);
  $: if (target && connected && activeTarget === target && revision === undefined && !loading && !error) void loadThreads();
  $: isNew = !chosen;

  function syncDialog(next) {
    if (next && next !== activeTarget) {
      activeTarget = next;
      priorFocus = next.trigger || document.activeElement;
      revision = undefined;
      threads = [];
      chosen = '';
      title = '';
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

  async function add() {
    if (!target || !connected || saving || loading || revision === undefined || (isNew && !title.trim())) return;
    const { file, entryId, momentId } = target;
    const item = { file, entryId, momentId };
    saving = true;
    error = '';
    try {
      const update = isNew ? { action: 'create', title: title.trim(), item } : { action: 'add', threadId: chosen, item };
      const data = await requestJournalLinks('/notes/threads', { body: { ...update, revision } });
      saved = { threadId: data.thread.id, title: data.thread.title };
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
    close();
    dispatch('openthread', { threadId: saved.threadId });
  }

  onDestroy(() => loading?.abort());
</script>

<dialog bind:this={dialog} aria-labelledby="thread-picker-heading" on:cancel|preventDefault={close}>
  <header class="picker-header">
    <h2 class="dw-with-icon" id="thread-picker-heading"><AppIcon name="link"/>Add to thread</h2>
    {#if !saved}<button type="button" class="dw-btn-secondary dw-btn-compact dw-with-icon" bind:this={closeButton} disabled={saving} on:click={close}><AppIcon name="close" size={16}/>Close</button>{/if}
  </header>
  {#if saved}
    <p role="status" class="dw-with-icon"><AppIcon name="check" size={16}/>Added to {saved.title}</p>
    <div class="actions">
      <button type="button" class="dw-btn-primary" bind:this={openThreadButton} on:click={openSavedThread}>Open thread</button>
      <button type="button" class="dw-btn-secondary" on:click={close}>Done</button>
    </div>
  {:else}
    {#if target?.title}<p class="selection dw-muted">{target.title}</p>{/if}
    {#if error}
      <p class="dw-error" role="alert">{error}</p>
      {#if revision === undefined}<button type="button" class="dw-text-btn" disabled={!connected || Boolean(loading)} on:click={() => { error = ''; void loadThreads(); }}>Retry loading threads</button>{/if}
    {:else if !connected}<p role="status" class="dw-muted">Reconnect to DictaWhisper to add to a thread.</p>
    {:else if loading && revision === undefined}<p role="status" class="dw-muted">Loading threads…</p>{/if}
    {#if revision !== undefined}
      <form on:submit|preventDefault={add}>
        {#if threads.length}
          <label>Thread
            <select class="dw-input dw-select" bind:this={selector} bind:value={chosen} disabled={saving}>
              {#each threads as thread (thread.id)}<option value={thread.id}>{thread.title}</option>{/each}
              <option value="">New thread</option>
            </select>
          </label>
        {/if}
        {#if isNew}<label>New thread name<input class="dw-input" bind:this={titleInput} bind:value={title} maxlength={JOURNAL_THREAD_TITLE_LIMIT} required disabled={saving}/></label>{/if}
        <button type="submit" class="dw-btn-primary dw-with-icon" disabled={!connected || saving || Boolean(loading) || (isNew && !title.trim())}><AppIcon name="link" size={16}/>{saving ? 'Adding…' : isNew ? 'Create thread and add' : 'Add to thread'}</button>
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
  @media (max-width: 959px), (pointer: coarse) { input, select, button { min-height: 44px; } }
</style>
