<script>
  import AppIcon from './AppIcon.svelte';
  import { createEventDispatcher, onMount, onDestroy, tick } from 'svelte';
  import { createCaptureSession, createImportQueue, uploadAudioWithReceipt } from '../captureSession.js';
  import { createCaptureDraftStorage } from '../captureDraftStorage.js';
  import { stageCopy, working } from '../activityState.js';
  export let connected = false;
  const dispatch = createEventDispatcher();
  let open = false, closeChoice = false, dragOver = false, fileInput, recordButton;
  let capabilities = null, capabilitiesError = '', rows = [], capture = { phase: 'idle', draft: null, error: '', elapsed: 0 };
  let followUp = null, subject = '', followUpConflict = '', startFollowUpButton, captureOrigin;
  let session, queue, draftUrl = '', draftIdentity = '', timer, inputLevel = 0, audioContext, analyser;
  let alive = true, draftStore, recovery, recovering = true;
  let draftWork = Promise.resolve(), durableId = '', draftWrite = 0, draftStatus = 'memory', draftNotice = '';
  let savedItem = null, savedUploadId = '', handoffBusy = false, handoffError = '';
  let checkingReceipt = false, lastReceiptCheck = 0;
  const formatTime = ms => `${Math.floor(ms/60000)}:${String(Math.floor(ms/1000)%60).padStart(2,'0')}`;
  async function loadCapabilities() {
    try { const response = await fetch('/audio/capabilities'); if (!response.ok) throw new Error('Unable to check upload capabilities.'); capabilities = await response.json(); capabilitiesError = ''; }
    catch (error) { capabilitiesError = error.message; }
  }
  async function upload(file, uploadId, link) {
    if (!connected) throw new Error('Connection lost. Your audio is retained. Reconnect before saving.');
    const result = await uploadAudioWithReceipt(file, uploadId, link);
    if (result?.saved && result.file) dispatch('accepted', result);
    return result;
  }
  async function recoverDraft() {
    try {
      const saved = await draftStore.load();
      if (!alive || !saved) return;
      durableId = saved.uploadId;
      draftIdentity = saved.uploadId;
      draftStatus = 'saved';
      followUp = saved.followUp;
      subject = saved.subject;
      session.restoreDraft(saved.blob, saved.elapsed, saved.filename);
    } catch { /* The recorder still works when this browser cannot provide draft storage. */ }
    finally { if (alive) recovering = false; }
  }
  function persistDraft() {
    if (!capture.draft?.size || !draftIdentity) return;
    const draft = { blob: capture.draft, filename: capture.draft.name, uploadId: draftIdentity, elapsed: capture.elapsed, followUp, subject };
    const version = ++draftWrite;
    draftStatus = 'writing';
    draftNotice = '';
    draftWork = draftWork.then(async () => {
      try {
        const stored = await (durableId === draft.uploadId ? draftStore.update(draft) : draftStore.save(draft));
        if (stored) durableId = draft.uploadId;
        if (alive && draftIdentity === draft.uploadId && version === draftWrite) {
          draftStatus = stored ? 'saved' : 'memory';
          if (!stored) draftNotice = 'This browser has another saved draft or the stored draft was cleared. Download this recording to keep a copy.';
        }
      } catch {
        if (alive && draftIdentity === draft.uploadId && version === draftWrite) {
          draftStatus = 'memory';
          draftNotice = 'This browser could not save the draft for reload. Download the recording to keep a copy.';
        }
      }
    });
  }
  function removeStoredDraft(uploadId) {
    draftWork = draftWork.then(async () => {
      try {
        await draftStore.remove(uploadId);
        if (durableId === uploadId) durableId = '';
      } catch {
        if (alive && !capture.draft) draftNotice = 'Could not clear this browser’s saved draft. Check it if it appears again.';
      }
    });
  }
  async function refreshSaved() {
    if (!connected || !savedUploadId || checkingReceipt) return;
    const uploadId = savedUploadId;
    checkingReceipt = true;
    lastReceiptCheck = Date.now();
    try {
      const response = await fetch(`/audio/upload?uploadId=${encodeURIComponent(uploadId)}`, { cache: 'no-store' });
      if (!response.ok) return;
      const result = await response.json();
      if (alive && capture.phase === 'accepted' && savedUploadId === uploadId && result.item
        && (!savedItem || result.item.updatedAt >= savedItem.updatedAt)) savedItem = result.item;
    } catch { /* The last saved processing status remains usable if a refresh fails. */ }
    finally { checkingReceipt = false; }
  }
  async function processSaved() {
    const item = savedItem;
    if (!item?.id || item.stage !== 'waiting_for_file' || handoffBusy || !connected) return;
    handoffBusy = true;
    handoffError = '';
    try {
      const response = await fetch('/notes/activity/process-now', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: item.id }),
      });
      const result = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(result.error || 'Could not request processing. Check Activity.');
      if (alive && capture.phase === 'accepted' && savedItem?.id === item.id && result.item) savedItem = result.item;
    } catch (error) {
      if (alive && capture.phase === 'accepted' && savedItem?.id === item.id) handoffError = error.message;
    } finally {
      handoffBusy = false;
      if (alive && capture.phase === 'accepted') void refreshSaved();
    }
  }
  function captureChanged(next) {
    const started = next.phase === 'recording' && capture.phase !== 'recording';
    const newDraft = next.draft && next.draft !== capture.draft;
    const removedDraft = !next.draft && capture.draft;
    capture = next;
    if (next.phase === 'accepted') {
      savedItem = next.accepted?.item || null;
      savedUploadId = draftIdentity;
      handoffError = '';
      followUp = null; subject = ''; followUpConflict = '';
      void refreshSaved();
    }
    if (newDraft) {
      draftUrl = URL.createObjectURL(next.draft);
      if (!draftIdentity) {
        draftIdentity = crypto.randomUUID();
        persistDraft();
      }
    }
    if (removedDraft) {
      const uploadId = draftIdentity;
      URL.revokeObjectURL(draftUrl);
      draftUrl = ''; draftIdentity = ''; draftStatus = 'memory'; draftNotice = '';
      removeStoredDraft(uploadId);
    }
    if (started) {
      document.querySelectorAll('audio').forEach(audio=>audio.pause()); window.dispatchEvent(new Event('dw-recording-started'));
      try { audioContext = new AudioContext(); analyser = audioContext.createAnalyser(); analyser.fftSize = 256; audioContext.createMediaStreamSource(session.stream).connect(analyser); } catch { /* Recording works even without a level meter. */ }
    }
    if (!['recording','requesting'].includes(next.phase)) { void audioContext?.close(); audioContext = null; analyser = null; inputLevel = 0; }
  }
  async function record(startLinked = false) {
    open = true; closeChoice = false;
    if (recovering) return;
    if (capture.draft) { await tick(); document.querySelector('#audio-capture audio')?.focus({ preventScroll: true }); return; }
    if (followUp && startLinked !== true) { await tick(); startFollowUpButton?.focus(); return; }
    if (!capture.draft && !['recording','requesting','stopping','uploading'].includes(capture.phase)) await session.start();
  }
  export async function prepareFollowUp(target) {
    open = true;
    closeChoice = false;
    await recovery;
    if (!alive || !open) return;
    if (capture.draft || ['recording','requesting','stopping','uploading'].includes(capture.phase)) {
      followUpConflict = 'Finish or discard your current recording before starting another follow-up.';
      return;
    }
    followUp = target;
    subject = '';
    followUpConflict = '';
    captureOrigin = document.activeElement;
    if (capture.phase === 'accepted') session.discard();
    await tick();
    startFollowUpButton?.focus();
  }
  function clearFollowUp() { followUp = null; subject = ''; followUpConflict = ''; if (capture.draft) persistDraft(); }
  function discard() { session.discard(); clearFollowUp(); }
  function saveDraft() {
    const uploadId = draftIdentity;
    const link = followUp && { file: followUp.file, entryId: followUp.entryId, momentId: followUp.momentId, subject };
    return session.save(async blob => { await draftWork; return upload(blob, uploadId, link); });
  }
  function close() {
    if (capture.phase === 'recording' || capture.phase === 'requesting') { closeChoice = true; return; }
    if (capture.phase === 'idle') clearFollowUp();
    open = false; closeChoice = false;
    (captureOrigin?.isConnected ? captureOrigin : recordButton)?.focus({preventScroll:true});
    captureOrigin = null;
  }
  function files(list) { if (!list?.length) return; open = true; queue.add(Array.from(list)); }
  function openSaved(item) { open=false;closeChoice=false;dispatch('openentry',item); }
  function beforeUnload(event) { if (capture.draft && draftStatus !== 'saved' || ['recording','requesting','stopping'].includes(capture.phase) || queue?.unsaved) { event.preventDefault(); event.returnValue = ''; } }
  function drag(event) { if (!Array.from(event.dataTransfer?.types || []).includes('Files')) return; event.preventDefault(); dragOver = true; }
  onMount(() => {
    draftStore = createCaptureDraftStorage();
    session = createCaptureSession({ media: navigator.mediaDevices, Recorder: window.MediaRecorder, secure: window.isSecureContext, onChange: captureChanged });
    recovery = recoverDraft();
    queue = createImportQueue({ upload, capabilities: () => capabilities, onChange: next => rows = next });
    void loadCapabilities();
    timer = setInterval(() => {
      session.tick();
      if (analyser) { const sample = new Uint8Array(analyser.fftSize); analyser.getByteTimeDomainData(sample); inputLevel = Math.min(100, Math.max(...sample.map(value => Math.abs(value-128))) / 128 * 100); }
      if (open && capture.phase === 'accepted' && (!savedItem || working(savedItem)) && Date.now() - lastReceiptCheck > 3000) void refreshSaved();
    }, 250);
    window.addEventListener('beforeunload', beforeUnload);
  });
  onDestroy(() => { alive = false; clearInterval(timer); session?.destroy(); queue?.destroy(); void draftWork.then(() => draftStore?.close()); void audioContext?.close(); if (draftUrl) URL.revokeObjectURL(draftUrl); if (typeof window !== 'undefined') window.removeEventListener('beforeunload', beforeUnload); });
</script>
<svelte:window on:dragover={drag} on:dragleave={event => { if (!event.relatedTarget) dragOver = false; }} on:drop={event => { if (event.dataTransfer?.files.length) { event.preventDefault(); dragOver = false; files(event.dataTransfer.files); } }} on:keydown={event => { if (event.key === 'Escape' && open && !document.querySelector('dialog[open]')) { event.preventDefault(); close(); } }} />
<section class="capture" aria-label="Record or import audio">
  <button bind:this={recordButton} class="dw-btn-secondary dw-btn-compact record-button" class:recording={capture.phase === 'recording'} disabled={recovering} aria-label={capture.draft?'Resume draft':capture.phase==='recording'?'Record, recording in progress':'Record'} title={capture.draft?'Open your stopped recording draft':capture.phase==='recording'?'Recording in progress':'Record audio'} aria-expanded={open} aria-controls="audio-capture" on:click={record}><AppIcon name="mic" size={16}/>{capture.draft ? 'Resume draft' : 'Record'}{#if capture.phase === 'recording' || capture.draft}<span class="capture-indicator" aria-hidden="true">●</span>{/if}</button>
  <button class="dw-btn-secondary dw-btn-compact" on:click={() => fileInput?.click()}><AppIcon name="upload" size={16}/>Import</button>
  <input class="file-input" type="file" multiple accept={capabilities?.formats.map(ext=>'.'+ext).join(',') || 'audio/*'} bind:this={fileInput} on:change={event => { files(event.target.files); event.target.value = ''; }} />
  {#if dragOver}<div class="drop-target">Drop audio to import</div>{/if}
  {#if open}<section id="audio-capture" class="capture-panel" aria-label="Audio capture">
    <header><h2 class="dw-with-icon"><AppIcon name="mic"/>{followUp ? 'Record follow-up' : 'Record or import'}</h2><button class="dw-btn-secondary" on:click={close}><AppIcon name="close" size={16}/>Close capture</button></header>
    {#if followUpConflict}<p role="status">{followUpConflict}</p>{/if}
    {#if followUp}
      <div class="follow-up">
        <p><strong>Follow up on {followUp.title}</strong>{followUp.momentId ? ' · Saved moment' : ''}</p>
        {#if followUp.quote}<p class="dw-muted follow-up-quote">{followUp.quote}</p>{/if}
        <label>Subject <span class="dw-muted">(optional)</span><input class="dw-input" value={subject} on:input={event => { subject = event.currentTarget.value; if (capture.draft) persistDraft(); }} maxlength="160" disabled={capture.phase === 'uploading'} /></label>
        {#if capture.phase === 'idle' || capture.phase === 'draft'}<button class="dw-text-btn" on:click={clearFollowUp}>Remove follow-up link</button>{/if}
      </div>
    {/if}
    {#if closeChoice}<div role="status"><p>Recording has not been discarded.</p><button class="dw-btn-secondary" on:click={() => { open = false; closeChoice = false; }}>Keep recording</button><button class="dw-btn-secondary" on:click={() => { closeChoice = false; if(capture.phase==='requesting')discard();else session.stop(); }}>{capture.phase==='requesting'?'Cancel microphone request':'Stop and review'}</button></div>{/if}
    {#if recovering}<p role="status">Checking for a saved draft…</p>
    {:else if capture.phase === 'requesting'}<p role="status">Requesting microphone…</p>
    {:else if capture.phase === 'recording'}<p class="dw-status dw-tone-danger" role="timer"><AppIcon name="mic" size={16}/>Recording · {formatTime(capture.elapsed)}</p><meter min="0" max="100" value={inputLevel} aria-label="Microphone input level"></meter><div class="actions"><button class="dw-btn-primary is-recording" on:click={() => session.stop()}><AppIcon name="stop" size={16}/>Stop recording</button><button class="dw-btn-secondary is-danger" on:click={discard}><AppIcon name="trash" size={16}/>Discard recording</button></div>
    {:else if capture.phase === 'stopping'}<p role="status">Preparing recording draft…</p>
    {:else if capture.draft}
      <p>Recording draft · {formatTime(capture.elapsed)} · {(capture.draft.size/1024).toFixed(0)} KiB</p>
      <audio controls aria-label="Recording draft playback" on:play={event=>document.querySelectorAll('audio').forEach(audio=>{if(audio!==event.currentTarget)audio.pause();})} src={draftUrl}></audio>
      {#if draftStatus === 'writing'}<p class="dw-muted" role="status">Keeping this draft in your browser…</p>
      {:else if draftStatus === 'saved'}<p class="dw-muted">You can resume this draft in this browser after reload.</p>{/if}
      <div class="actions"><button class="dw-btn-primary" disabled={!connected || !capabilities?.canSave || capture.phase === 'uploading' || !capture.draft.size} on:click={saveDraft}><AppIcon name="check" size={16}/>{capture.phase === 'uploading' ? 'Saving…' : capture.error ? 'Retry save' : followUp ? 'Save follow-up' : 'Save recording'}</button><a class="dw-btn-secondary" href={draftUrl} download={'recording.'+({ 'audio/wav':'wav','audio/mp4':'m4a','audio/ogg':'ogg' }[capture.draft.type] || 'webm')}><AppIcon name="download" size={16}/>Download recording</a><button class="dw-btn-secondary is-danger" disabled={capture.phase === 'uploading'} on:click={discard}><AppIcon name="trash" size={16}/>Discard draft</button><button class="dw-text-btn" disabled={capture.phase === 'uploading'} on:click={() => { session.discard(); record(true); }}>Discard and record again</button></div>
    {:else if capture.phase === 'accepted'}
      <p class="dw-status dw-tone-success" role="status"><AppIcon name="check" size={16}/>Recording saved{#if savedItem?.stage} · {stageCopy[savedItem.stage] || savedItem.stage}{/if}</p>
      {#if savedItem?.error}<p class="dw-error" role="status">{savedItem.error}</p>{/if}
      {#if handoffError}<p class="dw-error" role="alert">{handoffError}</p>{/if}
      <div class="actions">
        <button class="dw-btn-secondary" disabled={!savedItem} on:click={() => openSaved(savedItem)}>Open entry</button>
        {#if savedItem?.stage === 'waiting_for_file' && capabilities?.transcriptionEnabled}<button class="dw-btn-secondary" disabled={!connected || handoffBusy} on:click={processSaved}><AppIcon name="play" size={16}/>{handoffBusy ? 'Checking…' : 'Process now if stable'}</button>{/if}
        <button class="dw-text-btn" on:click={() => {open=false;dispatch('activity');}}>View activity</button><button class="dw-text-btn" on:click={record}>Record another</button>
      </div>
    {:else if followUp}<button bind:this={startFollowUpButton} class="dw-btn-primary dw-with-icon" on:click={() => record(true)}><AppIcon name="mic" size={16}/>Start recording</button>
    {:else}<button class="dw-btn-secondary" on:click={record}>Try recording</button>{/if}
    {#if capture.error}<p class="dw-error" role="alert">{capture.error}</p>{/if}
    {#if draftNotice}<p class="dw-muted" role="status">{draftNotice}</p>{/if}
    {#if !connected}<p role="status">Connection lost · Reconnecting. Saving waits for connection.</p>{/if}
    {#if capabilities}<p class="dw-muted">Supported: {capabilities.formats.join(', ').toUpperCase()} · Maximum {Math.round(capabilities.maxBytes/1024/1024)} MiB per file. {capabilities.reason}</p>{:else}<p class="dw-error">{capabilitiesError || 'Checking supported formats…'} <button class="dw-text-btn" on:click={loadCapabilities}>Check again</button></p>{/if}
    <button class="dw-btn-secondary" disabled={!capabilities?.canSave} on:click={() => fileInput?.click()}><AppIcon name="upload" size={16}/>Import audio</button>
    {#each rows as row (row.id)}<div class="import-row"><strong>{row.name}</strong><span>{(row.size/1024/1024).toFixed(1)} MiB · {row.state === 'saved' ? 'Saved · Processing shown in Activity' : row.state === 'failed' ? 'Failed' : row.state === 'uploading' ? 'Uploading…' : 'Preparing…'}</span>{#if row.error}<p class="dw-error" role="alert">{row.error}</p>{/if}<div class="actions">{#if row.state === 'failed'}<button class="dw-btn-secondary" disabled={!connected} on:click={() => queue.retry(row.id)}>Retry {row.name}</button>{/if}{#if row.state === 'saved'}<button class="dw-btn-secondary" on:click={() => openSaved(row.result.item)}>Open {row.name}</button>{/if}<button class="dw-text-btn" disabled={row.state === 'uploading'} on:click={() => queue.remove(row.id)} aria-label={`${row.state === 'saved' ? 'Hide saved result for' : 'Remove from upload queue:'} ${row.name}`}>{row.state === 'saved' ? 'Hide saved result' : 'Remove from queue'}</button></div></div>{/each}
  </section>{/if}
</section>
<style>
  .capture { display:flex; align-items:center; gap:8px; }
  .recording { color:var(--dw-danger); border-color:var(--dw-danger); }
  .record-button {position:relative;}
  .recording .capture-indicator{color:var(--dw-danger);}
  .capture-indicator {position:absolute;right:3px;top:1px;font-size:8px;color:var(--dw-accent-bright);}
  .file-input { display:none; }
  .capture-panel { position:fixed; z-index:35; right:12px; top:60px; width:min(520px,calc(100vw - 24px)); max-height:calc(100dvh - 80px); overflow:auto; padding:16px; background:var(--dw-surface); border:1px solid var(--dw-border); border-radius:10px; box-shadow:0 12px 50px #000b; display:flex; flex-direction:column; gap:12px; }
  header, .actions { display:flex; gap:8px; align-items:center; flex-wrap:wrap; }
  header h2 { flex:1; font-size:16px; } audio { width:100%; } meter { width:100%; }
  .follow-up { display:grid; gap:6px; overflow-wrap:anywhere; }
  .follow-up input { display:block; width:100%; margin-top:4px; }
  .follow-up-quote { display:-webkit-box; -webkit-line-clamp:3; -webkit-box-orient:vertical; overflow:hidden; }
  .follow-up button { justify-self:start; }
  .import-row { padding:12px 0; border-top:1px solid var(--dw-border); display:flex; flex-direction:column; gap:6px; overflow-wrap:anywhere; }
  .drop-target { pointer-events:none; position:fixed; inset:64px 16px 16px; z-index:40; background:#191915e8; border:2px dashed var(--dw-accent); display:grid; place-items:center; font-size:24px; }
  .capture-panel button, .capture-panel a { min-height:44px; }
  @media(max-width:599px) { .capture { display:grid; grid-template-columns:repeat(2,minmax(0,1fr)); grid-column:span 2; gap:4px; } }
</style>
