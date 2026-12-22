<script>
  import { createEventDispatcher, onDestroy, onMount, tick } from 'svelte';
  import { requestJournalLinks } from '../journalLinks.js';
  import { normalizeExoMetaCortexOrigin, openMayDoDirectHandoff } from '../mayDoDirectHandoff.js';
  import AppIcon from './AppIcon.svelte';

  export let items;
  export let labels;
  export let connected;
  export let destination = null;

  const dispatch = createEventDispatcher();
  const receiverPreference = 'dictawhisper.exoMetaCortexAddress';
  let dialog;
  let heading;
  let sourceDetails;
  let sourceAddress;
  let receiver;
  let origin = '';
  let address = '';
  let bridge;
  let archive;
  let pairing = '';
  let prepared;
  let operation;
  let action = '';
  let awaitingReceipt = false;
  let error = '';
  let destinationError = '';
  let reviewAgain = false;

  function disconnect() {
    bridge?.close();
    bridge = null;
    archive = null;
    pairing = '';
  }

  function close() {
    if (awaitingReceipt) return;
    operation?.abort();
    disconnect();
    dialog.close();
    dispatch('close', reviewAgain);
  }

  async function remove(item) {
    prepared = null;
    dispatch('remove', item);
    await tick();
    heading.focus({ preventScroll: true });
  }

  function editDestination() {
    disconnect();
    destinationError = '';
  }

  function chooseArchive() {
    if (operation || !receiver.reportValidity()) return;
    const receiverOrigin = normalizeExoMetaCortexOrigin(address);
    if (!receiverOrigin) {
      destinationError = 'Enter the HTTP or HTTPS address where you open ExoMetaCortex.';
      return;
    }
    editDestination();
    address = receiverOrigin;
    try {
      bridge = openMayDoDirectHandoff(receiverOrigin, {
        expectedArchiveId: destination?.archiveId,
        onConnect: () => { pairing = 'Choose an archive in the ExoMetaCortex window.'; },
        onArchive: chosen => { archive = chosen; pairing = ''; },
        onClose: failure => {
          bridge = null;
          archive = null;
          pairing = '';
          if (action !== 'direct') destinationError = failure?.message || 'The archive window closed. Choose an archive or download the file.';
        },
      });
      pairing = 'Opening ExoMetaCortex…';
      if (!destination) {
        try { localStorage.setItem(receiverPreference, receiverOrigin); } catch { /* this handoff still works */ }
      }
    } catch (failure) {
      destinationError = failure.message;
    }
  }

  function download(bundle) {
    const url = URL.createObjectURL(new Blob([JSON.stringify(bundle, null, 2)], { type: 'application/json' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = `dictawhisper-maydos-${bundle.exportedAt.slice(0, 10)}.json`;
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  async function handoff(kind) {
    if (operation || !items.length || reviewAgain || (!connected && !prepared)) return;
    const session = bridge;
    const target = archive;
    if (kind === 'direct' && (!session || !target)) return;
    if (!sourceAddress.validity.valid) {
      sourceDetails.open = true;
      sourceAddress.reportValidity();
      return;
    }
    const request = operation = new AbortController();
    action = kind;
    error = '';
    if (kind === 'direct') destinationError = '';
    try {
      const bundle = prepared || await requestJournalLinks('/notes/may-dos/handoff', {
        signal: request.signal,
        body: {
          origin: origin.trim(),
          items: items.map(({ entryId, file, id, status }) => ({
            ...(entryId ? { entryId } : { file }), id, expectedStatus: status,
          })),
        },
      });
      if (request.signal.aborted) return;
      let outcome;
      if (kind === 'direct') {
        if (bridge !== session) throw new Error('The archive window closed. Choose the archive again or download the file.');
        // Retry the same checked snapshot if the receiver saved it but its reply was lost.
        prepared = bundle;
        awaitingReceipt = true;
        const receipt = await session.send(bundle);
        if (request.signal.aborted) return;
        const tracking = receipt.snapshots && {
          destination: { origin: address, archiveId: target.archiveId, archiveLabel: target.archiveLabel },
          sent: { exportedAt: bundle.exportedAt, items: bundle.items.map(({ entryId, id, status, title, recordingTitle }) => ({ entryId, id, status, title, recordingTitle })) },
          snapshots: receipt.snapshots,
        };
        outcome = { kind, archiveLabel: target.archiveLabel, receipt, tracking };
      } else {
        download(bundle);
        outcome = { kind, count: bundle.items.length };
      }
      disconnect();
      dialog.close();
      dispatch('complete', outcome);
    } catch (failure) {
      if (request.signal.aborted) return;
      reviewAgain = failure.code === 'stale_maydo';
      error = failure.message;
    } finally {
      if (operation === request) {
        operation = null;
        action = '';
        awaitingReceipt = false;
      }
    }
  }

  onMount(() => {
    origin = window.location.origin;
    if (destination) address = destination.origin;
    else {
      try { address = normalizeExoMetaCortexOrigin(localStorage.getItem(receiverPreference)) || ''; } catch { /* optional preference */ }
    }
    dialog.showModal();
    heading.focus();
  });
  onDestroy(() => {
    operation?.abort();
    disconnect();
  });
</script>

<dialog bind:this={dialog} aria-labelledby="maydo-handoff-title" on:cancel|preventDefault={close}>
  <header>
    <h2 id="maydo-handoff-title" bind:this={heading} tabindex="-1">{destination ? 'Review changed MayDos' : 'Handoff to ExoMetaCortex'}</h2>
    <button class="dw-btn-secondary dw-btn-compact" type="button" disabled={awaitingReceipt} on:click={close}>{destination ? 'Back to history' : 'Back to selection'}</button>
  </header>
  <p class="dw-muted">Send the chosen MayDos with their statuses, source quotes, and passage links.</p>
  <ul aria-label="MayDos to hand off">
    {#each items as item}
      <li><div><strong>{item.title}</strong><small class="dw-muted">{item.recordingTitle}</small></div>
        <div class="item-controls"><span class="dw-chip">{labels[item.status]}</span>
          <button type="button" class="dw-text-btn" aria-label={`Remove ${item.title} (${item.recordingTitle}) from handoff`} disabled={Boolean(operation || prepared)} on:click={() => remove(item)}>Remove</button>
        </div>
      </li>
    {:else}
      <li>Go back to choose a MayDo.</li>
    {/each}
  </ul>
  <div class="destination">
    {#if destination}<p>Resend to <strong>{destination.archiveLabel}</strong></p>{/if}
    <label for="maydo-handoff-receiver">ExoMetaCortex address</label>
    <div class="destination-controls">
      <input id="maydo-handoff-receiver" type="url" class="dw-input" bind:this={receiver} bind:value={address}
        required autocapitalize="off" spellcheck="false" readonly={Boolean(destination)} disabled={Boolean(operation)} on:input={editDestination}/>
      {#if !destination || !archive}
        <button type="button" class="dw-btn-secondary" disabled={!address.trim() || Boolean(operation)} on:click={chooseArchive}>
          {pairing ? 'Reopen archive chooser' : destination ? `Confirm ${destination.archiveLabel}` : archive ? 'Choose another archive' : 'Choose archive'}
        </button>
      {/if}
    </div>
    {#if pairing}<p class="dw-muted" role="status">{pairing}</p>{/if}
    {#if archive}<p role="status">Destination archive <strong>{archive.archiveLabel}</strong></p>{/if}
    {#if destinationError}<p class="dw-error" role="alert">{destinationError}</p>{/if}
  </div>
  <details class="source-address" bind:this={sourceDetails}>
    <summary>Source links use {origin}</summary>
    <label for="maydo-handoff-origin">DictaWhisper address for source links</label>
    <input id="maydo-handoff-origin" type="url" class="dw-input" bind:this={sourceAddress} bind:value={origin}
      required autocapitalize="off" spellcheck="false" disabled={Boolean(operation || prepared)} aria-describedby="maydo-handoff-origin-hint"/>
    <p id="maydo-handoff-origin-hint" class="dw-muted">Use the address you can open from the device where you use ExoMetaCortex.</p>
  </details>
  {#if error}<p class="dw-error" role="alert">{error}</p>{/if}
  {#if !connected && !prepared}<p class="dw-muted" role="status">Reconnect to DictaWhisper to prepare these MayDos.</p>{/if}
  <div class="handoff-actions">
    {#if archive}
      <button type="button" class="dw-btn-primary dw-with-icon" disabled={(!connected && !prepared) || !items.length || Boolean(operation) || reviewAgain} on:click={() => handoff('direct')}>
        <AppIcon name="link" size={16}/>{action === 'direct' ? 'Sending…' : `Send to ${archive.archiveLabel}`}
      </button>
    {/if}
    <button type="button" class="dw-btn-secondary dw-with-icon" disabled={(!connected && !prepared) || !items.length || Boolean(operation) || reviewAgain} on:click={() => handoff('file')}>
      <AppIcon name="download" size={16}/>{action === 'file' ? 'Preparing file…' : `Download ${items.length} ${items.length === 1 ? 'MayDo' : 'MayDos'}`}
    </button>
  </div>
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
  .destination-controls, .handoff-actions { display: flex; align-items: center; flex-wrap: wrap; gap: 8px; }
  .destination-controls input { flex: 1 1 15rem; min-width: 0; }
  .source-address { margin: 12px 0; }
  .source-address summary { cursor: pointer; margin-bottom: 6px; }
  label { font-weight: 600; }
  input { display: block; box-sizing: border-box; width: 100%; margin-top: 4px; }
  @media (max-width: 959px), (pointer: coarse) { button, input { min-height: 44px; } }
</style>
