<script>
  import { createEventDispatcher, onDestroy, onMount, tick } from 'svelte';
  import { MAX_MAY_DO_HANDOFF_ITEMS } from '../../../../src/shared/mayDoHandoff.ts';
  import { MAY_DO_PRIMARY, MAY_DO_STATUSES } from '../../../../src/shared/mayDoState.ts';
  import { calendarDayLabel } from '../calendar.js';
  import { passagePlayLabel, requestJournalLinks } from '../journalLinks.js';
  import AppIcon from './AppIcon.svelte';
  import MayDoComparison from './MayDoComparison.svelte';
  import MayDoHandoffDialog from './MayDoHandoffDialog.svelte';
  import MayDoHandoffHistory from './MayDoHandoffHistory.svelte';

  export let connected = false;
  export let hidden = false;
  export let filters = {};
  export let version = 0;
  export let saveStatus;

  const dispatch = createEventDispatcher();
  const labels = { selected: 'Selected', suggested: 'Suggested', done: 'Done', dismissed: 'Dismissed' };
  const statuses = ['selected', 'suggested', 'done', 'dismissed'];
  const pageSize = 24;
  const pendingHistoryKey = 'dictawhisper.pendingMayDoHandoffReceipts';
  let mounted = false;
  let heading;
  let sourceTrigger;
  let compareTrigger;
  let comparisonScroll;
  let comparison = null;
  let comparisonPanel;
  let scope;
  let requestedVersion;
  let needsRefresh = true;
  let status = '';
  let rows = [];
  let counts;
  let total = 0;
  let nextCursor = null;
  let loading;
  let loadError = '';
  let pendingRow;
  let rowErrors = {};
  let statusError = '';
  let notice = '';
  let undo = null;
  let undoButton;
  let choosingExport = false;
  let exportSelection = new Map();
  let exportItems = null;
  let handoffResult;
  let exportButton;
  let reviewExportButton;
  let resultsList;
  let historyOpen = false;
  let historyPane;
  let historyButton;
  let resendDestination = null;
  let pendingHistory = [];
  let savingHistory = false;
  let historyError = '';
  let historyVersion = 0;

  $: filterKey = serialize(filters);
  $: if (mounted && !hidden) synchronize(connected, filterKey, version);
  $: if (mounted && connected) void savePendingHistory();

  function key(item) { return JSON.stringify([item.file || item.entryId, item.id]); }

  function serialize(current) {
    const params = new URLSearchParams();
    for (const field of ['year', 'month', 'since', 'until']) if (current[field]) params.set(field, current[field]);
    for (const tag of [...new Set(current.tags || [])].sort()) params.append('tag', tag);
    return params.toString();
  }

  function synchronize(online, nextScope, revision) {
    if (!online) {
      loading?.controller.abort();
      loading = null;
      needsRefresh = true;
      return;
    }
    const scopeChanged = scope !== nextScope;
    if (!scopeChanged && !needsRefresh && requestedVersion === revision) return;
    scope = nextScope;
    requestedVersion = revision;
    needsRefresh = false;
    if (scopeChanged) {
      rows = [];
      counts = null;
      nextCursor = null;
      sourceTrigger = null;
    }
    void load(false, scopeChanged ? pageSize : Math.max(pageSize, rows.length));
  }

  function load(append = false, retain = pageSize, force = false) {
    if (!connected || hidden || (append && !nextCursor)) return;
    if (!force && loading?.scope === scope && loading.status === status && loading.version === requestedVersion
      && !loading.append && !append && loading.retain >= retain) return loading.promise;
    loading?.controller.abort();
    const request = { controller: new AbortController(), scope, status, retain, append, version: requestedVersion };
    loading = request;
    loadError = '';
    request.promise = readPages(request);
    return request.promise;
  }

  async function readPages(request) {
    const { append, retain } = request;
    const params = new URLSearchParams(scope);
    params.set('limit', String(pageSize));
    if (status) params.set('status', status);
    if (append) params.set('cursor', nextCursor);
    try {
      let response = await requestJournalLinks(`/notes/may-dos/worklist?${params}`, { signal: request.controller.signal });
      let items = response.items;
      // After a status change, fetch enough of the new snapshot to retain the user's place.
      while (!append && response.nextCursor && items.length < retain && loading === request) {
        params.set('cursor', response.nextCursor);
        response = await requestJournalLinks(`/notes/may-dos/worklist?${params}`, { signal: request.controller.signal });
        items = [...items, ...response.items];
      }
      if (loading !== request) return;
      counts = response.counts;
      if (!status) status = counts.selected ? 'selected' : 'suggested';
      total = response.total;
      nextCursor = response.nextCursor;
      const known = new Set(append ? rows.map(key) : []);
      rows = [...(append ? rows : []), ...items.filter(row => !known.has(key(row)))];
      if (exportSelection.size) {
        const selection = new Map(exportSelection);
        for (const item of items) if (selection.has(key(item))) selection.set(key(item), item);
        exportSelection = selection;
      }
    } catch (failure) {
      if (loading !== request || request.controller.signal.aborted) return;
      loadError = failure.message;
      if (failure.code === 'cursor_expired' || failure.code === 'invalid_cursor') nextCursor = null;
    } finally {
      if (loading === request) loading = null;
    }
  }

  function selectStatus(next) {
    if (next === status) return;
    status = next;
    rows = [];
    nextCursor = null;
    sourceTrigger = null;
    void load();
  }

  function openSource(event, item, play = false) {
    sourceTrigger = event.currentTarget;
    dispatch('source', { item, play, trigger: sourceTrigger });
  }

  function fromComparison(event) {
    sourceTrigger = event.detail.trigger;
    dispatch('source', event.detail);
  }

  function compare(event, item) {
    compareTrigger = event.currentTarget;
    const container = compareTrigger.closest('.entry-scroll');
    comparisonScroll = container && { container, top: container.scrollTop };
    comparison = item;
  }

  async function closeComparison() {
    comparison = null;
    sourceTrigger = null;
    await tick();
    if (comparisonScroll?.container.isConnected) comparisonScroll.container.scrollTop = comparisonScroll.top;
    if (compareTrigger?.isConnected) compareTrigger.focus({ preventScroll: true });
    else heading?.focus();
  }

  function groupChanged() {
    if (hidden) needsRefresh = true;
    else void load(false, Math.max(pageSize, rows.length), true);
  }

  async function showHistory() {
    sourceTrigger = null;
    historyOpen = true;
    await tick();
    historyPane?.focusPanel();
  }

  async function closeHistory() {
    historyOpen = false;
    sourceTrigger = null;
    await tick();
    historyButton?.focus({ preventScroll: true });
  }

  function reviewChanged(event) {
    resendDestination = event.detail.destination;
    exportItems = event.detail.items;
    handoffResult = null;
  }

  function rememberPendingHistory(pending) {
    pendingHistory = pending;
    try {
      if (pending.length) sessionStorage.setItem(pendingHistoryKey, JSON.stringify(pending));
      else sessionStorage.removeItem(pendingHistoryKey);
    } catch { /* the receipt stays available in this view */ }
  }

  async function savePendingHistory() {
    if (!connected || savingHistory || !pendingHistory.length) return;
    savingHistory = true;
    historyError = '';
    try {
      while (connected && pendingHistory.length) {
        await requestJournalLinks('/notes/may-dos/handoff/receipt', { body: pendingHistory[0], signal: AbortSignal.timeout(10_000) });
        rememberPendingHistory(pendingHistory.slice(1));
        historyVersion++;
      }
    } catch {
      historyError = 'The archive confirmed delivery. DictaWhisper could not save the history yet.';
    } finally {
      savingHistory = false;
    }
  }

  async function startExport() {
    handoffResult = null;
    resendDestination = null;
    choosingExport = true;
    await tick();
    (resultsList?.querySelector('input[type="checkbox"]') || heading)?.focus({ preventScroll: true });
  }

  function chooseForExport(item, checked) {
    const selection = new Map(exportSelection);
    if (checked && selection.size < MAX_MAY_DO_HANDOFF_ITEMS) selection.set(key(item), item);
    else if (!checked) selection.delete(key(item));
    exportSelection = selection;
  }

  function removeFromExport(item) {
    if (!resendDestination) chooseForExport(item, false);
    exportItems = exportItems.filter(row => key(row) !== key(item));
  }

  async function finishExport(result = null) {
    choosingExport = false;
    exportItems = null;
    exportSelection = new Map();
    resendDestination = null;
    handoffResult = result;
    if (result?.tracking) {
      rememberPendingHistory([...pendingHistory, result.tracking]);
      void savePendingHistory();
    }
    await tick();
    if (historyOpen) historyPane?.focusPanel();
    else (exportButton && !exportButton.disabled ? exportButton : heading)?.focus({ preventScroll: true });
  }

  async function returnToExport(refresh) {
    exportItems = null;
    resendDestination = null;
    if (historyOpen) {
      if (refresh) void historyPane?.refresh();
      await tick();
      historyPane?.focusPanel();
      return;
    }
    if (refresh) void load(false, Math.max(pageSize, rows.length), true);
    await tick();
    const next = reviewExportButton && !reviewExportButton.disabled ? reviewExportButton : resultsList?.querySelector('input[type="checkbox"]');
    (next || heading)?.focus({ preventScroll: true });
  }

  async function change(row, next, restoring = false) {
    if (!connected || !saveStatus || pendingRow || row.status === next) return;
    const rowKey = key(row);
    pendingRow = rowKey;
    rowErrors = { ...rowErrors, [rowKey]: '' };
    statusError = '';
    notice = '';
    let saved = false;
    try {
      await saveStatus(row.file, row.id, next, row.status);
      saved = true;
      undo = restoring ? null : { row, next };
      notice = `${row.title} is ${labels[next].toLowerCase()}.`;
      await load(false, Math.max(pageSize, rows.length));
    } catch (failure) {
      const message = failure.message || 'Could not save this MayDo. Try again.';
      rowErrors = { ...rowErrors, [rowKey]: message };
      if (restoring || !rows.some(item => key(item) === rowKey)) statusError = message;
    } finally {
      pendingRow = null;
    }
    if (saved && !hidden) {
      await tick();
      (undoButton || heading)?.focus({ preventScroll: true });
    }
  }

  export function focusPanel() {
    if (sourceTrigger?.isConnected && sourceTrigger.getClientRects().length && !sourceTrigger.disabled) {
      sourceTrigger.focus({ preventScroll: true });
    } else if (comparison) comparisonPanel?.focusPanel();
    else if (historyOpen) historyPane?.focusPanel();
    else heading?.focus({ preventScroll: true });
  }

  onMount(() => {
    try {
      const stored = JSON.parse(sessionStorage.getItem(pendingHistoryKey) || '[]');
      if (Array.isArray(stored)) pendingHistory = stored;
    } catch { /* no recoverable receipt */ }
    mounted = true;
  });
  onDestroy(() => loading?.controller.abort());
</script>

<section class="worklist" class:panel-hidden={hidden} aria-label="MayDo worklist">
  {#if comparison}
    <MayDoComparison bind:this={comparisonPanel} item={comparison} {connected} {hidden} {version}
      on:close={closeComparison} on:source={fromComparison} on:groupchange={groupChanged}/>
  {/if}
  {#if handoffResult || pendingHistory.length}
    <div class="handoff-feedback">
      {#if handoffResult?.kind === 'direct'}
        {@const { added, updated, unchanged, older } = handoffResult.receipt}
        <p role="status"><strong>{handoffResult.archiveLabel} confirmed the handoff.</strong> {added} added · {updated} updated · {unchanged} already current{older ? ` · ${older} older copies skipped` : ''}</p>
        {#if !handoffResult.tracking}<p class="dw-muted">Update ExoMetaCortex to track individual statuses from direct sends.</p>{/if}
      {:else if handoffResult?.kind === 'file'}
        <p role="status">Export prepared for {handoffResult.count} {handoffResult.count === 1 ? 'MayDo' : 'MayDos'}. In ExoMetaCortex, open <strong>MayDos → From DictaWhisper</strong> and choose the downloaded file.</p>
      {/if}
      {#if savingHistory}<p class="dw-muted" role="status">Saving handoff history…</p>
      {:else if pendingHistory.length}
        <div class="actions"><p role="status">{historyError || 'Handoff history will be saved when DictaWhisper reconnects.'}</p>
          <button type="button" class="dw-btn-secondary dw-btn-compact" disabled={!connected} on:click={savePendingHistory}>Retry saving history</button></div>
      {/if}
    </div>
  {/if}
  {#if historyOpen}
    <MayDoHandoffHistory bind:this={historyPane} {connected} {hidden} version={`${version}:${historyVersion}`}
      on:close={closeHistory} on:review={reviewChanged} on:source={fromComparison}/>
  {/if}
  <div class:panel-hidden={Boolean(comparison) || historyOpen}>
    <header class="action-heading">
      <h2 bind:this={heading} tabindex="-1">MayDo actions</h2>
      {#if !choosingExport}<div class="actions">
        <button class="dw-btn-secondary dw-btn-compact dw-with-icon" type="button" bind:this={historyButton}
          on:click={showHistory}><AppIcon name="clock" size={16}/>Sent MayDos</button>
        <button class="dw-btn-secondary dw-btn-compact dw-with-icon" type="button" bind:this={exportButton}
          disabled={!connected || !rows.length} on:click={startExport}><AppIcon name="link" size={16}/>Handoff to ExoMetaCortex</button>
      </div>{/if}
    </header>
    <div class="statuses" role="group" aria-label="Filter MayDo status">
      {#each statuses as option}
        <button type="button" class="dw-btn-secondary dw-btn-compact" aria-pressed={(status || (counts?.selected ? 'selected' : 'suggested')) === option} on:click={() => selectStatus(option)}>{labels[option]}{#if counts} <span class="dw-muted">{counts[option]}</span>{/if}</button>
      {/each}
    </div>
    {#if choosingExport}
      <div class="actions export-toolbar" aria-label="Choose MayDos for handoff" role="group">
        <p role="status">{exportSelection.size ? `${exportSelection.size} of ${MAX_MAY_DO_HANDOFF_ITEMS} chosen` : 'Check the MayDos to hand off.'}</p>
        <button type="button" class="dw-btn-primary dw-btn-compact" bind:this={reviewExportButton} disabled={!connected || !exportSelection.size}
          on:click={() => exportItems = [...exportSelection.values()]}>Review handoff</button>
        <button type="button" class="dw-text-btn" on:click={() => finishExport()}>Cancel handoff</button>
      </div>
    {/if}
    {#if !connected}<p class="dw-muted" role="status">Reconnect to load or change MayDos.</p>{/if}
    {#if statusError}<p class="dw-error" role="alert">{statusError}</p>{/if}
    {#if notice || undo}<div class="actions status-notice">
      {#if notice}<p role="status">{notice}</p>{/if}
      {#if undo}<button type="button" class="dw-btn-secondary dw-btn-compact dw-with-icon" bind:this={undoButton} disabled={!connected || Boolean(pendingRow)} on:click={() => change({ ...undo.row, status: undo.next }, undo.row.status, true)}><AppIcon name="undo" size={16}/>Undo</button>{/if}
    </div>{/if}
    {#if loadError}<div class="actions"><p class="dw-error" role="alert">{loadError}</p><button type="button" class="dw-text-btn" disabled={!connected || Boolean(loading)} on:click={() => load(false, Math.max(pageSize, rows.length))}>Refresh actions</button></div>
    {:else if loading && !rows.length}<p class="dw-muted" role="status">Loading MayDos…</p>
    {:else if counts && !rows.length}
      <p class="dw-muted">No {(status || (counts.selected ? 'selected' : 'suggested'))} MayDos in this scope.</p>
    {/if}
    {#if rows.length}
      <ul class="results" bind:this={resultsList}>
        {#each rows as row (key(row))}
          {@const primary = MAY_DO_PRIMARY[row.status]}
          {@const play = passagePlayLabel(row.reference)}
          {@const date = row.day && calendarDayLabel(row.day)}
          <li data-status={row.status}>
            <header class="action-heading">
              <h3>
                {#if choosingExport}
                  <label class="export-option">
                    <input type="checkbox" aria-label={`Include ${row.title} from ${row.recordingTitle} in handoff`}
                      checked={exportSelection.has(key(row))} disabled={!exportSelection.has(key(row)) && exportSelection.size >= MAX_MAY_DO_HANDOFF_ITEMS}
                      on:change={event => chooseForExport(row, event.currentTarget.checked)}/>
                    {row.title}
                  </label>
                {:else}{row.title}{/if}
              </h3>
              <span class="dw-chip">{labels[row.status]}</span>
            </header>
            <p class="dw-muted recording">{row.recordingTitle} · {date || 'Recording date unknown'}</p>
            {#if row.sourceQuote}<blockquote>{row.sourceQuote}</blockquote>{/if}
            <div class="actions">
              <button type="button" class="dw-btn-secondary dw-btn-compact" aria-label={`Open source for ${row.title} in ${row.recordingTitle}`} disabled={!connected} on:click={event => openSource(event, row)}>Open source</button>
              {#if play}<button type="button" class="dw-text-btn dw-with-icon" aria-label={`${play} in ${row.recordingTitle}`} disabled={!connected} on:click={event => openSource(event, row, true)}><AppIcon name="play" size={15}/>{play}</button>
              {:else}<span class="dw-muted timing">Source playback unavailable</span>{/if}
              <button type="button" class="dw-text-btn dw-with-icon" aria-label={row.groupSize
                ? `Review group of ${row.groupSize} actions for ${row.title} in ${row.recordingTitle}`
                : `Compare duplicates for ${row.title} in ${row.recordingTitle}`} disabled={!connected} on:click={event => compare(event, row)}><AppIcon name="link" size={15}/>{row.groupSize ? `Review group · ${row.groupSize}` : 'Compare duplicates'}</button>
            </div>
            {#if saveStatus}
              <div class="actions">
                <button type="button" class="dw-btn-secondary dw-btn-compact" disabled={!connected || Boolean(pendingRow)} on:click={() => change(row, primary.status)}>{pendingRow === key(row) ? 'Saving…' : primary.label}</button>
                {#if row.status === 'suggested' || row.status === 'selected'}<button type="button" class="dw-text-btn" disabled={!connected || Boolean(pendingRow)} on:click={() => change(row, 'dismissed')}>Dismiss</button>{/if}
                <details class="status-menu"><summary class="dw-text-btn">Change status</summary><select class="dw-input" aria-label={`Status for ${row.title} in ${row.recordingTitle}`} value={row.status} disabled={!connected || Boolean(pendingRow)} on:change={event => { const next = event.currentTarget.value; event.currentTarget.value = row.status; void change(row, next); }}>{#each MAY_DO_STATUSES as option}<option value={option}>{labels[option]}</option>{/each}</select></details>
              </div>
            {/if}
            {#if rowErrors[key(row)]}<p class="dw-error" role="alert">{rowErrors[key(row)]}</p>{/if}
          </li>
        {/each}
      </ul>
      <div class="actions paging">
        <p class="dw-muted" role="status">{rows.length} of {total} actions shown</p>
        {#if nextCursor}<button type="button" class="dw-btn-secondary" disabled={!connected || Boolean(loading)} on:click={() => load(true)}>{loading ? 'Loading…' : 'Load more actions'}</button>{/if}
      </div>
    {/if}
  </div>
  {#if exportItems}
    <MayDoHandoffDialog items={exportItems} {labels} {connected} destination={resendDestination} on:remove={event => removeFromExport(event.detail)}
      on:close={event => returnToExport(event.detail)} on:complete={event => finishExport(event.detail)}/>
  {/if}
</section>

<style>
  .worklist { min-width: 0; overflow-wrap: anywhere; }
  .worklist > div { padding: 12px; }
  .worklist > .handoff-feedback { padding-bottom: 0; }
  .panel-hidden { display: none; }
  h2, h3 { margin: 0; font-size: 1rem; }
  p { margin: 4px 0 8px; }
  .statuses, .actions, .action-heading { display: flex; align-items: center; flex-wrap: wrap; gap: 6px 10px; }
  .statuses { margin: 8px 0 12px; }
  .statuses [aria-pressed='true'] { border-color: var(--dw-accent); }
  .statuses span { padding-left: 3px; }
  .results { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 20rem), 1fr)); gap: 10px; margin: 0; padding: 0; list-style: none; }
  li { min-width: 0; padding: 12px; border: 1px solid var(--dw-border); border-radius: 8px; background: var(--dw-surface); }
  li[data-status='selected'] { border-left-color: var(--dw-accent); }
  li[data-status='done'] { border-left-color: var(--dw-success); }
  .action-heading { justify-content: space-between; }
  .action-heading .dw-chip { font-size: .8125rem; }
  .recording, .timing, .paging { font-size: .875rem; }
  blockquote { margin: 8px 0; padding-left: 8px; border-left: 2px solid var(--dw-border); color: var(--dw-text-muted); }
  .actions + .actions, .status-notice, .paging { margin-top: 6px; }
  summary { cursor: pointer; }
  .status-menu select { margin-top: 4px; }
  .export-toolbar { position: sticky; top: 0; z-index: 1; margin-bottom: 10px; padding: 8px; border: 1px solid var(--dw-border); border-radius: 8px; background: var(--dw-surface); }
  .export-toolbar p { margin: 0 auto 0 0; }
  .export-option { display: flex; align-items: center; gap: 8px; cursor: pointer; }
  .export-option input { margin: 0; accent-color: var(--dw-accent); }
  @media (max-width: 959px), (pointer: coarse) { button, summary { min-height: 44px; } summary { align-content: center; } }
</style>
