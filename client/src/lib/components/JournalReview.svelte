<script>
  import { createEventDispatcher, onDestroy, onMount, tick } from 'svelte';
  import { isJournalReviewRange } from '../../../../src/shared/journalReview.ts';
  import { calendarDayLabel } from '../calendar.js';
  import AppIcon from './AppIcon.svelte';

  export let range;
  export let hidden = false;
  export let connected = false;

  const dispatch = createEventDispatcher();
  let since = range.since;
  let until = range.until;
  let mounted = false;
  let heading;
  let resultHeading;
  let generateButton;
  let stopButton;
  let sourceTrigger;
  let preview;
  let previewRequest;
  let previewError = '';
  let destination;
  let destinationRequest;
  let destinationError = '';
  let generation;
  let review;
  let reviewError = '';
  let momentError = '';
  let stopped = false;

  $: validRange = isJournalReviewRange({ since, until });
  $: if (mounted) changeRange(since, until, validRange, connected);
  $: if (mounted && connected) void inspectDestination();
  $: sourceById = new Map((review?.sources || []).map(source => [source.id, source]));

  function matchesRange(result, requested) {
    return result?.range?.since === requested.since && result.range.until === requested.until;
  }

  function changeRange(from, to, valid, online) {
    previewRequest?.abort();
    previewRequest = null;
    if (!matchesRange(preview, { since: from, until: to })) preview = null;
    if (!matchesRange(review, { since: from, until: to })) {
      review = null;
      sourceTrigger = null;
    }
    if (!online) {
      destinationRequest?.abort();
      destinationRequest = null;
      destination = null;
      generation?.abort();
      generation = null;
    }
    previewError = '';
    reviewError = '';
    momentError = '';
    stopped = false;
    if (online && valid) void loadPreview({ since: from, until: to });
  }

  async function loadPreview(requested) {
    previewRequest?.abort();
    const request = previewRequest = new AbortController();
    previewError = '';
    try {
      const response = await fetch(`/notes/review?${new URLSearchParams(requested)}`, { signal: request.signal });
      const body = await response.json();
      if (previewRequest !== request) return;
      if (!response.ok || !matchesRange(body, requested) || !Array.isArray(body.savedMoments)) {
        previewError = body.error || 'Could not load recordings for these dates. Try again.';
        return;
      }
      preview = body;
    } catch {
      if (previewRequest === request) previewError = 'Could not load recordings for these dates. Try again.';
    } finally {
      if (previewRequest === request) previewRequest = null;
    }
  }

  async function inspectDestination() {
    destinationRequest?.abort();
    const request = destinationRequest = new AbortController();
    destination = null;
    destinationError = '';
    try {
      const response = await fetch('/notes/ask', { signal: request.signal });
      const body = await response.json();
      if (destinationRequest !== request) return;
      if (!response.ok || !body.model || !body.host) {
        destinationError = body.error || 'The review model is unavailable.';
        return;
      }
      destination = { model: body.model, host: body.host };
    } catch {
      if (destinationRequest === request) destinationError = 'Could not check the review model. Try again.';
    } finally {
      if (destinationRequest === request) destinationRequest = null;
    }
  }

  async function generate() {
    if (generation || !connected || !destination || !preview?.recordingCount || !validRange || previewRequest || previewError) return;
    const requested = { since, until };
    const request = generation = new AbortController();
    reviewError = '';
    stopped = false;
    await tick();
    if (generation !== request) return;
    stopButton?.focus({ preventScroll: true });
    try {
      const response = await fetch('/notes/review', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, signal: request.signal,
        body: JSON.stringify({ range: requested, destination }),
      });
      const body = await response.json();
      if (generation !== request) return;
      if (!response.ok || !matchesRange(body, requested) || !Array.isArray(body.decisions)
        || !Array.isArray(body.openQuestions) || !Array.isArray(body.sources)) {
        reviewError = body.error || 'Could not generate the review. Try again.';
        if (body.code === 'destination_changed') void inspectDestination();
        return;
      }
      review = body;
    } catch {
      if (generation === request) reviewError = 'Could not reach DictaWhisper. Try again.';
    } finally {
      if (generation === request) {
        const restoreFocus = document.activeElement === stopButton;
        generation = null;
        await tick();
        if (restoreFocus && !hidden) {
          const target = reviewError && !generateButton?.disabled ? generateButton : resultHeading || heading;
          target?.focus();
        }
      }
    }
  }

  async function stop() {
    const request = generation;
    generation = null;
    request?.abort();
    stopped = true;
    await tick();
    if (!hidden) generateButton?.focus({ preventScroll: true });
  }

  function playLabel(reference) {
    if (!reference.audioRevision || !Number.isFinite(reference.start) || reference.start < 0
      || !['exact', 'estimated'].includes(reference.timing)) return '';
    const seconds = Math.floor(reference.start);
    const clock = `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
    return reference.timing === 'estimated' ? `Play around ${clock}` : `Play ${clock}`;
  }

  function openSource(event, source, play = false) {
    sourceTrigger = event.currentTarget;
    dispatch('source', { source, play });
  }

  function openMoment(event, moment, play = false) {
    sourceTrigger = event.currentTarget;
    momentError = '';
    dispatch('moment', { moment, play });
  }

  export function showMomentError(message) {
    momentError = message;
  }

  export function focusPanel() {
    (sourceTrigger?.isConnected && !sourceTrigger.disabled ? sourceTrigger : heading)?.focus({ preventScroll: true });
  }

  onMount(() => { mounted = true; });
  onDestroy(() => {
    const requests = [previewRequest, destinationRequest, generation];
    previewRequest = destinationRequest = generation = null;
    for (const request of requests) request?.abort();
  });
</script>

{#snippet sourceActions(source)}
  {@const listen = playLabel(source.reference)}
  <div class="source">
    <div class="source-meta">
      <span>{source.title}</span>
      <span class="dw-muted">{calendarDayLabel(source.day)}</span>
    </div>
    <div class="actions">
      <button type="button" class="dw-btn-secondary dw-btn-compact dw-with-icon" aria-label={`Open passage in ${source.title}`} disabled={!connected} on:click={event => openSource(event, source)}><AppIcon name="transcript" size={15}/>Open passage</button>
      {#if listen}<button type="button" class="dw-text-btn dw-with-icon" aria-label={`${listen}, ${source.title}`} disabled={!connected} on:click={event => openSource(event, source, true)}><AppIcon name="play" size={15}/>{listen}</button>{/if}
    </div>
  </div>
{/snippet}

{#snippet claims(label, icon, items, empty)}
  <section class="review-section" aria-label={label}>
    <h3 class="dw-with-icon"><AppIcon name={icon} size={16}/>{label}</h3>
    {#if items.length}
      <ul class="review-list">
        {#each items as claim}
          <li>
            <p class="claim">{claim.text}</p>
            {#each claim.sourceIds as id (id)}
              {@const source = sourceById.get(id)}
              {#if source}{@render sourceActions(source)}{/if}
            {/each}
          </li>
        {/each}
      </ul>
    {:else}
      <p class="dw-muted">{empty}</p>
    {/if}
  </section>
{/snippet}

<section class="review-pane" class:panel-hidden={hidden} aria-label="Review this week">
  <header class="review-head">
    <h2 class="dw-with-icon" tabindex="-1" bind:this={heading}><AppIcon name="date"/>Review this week</h2>
    <button type="button" class="dw-btn-secondary dw-btn-compact dw-with-icon" on:click={() => dispatch('close')}><AppIcon name="left" size={16}/>Back to entries</button>
  </header>
  <div class="review-scroll">
    <form on:submit|preventDefault={generate}>
      <fieldset disabled={Boolean(generation)}>
        <legend>Recording dates</legend>
        <div class="dates">
          <label>From<input type="date" class="dw-input" bind:value={since} required aria-invalid={!validRange} aria-describedby="review-date-scope"/></label>
          <label>Through<input type="date" class="dw-input" bind:value={until} required aria-invalid={!validRange} aria-describedby="review-date-scope"/></label>
        </div>
      </fieldset>
      <p class="dw-muted scope" id="review-date-scope">Both dates are included. Only recordings with a known day appear in this review.</p>
      {#if !validRange}
        <p class="dw-error" role="status">Choose a start date on or before the end date.</p>
      {:else if previewRequest}
        <p class="dw-muted" role="status">Checking recordings and saved moments…</p>
      {:else if previewError}
        <p class="dw-error" role="alert">{previewError}</p>
        <button type="button" class="dw-text-btn" disabled={!connected} on:click={() => loadPreview({ since, until })}>Retry loading dates</button>
      {:else if preview}
        <p class="scope-count" role="status">{preview.recordingCount ? `${preview.recordingCount} ${preview.recordingCount === 1 ? 'recording' : 'recordings'} in range` : 'No recordings with a known date in this range.'}</p>
      {/if}

      {#if !connected}
        <p class="dw-muted" role="status">Reconnecting to DictaWhisper…</p>
      {:else if validRange && preview?.recordingCount}
        <div class="model">
          {#if destination}
            <p class="dw-muted">{destination.model} on {destination.host} receives selected transcript passages when you generate a review.</p>
          {:else if destinationRequest}
            <p class="dw-muted" role="status">Checking the review model…</p>
          {:else if destinationError}
            <p class="dw-muted" role="status">{destinationError}{preview.savedMoments.length ? ' You can still open saved moments below.' : ''}</p>
            <div class="actions">
              <button type="button" class="dw-text-btn" on:click={inspectDestination}>Check model again</button>
              <button type="button" class="dw-text-btn" on:click={() => dispatch('settings')}>Model settings</button>
            </div>
          {/if}
          {#if generation}
            <div class="actions">
              <button type="button" class="dw-btn-secondary dw-with-icon" on:click={stop} bind:this={stopButton}><AppIcon name="stop" size={16}/>Stop</button>
              <span class="dw-muted" role="status">Reviewing passages…</span>
            </div>
          {:else if destination}
            <button type="submit" class="dw-btn-primary dw-with-icon" bind:this={generateButton} disabled={Boolean(previewRequest || previewError)}><AppIcon name="sparkles" size={16}/>Generate review</button>
          {/if}
        </div>
      {/if}
      {#if stopped}<p class="dw-muted" role="status">Review stopped.</p>{/if}
      {#if reviewError}<p class="dw-error" role="alert">{reviewError}</p>{/if}
    </form>

    {#if review}
      <div class="results">
        <h3 class="coverage dw-muted" tabindex="-1" bind:this={resultHeading}>{generation || reviewError || stopped ? 'Previous review' : 'Review'} · {review.passageCount} {review.passageCount === 1 ? 'passage' : 'passages'} from {review.reviewedRecordingCount} of {review.recordingCount} {review.recordingCount === 1 ? 'recording' : 'recordings'}</h3>
        {#if review.narrowed}<p class="dw-muted scope">This review used a sample of passages from the selected dates.</p>{/if}
        {#if review.passageCount}
          {@render claims('Decisions', 'check', review.decisions, 'No decisions found in the passages reviewed.')}
          {@render claims('Open questions', 'help', review.openQuestions, 'No open questions found in the passages reviewed.')}
        {:else}
          <p class="dw-muted">No transcript passages were available to review.</p>
        {/if}
      </div>
    {/if}

    {#if preview && !previewRequest && !previewError}
      <section class="review-section" aria-label="Saved moments">
        <h3 class="dw-with-icon"><AppIcon name="bookmark" size={16}/>Saved moments</h3>
        {#if momentError}<p class="dw-error" role="alert">{momentError}</p>{/if}
        {#if preview.savedMoments.length}
          <ul class="review-list">
            {#each preview.savedMoments as moment (`${moment.entryId}:${moment.id}`)}
              {@const listen = playLabel(moment)}
              {@const label = moment.label || moment.title}
              <li>
                <div class="moment-head"><h4>{label}</h4><span class="dw-muted">{calendarDayLabel(moment.day)}</span></div>
                {#if moment.label && moment.title !== label}<p class="dw-muted moment-recording">{moment.title}</p>{/if}
                <blockquote>{moment.quote}</blockquote>
                {#if moment.stale}<p class="dw-muted scope">The source has changed since you saved this moment.</p>{/if}
                <div class="actions">
                  <button type="button" class="dw-btn-secondary dw-btn-compact dw-with-icon" aria-label={`Open saved moment ${label}`} disabled={!connected} on:click={event => openMoment(event, moment)}><AppIcon name="bookmark" size={15}/>Open moment</button>
                  {#if listen}<button type="button" class="dw-text-btn dw-with-icon" aria-label={`${listen}, ${label}`} disabled={!connected} on:click={event => openMoment(event, moment, true)}><AppIcon name="play" size={15}/>{listen}</button>{/if}
                  <button type="button" class="dw-text-btn dw-with-icon" disabled={!connected} on:click={() => dispatch('addtothread', moment)}><AppIcon name="link" size={15}/>Add to thread</button>
                </div>
              </li>
            {/each}
          </ul>
        {:else}
          <p class="dw-muted">No saved moments from recordings in this range.</p>
        {/if}
        {#if preview.hasMoreMoments}<p class="dw-muted scope">Showing {preview.savedMoments.length} saved moments. Find the full list under Saved moments in the library.</p>{/if}
      </section>
    {/if}
  </div>
</section>

<style>
  .review-pane { display: flex; flex-direction: column; min-width: 0; min-height: 0; border: 1px solid var(--dw-border); border-radius: 8px; background: #121214; }
  .review-pane.panel-hidden { display: none; }
  .review-head { display: flex; align-items: center; flex-wrap: wrap; justify-content: space-between; gap: 6px 12px; padding: 8px 12px; border-bottom: 1px solid var(--dw-border); }
  .review-head h2 { margin: 0; font-size: 1rem; font-weight: 600; }
  .review-scroll { flex: 1; min-height: 0; overflow: auto; padding: clamp(12px, 2vw, 22px); overflow-wrap: anywhere; }
  .review-scroll > * { max-width: 68ch; }
  .review-scroll p { margin: 4px 0; line-height: 1.5; }
  fieldset { border: 0; margin: 0; padding: 0; min-width: 0; }
  legend { padding: 0; margin-bottom: 6px; font-size: .9375rem; font-weight: 600; }
  .dates { display: grid; grid-template-columns: repeat(2, minmax(0, 12rem)); gap: 8px 12px; }
  .dates label { display: grid; gap: 4px; min-width: 0; font-size: .8125rem; }
  .dates input { width: 100%; min-width: 0; font: inherit; color-scheme: dark; }
  .scope, .scope-count, .model, .coverage { font-size: .8125rem; }
  .scope-count { font-weight: 600; }
  .model { display: grid; justify-items: start; gap: 4px; margin-top: 8px; }
  .review-section { margin-top: 16px; border-top: 1px solid var(--dw-border); padding-top: 12px; }
  .review-section h3, .review-section h4 { margin: 0; font-size: .9375rem; font-weight: 600; }
  .coverage { margin: 16px 0 0; font-weight: 500; }
  .actions, .source, .source-meta, .moment-head { display: flex; flex-wrap: wrap; align-items: center; gap: 4px 8px; }
  .source { justify-content: space-between; padding: 6px 8px; margin-top: 5px; background: #ffffff08; border-radius: 5px; }
  .source-meta, .moment-head, .moment-recording { font-size: .8125rem; }
  .review-list { display: grid; gap: 10px; list-style: none; margin: 8px 0 0; padding: 0; }
  .review-list li + li { border-top: 1px solid var(--dw-border); padding-top: 10px; }
  .moment-head { justify-content: space-between; }
  blockquote { margin: 6px 0 8px; line-height: 1.4; }
  @media (max-width: 959px), (pointer: coarse) {
    .review-pane button, .dates input { min-height: 44px; }
    .dates input { font-size: 1rem; }
  }
  @media (max-width: 359px) {
    .dates { grid-template-columns: minmax(0, 1fr); }
  }
</style>
