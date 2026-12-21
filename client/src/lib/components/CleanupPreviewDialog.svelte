<script>
  import { createEventDispatcher, onDestroy, onMount, tick } from 'svelte';
  import AppIcon from './AppIcon.svelte';
  import CleanupPreviewComparison from './CleanupPreviewComparison.svelte';
  import CleanupPreviewPicker from './CleanupPreviewPicker.svelte';

  export let file = '';
  export let title = '';
  export let connected = false;

  const dispatch = createEventDispatcher();
  const endpoint = '/notes/cleanup-preview';
  const modelChoices = 'cleanup-preview-model-choices';
  const rowLabels = { queued: 'Queued', waiting: 'Waiting for processing', running: 'Generating preview', ready: 'Preview ready', failed: 'Preview failed' };
  const jobLabels = { queued: 'Queued', running: 'Working through the sample', paused: 'Paused', completed: 'Sample finished' };

  let dialog, heading, reviewHeading, origin;
  let alive = true, booting = true, setup = false, busy = false, statusBusy = false, modelBusy = false;
  let timer, statusRequest, modelRequest, mutation;
  let job, comparison, activeFile = file, selected = [], decisions = {}, anotherSamplePending = false;
  let modelInput = '', checkedInput = '', modelInfo, modelError = '', statusError = '', statusProblem = '', actionError = '';

  $: row = job?.rows?.find(item => item.file === activeFile);
  $: running = ['queued', 'running'].includes(job?.state);
  $: complete = job?.rows?.filter(item => ['ready', 'failed'].includes(item.status)).length || 0;
  $: failed = job?.rows?.filter(item => item.status === 'failed').length || 0;
  $: modelReady = modelInfo && checkedInput === modelInput.trim();
  $: scopeSize = file ? 1 : selected.length;
  $: schedulePolling(connected && running && !setup && !busy && !statusRequest && !statusError);

  async function json(url, { body, signal } = {}) {
    const response = await fetch(url, {
      signal, cache: 'no-store',
      ...(body ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {}),
    });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || 'Could not load the cleanup preview.');
    return data;
  }

  function schedulePolling(active) {
    clearTimeout(timer);
    if (alive && active) timer = setTimeout(() => refresh(true), 1600);
  }

  function statusUrl(id, forFile) {
    const params = new URLSearchParams();
    if (id) params.set('id', id);
    if (forFile) params.set('file', forFile);
    return params.size ? `${endpoint}?${params}` : endpoint;
  }

  function fileKey(value) {
    const path = String(value || '').replaceAll('\\', '/');
    return /^[a-z]:\//i.test(path) ? path.toLowerCase() : path;
  }

  function rememberComparison(value) {
    comparison = value || null;
    if (comparison) decisions = { ...decisions, [comparison.id]: comparison.status };
  }

  async function refresh(quiet = false, initial = false) {
    statusRequest?.abort();
    const request = statusRequest = new AbortController();
    if (!quiet) statusBusy = true;
    statusError = '';
    clearTimeout(timer);
    try {
      // A ready transcript can be large. Progress polling for the rest of the
      // sample needs row statuses only.
      const progressOnly = quiet && Boolean(comparison && job?.id);
      let data = await json(statusUrl(job?.id, progressOnly ? '' : activeFile), { signal: request.signal });
      if (!alive || statusRequest !== request) return;
      if (!activeFile && data.job?.rows.length) {
        activeFile = (data.job.rows.find(item => item.status === 'ready') || data.job.rows[0]).file;
        if (data.comparison?.file !== activeFile) {
          data = await json(statusUrl(data.job.id, activeFile), { signal: request.signal });
          if (!alive || statusRequest !== request) return;
        }
      }
      const entryRow = file ? data.job?.rows.find(item => fileKey(item.file) === fileKey(file)) : null;
      const matchesEntry = !file || Boolean(entryRow);
      anotherSamplePending = Boolean(!matchesEntry && data.job && data.job.state !== 'completed');
      job = matchesEntry ? data.job || null : null;
      if (entryRow) activeFile = entryRow.file;
      if (!progressOnly) rememberComparison(data.comparison);
      statusProblem = data.problem || '';
      if (initial) {
        setup = !job && !comparison;
        if (setup) void checkModel();
      }
    } catch (error) {
      if (alive && statusRequest === request) statusError = error.message || 'Could not check preview progress.';
    } finally {
      if (alive && statusRequest === request) {
        statusRequest = null;
        statusBusy = false;
        booting = false;
      }
    }
  }

  async function checkModel() {
    modelRequest?.abort();
    const request = modelRequest = new AbortController();
    const wanted = modelInput.trim();
    modelBusy = true;
    modelError = '';
    try {
      const params = wanted ? `?model=${encodeURIComponent(wanted)}` : '';
      const data = await json(`${endpoint}/model${params}`, { signal: request.signal });
      if (alive && modelRequest === request) {
        modelInfo = data;
        checkedInput = wanted;
      }
    } catch (error) {
      if (alive && modelRequest === request) {
        modelInfo = null;
        modelError = error.message || 'Could not reach the cleanup model.';
      }
    } finally {
      if (alive && modelRequest === request) modelBusy = false;
    }
  }

  function modelChanged() {
    modelError = '';
    if (modelRequest && modelBusy) {
      const current = modelRequest;
      modelRequest = null;
      modelBusy = false;
      current.abort();
    }
  }

  async function chooseRecording(next) {
    if (busy || next === activeFile) return;
    activeFile = next;
    actionError = '';
    rememberComparison(null);
    await refresh();
  }

  async function start() {
    if (busy || anotherSamplePending || !scopeSize || !modelReady || modelBusy || !connected) return;
    const { model, host, backend } = modelInfo;
    const files = file ? [file] : selected.map(item => item.file);
    await update('', { files, destination: { model, host, backend } }, result => {
      job = result.job;
      activeFile = result.job.rows[0].file;
      rememberComparison(null);
      setup = false;
    });
  }

  async function control(action, rowFile) {
    if (!job) return;
    await update('/control', { id: job.id, action, ...(rowFile ? { file: rowFile } : {}) }, result => {
      job = result.job;
    });
  }

  async function save(action) {
    if (!comparison || (action === 'apply' ? !comparison.canApply : !comparison.canUndo)) return;
    await update(`/${action}`, { file: comparison.file, id: comparison.id }, result => {
      rememberComparison(result.comparison);
      dispatch('changed', { file: result.comparison.file });
    }, { focus: true });
  }

  async function update(path, body, accept, { focus = false } = {}) {
    if (busy || !connected) return;
    const trigger = document.activeElement;
    const request = mutation = new AbortController();
    busy = true;
    actionError = '';
    statusError = '';
    const pending = statusRequest;
    statusRequest = null;
    pending?.abort();
    clearTimeout(timer);
    try {
      const result = await json(endpoint + path, { body, signal: request.signal });
      if (!alive || mutation !== request) return;
      accept(result);
      statusProblem = '';
      await tick();
      if (focus || path === '' || (!trigger?.isConnected && document.activeElement === document.body)) {
        (focus ? reviewHeading : heading)?.focus({ preventScroll: true });
      }
    } catch (error) {
      if (!alive || mutation !== request) return;
      actionError = error.message || 'Could not confirm this change. Refresh status.';
      if (path === '/apply' || path === '/undo') await refresh();
    } finally {
      if (alive && mutation === request) {
        busy = false;
        statusBusy = false;
        schedulePolling(connected && ['queued', 'running'].includes(job?.state) && !setup && !statusError);
      }
    }
  }

  async function restart({ keepRecording = false } = {}) {
    if (running || job?.state === 'paused') return;
    if (!file) {
      selected = keepRecording && row ? [{ file: row.file, title: row.title, day: row.day }] : [];
    }
    modelInput = comparison?.destination?.model || job?.destination?.model || modelInput;
    actionError = '';
    statusError = '';
    setup = true;
    await tick();
    dialog?.querySelector(file ? '#cleanup-preview-model' : '#cleanup-preview-search')?.focus({ preventScroll: true });
    void checkModel();
  }

  function close() {
    if (!busy) dispatch('close');
  }

  onMount(() => {
    origin = document.activeElement;
    for (const player of document.querySelectorAll('audio')) player.pause();
    dialog.showModal();
    heading?.focus();
    void refresh(false, true);
  });

  onDestroy(() => {
    alive = false;
    clearTimeout(timer);
    statusRequest?.abort();
    modelRequest?.abort();
    mutation?.abort();
    dialog?.close();
    if (origin?.isConnected && origin.getClientRects().length) origin.focus({ preventScroll: true });
  });
</script>

<dialog bind:this={dialog} aria-labelledby="cleanup-preview-heading" on:cancel|preventDefault={close}>
  <header class="dialog-header">
    <h2 id="cleanup-preview-heading" bind:this={heading} tabindex="-1" class="dw-with-icon"><AppIcon name="sparkles"/>Compare cleanup</h2>
    <button type="button" class="dw-btn-secondary dw-with-icon" disabled={busy} on:click={close}><AppIcon name="close" size={16}/>Close</button>
  </header>
  <div class="content">
    {#if booting}<p role="status">Checking cleanup previews…</p>{/if}
    {#if statusError}<div class="notice" role="alert"><p>{statusError}</p><button type="button" class="dw-btn-secondary" disabled={busy} on:click={() => refresh(false, !job && !comparison)}>Refresh status</button></div>{/if}
    {#if statusProblem}<div class="notice" role="alert"><p>{statusProblem}</p><button type="button" class="dw-btn-secondary" disabled={busy || statusBusy} on:click={() => refresh()}>Refresh status</button></div>{/if}
    {#if actionError}<p class="dw-error" role="alert">{actionError}</p>{/if}
    {#if anotherSamplePending && setup}<div class="notice"><p>Another cleanup sample is in progress. Finish it before preparing this recording.</p>
      <button type="button" class="dw-btn-secondary" on:click={() => dispatch('settings')}>Cleanup settings</button>
      <button type="button" class="dw-text-btn" disabled={statusBusy} on:click={() => refresh()}>Check progress</button>
    </div>{/if}
    {#if !booting && setup}
      <div class="setup" class:sample={!file}>
        {#if !file}<CleanupPreviewPicker bind:selected disabled={busy}/>{/if}
        <section class="model-panel" aria-label="Cleanup model">
          {#if file && title}<h3>{title}</h3>{/if}
          <p>The model reads Original and prepares a Readable preview for review.</p>
          <form class="model-form" on:submit|preventDefault={checkModel}>
            <label for="cleanup-preview-model">Cleanup model</label>
            <div>
              <input id="cleanup-preview-model" class="dw-input" list={modelChoices} autocomplete="off" maxlength="256"
                placeholder={modelInfo?.configuredModel || 'Configured cleanup model'} bind:value={modelInput} on:input={modelChanged} disabled={busy}/>
              <datalist id={modelChoices}>{#each modelInfo?.models || [] as name}<option value={name}></option>{/each}</datalist>
              <button class="dw-btn-secondary" type="submit" disabled={!connected || busy || modelBusy}>{modelBusy ? 'Checking…' : 'Check model'}</button>
            </div>
          </form>
          {#if modelBusy}<p class="dw-muted" role="status">Resolving the model and host…</p>{/if}
          {#if modelReady && !modelBusy}
            <p class="destination"><strong>{modelInfo.model}</strong><span>{modelInfo.host}</span></p>
            <p class="dw-muted">Original transcript text will be sent to this host. Choose a preview after it’s ready to update Readable.</p>
          {/if}
          {#if modelError}<p class="dw-error" role="alert">{modelError}</p>{#if file}<button type="button" class="dw-text-btn" on:click={() => dispatch('settings')}>Cleanup settings</button>{/if}{/if}
        </section>
      </div>
      {#if job || comparison}
        <button type="button" class="dw-text-btn" disabled={busy} on:click={() => { setup = false; actionError = ''; }}>Back to comparisons</button>
      {/if}
      <div class="actions">
        <button type="button" class="dw-btn-primary dw-with-icon"
          disabled={!connected || busy || modelBusy || !modelReady || !scopeSize || anotherSamplePending} on:click={start}>
          <AppIcon name="sparkles" size={16}/>{busy ? 'Starting…' : !file && scopeSize > 1 ? `Preview ${scopeSize} recordings` : 'Preview cleanup'}
        </button>
      </div>
    {:else if !booting && (job || comparison)}
      {#if job}
        <section class="sample-status" aria-label="Cleanup queue">
          <div class="job-heading">
            <div><h3>{job.state === 'completed' && job.rows.length === 1 ? 'Preview finished' : jobLabels[job.state] || 'Cleanup comparison'}</h3>
              <p class="dw-muted" role="status">{complete} of {job.rows.length} {job.rows.length === 1 ? 'recording finished' : 'recordings finished'}{failed ? ` · ${failed} need attention` : ''} · {job.destination.model}{running ? ` · ${job.destination.host}` : ''}</p>
            </div>
            <div class="controls">
              {#if running}<button type="button" class="dw-btn-secondary" disabled={busy || !connected} on:click={() => control('pause')}>Pause</button>{/if}
              {#if job.state === 'paused'}
                <button type="button" class="dw-btn-primary" disabled={busy || !connected} on:click={() => control('resume')}>Resume</button>
                <button type="button" class="dw-text-btn" disabled={busy || !connected} on:click={() => control('end')}>End remaining work</button>
              {/if}
            </div>
          </div>
          {#if !file && job.rows.length > 1}
            <ul class="samples" aria-label="Recordings in sample">
              {#each job.rows as item (item.file)}
                <li><button type="button" class="dw-btn-secondary" aria-pressed={item.file === activeFile} disabled={busy} on:click={() => chooseRecording(item.file)}>
                  <span class="sample-title">{item.title}</span>
                  <small>{item.day ? `${item.day} · ` : ''}{decisions[item.candidateId] === 'applied' ? 'Reading in use' : decisions[item.candidateId] === 'undone' ? 'Reading restored' : rowLabels[item.status]}</small>
                </button></li>
              {/each}
            </ul>
          {/if}
        </section>
      {/if}

      {#if comparison}
        <header class="review-heading">
          <h3 bind:this={reviewHeading} tabindex="-1">{comparison.title || title}</h3>
          {#if comparison.status === 'applied'}<p role="status">Readable transcript updated.</p>
          {:else if comparison.status === 'undone'}<p role="status">Previous Readable transcript restored.</p>
          {:else if comparison.status === 'stale'}<p role="status">This preview needs a fresh comparison.</p>{/if}
        </header>
        {#if comparison.reason}<p class="dw-muted">{comparison.reason}</p>{/if}
        {#key comparison.id}
          <CleanupPreviewComparison {comparison}/>
        {/key}
      {:else if statusBusy}
        <p role="status">Loading the comparison…</p>
      {:else if row?.status === 'failed'}
        <p class="dw-error" role="alert">{row.error || 'This preview could not be generated.'}</p>
      {:else if row}
        <p role="status">{rowLabels[row.status] || 'Waiting for a preview'}</p>
        {#if running || job?.state === 'paused'}<p class="dw-muted">Reopen Compare cleanup to continue reviewing this recording.</p>{/if}
      {/if}

      <footer class="actions">
        {#if comparison?.canApply}
          <button type="button" class="dw-btn-primary dw-with-icon" disabled={busy || statusBusy || !connected}
            on:click={() => save('apply')}><AppIcon name="check" size={16}/>Use this reading</button>
          <span class="dw-muted">Only Readable is replaced.</span>
        {:else if comparison?.canUndo}
          <button type="button" class="dw-btn-secondary dw-with-icon" disabled={busy || statusBusy || !connected}
            on:click={() => save('undo')}><AppIcon name="undo" size={16}/>Undo cleanup</button>
        {/if}
        {#if comparison?.status === 'ready' && !comparison.canApply}
          <button type="button" class="dw-btn-secondary" disabled={busy || statusBusy} on:click={() => refresh()}>Refresh status</button>
        {/if}
        {#if comparison?.status === 'applied'}
          <button type="button" class="dw-text-btn dw-with-icon" disabled={busy}
            on:click={() => dispatch('reviewmaydos', { file: comparison.file })}><AppIcon name="maydos" size={16}/>Review MayDos</button>
        {/if}
        {#if row?.status === 'failed' && job.state === 'completed'}<button type="button" class="dw-btn-secondary" disabled={busy || !connected} on:click={() => control('retry', row.file)}>Retry this recording</button>{/if}
        {#if !running && job?.state !== 'paused'}
          <button type="button" class="dw-text-btn" disabled={busy || statusBusy}
            on:click={() => restart({ keepRecording: comparison?.status === 'stale' })}>{comparison?.status === 'stale' ? 'Prepare a fresh preview' : file ? 'Try another cleanup' : 'Choose another sample'}</button>
        {/if}
      </footer>
    {:else if !booting && !statusError}
      <p>There are no saved comparisons for this selection.</p>
      <button type="button" class="dw-btn-secondary" on:click={() => restart()}>{file ? 'Prepare a preview' : 'Choose recordings'}</button>
    {/if}
  </div>
</dialog>

<style>
  dialog { position: fixed; inset: 0; margin: auto; width: min(1100px, calc(100vw - 28px)); max-width: 100%; max-height: calc(100dvh - 28px); padding: 0; border: 1px solid var(--dw-border); border-radius: 12px; background: var(--dw-surface); color: var(--dw-text); overflow: auto; }
  dialog::backdrop { background: #000b; }
  .dialog-header { position: sticky; top: 0; z-index: 2; padding: 12px 20px; display: flex; align-items: center; justify-content: space-between; gap: 12px; background: var(--dw-surface); border-bottom: 1px solid var(--dw-border); }
  h2 { margin: 0; font-size: 20px; }
  h3 { margin: 0; font-size: 16px; overflow-wrap: anywhere; }
  .content { padding: 14px 20px 12px; }
  .content p { margin: 6px 0; line-height: 1.45; overflow-wrap: anywhere; }
  .setup { margin-bottom: 14px; }
  .setup.sample { display: grid; grid-template-columns: minmax(0, 1.25fr) minmax(0, 1fr); gap: 16px; }
  .model-panel { min-width: 0; padding: 12px; border: 1px solid var(--dw-border); border-radius: 8px; }
  .model-form label { display: block; margin: 10px 0 4px; font-size: .875rem; }
  .model-form > div { display: flex; gap: 8px; }
  .model-form input { width: 100%; min-width: 0; }
  .model-form button { white-space: nowrap; }
  .destination { display: flex; flex-wrap: wrap; gap: 4px 8px; }
  .job-heading { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 6px 12px; }
  .job-heading p { font-size: .8125rem; }
  .controls, .actions { display: flex; align-items: center; flex-wrap: wrap; gap: 8px; }
  .sample-status { border-bottom: 1px solid var(--dw-border); margin-bottom: 10px; padding-bottom: 8px; }
  .samples { display: flex; gap: 8px; flex-wrap: wrap; list-style: none; padding: 0; margin: 8px 0 0; }
  .samples li { min-width: 0; max-width: 100%; }
  .samples button { max-width: 100%; display: flex; flex-direction: column; gap: 3px; align-items: flex-start; text-align: left; }
  .samples button[aria-pressed='true'] { border-color: var(--dw-accent); background: rgb(231 182 87 / .12); }
  .sample-title { max-width: 230px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .samples small { color: var(--dw-text-muted); }
  .review-heading { display: flex; align-items: baseline; flex-wrap: wrap; gap: 2px 10px; margin-bottom: 8px; }
  .review-heading p { color: var(--dw-accent-bright); }
  .actions { position: sticky; bottom: 0; z-index: 1; margin: 12px -20px -12px; padding: 10px 20px; border-top: 1px solid var(--dw-border); background: var(--dw-surface); }
  .notice { margin-bottom: 8px; padding: 8px; border: 1px solid var(--dw-border); border-radius: 8px; }
  @media (max-width: 700px) {
    dialog { width: 100vw; height: 100dvh; max-height: 100dvh; border-radius: 0; }
    .setup.sample { grid-template-columns: minmax(0, 1fr); }
    .dialog-header, .content { padding-inline: 12px; }
    .actions { margin-inline: -12px; padding-inline: 12px; }
    button { min-height: 44px; }
    h2 { font-size: 17px; }
  }
</style>
