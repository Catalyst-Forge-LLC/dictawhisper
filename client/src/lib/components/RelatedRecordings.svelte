<script>
  import { createEventDispatcher, onDestroy, onMount, tick } from 'svelte';
  import { calendarDayLabel } from '../calendar.js';
  import { passagePlayLabel, requestJournalLinks } from '../journalLinks.js';
  import AppIcon from './AppIcon.svelte';

  export let file;
  export let connected = false;

  const dispatch = createEventDispatcher();
  let mounted = false;
  let heading;
  let undoButton;
  let items = [];
  let inspectedFile = '';
  let loading;
  let mutation;
  let dismissed;
  let error = '';
  let message = '';

  $: if (mounted) setSource(file, connected);

  function setSource(next, online) {
    if (inspectedFile !== next) {
      inspectedFile = next;
      mutation?.abort();
      mutation = null;
      items = [];
      dismissed = null;
      message = '';
      error = '';
    }
    if (online && next) void load(next);
    else {
      loading?.abort();
      loading = null;
    }
  }

  async function load(sourceFile) {
    loading?.abort();
    const operation = loading = new AbortController();
    error = '';
    try {
      const response = await requestJournalLinks(`/notes/related?${new URLSearchParams({ file: sourceFile })}`, { signal: operation.signal });
      if (loading === operation) items = response.items;
    } catch (failure) {
      if (!operation.signal.aborted) error = failure.message;
    } finally {
      if (loading === operation) loading = null;
    }
  }

  async function dismiss(item) {
    if (!connected || mutation) return;
    const operation = mutation = new AbortController();
    error = '';
    message = '';
    try {
      const { dismissal } = await requestJournalLinks('/notes/related', {
        signal: operation.signal, body: { action: 'dismiss', file, relatedFile: item.file },
      });
      if (mutation !== operation) return;
      items = items.filter(candidate => candidate.file !== item.file);
      dismissed = { item, dismissal };
      message = 'Suggestion dismissed.';
    } catch (failure) {
      if (!operation.signal.aborted) error = failure.message;
    } finally {
      if (mutation === operation) mutation = null;
    }
    if (dismissed?.item === item) {
      await tick();
      undoButton?.focus({ preventScroll: true });
    }
  }

  async function undoDismissal() {
    if (!connected || mutation || !dismissed) return;
    const operation = mutation = new AbortController();
    const undo = dismissed;
    error = '';
    try {
      await requestJournalLinks('/notes/related', { signal: operation.signal, body: { action: 'restore', dismissal: undo.dismissal } });
      if (mutation !== operation) return;
      dismissed = null;
      message = 'Suggestion restored.';
      await tick();
      heading?.focus({ preventScroll: true });
      if (mutation === operation) await load(file);
    } catch (failure) {
      if (!operation.signal.aborted) error = failure.message;
    } finally {
      if (mutation === operation) mutation = null;
    }
  }

  function addToThread(item, event) {
    dispatch('addtothread', { file: item.file, entryId: item.entryId, title: item.title, trigger: event.currentTarget });
  }

  onMount(() => { mounted = true; });
  onDestroy(() => { loading?.abort(); mutation?.abort(); });
</script>

<section class="related-recordings" aria-label="Related recordings" aria-busy={Boolean(loading || mutation)}>
  <h3 class="dw-with-icon" tabindex="-1" bind:this={heading}><AppIcon name="link" size={16}/>Related recordings</h3>
  {#if error}
    <p class="dw-error" role="alert">{error}</p>
    <button type="button" class="dw-text-btn" disabled={!connected || Boolean(loading || mutation)} on:click={() => load(file)}>Refresh suggestions</button>
  {:else if !connected}<p class="dw-muted" role="status">Reconnecting to DictaWhisper…</p>
  {:else if loading && !items.length}<p class="dw-muted" role="status">Looking for related recordings…</p>
  {:else if !items.length && !dismissed}<p class="dw-muted">No related recordings found.</p>{/if}
  {#if message}
    <div class="actions feedback"><span class="dw-muted" role="status">{message}</span>
      {#if dismissed}<button type="button" class="dw-text-btn dw-with-icon" bind:this={undoButton} disabled={!connected || Boolean(mutation)} on:click={undoDismissal}><AppIcon name="undo" size={15}/>Undo</button>{/if}
    </div>
  {/if}
  {#if items.length}
    <ul>
      {#each items as item (item.file)}
        {@const listen = passagePlayLabel(item.reference)}
        <li>
          <div class="suggestion-heading">
            <h4>{item.title}</h4>
            {#if item.day}<p class="dw-muted recording-date">{calendarDayLabel(item.day)}</p>{/if}
          </div>
          <p class="connection">{item.reason}</p>
          {#if item.reference?.quote}<blockquote>{item.reference.quote}</blockquote>{/if}
          <div class="actions">
            <button type="button" class="dw-btn-secondary dw-btn-compact" aria-label={`Open ${item.reference ? 'passage in ' : ''}${item.title}`} disabled={!connected} on:click={() => dispatch('source', { source: item, play: false })}>{item.reference ? 'Open passage' : 'Open recording'}</button>
            {#if listen}<button type="button" class="dw-text-btn dw-with-icon" aria-label={`${listen}, ${item.title}`} disabled={!connected} on:click={() => dispatch('source', { source: item, play: true })}><AppIcon name="play" size={15}/>{listen}</button>{/if}
            <button type="button" class="dw-text-btn dw-with-icon" aria-label={`Add ${item.title} to thread`} disabled={!connected} on:click={event => addToThread(item, event)}><AppIcon name="link" size={15}/>Add to thread</button>
            <button type="button" class="dw-text-btn" aria-label={`Dismiss ${item.title}`} disabled={!connected || Boolean(loading || mutation)} on:click={() => dismiss(item)}>Dismiss</button>
          </div>
        </li>
      {/each}
    </ul>
  {/if}
</section>

<style>
  .related-recordings { max-width: 68ch; padding: 8px 0; overflow-wrap: anywhere; }
  h3, h4 { font-weight: 600; margin: 0; }
  h3 { font-size: 1rem; }
  h4 { font-size: .9375rem; }
  ul { list-style: none; padding: 0; margin: 10px 0 0; }
  li { border-top: 1px solid var(--dw-border); padding: 10px 0; }
  .suggestion-heading, .actions { display: flex; flex-wrap: wrap; gap: 4px 9px; align-items: center; }
  .suggestion-heading { justify-content: space-between; }
  p { margin: 5px 0 6px; }
  .recording-date, .connection { font-size: .8125rem; }
  .suggestion-heading p { margin: 0; }
  blockquote { margin: 5px 0 8px; line-height: 1.4; }
  .feedback { margin-top: 6px; font-size: .875rem; }
  @media (max-width: 959px), (pointer: coarse) { button { min-height: 44px; } }
</style>
