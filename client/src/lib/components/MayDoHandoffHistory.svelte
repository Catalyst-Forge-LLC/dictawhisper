<script>
  import { createEventDispatcher, onDestroy, onMount } from 'svelte';
  import { MAX_MAY_DO_HANDOFF_ITEMS } from '../../../../src/shared/mayDoHandoff.ts';
  import { passagePlayLabel, requestJournalLinks } from '../journalLinks.js';
  import AppIcon from './AppIcon.svelte';

  export let connected = false;
  export let hidden = false;
  export let version = 0;

  const endpoint = '/notes/may-dos/handoff/history';
  const pageSize = 24;
  const labels = { selected: 'Selected', suggested: 'Suggested', done: 'Done', dismissed: 'Dismissed' };
  const dateTime = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });
  const dispatch = createEventDispatcher();

  let mounted = false;
  let heading;
  let returnTarget;
  let loaded = false;
  let needsRefresh = true;
  let lastVersion;
  let destinations = [];
  let rows = [];
  let total = 0;
  let nextCursor = null;
  let archive = '';
  let changedOnly = false;
  let loading;
  let batch;
  let loadError = '';
  let batchError = '';

  $: if (mounted && !hidden) synchronize(connected, version);
  $: destinationById = new Map(destinations.map(destination => [destination.id, destination]));
  $: target = destinationById.get(archive) || (!archive && destinations.length === 1 ? destinations[0] : null);
  $: reviewCount = Math.min(target?.changed ?? 0, MAX_MAY_DO_HANDOFF_ITEMS);

  function rowKey(row) { return JSON.stringify([row.destinationId, row.entryId, row.id]); }

  function synchronize(online, revision) {
    if (!online) {
      loading?.abort();
      cancelBatch();
      needsRefresh = true;
      return;
    }
    if (!needsRefresh && lastVersion === revision) return;
    lastVersion = revision;
    needsRefresh = false;
    void refresh();
  }

  function address(params) { return `${endpoint}?${new URLSearchParams(params)}`; }

  async function load(append = false) {
    if (!connected || hidden || (append && !nextCursor)) return;
    loading?.abort();
    const request = loading = new AbortController();
    const url = address({
      ...(archive && { destination: archive }), ...(changedOnly && { state: 'changed' }),
      limit: pageSize, ...(append && { cursor: nextCursor }),
    });
    loadError = '';
    try {
      const page = await requestJournalLinks(url, { signal: request.signal });
      if (request.signal.aborted) return;
      destinations = page.destinations;
      if (append) {
        const shown = new Set(rows.map(rowKey));
        rows = [...rows, ...page.items.filter(row => !shown.has(rowKey(row)))];
      } else rows = page.items;
      total = page.total;
      nextCursor = page.nextCursor;
      loaded = true;
    } catch (error) {
      if (request.signal.aborted) return;
      loadError = error.message;
      if (error.code === 'cursor_expired' || error.code === 'invalid_cursor') nextCursor = null;
    } finally {
      if (loading === request) loading = null;
    }
  }

  export function refresh() {
    if (hidden || !connected) {
      needsRefresh = true;
      return;
    }
    return load();
  }

  function cancelBatch() {
    batch?.abort();
    batch = null;
  }

  function changeScope() {
    rows = [];
    total = 0;
    nextCursor = null;
    batchError = '';
    cancelBatch();
    void refresh();
  }

  async function reviewChanges(event) {
    if (!target || !connected || !reviewCount || batch) return;
    const destination = target;
    const trigger = event.currentTarget;
    const request = batch = new AbortController();
    batchError = '';
    try {
      const page = await requestJournalLinks(address({
        destination: destination.id, state: 'changed', limit: MAX_MAY_DO_HANDOFF_ITEMS,
      }), { signal: request.signal });
      if (request.signal.aborted || hidden) return;
      const items = page.items.filter(row => row.change === 'changed' && row.current).map(row => row.current);
      if (!items.length) {
        batchError = 'There are no status changes to resend to this archive.';
        void refresh();
        return;
      }
      returnTarget = trigger;
      const { origin, archiveId, archiveLabel } = destination;
      dispatch('review', { items, destination: { origin, archiveId, archiveLabel } });
    } catch (error) {
      if (!request.signal.aborted) batchError = error.message;
    } finally {
      if (batch === request) batch = null;
    }
  }

  function openSource(event, item, play = false) {
    returnTarget = event.currentTarget;
    dispatch('source', { item, play, trigger: returnTarget });
  }

  export function focusPanel() {
    const target = returnTarget;
    if (target?.isConnected && target.getClientRects().length && !target.disabled) target.focus({ preventScroll: true });
    else heading?.focus({ preventScroll: true });
  }

  onMount(() => { mounted = true; });
  onDestroy(() => {
    loading?.abort();
    cancelBatch();
  });
</script>

<section class="history" aria-labelledby="sent-maydos-heading">
  <header class="actions heading">
    <h2 id="sent-maydos-heading" bind:this={heading} tabindex="-1">Sent MayDos</h2>
    <button type="button" class="dw-btn-secondary dw-btn-compact dw-with-icon" on:click={() => dispatch('close')}>
      <AppIcon name="left" size={16}/>Back to MayDo actions
    </button>
  </header>

  {#if destinations.length}
    <div class="actions filters">
      <label class="archive">
        <span>Destination archive</span>
        <select class="dw-input" value={archive} on:change={event => { archive = event.currentTarget.value; changeScope(); }}>
          <option value="">All archives</option>
          {#each destinations as destination (destination.id)}
            <option value={destination.id}>{destination.archiveLabel} · {destination.origin}{destination.changed ? ` (${destination.changed} changed)` : ''}</option>
          {/each}
        </select>
      </label>
      <label class="changed-filter"><input type="checkbox" checked={changedOnly} on:change={event => { changedOnly = event.currentTarget.checked; changeScope(); }}/> Status changed</label>
    </div>
    {#if target && reviewCount}
      <button type="button" class="dw-btn-primary dw-btn-compact dw-with-icon" disabled={!connected || Boolean(batch)} on:click={reviewChanges}>
        <AppIcon name="refresh" size={16}/>{batch ? 'Finding changes…' : `Review ${reviewCount}${target.changed > reviewCount ? ` of ${target.changed}` : ''} changed ${reviewCount === 1 ? 'MayDo' : 'MayDos'}`}
      </button>
    {:else if !target && destinations.some(destination => destination.changed)}
      <p class="dw-muted">Choose an archive to review its changed statuses.</p>
    {/if}
  {/if}

  {#if !connected}<p class="dw-muted" role="status">Reconnect to check current statuses or resend MayDos.</p>{/if}
  {#if batchError}<p class="dw-error" role="alert">{batchError}</p>{/if}
  {#if loadError}
    <div class="actions"><p class="dw-error" role="alert">{loadError}</p><button class="dw-text-btn" type="button" disabled={!connected} on:click={refresh}>Refresh history</button></div>
  {:else if loading && !rows.length}
    <p class="dw-muted" role="status">Loading sent MayDos…</p>
  {:else if loaded && !rows.length}
    {#if !destinations.length}<p class="dw-muted">History starts with direct sends confirmed by both updated apps. View file imports in ExoMetaCortex.</p>
    {:else if changedOnly}<p class="dw-muted">No status changes to resend in this view.</p>
    {:else}<p class="dw-muted">No MayDos have been confirmed for this archive.</p>{/if}
  {/if}

  {#if rows.length}
    <ul class="rows" aria-label="Confirmed MayDo handoffs">
      {#each rows as row (rowKey(row))}
        {@const recipient = destinationById.get(row.destinationId)}
        {@const title = row.current?.title || row.title}
        {@const recording = row.current?.recordingTitle || row.recordingTitle}
        {@const play = passagePlayLabel(row.current?.reference)}
        <li class:changed={row.change === 'changed'}>
          <header class="row-heading">
            <h3>{title}</h3>
            {#if row.change === 'changed'}<span class="dw-chip change-badge">Status changed</span>{/if}
          </header>
          <p class="dw-muted recording">{recording}</p>
          {#if recipient}<p class="destination"><strong>{recipient.archiveLabel}</strong> <span class="dw-muted">· {recipient.origin}</span></p>{/if}
          <dl>
            <div><dt>Archive status</dt><dd>{labels[row.sentStatus]}</dd></div>
            <div><dt>In DictaWhisper</dt><dd>{row.current ? labels[row.current.status] : 'Unavailable'}</dd></div>
          </dl>
          <p class="dw-muted confirmation">Confirmed <time datetime={row.confirmedAt}>{dateTime.format(new Date(row.confirmedAt))}</time></p>
          {#if row.current}
            <div class="actions">
              <button type="button" class="dw-btn-secondary dw-btn-compact" aria-label={`Open source for ${title} in ${recording}`} disabled={!connected} on:click={event => openSource(event, row.current)}>Open source</button>
              {#if play}<button type="button" class="dw-text-btn dw-with-icon" aria-label={`${play} in ${recording}`} disabled={!connected} on:click={event => openSource(event, row.current, true)}><AppIcon name="play" size={15}/>{play}</button>{/if}
            </div>
          {/if}
        </li>
      {/each}
    </ul>
    <div class="actions paging">
      <p class="dw-muted" role="status">{rows.length} of {total} archive receipts shown</p>
      {#if nextCursor}<button type="button" class="dw-btn-secondary" disabled={!connected || Boolean(loading)} on:click={() => load(true)}>{loading ? 'Loading…' : 'Load more receipts'}</button>{/if}
    </div>
  {/if}
</section>

<style>
  .history { min-width: 0; padding: 12px; overflow-wrap: anywhere; }
  .heading { justify-content: space-between; }
  h2, h3 { margin: 0; font-size: 1rem; }
  p { margin: 4px 0 8px; }
  .actions, .row-heading { display: flex; align-items: center; flex-wrap: wrap; gap: 6px 10px; }
  .filters { align-items: end; margin: 12px 0 8px; }
  .archive { display: grid; min-width: 0; gap: 3px; max-width: 100%; font-size: .875rem; }
  select { min-width: 0; width: 100%; }
  .changed-filter { display: flex; align-items: center; gap: 5px; min-height: 34px; }
  .changed-filter input { accent-color: var(--dw-accent); }
  .rows { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 21rem), 1fr)); gap: 10px; margin: 12px 0 6px; padding: 0; list-style: none; }
  li { min-width: 0; padding: 12px; border: 1px solid var(--dw-border); border-radius: 8px; background: var(--dw-surface); }
  li.changed { border-inline-start-color: var(--dw-accent); }
  .row-heading { justify-content: space-between; }
  .change-badge { font-size: .8125rem; }
  .recording, .destination, .confirmation, .paging { font-size: .875rem; }
  dl { display: flex; gap: 8px 18px; flex-wrap: wrap; margin: 8px 0; }
  dt { color: var(--dw-text-muted); font-size: .8125rem; }
  dd { margin: 0; font-weight: 600; }
  @media (max-width: 959px), (pointer: coarse) {
    button, select, .changed-filter { min-height: 44px; }
  }
</style>
