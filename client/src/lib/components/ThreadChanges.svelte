<script>
  import { createEventDispatcher, onDestroy, onMount, tick } from 'svelte';
  import { calendarDayLabel } from '../calendar.js';
  import { passagePlayLabel, requestJournalLinks } from '../journalLinks.js';
  import AppIcon from './AppIcon.svelte';

  export let thread;
  export let revision;
  export let formatDate;
  export let connected = false;
  export let hidden = false;
  export let busy = false;

  const dispatch = createEventDispatcher();
  const staleCodes = new Set(['stale_sources', 'thread_unavailable']);
  let mounted = false;
  let heading;
  let resultHeading;
  let generateButton;
  let stopButton;
  let selectedIds = [];
  let scopeKey;
  let scopeSize = 0;
  let destination;
  let destinationRequest;
  let destinationError = '';
  let generation;
  let result;
  let failure;
  let stopped = false;
  let scopeNotice = '';

  $: resetScope(thread);
  $: allSelected = selectedIds.length === thread.items.length;
  $: knownDays = new Set(thread.items.filter(item => selectedIds.includes(item.id)
    && item.file && item.day && (!item.momentId || item.moment?.reference)).map(item => item.day));
  $: canCheckModel = connected && knownDays.size >= 2;
  $: if (mounted) syncDestination(canCheckModel);
  $: sourceById = new Map((result?.sources || []).map(source => [source.id, source]));
  $: canCompare = connected && !busy && revision && destination && knownDays.size >= 2;

  function resetScope(current) {
    const key = JSON.stringify([current.id, current.title, current.updatedAt, current.items.map(item =>
      [item.id, item.file, item.day, item.state, item.moment?.reference])]);
    if (key === scopeKey) return;
    const previousIds = selectedIds;
    const allBefore = !scopeKey || previousIds.length === scopeSize;
    scopeKey = key;
    scopeSize = current.items.length;
    const itemIds = current.items.map(item => item.id);
    const hadResult = Boolean(result || generation);
    updateSelection(allBefore ? itemIds : previousIds.filter(id => itemIds.includes(id)));
    if (hadResult) scopeNotice = 'Thread sources changed. Compare again for an updated result.';
  }

  function updateSelection(ids) {
    selectedIds = ids;
    cancelGeneration();
    result = null;
    failure = null;
    stopped = false;
    scopeNotice = '';
  }

  function toggleItem(id, included) {
    updateSelection(included ? [...selectedIds, id] : selectedIds.filter(selected => selected !== id));
  }

  function cancelGeneration() {
    const request = generation;
    generation = null;
    request?.abort();
  }

  function syncDestination(eligible) {
    if (eligible) {
      void inspectDestination();
      return;
    }
    const request = destinationRequest;
    destinationRequest = null;
    destination = null;
    request?.abort();
    cancelGeneration();
  }

  async function inspectDestination() {
    if (!connected) return;
    destinationRequest?.abort();
    const request = destinationRequest = new AbortController();
    destination = null;
    destinationError = '';
    try {
      const data = await requestJournalLinks('/notes/ask', { signal: request.signal });
      if (destinationRequest !== request) return;
      if (!data.model || !data.host) throw new Error('The comparison model is unavailable.');
      destination = { model: data.model, host: data.host };
    } catch (error) {
      if (destinationRequest === request) destinationError = error.message;
    } finally {
      if (destinationRequest === request) destinationRequest = null;
    }
  }

  async function compare() {
    if (generation || !canCompare) return;
    const body = { threadId: thread.id, revision, destination, ...(!allSelected && { itemIds: [...selectedIds] }) };
    const request = generation = new AbortController();
    failure = null;
    stopped = false;
    scopeNotice = '';
    await tick();
    if (generation !== request) return;
    stopButton?.focus({ preventScroll: true });
    try {
      const data = await requestJournalLinks('/notes/threads/changes', { body, signal: request.signal });
      if (generation !== request) return;
      if (data.threadId !== body.threadId || data.revision !== body.revision
        || !Array.isArray(data.decisionChanges) || !Array.isArray(data.questionChanges) || !Array.isArray(data.sources)) {
        throw new Error('Could not load a comparison for these thread items. Try again.');
      }
      result = data;
    } catch (error) {
      if (generation !== request) return;
      failure = { message: error.message, code: error.code };
      if (error.code === 'destination_changed') void inspectDestination();
      if (staleCodes.has(error.code)) result = null;
    } finally {
      if (generation === request) {
        const restoreFocus = document.activeElement === stopButton;
        generation = null;
        await tick();
        if (restoreFocus && !hidden) {
          const target = failure ? (!generateButton?.disabled && generateButton) || heading : resultHeading || heading;
          target?.focus();
        }
      }
    }
  }

  async function stop() {
    cancelGeneration();
    stopped = true;
    await tick();
    if (!hidden) generateButton?.focus({ preventScroll: true });
  }

  function refreshScope() {
    failure = null;
    result = null;
    dispatch('refresh');
  }

  function openSource(event, source, play = false) {
    dispatch('source', { source, play, trigger: event.currentTarget });
  }

  export function focusPanel() {
    heading?.focus({ preventScroll: true });
  }

  onMount(() => { mounted = true; });
  onDestroy(() => {
    cancelGeneration();
    const request = destinationRequest;
    destinationRequest = null;
    request?.abort();
  });
</script>

{#snippet changeSide(label, claim)}
  <div class="change-side">
    <p class="side-label">{label}</p>
    <p>{claim.text}</p>
    {#each claim.sourceIds as id (id)}
      {@const source = sourceById.get(id)}
      {#if source}
        {@const listen = passagePlayLabel(source.reference)}
        <div class="source">
          <p class="source-meta"><time datetime={source.day}>{calendarDayLabel(source.day)}</time><span>{source.title}</span></p>
          <div class="actions">
            <button type="button" class="dw-btn-secondary dw-btn-compact dw-with-icon" aria-label={`Open passage in ${source.title}`} disabled={!connected} on:click={event => openSource(event, source)}><AppIcon name="transcript" size={15}/>Open passage</button>
            {#if listen}<button type="button" class="dw-text-btn dw-with-icon" aria-label={`${listen}, ${source.title}`} disabled={!connected} on:click={event => openSource(event, source, true)}><AppIcon name="play" size={15}/>{listen}</button>{/if}
          </div>
          <blockquote>{source.reference.quote}</blockquote>
        </div>
      {/if}
    {/each}
  </div>
{/snippet}

{#snippet changesGroup(title, changes, empty)}
  <section class="changes-group" aria-label={title}>
    <h5>{title}</h5>
    {#if changes.length}
      <ul class="change-list">
        {#each changes as change}
          <li>
            <h6>{change.text}</h6>
            <div class="change-pair">
              {@render changeSide('Earlier', change.before)}
              {@render changeSide('Later', change.after)}
            </div>
          </li>
        {/each}
      </ul>
    {:else}<p class="dw-muted">{empty}</p>{/if}
  </section>
{/snippet}

<section class="thread-changes" id="thread-changes" aria-labelledby="thread-changes-heading">
  <h4 tabindex="-1" bind:this={heading} id="thread-changes-heading">What changed?</h4>
  <p class="dw-muted scope">{thread.title} · {allSelected ? `All ${selectedIds.length} thread items` : `${selectedIds.length} of ${thread.items.length} items selected`}</p>
  {#if thread.items.length}
    <details class="scope-picker">
      <summary>Choose recordings and moments</summary>
      <div class="actions scope-actions">
        <button type="button" class="dw-text-btn" disabled={Boolean(generation) || allSelected} on:click={() => updateSelection(thread.items.map(item => item.id))}>Select all</button>
        <button type="button" class="dw-text-btn" disabled={Boolean(generation) || !selectedIds.length} on:click={() => updateSelection([])}>Clear selection</button>
      </div>
      <ul class="scope-items">
        {#each thread.items as item (item.id)}
          <li>
            <label>
              <input type="checkbox" checked={selectedIds.includes(item.id)} disabled={Boolean(generation)} on:change={event => toggleItem(item.id, event.currentTarget.checked)} />
              <span><span class="dw-with-icon"><AppIcon name={item.momentId ? 'bookmark' : 'transcript'} size={15}/>{item.moment?.label || item.title}</span>
                <span class="dw-muted scope-date">{formatDate(item)}</span>
              </span>
            </label>
          </li>
        {/each}
      </ul>
    </details>
  {/if}
  {#if !connected}
    <p class="dw-muted scope" role="status">Reconnect to DictaWhisper to compare passages.</p>
  {:else if knownDays.size < 2}
    <p class="dw-muted scope">Choose available items from at least two different known recording days.</p>
  {:else if destinationRequest}
    <p class="dw-muted scope" role="status">Checking the comparison model…</p>
  {:else if destinationError}
    <p class="dw-muted scope" role="status">{destinationError}</p>
    <div class="actions">
      <button type="button" class="dw-text-btn" on:click={inspectDestination}>Check model again</button>
      <button type="button" class="dw-text-btn" on:click={() => dispatch('settings')}>Model settings</button>
    </div>
  {:else if destination}
    <p class="dw-muted scope">{destination.model} on {destination.host} receives sampled passages from these items when you compare.</p>
    <div class="actions compare-actions">
      {#if generation}
        <button type="button" class="dw-btn-secondary dw-with-icon" bind:this={stopButton} on:click={stop}><AppIcon name="stop" size={16}/>Stop</button>
        <span class="dw-muted" role="status">Comparing dated passages…</span>
      {:else}
        <button type="button" class="dw-btn-primary dw-with-icon" bind:this={generateButton} disabled={!canCompare || staleCodes.has(failure?.code)} on:click={compare}><AppIcon name="sparkles" size={16}/>{result || failure ? 'Compare again' : 'Compare passages'}</button>
      {/if}
    </div>
  {/if}
  {#if stopped}<p class="dw-muted scope" role="status">Comparison stopped.</p>{/if}
  {#if scopeNotice}<p class="dw-muted scope" role="status">{scopeNotice}</p>{/if}
  {#if failure}
    <p class="dw-error scope" role="alert">{failure.message}</p>
    {#if staleCodes.has(failure.code)}<button type="button" class="dw-btn-secondary dw-btn-compact" disabled={!connected || busy} on:click={refreshScope}>Refresh thread</button>{/if}
  {/if}
  {#if result}
    <div class="result">
      <h5 bind:this={resultHeading} tabindex="-1">{generation || failure || stopped ? 'Previous comparison' : 'Comparison'}</h5>
      {#if result.status === 'insufficient'}
        <p>There were too few usable passages on different recording days to compare these items.</p>
      {:else}
        <p class="dw-muted scope">Compared {result.passageCount} {result.passageCount === 1 ? 'passage' : 'passages'} from {result.reviewedRecordingCount} {result.reviewedRecordingCount === 1 ? 'recording' : 'recordings'} across {result.reviewedItemCount} of {result.itemCount} selected thread items.</p>
        {@render changesGroup('Decision changes', result.decisionChanges, 'No supported decision changes in the passages reviewed.')}
        {@render changesGroup('Open question changes', result.questionChanges, 'No supported changes to open questions in the passages reviewed.')}
      {/if}
      {#if result.narrowed}<p class="dw-muted scope">Coverage is limited to the usable passages sampled from your selection.</p>{/if}
      {#if result.undatedItemCount}<p class="dw-muted scope">{result.undatedItemCount} {result.undatedItemCount === 1 ? 'item had' : 'items had'} no known recording day.</p>{/if}
    </div>
  {/if}
</section>

<style>
  .thread-changes { margin: 12px 0; padding: 12px; min-width: 0; border: 1px solid var(--dw-border); border-radius: 8px; overflow-wrap: anywhere; }
  h4, h5, h6 { margin: 0; font-weight: 600; }
  h4, h5 { font-size: .9375rem; }
  h6 { font-size: .875rem; }
  p { margin: 5px 0; line-height: 1.45; }
  .scope, .scope-date, .source-meta, .side-label { font-size: .8125rem; }
  .scope-picker { margin: 8px 0; }
  .scope-picker summary { cursor: pointer; font-size: .875rem; }
  .scope-items, .change-list { padding: 0; margin: 8px 0 0; list-style: none; }
  .scope-items { max-height: 16rem; overflow-y: auto; }
  .scope-items label { display: flex; align-items: start; gap: 8px; padding: 7px 0; cursor: pointer; }
  .scope-items input { flex: none; margin-top: 3px; }
  .scope-date { display: block; margin-top: 2px; }
  .actions, .source-meta { display: flex; flex-wrap: wrap; align-items: center; gap: 4px 8px; }
  .scope-actions, .compare-actions { margin-top: 6px; }
  .result, .changes-group { margin-top: 12px; }
  .change-list > li { padding: 8px 0 0; border-top: 1px solid var(--dw-border); }
  .change-list > li + li { margin-top: 12px; }
  .change-pair { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 13rem), 1fr)); gap: 8px; margin-top: 7px; }
  .change-side { min-width: 0; padding: 8px; border-radius: 6px; background: #ffffff06; }
  .side-label, .source-meta time { font-weight: 600; }
  .source { border-top: 1px solid var(--dw-border); margin-top: 8px; padding-top: 4px; }
  blockquote { margin: 5px 0; color: var(--dw-text-muted); font-size: .875rem; line-height: 1.4; }
  @media (max-width: 959px), (pointer: coarse) {
    button, .scope-items label { min-height: 44px; }
    .scope-picker summary { min-height: 44px; align-content: center; }
  }
</style>
