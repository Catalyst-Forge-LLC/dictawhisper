<script>
  import AppIcon from './AppIcon.svelte';
  import { createEventDispatcher, onMount, onDestroy, tick } from 'svelte';
  import { createCaptureSession, createImportQueue } from '../captureSession.js';
  export let connected = false;
  const dispatch = createEventDispatcher();
  let open = false, closeChoice = false, dragOver = false, fileInput, recordButton;
  let capabilities = null, capabilitiesError = '', rows = [], capture = { phase: 'idle', draft: null, error: '', elapsed: 0 };
  let followUp = null, subject = '', followUpConflict = '', startFollowUpButton, captureOrigin;
  let session, queue, draftUrl = '', draftIdentity = '', timer, inputLevel = 0, audioContext, analyser;
  const formatTime = ms => `${Math.floor(ms/60000)}:${String(Math.floor(ms/1000)%60).padStart(2,'0')}`;
  async function loadCapabilities() {
    try { const response = await fetch('/audio/capabilities'); if (!response.ok) throw new Error('Unable to check upload capabilities.'); capabilities = await response.json(); capabilitiesError = ''; }
    catch (error) { capabilitiesError = error.message; }
  }
  async function upload(file, uploadId, link) {
    if (!connected) throw new Error('Connection lost. Your audio is retained. Reconnect before saving.');
    // Resolve an unknown previous outcome before sending the same identity again.
    const lookup = await fetch(`/audio/upload?uploadId=${encodeURIComponent(uploadId)}`);
    if (!lookup.ok) throw new Error('Cannot verify whether audio was saved. Reconnect and retry.');
    const previous = await lookup.json();
    if (previous.found) return { saved: true, file: previous.item.audioFile, item: previous.item };
    const name = file.name || `voice-recording_${new Date().toISOString().replace(/[:.]/g,'-')}.webm`;
    const form = new FormData(); form.append('file', file, name); form.append('uploadId', uploadId);
    if (link) form.append('followUp', JSON.stringify(link));
    const response = await fetch('/audio', { method: 'POST', body: form }); const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || `Upload failed (${response.status}).`);
    dispatch('accepted', data); return data;
  }
  function captureChanged(next) {
    const started = next.phase === 'recording' && capture.phase !== 'recording';
    capture = next;
    if (next.phase === 'accepted') { followUp = null; subject = ''; followUpConflict = ''; }
    if (next.draft && !draftUrl) { draftUrl = URL.createObjectURL(next.draft); draftIdentity = crypto.randomUUID(); }
    if (!next.draft && draftUrl) { URL.revokeObjectURL(draftUrl); draftUrl = ''; draftIdentity = ''; }
    if (started) {
      document.querySelectorAll('audio').forEach(audio=>audio.pause()); window.dispatchEvent(new Event('dw-recording-started'));
      try { audioContext = new AudioContext(); analyser = audioContext.createAnalyser(); analyser.fftSize = 256; audioContext.createMediaStreamSource(session.stream).connect(analyser); } catch { /* Recording works even without a level meter. */ }
    }
    if (!['recording','requesting'].includes(next.phase)) { void audioContext?.close(); audioContext = null; analyser = null; inputLevel = 0; }
  }
  async function record(startLinked = false) {
    open = true; closeChoice = false;
    if (followUp && startLinked !== true) { await tick(); startFollowUpButton?.focus(); return; }
    if (!capture.draft && !['recording','requesting','stopping','uploading'].includes(capture.phase)) await session.start();
  }
  export async function prepareFollowUp(target) {
    open = true;
    closeChoice = false;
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
  function clearFollowUp() { followUp = null; subject = ''; followUpConflict = ''; }
  function discard() { session.discard(); clearFollowUp(); }
  function saveDraft() {
    const link = followUp && { file: followUp.file, entryId: followUp.entryId, momentId: followUp.momentId, subject };
    return session.save(blob => upload(blob, draftIdentity, link));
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
  function beforeUnload(event) { if (capture.draft || ['recording','requesting','uploading'].includes(capture.phase) || queue?.unsaved) { event.preventDefault(); event.returnValue = ''; } }
  function drag(event) { if (!Array.from(event.dataTransfer?.types || []).includes('Files')) return; event.preventDefault(); dragOver = true; }
  onMount(() => {
    session = createCaptureSession({ media: navigator.mediaDevices, Recorder: window.MediaRecorder, secure: window.isSecureContext, onChange: captureChanged });
    queue = createImportQueue({ upload, capabilities: () => capabilities, onChange: next => rows = next });
    void loadCapabilities();
    timer = setInterval(() => { session.tick(); if (analyser) { const sample = new Uint8Array(analyser.fftSize); analyser.getByteTimeDomainData(sample); inputLevel = Math.min(100, Math.max(...sample.map(value => Math.abs(value-128))) / 128 * 100); } }, 250);
    window.addEventListener('beforeunload', beforeUnload);
  });
  onDestroy(() => { clearInterval(timer); session?.destroy(); queue?.destroy(); void audioContext?.close(); if (draftUrl) URL.revokeObjectURL(draftUrl); if (typeof window !== 'undefined') window.removeEventListener('beforeunload', beforeUnload); });
</script>
<svelte:window on:dragover={drag} on:dragleave={event => { if (!event.relatedTarget) dragOver = false; }} on:drop={event => { if (event.dataTransfer?.files.length) { event.preventDefault(); dragOver = false; files(event.dataTransfer.files); } }} on:keydown={event => { if (event.key === 'Escape' && open && !document.querySelector('dialog[open]')) { event.preventDefault(); close(); } }} />
<section class="capture" aria-label="Record or import audio">
  <button bind:this={recordButton} class="dw-btn-secondary dw-btn-compact record-button" class:recording={capture.phase === 'recording'} aria-label={capture.draft?'Record, draft retained':capture.phase==='recording'?'Record, recording in progress':'Record'} title={capture.draft?'Recording draft retained':capture.phase==='recording'?'Recording in progress':'Record audio'} aria-expanded={open} aria-controls="audio-capture" on:click={record}><AppIcon name="mic" size={16}/>Record{#if capture.phase === 'recording' || capture.draft}<span class="capture-indicator" aria-hidden="true">●</span>{/if}</button>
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
        <label>Subject <span class="dw-muted">(optional)</span><input class="dw-input" bind:value={subject} maxlength="160" disabled={capture.phase === 'uploading'} /></label>
        {#if capture.phase === 'idle' || capture.phase === 'draft'}<button class="dw-text-btn" on:click={clearFollowUp}>Remove follow-up link</button>{/if}
      </div>
    {/if}
    {#if closeChoice}<div role="status"><p>Recording has not been discarded.</p><button class="dw-btn-secondary" on:click={() => { open = false; closeChoice = false; }}>Keep recording</button><button class="dw-btn-secondary" on:click={() => { closeChoice = false; if(capture.phase==='requesting')discard();else session.stop(); }}>{capture.phase==='requesting'?'Cancel microphone request':'Stop and review'}</button></div>{/if}
    {#if capture.phase === 'requesting'}<p role="status">Requesting microphone…</p>
    {:else if capture.phase === 'recording'}<p class="dw-status dw-tone-danger" role="timer"><AppIcon name="mic" size={16}/>Recording · {formatTime(capture.elapsed)}</p><meter min="0" max="100" value={inputLevel} aria-label="Microphone input level"></meter><div class="actions"><button class="dw-btn-primary is-recording" on:click={() => session.stop()}><AppIcon name="stop" size={16}/>Stop recording</button><button class="dw-btn-secondary is-danger" on:click={discard}><AppIcon name="trash" size={16}/>Discard recording</button></div>
    {:else if capture.phase === 'stopping'}<p role="status">Preparing recording draft…</p>
    {:else if capture.draft}<p>Recording draft · {formatTime(capture.elapsed)} · {(capture.draft.size/1024).toFixed(0)} KiB</p><audio controls on:play={event=>document.querySelectorAll('audio').forEach(audio=>{if(audio!==event.currentTarget)audio.pause();})} src={draftUrl}></audio><div class="actions"><button class="dw-btn-primary" disabled={!connected || !capabilities?.canSave || capture.phase === 'uploading'} on:click={saveDraft}><AppIcon name="check" size={16}/>{capture.phase === 'uploading' ? 'Saving…' : capture.error ? 'Retry save' : followUp ? 'Save follow-up' : 'Save recording'}</button><a class="dw-btn-secondary" href={draftUrl} download={'recording.'+({ 'audio/wav':'wav','audio/mp4':'m4a','audio/ogg':'ogg' }[capture.draft.type] || 'webm')}><AppIcon name="download" size={16}/>Download recording</a><button class="dw-btn-secondary is-danger" disabled={capture.phase === 'uploading'} on:click={discard}><AppIcon name="trash" size={16}/>Discard draft</button><button class="dw-text-btn" disabled={capture.phase === 'uploading'} on:click={() => { session.discard(); record(true); }}>Discard and record again</button></div>
    {:else if capture.phase === 'accepted'}<p class="dw-status dw-tone-success" role="status"><AppIcon name="check" size={16}/>Recording saved · Waiting to transcribe</p><div class="actions"><button class="dw-btn-secondary" on:click={() => openSaved(capture.accepted.item)}>Open entry</button><button class="dw-text-btn" on:click={() => {open=false;dispatch('activity');}}>View activity</button><button class="dw-text-btn" on:click={record}>Record another</button></div>
    {:else if followUp}<button bind:this={startFollowUpButton} class="dw-btn-primary dw-with-icon" on:click={() => record(true)}><AppIcon name="mic" size={16}/>Start recording</button>
    {:else}<button class="dw-btn-secondary" on:click={record}>Try recording</button>{/if}
    {#if capture.error}<p class="dw-error" role="alert">{capture.error}</p>{/if}
    {#if !connected}<p role="status">Connection lost · Reconnecting. Drafts stay in this tab; saving waits for connection.</p>{/if}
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
