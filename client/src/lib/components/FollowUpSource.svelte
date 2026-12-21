<script>
  import { createEventDispatcher, onDestroy } from 'svelte';
  import AppIcon from './AppIcon.svelte';

  export let link;
  export let connected = false;
  const dispatch = createEventDispatcher();
  let request, fallback, message = '';

  async function openSource() {
    if (!connected || request) return;
    const pending = request = new AbortController();
    message = '';
    fallback = null;
    try {
      const params = new URLSearchParams({ entryId: link.entryId });
      if (link.momentId) params.set('momentId', link.momentId);
      const response = await fetch(`/notes/follow-up?${params}`, { signal: pending.signal });
      const source = await response.json();
      if (pending.signal.aborted) return;
      if (!response.ok) throw new Error(source.error || 'Could not open the source. Try again.');
      const moment = source.moment;
      const audioOnly = moment && !moment.reference && !moment.audioStale && Number.isFinite(moment.start)
        ? { start: moment.start, end: moment.end, timing: moment.timing, audioRevision: moment.audioRevision }
        : null;
      if (source.file && (source.state === 'current' || moment?.reference || audioOnly)) {
        dispatch('source', {
          file: source.file, tab: 'transcript', reference: moment?.reference, moment, audioOnly,
        });
      } else {
        message = source.reason || 'The linked source is unavailable.';
        fallback = source.file ? { file: source.file, tab: 'transcript' } : null;
      }
    } catch (error) {
      if (!pending.signal.aborted) message = error.message || 'Could not open the source. Try again.';
    } finally {
      if (request === pending) request = null;
    }
  }

  onDestroy(() => request?.abort());
</script>

<div class="follow-up-source">
  <span class="dw-muted dw-with-icon"><AppIcon name="link" size={15}/>Follow-up</span>
  {#if fallback}
    <button class="dw-text-btn" disabled={!connected} on:click={() => dispatch('source', fallback)}>Open original recording</button>
  {:else}
    <button class="dw-text-btn" disabled={!connected || Boolean(request)} on:click={openSource}>
      {request ? 'Finding source…' : link.momentId ? 'Open saved moment' : 'Open original recording'}
    </button>
  {/if}
  {#if message}<p class="dw-muted" role="status">{message}</p>{/if}
</div>

<style>
  .follow-up-source { display:flex; flex-wrap:wrap; align-items:center; gap:0 8px; padding:4px 0; font-size:.875rem; }
  p { flex-basis:100%; margin:0 0 6px; }
  @media (max-width: 959px), (pointer: coarse) { button { min-height:44px; } }
</style>
