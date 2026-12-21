<script>
  import { createEventDispatcher, onDestroy, onMount, tick } from 'svelte';
  import AppIcon from './AppIcon.svelte';

  export let file;
  export let connected = false;
  export let passageContext = null;

  const dispatch = createEventDispatcher();
  const endpoint = '/notes/chapters';
  let chapters, destination, reason = '', available = false, stale = false;
  let lookup, generation, lookupError = '', generationError = '', stopped = false;
  let chapterHeading, stopButton, generateButton;
  let mounted = false, previousRevision;
  $: recordingRevision = JSON.stringify(passageContext);
  $: if (mounted && previousRevision !== recordingRevision) {
    previousRevision = recordingRevision;
    void load({ resetStatus: false });
  }
  $: changedModel = chapters && destination && (chapters.model !== destination.model || chapters.host !== destination.host);

  async function load({ resetStatus = true } = {}) {
    lookup?.abort();
    const request = lookup = new AbortController();
    lookupError = '';
    if (resetStatus) generationError = '';
    try {
      const response = await fetch(`${endpoint}?${new URLSearchParams({ file })}`, {
        signal: request.signal, cache: 'no-store',
      });
      const data = await response.json().catch(() => null);
      if (lookup !== request) return;
      if (!response.ok || !data) {
        if (data?.code === 'recording_unavailable') chapters = null;
        throw new Error(data?.error || 'Could not load chapters.');
      }
      ({ chapters, destination, available, reason = '', stale = false } = data);
    } catch (error) {
      if (lookup === request) lookupError = error.message || 'Could not load chapters. Check the connection and try again.';
    } finally {
      if (lookup === request) lookup = null;
    }
  }

  async function generate() {
    if (!connected || !available || !destination || generation || lookup) return;
    const request = generation = new AbortController();
    generationError = '';
    stopped = false;
    await tick();
    if (generation !== request) return;
    stopButton?.focus({ preventScroll: true });
    try {
      const response = await fetch(endpoint, {
        method: 'POST', signal: request.signal,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ file, destination: { model: destination.model, host: destination.host } }),
      });
      const data = await response.json().catch(() => null);
      if (generation !== request) return;
      if (!response.ok || !data) {
        generationError = data?.error || 'Could not generate chapters. Try again.';
        if (data?.code === 'recording_unavailable') chapters = null;
        if (['destination_changed', 'stale_sources'].includes(data?.code)) await load({ resetStatus: false });
        return;
      }
      chapters = data.chapters;
      stale = false;
    } catch {
      if (generation === request) generationError = 'The chapter request could not be confirmed. Check for saved chapters before trying again.';
    } finally {
      if (generation === request) {
        const focused = document.activeElement === stopButton;
        generation = null;
        await tick();
        if (focused) chapterHeading?.focus({ preventScroll: true });
      }
    }
  }

  async function stop() {
    const request = generation;
    generation = null;
    request?.abort();
    stopped = true;
    await tick();
    generateButton?.focus({ preventScroll: true });
  }

  function timeLabel(reference, context) {
    if (!reference.audioRevision || (context && context.audioRevision !== reference.audioRevision)
      || !Number.isFinite(reference.start) || reference.start < 0 || !['exact', 'estimated'].includes(reference.timing)) return '';
    const seconds = Math.floor(reference.start);
    return `Play ${reference.timing === 'estimated' ? 'around ' : ''}${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
  }

  function openPassage(reference, play = false) {
    dispatch('passage', { file, reference, play });
  }

  onMount(() => { mounted = true; });
  onDestroy(() => {
    mounted = false;
    const pendingLookup = lookup;
    const running = generation;
    lookup = null;
    generation = null;
    pendingLookup?.abort();
    running?.abort();
  });
</script>

{#snippet passageAction(text, reference, chapter = false)}
  {@const listen = timeLabel(reference, passageContext)}
  <div class="chapter-actions" class:chapter-title={chapter}>
    <button type="button" class="dw-text-btn dw-with-icon"
      aria-label={`Open passage for ${text}`} on:click={() => openPassage(reference)}>
      <AppIcon name={chapter ? 'list' : 'transcript'} size={16}/><span>{text}</span>
    </button>
    {#if listen}
      <button type="button" class="dw-btn-secondary dw-btn-compact dw-with-icon play"
        aria-label={`${listen} · ${text}`} on:click={() => openPassage(reference, true)}>
        <AppIcon name="play" size={15}/>{listen}
      </button>
    {/if}
  </div>
{/snippet}

<section class="chapters" aria-label="Recording chapters">
  <header>
    <div>
      <h3 bind:this={chapterHeading} tabindex="-1">Chapters</h3>
      {#if chapters}<p class="dw-muted">{chapters.items.length} {chapters.items.length === 1 ? 'chapter' : 'chapters'}</p>
      {:else}<p class="dw-muted">Find and open the passages where each topic begins.</p>{/if}
    </div>
    {#if generation}
      <button type="button" bind:this={stopButton} class="dw-btn-secondary dw-with-icon" on:click={stop}><AppIcon name="stop" size={16}/>Stop</button>
    {:else if available && destination}
      <button type="button" bind:this={generateButton} class="dw-with-icon"
        class:dw-btn-primary={!chapters} class:dw-btn-secondary={Boolean(chapters)}
        disabled={!connected || Boolean(lookup)} on:click={generate}>
        <AppIcon name={chapters ? 'refresh' : 'sparkles'} size={16}/>{chapters ? 'Regenerate chapters' : 'Generate chapters'}
      </button>
    {/if}
  </header>

  {#if lookup && !chapters}<p role="status" class="dw-muted">Checking chapters…</p>{/if}
  {#if generation}<p role="status" class="dw-muted">Finding topics in this recording…</p>{/if}
  {#if stopped}<p role="status" class="dw-muted">Chapter generation stopped. <button type="button" class="dw-text-btn" on:click={() => load()}>Check saved chapters</button></p>{/if}
  {#if stale}<p role="status" class="dw-muted">The transcript changed. Generate chapters for the current version.</p>{/if}
  {#if lookupError}
    <p role="alert" class="dw-error">{lookupError} <button type="button" class="dw-text-btn" on:click={() => load()}>Retry</button></p>
  {:else if !lookup && !available && reason}
    <p role="status" class="dw-muted">{reason}
      {#if /model|host|ollanet|configur/i.test(reason)}
        <button type="button" class="dw-text-btn" on:click={() => dispatch('configure')}>Cleanup settings</button>
        <button type="button" class="dw-text-btn" on:click={() => load()}>Check again</button>
      {/if}
    </p>
  {/if}
  {#if generationError}
    <p role="alert" class="dw-error">{generationError} <button type="button" class="dw-text-btn" on:click={() => load()}>Check saved chapters</button></p>
  {/if}
  {#if !chapters && destination && available}
    <p class="dw-muted model">Generation sends transcript excerpts to {destination.model} · {destination.host}.</p>
  {:else if chapters}
    {#if changedModel && available}<p class="dw-muted model">Regeneration sends transcript excerpts to {destination.model} · {destination.host}.</p>{/if}
    <details class="model-info dw-disclosure">
      <summary>Chapter model</summary>
      <p class="dw-muted model">{chapters.model} · {chapters.host}</p>
    </details>
  {/if}

  {#if chapters?.items?.length}
    <ol class="chapter-list">
      {#each chapters.items as chapter}
        <li>
          {@render passageAction(chapter.title, chapter.reference, true)}
          {#if chapter.decisions?.length || chapter.openQuestions?.length}
            <details class="chapter-notes dw-disclosure">
              <summary>{[chapter.decisions?.length ? 'Decisions' : '', chapter.openQuestions?.length ? 'Open questions' : ''].filter(Boolean).join(' and ')}</summary>
              {#if chapter.decisions?.length}
                <h4>Decisions</h4>
                <ul>{#each chapter.decisions as decision}<li>{@render passageAction(decision.text, decision.reference)}</li>{/each}</ul>
              {/if}
              {#if chapter.openQuestions?.length}
                <h4>Open questions</h4>
                <ul>{#each chapter.openQuestions as question}<li>{@render passageAction(question.text, question.reference)}</li>{/each}</ul>
              {/if}
            </details>
          {/if}
        </li>
      {/each}
    </ol>
  {/if}
</section>

<style>
  .chapters { min-width: 0; }
  header { display: flex; align-items: flex-start; justify-content: space-between; gap: 6px 12px; flex-wrap: wrap; margin-bottom: 8px; }
  h3 { margin: 0; font-size: 1rem; }
  p { margin: 4px 0; overflow-wrap: anywhere; }
  .model { font-size: .8125rem; }
  .model-info { margin: 4px 0 8px; }
  .model-info summary { font-size: .8125rem; }
  .chapter-list { display: grid; gap: 7px; list-style: none; padding: 0; margin: 8px 0 0; }
  .chapter-list > li { min-width: 0; padding: 6px 10px; border: 1px solid var(--dw-border); border-radius: 8px; background: var(--dw-surface-raised); }
  .chapter-actions { display: flex; flex-wrap: wrap; align-items: baseline; gap: 2px 6px; justify-content: space-between; }
  .chapter-actions :first-child { max-width: 100%; text-align: start; overflow-wrap: anywhere; }
  .chapter-actions button { align-items: baseline; }
  .chapter-title button:first-child { font-weight: 600; color: var(--dw-text); }
  .play { white-space: nowrap; }
  .chapter-notes { margin: 4px 0 0; padding-inline: 6px; }
  .chapter-notes summary { font-size: .875rem; }
  h4 { margin: 6px 0 2px; font-size: .875rem; }
  ul { margin: 0; padding-inline-start: 10px; list-style: none; }
  @media (max-width: 959px), (pointer: coarse) {
    button, summary { min-height: 44px; }
  }
</style>
