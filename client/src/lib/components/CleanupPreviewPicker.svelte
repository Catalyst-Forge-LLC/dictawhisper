<script>
  import { onDestroy, onMount } from 'svelte';
  import AppIcon from './AppIcon.svelte';
  import { entryPresentation } from '../entryPresentation.js';
  import { MAX_CLEANUP_PREVIEW_RECORDINGS } from '../../../../src/shared/cleanupPreview.ts';

  export let selected = [];
  export let disabled = false;

  const limit = MAX_CLEANUP_PREVIEW_RECORDINGS;
  let query = '', search = '', items = [], cursor = '';
  let request, busy = false, error = '';

  function displayEntry(hit) {
    const presentation = entryPresentation({
      jsonFile: hit.jsonFile,
      day: hit.day,
      transcriptionJson: { displayTitle: hit.displayTitle },
    });
    return { file: hit.jsonFile, title: presentation.title, day: presentation.dateLabel || hit.day, preview: hit.preview };
  }

  async function load(continuation = false) {
    request?.abort();
    const active = request = new AbortController();
    if (!continuation) {
      search = query.trim();
      items = [];
      cursor = '';
    }
    busy = true;
    error = '';
    const params = new URLSearchParams({ page: '1', folder: 'active', sort: 'recent', mode: 'lex', limit: '18', q: search });
    if (continuation && cursor) params.set('cursor', cursor);
    try {
      const response = await fetch(`/notes/search?${params}`, { signal: active.signal });
      const data = await response.json();
      if (request !== active) return;
      if (!response.ok) throw new Error(data.error || 'Could not load recordings.');
      const page = (data.items || []).filter(hit => !hit.audioError).map(displayEntry);
      const known = new Set(items.map(row => row.file));
      items = [...items, ...page.filter(row => !known.has(row.file))];
      cursor = data.hasMore ? data.nextCursor : '';
    } catch (failure) {
      if (request === active) error = failure.message || 'Could not load recordings.';
    } finally {
      if (request === active) busy = false;
    }
  }

  function toggle(entry) {
    if (disabled) return;
    if (selected.some(row => row.file === entry.file)) selected = selected.filter(row => row.file !== entry.file);
    else if (selected.length < limit) selected = [...selected, entry];
  }

  onMount(() => { void load(); });
  onDestroy(() => { const active = request; request = null; active?.abort(); });
</script>

<section class="picker" aria-label="Choose recordings">
  <h3>Choose recordings</h3>
  <form class="picker-search" on:submit|preventDefault={() => load()}>
    <label for="cleanup-preview-search">Find recordings</label>
    <div>
      <input id="cleanup-preview-search" class="dw-input" type="search" bind:value={query} placeholder="Search titles or transcript words"/>
      <button type="submit" class="dw-btn-secondary dw-with-icon" disabled={disabled}><AppIcon name="search" size={16}/>Search</button>
    </div>
  </form>

  <p class="selection-status" role="status">{selected.length} of {limit} selected</p>
  {#if selected.length}
    <ul class="selected-list" aria-label="Selected recordings">
      {#each selected as entry (entry.file)}
        <li><button type="button" class="dw-chip dw-with-icon" disabled={disabled} aria-label={`Remove ${entry.title} from selection`} on:click={() => toggle(entry)}>
          {entry.title}<AppIcon name="close" size={14}/>
        </button></li>
      {/each}
    </ul>
  {/if}
  {#if error}<p class="dw-error" role="alert">{error}</p><button type="button" class="dw-btn-secondary" on:click={() => load()}>Reload recordings</button>{/if}
  {#if items.length}
    <ul class="options" aria-label={search ? 'Matching recordings' : 'Recent recordings'}>
      {#each items as entry (entry.file)}
        {@const checked = selected.some(row => row.file === entry.file)}
        <li><label class:selected-option={checked}>
          <input type="checkbox" {checked} disabled={disabled || (!checked && selected.length >= limit)} on:change={() => toggle(entry)}/>
          <span><strong>{entry.title}</strong>{#if entry.day}<span class="date">{entry.day}</span>{/if}
            {#if entry.preview}<small>{entry.preview}</small>{/if}
          </span>
        </label></li>
      {/each}
    </ul>
  {:else if !busy && !error}
    <p>{search ? 'No eligible recordings match these words.' : 'No eligible recordings are available.'}</p>
  {/if}
  {#if busy}<p class="dw-muted" role="status">Loading recordings…</p>{/if}
  {#if cursor}<button type="button" class="dw-btn-secondary" disabled={busy || disabled} on:click={() => load(true)}>Load more recordings</button>{/if}
</section>

<style>
  .picker { min-width: 0; }
  h3 { margin: 0 0 8px; font-size: 16px; }
  .picker-search label { display: block; margin-bottom: 5px; font-size: .875rem; }
  .picker-search > div { display: flex; gap: 8px; }
  .picker-search input { width: 100%; min-width: 0; }
  .selection-status { margin: 12px 0 4px; color: var(--dw-text-muted); font-size: .875rem; }
  :is(.selected-list, .options) { list-style: none; margin: 0 0 10px; padding: 0; }
  .selected-list { display: flex; flex-wrap: wrap; gap: 6px; }
  .selected-list li, .selected-list button { max-width: 100%; overflow-wrap: anywhere; }
  .options { max-height: min(33dvh, 300px); overflow-y: auto; border: 1px solid var(--dw-border); border-radius: 8px; }
  .options li + li { border-top: 1px solid var(--dw-border); }
  .options label { display: flex; align-items: start; gap: 10px; min-height: 44px; padding: 8px 10px; cursor: pointer; }
  .options label.selected-option { background: rgb(231 182 87 / .09); }
  .options label:has(input:disabled) { cursor: default; }
  .options input { margin-top: 3px; accent-color: var(--dw-accent); width: 17px; height: 17px; flex-shrink: 0; }
  .options strong { font-size: .875rem; }
  .options .date { margin-inline-start: 8px; color: var(--dw-text-muted); font-size: .8125rem; }
  .options small { display: -webkit-box; overflow: hidden; -webkit-box-orient: vertical; -webkit-line-clamp: 2; color: var(--dw-text-muted); line-height: 1.35; }
  .options label > span { min-width: 0; overflow-wrap: anywhere; }
</style>
