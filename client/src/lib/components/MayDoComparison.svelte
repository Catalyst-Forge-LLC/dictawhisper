<script>
  import { createEventDispatcher, onDestroy, onMount, tick } from 'svelte';
  import AppIcon from './AppIcon.svelte';
  import { calendarDayLabel } from '../calendar.js';
  import { passagePlayLabel, requestJournalLinks } from '../journalLinks.js';

  export let item;
  export let connected = false;
  export let hidden = false;
  export let version = 0;

  const dispatch = createEventDispatcher();
  const statusLabels = { suggested: 'Suggested', selected: 'Selected', done: 'Done', dismissed: 'Dismissed' };
  let heading;
  let mounted = false;
  let requestedVersion;
  let loading;
  let saving = false;
  let sourceFailed = false;
  let error = '';
  let message = '';
  let anchor = item;
  let candidates = [];
  let group = null;
  let revision;
  let checkedKeys = new Set();

  $: if (mounted && connected && !hidden) synchronize(version);
  $: cards = presentCandidates(anchor, candidates, group);
  $: included = cards.filter(card => checkedKeys.has(card.key));
  $: enoughRecordings = new Set(included.map(card => card.item?.entryId || card.member?.entryId || card.item?.file).filter(Boolean)).size >= 2;

  function key(row) { return JSON.stringify([row.file || row.entryId, row.id]); }

  function locator(row) {
    const { file, entryId, id } = row;
    return { ...(file && { file }), ...(entryId && { entryId }), id };
  }

  function presentCandidates(current, suggested, saved) {
    const cards = new Map();
    cards.set(key(current), { key: key(current), item: current, anchor: true });
    for (const suggestion of suggested) {
      const id = key(suggestion);
      if (!cards.has(id)) cards.set(id, { key: id, item: suggestion });
    }
    for (const member of saved?.members || []) {
      const id = key(member.item || member);
      const before = cards.get(id);
      cards.set(id, { key: id, anchor: before?.anchor, member,
        item: member.item && { ...member.item, reason: before?.item?.reason } });
    }
    const [starting, ...other] = cards.values();
    return [starting, ...other.filter(card => card.member), ...other.filter(card => !card.member)];
  }

  function picks(current, saved) {
    return new Set([key(current), ...(saved?.members || []).map(member => key(member.item || member))]);
  }

  function synchronize(nextVersion) {
    if (requestedVersion === nextVersion) return;
    requestedVersion = nextVersion;
    void refresh({ keepSelection: true });
  }

  async function refresh({ keepError = false, keepSelection = false } = {}) {
    if (!connected) return;
    loading?.abort();
    const operation = loading = new AbortController();
    sourceFailed = false;
    if (!keepError) error = '';
    try {
      const query = new URLSearchParams(locator(anchor));
      const [results, stored] = await Promise.all([
        requestJournalLinks(`/notes/may-dos/duplicates?${query}`, { signal: operation.signal }),
        requestJournalLinks(`/notes/may-dos/group?${query}`, { signal: operation.signal }),
      ]);
      if (loading !== operation) return;
      const keepChecks = keepSelection && revision !== undefined && revision === stored.revision;
      anchor = results.anchor;
      candidates = results.candidates;
      revision = stored.revision;
      group = stored.group;
      checkedKeys = keepChecks
        ? new Set([...presentCandidates(anchor, candidates, group).filter(card => checkedKeys.has(card.key)).map(card => card.key), key(anchor)])
        : picks(anchor, group);
    } catch (failure) {
      if (loading === operation && !operation.signal.aborted) {
        sourceFailed = true;
        error = failure.message;
      }
    } finally {
      if (loading === operation) loading = null;
    }
  }

  function toggle(card, checked) {
    const next = new Set(checkedKeys);
    if (checked) next.add(card.key);
    else next.delete(card.key);
    checkedKeys = next;
  }

  async function save(action) {
    if (!connected || saving || loading || sourceFailed || revision === undefined) return;
    const trigger = document.activeElement;
    saving = true;
    error = '';
    message = '';
    const body = { action, revision, anchor: locator(anchor) };
    if (action === 'save') body.members = included.map(card => locator(card.item || card.member));
    try {
      const response = await requestJournalLinks('/notes/may-dos/group', { body });
      revision = response.revision;
      group = response.group;
      message = group ? `Saved a group of ${group.members.length} MayDos. Each keeps its own status.` : 'Group removed. The MayDos and their statuses are still available.';
      dispatch('groupchange');
      await refresh();
    } catch (failure) {
      error = failure.message;
      if (failure.code === 'stale_groups' || failure.code === 'maydo_unavailable') await refresh({ keepError: true });
    } finally {
      saving = false;
    }
    await tick();
    if (!hidden && (!document.activeElement || document.activeElement === document.body || document.activeElement === trigger)) {
      (trigger?.isConnected && !trigger.disabled ? trigger : heading)?.focus({ preventScroll: true });
    }
  }

  function source(event, candidate, play = false) {
    dispatch('source', { item: candidate, play, trigger: event.currentTarget });
  }

  export function focusPanel() { heading?.focus({ preventScroll: true }); }

  onMount(async () => { mounted = true; await tick(); heading?.focus(); });
  onDestroy(() => loading?.abort());
</script>

<section class="comparison" aria-label="Compare MayDos">
  <header>
    <h2 tabindex="-1" bind:this={heading}>Compare MayDos</h2>
    <button type="button" class="dw-btn-secondary dw-btn-compact dw-with-icon" disabled={saving} on:click={() => dispatch('close')}><AppIcon name="left" size={16}/>Back to worklist</button>
  </header>
  <p class="dw-muted">Choose the MayDos that belong together. Each keeps its source and status.</p>
  {#if !connected}<p role="status" class="dw-muted">Reconnect to compare or group MayDos.</p>{/if}
  {#if loading && revision === undefined}<p role="status" class="dw-muted">Finding possible duplicates…</p>{/if}
  {#if error}<div class="actions"><p class="dw-error" role="alert">{error}</p>{#if sourceFailed}<button class="dw-text-btn" type="button" disabled={!connected || Boolean(loading || saving)} on:click={() => refresh()}>Retry</button>{/if}</div>{/if}
  {#if message}<p role="status">{message}</p>{/if}
  {#if revision !== undefined}
    <ul class="candidates">
      {#each cards as card (card.key)}
        {@const candidate = card.item}
        {@const title = candidate?.title || card.member.title}
        {@const recording = candidate?.recordingTitle || card.member.recordingTitle}
        {@const play = passagePlayLabel(candidate?.reference)}
        {@const date = candidate && ((candidate.day && calendarDayLabel(candidate.day)) || 'Recording date unknown')}
        <li class:anchor={card.anchor}>
          <div class="card-content">
            <div class="card-meta">
              {#if card.anchor}<span class="dw-muted">Starting action</span>{/if}
              {#if candidate}<span class="dw-chip">{statusLabels[candidate.status] || candidate.status}</span>{:else}<span class="dw-muted">Unavailable</span>{/if}
            </div>
            <h3>{title}</h3>
            <p class="dw-muted recording">{recording}{date ? ` · ${date}` : ''}</p>
            {#if candidate?.reason}<p class="reason">{candidate.reason}</p>{/if}
            {#if candidate?.sourceQuote}<blockquote>{candidate.sourceQuote}</blockquote>{/if}
            {#if !candidate}<p class="dw-muted">This linked action is unavailable. You can keep it in the group or remove its link.</p>{/if}
          </div>
          {#if candidate}
            <div class="actions">
              <button type="button" class="dw-btn-secondary dw-btn-compact" aria-label={`Open source for ${title} in ${recording}`} disabled={!connected} on:click={event => source(event, candidate)}>Open source</button>
              {#if play}<button type="button" class="dw-text-btn dw-with-icon" aria-label={`${play} in ${recording}`} disabled={!connected} on:click={event => source(event, candidate, true)}><AppIcon name="play" size={15}/>{play}</button>
              {:else}<span class="dw-muted timing">Source playback unavailable</span>{/if}
            </div>
          {/if}
          {#if !card.anchor}
            <label class="selection">
              <input type="checkbox" aria-label={`Include ${title} from ${recording} in group`} checked={checkedKeys.has(card.key)} disabled={!connected || Boolean(loading || saving)} on:change={event => toggle(card, event.currentTarget.checked)}/>
              <span>Include in group</span>
            </label>
          {/if}
        </li>
      {/each}
    </ul>
    {#if cards.length < 2}
      <p class="dw-muted">No possible duplicates were found in other recordings.</p>
    {:else}
      <div class="actions group-actions">
        <button type="button" class="dw-btn-primary dw-with-icon" disabled={!connected || Boolean(loading || saving) || sourceFailed || !enoughRecordings} on:click={() => save('save')}><AppIcon name="link" size={16}/>{saving ? 'Saving…' : 'Save group'}</button>
        {#if group}<button type="button" class="dw-btn-secondary" disabled={!connected || Boolean(loading || saving) || sourceFailed} on:click={() => save('ungroup')}>Ungroup</button>{/if}
        <span class="dw-muted">{enoughRecordings ? `${included.length} actions in group` : 'Choose actions from at least two recordings.'}</span>
      </div>
    {/if}
  {/if}
</section>

<style>
  .comparison { min-width: 0; padding: 12px; overflow-wrap: anywhere; }
  header, .actions, .card-meta { display: flex; align-items: center; flex-wrap: wrap; gap: 6px 10px; }
  header { justify-content: space-between; }
  h2, h3 { margin: 0; font-size: 1rem; }
  p { margin: 4px 0 8px; }
  .candidates { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 18rem), 1fr)); gap: 10px; list-style: none; margin: 12px 0; padding: 0; }
  .candidates li { display: flex; flex-direction: column; gap: 5px; min-width: 0; padding: 12px; border: 1px solid var(--dw-border); border-radius: 8px; background: var(--dw-surface); }
  .candidates li.anchor { border-color: var(--dw-accent); }
  .card-content { flex: 1; }
  .card-meta { margin-bottom: 5px; font-size: .8125rem; }
  .recording, .reason, .timing, .group-actions span { font-size: .875rem; }
  blockquote { margin: 8px 0; padding-left: 8px; border-left: 2px solid var(--dw-border); color: var(--dw-text-muted); }
  .selection { display: flex; align-items: center; gap: 8px; padding: 5px 0; cursor: pointer; }
  .selection input { flex-shrink: 0; }
  .group-actions { padding: 4px 0 8px; }
  @media (max-width: 959px), (pointer: coarse) { button, .selection { min-height: 44px; } }
</style>
