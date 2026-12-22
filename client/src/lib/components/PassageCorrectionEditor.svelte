<script>
  import { onMount } from 'svelte';
  import AppIcon from './AppIcon.svelte';
  import { MAX_TRANSCRIPT_CORRECTION_TEXT } from '../../../../src/shared/transcriptCorrections.ts';

  export let value = '';
  export let initial = '';
  export let busy = false;
  export let unavailable = false;
  export let connected = false;
  export let stale = false;
  export let canPlay = false;
  export let save;
  export let cancel;
  export let play;

  let draft;
  $: ready = !busy && !unavailable && connected && !stale && value.trim() && value.trim() !== initial.trim();

  function keydown(event) {
    if (!busy && event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      cancel();
    } else if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') {
      event.preventDefault();
      if (ready) void save();
    }
  }

  onMount(() => { draft?.focus({ preventScroll: true }); });
</script>

<form class="passage-editor" on:submit|preventDefault={() => { if (ready) void save(); }}>
  <label>
    <span>{stale ? 'Correction draft' : 'Correct passage text'}</span>
    <textarea bind:this={draft} bind:value rows={Math.min(8, Math.max(3, Math.ceil(initial.length / 72)))}
      class="dw-input" maxlength={MAX_TRANSCRIPT_CORRECTION_TEXT} readonly={busy} on:keydown={keydown}></textarea>
  </label>
  {#if stale}
    <p>The transcript changed. Copy your draft, then reopen the current passage to apply it.</p>
  {:else if !connected}
    <p>Reconnect to save this draft.</p>
  {:else if unavailable}
    <p>Wait for the recording update to finish before saving.</p>
  {/if}
  <div class="editor-actions">
    {#if canPlay && !stale}<button type="button" class="dw-btn-secondary dw-btn-compact dw-with-icon" on:click={play}><AppIcon name="play" size={15}/>Replay passage</button>{/if}
    <button type="submit" class="dw-btn-primary dw-btn-compact" disabled={!ready}>{busy ? 'Saving…' : 'Save correction'}</button>
    <button type="button" class="dw-text-btn" disabled={busy} on:click={cancel}>Cancel</button>
  </div>
</form>

<style>
  .passage-editor { min-width: 0; display: grid; gap: 8px; margin: 0; }
  label { display: grid; gap: 4px; min-width: 0; font-size: .82rem; font-weight: 600; }
  textarea { width: 100%; box-sizing: border-box; resize: vertical; font: inherit; font-size: 1rem; font-weight: 400; line-height: 1.55; }
  p { margin: 0; color: var(--dw-text-muted); font-size: .82rem; }
  .editor-actions { display: flex; align-items: center; flex-wrap: wrap; gap: 4px 8px; }
  .editor-actions button { min-height: 36px; }
  @media (hover: none), (pointer: coarse), (max-width: 959px) { .editor-actions button { min-height: 44px; } }
</style>
