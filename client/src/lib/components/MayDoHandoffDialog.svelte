<script>
  import { createEventDispatcher, onDestroy, onMount, tick } from 'svelte';
  import { requestJournalLinks } from '../journalLinks.js';
  import AppIcon from './AppIcon.svelte';

  export let items;
  export let labels;
  export let connected;

  const dispatch = createEventDispatcher();
  let dialog;
  let heading;
  let origin = '';
  let operation;
  let error = '';
  let reviewAgain = false;

  function close() {
    operation?.abort();
    dialog.close();
    dispatch('close', reviewAgain);
  }

  async function remove(item) {
    dispatch('remove', item);
    await tick();
    heading.focus({ preventScroll: true });
  }

  async function download() {
    if (operation || !connected || reviewAgain || !items.length) return;
    const request = operation = new AbortController();
    error = '';
    try {
      const bundle = await requestJournalLinks('/notes/may-dos/handoff', {
        signal: request.signal,
        body: {
          origin: origin.trim(),
          items: items.map(({ entryId, file, id, status }) => ({
            ...(entryId ? { entryId } : { file }), id, expectedStatus: status,
          })),
        },
      });
      if (request.signal.aborted) return;
      const url = URL.createObjectURL(new Blob([JSON.stringify(bundle, null, 2)], { type: 'application/json' }));
      const link = document.createElement('a');
      link.href = url;
      link.download = `dictawhisper-maydos-${bundle.exportedAt.slice(0, 10)}.json`;
      document.body.append(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      dialog.close();
      dispatch('download', bundle.items.length);
    } catch (failure) {
      if (request.signal.aborted) return;
      reviewAgain = failure.code === 'stale_maydo';
      error = failure.message;
    } finally {
      if (operation === request) operation = null;
    }
  }

  onMount(() => {
    origin = window.location.origin;
    dialog.showModal();
    heading.focus();
  });
  onDestroy(() => operation?.abort());
</script>

<dialog bind:this={dialog} aria-labelledby="maydo-handoff-title" on:cancel|preventDefault={close}>
  <header>
    <h2 id="maydo-handoff-title" bind:this={heading} tabindex="-1">Export to ExoMetaCortex</h2>
    <button class="dw-btn-secondary dw-btn-compact" type="button" on:click={close}>Back to selection</button>
  </header>
  <p class="dw-muted">The file contains the chosen MayDos, their statuses, and source quotes and links.</p>
  <ul aria-label="MayDos to export">
    {#each items as item}
      <li><div><strong>{item.title}</strong><small class="dw-muted">{item.recordingTitle}</small></div>
        <div class="item-controls"><span class="dw-chip">{labels[item.status]}</span>
          <button type="button" class="dw-text-btn" aria-label={`Remove ${item.title} from ${item.recordingTitle} from export`} disabled={Boolean(operation)} on:click={() => remove(item)}>Remove</button>
        </div>
      </li>
    {:else}
      <li>Go back to choose a MayDo.</li>
    {/each}
  </ul>
  <form on:submit|preventDefault={download}>
    <label for="maydo-handoff-origin">DictaWhisper address for source links</label>
    <input id="maydo-handoff-origin" type="url" class="dw-input" bind:value={origin}
      required autocapitalize="off" spellcheck="false" disabled={Boolean(operation)} aria-describedby="maydo-handoff-origin-hint"/>
    <p id="maydo-handoff-origin-hint" class="dw-muted">Use the address you can open from the device where you use ExoMetaCortex.</p>
    {#if error}<p class="dw-error" role="alert">{error}</p>{/if}
    {#if !connected}<p class="dw-muted" role="status">Reconnect to DictaWhisper to prepare the file.</p>{/if}
    <button type="submit" class="dw-btn-primary dw-with-icon" disabled={!connected || !items.length || Boolean(operation) || reviewAgain}>
      <AppIcon name="download" size={16}/>{operation ? 'Preparing file…' : `Download ${items.length} ${items.length === 1 ? 'MayDo' : 'MayDos'}`}
    </button>
  </form>
</dialog>

<style>
  dialog { position: fixed; inset: 0; margin: auto; box-sizing: border-box; width: min(34rem, calc(100vw - 24px)); max-height: calc(100dvh - 32px); overflow: auto; padding: 16px; border: 1px solid var(--dw-border); border-radius: 14px; background: var(--dw-surface); color: var(--dw-text); overflow-wrap: anywhere; }
  dialog::backdrop { background: #0009; }
  header, li { display: flex; justify-content: space-between; align-items: start; gap: 8px 12px; }
  header { flex-wrap: wrap; align-items: center; }
  h2 { margin: 0; font-size: 1.05rem; }
  p { margin: 8px 0; }
  ul { margin: 12px 0; padding: 0; max-height: min(12rem, 31vh); overflow: auto; list-style: none; border-block-start: 1px solid var(--dw-border); }
  li { padding: 8px 0; border-block-end: 1px solid var(--dw-border); }
  small { display: block; }
  .item-controls { display: flex; align-items: center; flex-wrap: wrap; justify-content: end; gap: 4px 8px; }
  label { font-weight: 600; }
  input { display: block; box-sizing: border-box; width: 100%; margin-top: 4px; }
  @media (max-width: 959px), (pointer: coarse) { button, input { min-height: 44px; } }
</style>
