<script>
  import { createEventDispatcher, onDestroy, onMount, tick } from 'svelte';
  import { JOURNAL_THREAD_TITLE_LIMIT } from '../../../../src/shared/journalThread.ts';
  import { calendarDayLabel, MONTHS } from '../calendar.js';
  import { passagePlayLabel, requestJournalLinks } from '../journalLinks.js';
  import AppIcon from './AppIcon.svelte';
  import ThreadChanges from './ThreadChanges.svelte';

  export let connected = false;
  export let hidden = false;
  export let threadId = '';
  export let threadsVersion = 0;

  const dispatch = createEventDispatcher();
  let mounted = false;
  let heading;
  let timelineHeading;
  let nameInput;
  let sourceTrigger;
  let changesPanel;
  let changesOpen = false;
  let loading;
  let saving = false;
  let summaries = [];
  let revision;
  let current = null;
  let selectedId = '';
  let requestedId = '';
  let editor = '';
  let title = '';
  let error = '';
  let message = '';

  $: if (mounted && connected && !hidden) synchronize(threadId, threadsVersion);

  function dateLabel(item) {
    if (item.day) return calendarDayLabel(item.day);
    if (item.month) return `${MONTHS[Number(item.month.slice(5, 7)) - 1]} ${item.month.slice(0, 4)} · day unknown`;
    return 'Recording date unknown';
  }

  function synchronize(requested, _version) {
    const changed = requested && requested !== requestedId;
    requestedId = requested;
    if (changed) {
      sourceTrigger = null;
      editor = '';
      message = '';
    }
    void refresh(changed ? requested.id || requested : selectedId);
  }

  export async function refresh(preferred = selectedId, keepError = false) {
    if (!connected) return;
    loading?.abort();
    const operation = loading = new AbortController();
    if (!keepError) error = '';
    if (preferred !== selectedId) current = null;
    selectedId = preferred;
    try {
      const data = await requestJournalLinks('/notes/threads', { signal: operation.signal });
      if (loading !== operation) return;
      summaries = data.threads;
      revision = data.revision;
      selectedId = summaries.some(thread => thread.id === preferred) ? preferred : summaries[0]?.id || '';
      if (!selectedId) {
        current = null;
        return;
      }
      const detail = await requestJournalLinks(`/notes/threads/open?${new URLSearchParams({ id: selectedId })}`, { signal: operation.signal });
      if (loading === operation) {
        if (current?.id !== detail.thread.id) changesOpen = false;
        revision = detail.revision;
        current = detail.thread;
      }
    } catch (failure) {
      if (!operation.signal.aborted) error = failure.message;
    } finally {
      if (loading === operation) loading = null;
    }
  }

  async function selectThread(id) {
    if (id === selectedId) return;
    editor = '';
    message = '';
    sourceTrigger = null;
    await refresh(id);
    await tick();
    if (current?.id === id) timelineHeading?.focus({ preventScroll: true });
  }

  async function startEditing(action) {
    changesOpen = false;
    editor = action;
    title = action === 'rename' ? current.title : '';
    error = '';
    message = '';
    await tick();
    nameInput?.focus();
  }

  async function mutate(payload) {
    if (!connected || saving || revision === undefined) return;
    saving = true;
    error = '';
    message = '';
    try {
      const result = await requestJournalLinks('/notes/threads', { body: { ...payload, revision } });
      revision = result.revision;
      summaries = result.threads;
      if (payload.action === 'delete') {
        current = null;
        selectedId = '';
        message = 'Thread deleted.';
        editor = '';
        await refresh();
      } else {
        current = result.thread;
        selectedId = current.id;
        editor = '';
        message = { create: 'Thread created.', rename: 'Thread renamed.', remove: 'Removed from this thread.' }[payload.action];
      }
      await tick();
      (timelineHeading || heading)?.focus({ preventScroll: true });
    } catch (failure) {
      error = failure.message;
      if (failure.status === 409) await refresh(selectedId, true);
    } finally {
      saving = false;
    }
  }

  function saveTitle() {
    if (!title.trim()) return;
    void mutate(editor === 'create' ? { action: 'create', title: title.trim() }
      : { action: 'rename', threadId: current.id, title: title.trim() });
  }

  function openRecording(event, item) {
    sourceTrigger = event.currentTarget;
    dispatch('source', { source: { file: item.file }, play: false });
  }

  async function toggleChanges() {
    changesOpen = !changesOpen;
    await tick();
    if (changesOpen) changesPanel?.focusPanel();
  }

  function openChangeSource({ detail: { source, play, trigger } }) {
    sourceTrigger = trigger;
    dispatch('source', { source, play });
  }

  function openMoment(event, item, play = false) {
    sourceTrigger = event.currentTarget;
    dispatch('moment', { moment: item.moment, play });
  }

  export function focusPanel() {
    if (sourceTrigger?.isConnected && !sourceTrigger.disabled) sourceTrigger.focus({ preventScroll: true });
    else if (changesOpen && changesPanel) changesPanel.focusPanel();
    else heading?.focus({ preventScroll: true });
  }

  export function showMomentError(details) {
    message = '';
    error = details;
    (sourceTrigger?.isConnected && !sourceTrigger.disabled ? sourceTrigger : heading)?.focus({ preventScroll: true });
  }

  onMount(() => { mounted = true; });
  onDestroy(() => loading?.abort());
</script>

<section class="threads-pane" class:panel-hidden={hidden} aria-label="Threads">
  <header class="pane-heading">
    <h2 class="dw-with-icon" tabindex="-1" bind:this={heading}><AppIcon name="link"/>Threads</h2>
    <button type="button" class="dw-btn-secondary dw-btn-compact dw-with-icon" on:click={() => dispatch('close')}><AppIcon name="left" size={16}/>Back to entries</button>
  </header>
  <div class="threads-scroll" aria-busy={Boolean(loading || saving)}>
    {#if !connected}<p class="dw-muted" role="status">Reconnecting to DictaWhisper…</p>{/if}
    {#if error && editor !== 'create' && editor !== 'rename'}<p role="alert" class="dw-error">{error}</p><button type="button" class="dw-text-btn" disabled={!connected || Boolean(loading || saving)} on:click={() => refresh()}>Refresh threads</button>{/if}
    {#if message}<p class="dw-muted" role="status">{message}</p>{/if}
    {#if loading && !current}<p class="dw-muted" role="status">Loading threads…</p>{/if}
    {#if revision !== undefined}
      <div class="thread-toolbar">
        {#if summaries.length}
          <label>Thread
            <select class="dw-input dw-select" value={selectedId} disabled={!connected || saving} on:change={event => selectThread(event.currentTarget.value)}>
              {#each summaries as thread (thread.id)}<option value={thread.id}>{thread.title} · {thread.itemCount}</option>{/each}
            </select>
          </label>
        {/if}
        <button class="dw-btn-secondary dw-btn-compact" type="button" disabled={!connected || Boolean(loading || saving) || editor === 'create'} on:click={() => startEditing('create')}>New thread</button>
      </div>
    {/if}
    {#if editor === 'create' || editor === 'rename'}
      <form class="thread-editor" on:submit|preventDefault={saveTitle}>
        <label>{editor === 'create' ? 'New thread name' : 'Thread name'}
          <input class="dw-input" required maxlength={JOURNAL_THREAD_TITLE_LIMIT} bind:value={title} bind:this={nameInput} disabled={saving}/>
        </label>
        {#if error}<p role="alert" class="dw-error">{error}</p>{/if}
        <div class="actions">
          <button type="submit" class="dw-btn-primary" disabled={!connected || saving || Boolean(loading) || !title.trim()}>{editor === 'create' ? 'Create thread' : 'Save name'}</button>
          <button type="button" class="dw-btn-secondary" disabled={saving} on:click={() => { editor = ''; error = ''; }}>Cancel</button>
        </div>
      </form>
    {/if}
    {#if current && current.id === selectedId && editor !== 'create'}
      <section class="timeline" aria-label={`${current.title} timeline`}>
        <div class="timeline-head">
          <h3 tabindex="-1" bind:this={timelineHeading}>{current.title}</h3>
          {#if !editor}
            <div class="actions">
              <button type="button" class="dw-btn-secondary dw-btn-compact dw-with-icon" aria-expanded={changesOpen} aria-controls={changesOpen ? 'thread-changes' : undefined} disabled={Boolean(loading || saving)} on:click={toggleChanges}><AppIcon name="sparkles" size={15}/>What changed?</button>
              <button type="button" class="dw-text-btn dw-with-icon" disabled={!connected || Boolean(loading || saving)} on:click={() => startEditing('rename')}><AppIcon name="rename" size={15}/>Rename</button>
              <button type="button" class="dw-text-btn dw-with-icon" disabled={!connected || Boolean(loading || saving)} on:click={() => startEditing('delete')}><AppIcon name="trash" size={15}/>Delete thread</button>
            </div>
          {/if}
        </div>
        {#if changesOpen}
          <ThreadChanges bind:this={changesPanel} thread={current} {revision} {connected} {hidden} formatDate={dateLabel}
            busy={Boolean(loading || saving)} on:source={openChangeSource} on:settings on:refresh={() => refresh()} />
        {/if}
        {#if editor === 'delete'}
          <div class="thread-editor" role="group" aria-label="Confirm deletion">
            <p>Delete this thread? Your recordings and saved moments stay in the library.</p>
            <div class="actions">
              <button type="button" class="dw-btn-secondary is-danger" disabled={!connected || saving || Boolean(loading)} on:click={() => mutate({ action: 'delete', threadId: current.id })}>Delete this thread</button>
              <button type="button" class="dw-btn-secondary" disabled={saving} on:click={() => { editor = ''; error = ''; }}>Cancel</button>
            </div>
          </div>
        {/if}
        {#if current.items.length}
          <ol>
            {#each current.items as item (item.id)}
              {@const label = item.moment?.label || item.title}
              {@const recordingTitle = item.moment?.title || item.title}
              {@const listen = passagePlayLabel(item.moment)}
              <li>
                <div class="item-heading">
                  <h4 class="dw-with-icon"><AppIcon name={item.momentId ? 'bookmark' : 'transcript'} size={16}/>{label}</h4>
                  <p class="dw-muted item-date">{dateLabel(item)}</p>
                </div>
                {#if label !== recordingTitle}<p class="dw-muted item-source">{recordingTitle}</p>{/if}
                {#if item.moment?.quote}<blockquote>{item.moment.quote}</blockquote>{/if}
                {#if item.reason}<p class="dw-muted item-status">{item.reason}</p>{/if}
                <div class="actions">
                  {#if item.moment}
                    <button type="button" class="dw-btn-secondary dw-btn-compact" aria-label={`Open saved moment ${label}`} disabled={!connected} on:click={event => openMoment(event, item)}>Open moment</button>
                    {#if listen}<button type="button" class="dw-text-btn dw-with-icon" aria-label={`${listen}, ${label}`} disabled={!connected} on:click={event => openMoment(event, item, true)}><AppIcon name="play" size={15}/>{listen}</button>{/if}
                  {:else if item.file}
                    <button type="button" class="dw-btn-secondary dw-btn-compact" aria-label={`Open recording ${item.title}`} disabled={!connected} on:click={event => openRecording(event, item)}>Open recording</button>
                  {/if}
                  <button type="button" class="dw-text-btn" aria-label={`Remove ${label} from this thread`} disabled={!connected || Boolean(loading || saving || editor)} on:click={() => mutate({ action: 'remove', threadId: current.id, itemId: item.id })}>Remove</button>
                </div>
              </li>
            {/each}
          </ol>
        {:else}<p class="dw-muted">Add a recording or a saved moment to start this thread.</p>{/if}
      </section>
    {:else if !summaries.length && !loading && revision !== undefined && !editor && !error}
      <p class="dw-muted">Use Add to thread from a recording or saved moment to start a timeline.</p>
    {/if}
  </div>
</section>

<style>
  .threads-pane { display: flex; flex-direction: column; min-width: 0; min-height: 0; border: 1px solid var(--dw-border); border-radius: 8px; background: #121214; }
  .threads-pane.panel-hidden { display: none; }
  .pane-heading, .timeline-head, .item-heading, .actions, .thread-toolbar { display: flex; flex-wrap: wrap; align-items: center; gap: 6px 12px; }
  .pane-heading { justify-content: space-between; padding: 8px 12px; border-bottom: 1px solid var(--dw-border); }
  .pane-heading h2, .timeline h3, .timeline h4 { margin: 0; font-weight: 600; }
  .pane-heading h2, .timeline h3 { font-size: 1.05rem; }
  .timeline h4 { font-size: .9375rem; }
  .threads-scroll { flex: 1; min-height: 0; padding: clamp(12px, 2vw, 22px); overflow: auto; overflow-wrap: anywhere; }
  .threads-scroll > * { max-width: 68ch; }
  .threads-scroll p { margin: 5px 0 8px; }
  .thread-toolbar { align-items: end; margin-bottom: 14px; }
  label { display: grid; gap: 4px; min-width: 0; font-size: .875rem; }
  .thread-toolbar label { flex: 1 1 13rem; }
  input, select { width: 100%; min-width: 0; }
  .thread-editor { padding: 12px; margin: 10px 0; border: 1px solid var(--dw-border); border-radius: 8px; }
  .thread-editor .actions { margin-top: 8px; }
  .timeline-head { justify-content: space-between; }
  .timeline ol { list-style: none; margin: 10px 0 0; padding: 0; }
  .timeline li { padding: 10px 0; border-top: 1px solid var(--dw-border); }
  .item-heading { justify-content: space-between; }
  .item-heading .item-date { margin: 0; }
  .item-date, .item-source, .item-status { font-size: .8125rem; }
  .timeline li .actions { margin-top: 6px; }
  blockquote { margin: 4px 0 6px; line-height: 1.4; }
  @media (max-width: 959px), (pointer: coarse) { input, select, button { min-height: 44px; } }
</style>
