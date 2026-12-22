<script>
  import { createEventDispatcher, onDestroy, onMount, tick } from 'svelte';
  import { JOURNAL_BRIEF_TITLE_LIMIT } from '../../../../src/shared/journalBrief.ts';
  import AppIcon from './AppIcon.svelte';
  import ThreadPicker from './ThreadPicker.svelte';
  import { entryPresentation } from '../entryPresentation.js';

  export let scope;
  export let title;
  export let scopeDetails = '';
  export let hidden = false;
  export let connected = false;
  export let canWiden = false;

  const dispatch = createEventDispatcher();
  const questionLimit = 500;
  let question = '';
  let answerQuestion = '';
  let questionInput;
  let answerHeading;
  let stopButton;
  let answer;
  let destination;
  let destinationRequest;
  let destinationError = '';
  let generation;
  let failure;
  let stopped = false;
  let sourcesOpen = false;
  let briefTarget = null;
  let saveBriefButton;
  let resumeAfterBrief = false;

  $: sourceById = new Map((answer?.sources || []).map((source, index) => [source.id, { ...source, number: index + 1 }]));
  $: previousAnswer = answer && (Boolean(generation) || Boolean(failure) || stopped || answerQuestion !== question.trim());
  $: briefClaims = answer?.status === 'answered' ? answer.claims.flatMap(claim => {
    const sourceIds = claim.sourceIds.filter(id => sourceById.has(id));
    return sourceIds.length ? [{ text: claim.text, sourceIds }] : [];
  }) : [];

  function dateLabel(source) {
    if (source.day) {
      const date = new Date(`${source.day}T12:00:00`);
      if (Number.isFinite(date.getTime())) return date.toLocaleDateString('en-US', {
        month: 'short', day: 'numeric', year: 'numeric',
      });
    }
    return entryPresentation({ jsonFile: source.file }).dateLabel;
  }

  function playLabel(reference) {
    if (!reference.audioRevision || !Number.isFinite(reference.start) || reference.start < 0
      || !['exact', 'estimated'].includes(reference.timing)) return '';
    const seconds = Math.floor(reference.start);
    const time = `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
    return `Play ${reference.timing === 'estimated' ? 'around ' : ''}${time}`;
  }

  async function inspectDestination() {
    destination = null;
    destinationError = '';
    destinationRequest?.abort();
    const request = destinationRequest = new AbortController();
    try {
      const response = await fetch('/notes/ask', { signal: request.signal });
      const body = await response.json();
      if (destinationRequest !== request) return;
      if (!response.ok || !body.model || !body.host) {
        destinationError = body.error || 'The answer model is unavailable.';
        return;
      }
      destination = { model: body.model, host: body.host };
    } catch {
      if (destinationRequest === request) destinationError = 'Could not check the answer model. Try again.';
    } finally {
      if (destinationRequest === request) destinationRequest = null;
    }
  }

  async function ask() {
    if (generation || !destination || !connected || !question.trim()) return;
    const request = generation = new AbortController();
    const submittedQuestion = question.trim();
    stopped = false;
    failure = null;
    await tick();
    if (generation !== request) return;
    stopButton?.focus({ preventScroll: true });
    try {
      const response = await fetch('/notes/ask', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        signal: request.signal,
        body: JSON.stringify({ question: submittedQuestion, scope, destination }),
      });
      const body = await response.json();
      if (generation !== request) return;
      if (!response.ok) {
        failure = { code: body.code, message: body.error || 'Could not answer this question.' };
        if (body.code === 'destination_changed') void inspectDestination();
      } else {
        answer = body;
        answerQuestion = submittedQuestion;
        sourcesOpen = false;
      }
    } catch {
      if (generation === request) failure = { message: 'Could not reach DictaWhisper. Try again.' };
    } finally {
      if (generation === request) {
        const restoreFocus = document.activeElement === stopButton;
        generation = null;
        await tick();
        if (restoreFocus && !hidden) (failure ? questionInput : answerHeading || questionInput)?.focus({ preventScroll: true });
      }
    }
  }

  async function stop() {
    const request = generation;
    generation = null;
    request?.abort();
    stopped = true;
    await tick();
    if (!hidden) questionInput?.focus({ preventScroll: true });
  }

  export function focusPanel() {
    const focus = resumeAfterBrief && !saveBriefButton?.disabled ? saveBriefButton : null;
    resumeAfterBrief = false;
    (focus || answerHeading || questionInput)?.focus({ preventScroll: true });
  }

  function openSource(source, play = false) {
    dispatch('source', { source, play });
  }

  function saveToThread(event) {
    const title = answerQuestion.replace(/\s+/gu, ' ').trim().slice(0, JOURNAL_BRIEF_TITLE_LIMIT)
      .replace(/[\uD800-\uDBFF]$/, '').trim() || 'Recording brief';
    briefTarget = { trigger: event.currentTarget, brief: { title, claims: briefClaims, sources: answer.sources } };
  }

  function openBrief(event) {
    resumeAfterBrief = true;
    dispatch('openbrief', event.detail);
  }

  onMount(() => { void inspectDestination(); });
  onDestroy(() => {
    const current = generation;
    const lookup = destinationRequest;
    generation = null;
    destinationRequest = null;
    current?.abort();
    lookup?.abort();
  });
</script>

{#snippet sourceActions(source, compact = false)}
  {@const listen = playLabel(source.reference)}
  <div class="source-actions">
    <button type="button" class="dw-btn-secondary dw-btn-compact dw-with-icon" aria-label={`Open source ${source.number}, ${source.title}`} on:click={() => openSource(source)}>
      <AppIcon name="transcript" size={15}/>{compact ? `Source ${source.number}${dateLabel(source) ? ' · ' + dateLabel(source) : ''}` : 'Open passage'}
    </button>
    {#if listen}
      <button type="button" class="dw-text-btn dw-with-icon" aria-label={`${listen}, source ${source.number}`} on:click={() => openSource(source, true)}><AppIcon name="play" size={15}/>{listen}</button>
    {/if}
  </div>
{/snippet}

<section class="ask-pane" class:panel-hidden={hidden} aria-label={title}>
  <header class="ask-head">
    <h2 class="dw-with-icon"><AppIcon name="sparkles"/>{title}</h2>
    <button type="button" class="dw-btn-secondary dw-btn-compact dw-with-icon" on:click={() => dispatch('close')}><AppIcon name="left" size={16}/>{scope.kind === 'results' ? 'Back to results' : 'Back to recording'}</button>
  </header>
  <div class="ask-scroll">
    <p class="ask-scope">{scopeDetails}</p>
    <div class="destination dw-muted">
      {#if destination}
        <p>Answer model · {destination.model} · {destination.host}</p>
        <p>The model receives your question and passages from this scope.</p>
      {:else if destinationRequest}
        <p role="status">Checking the answer model…</p>
      {:else if destinationError}
        <p role="alert">{destinationError}</p>
        <div class="source-actions">
          <button type="button" class="dw-text-btn" disabled={!connected} on:click={inspectDestination}>Check model again</button>
          <button type="button" class="dw-text-btn" on:click={() => dispatch('settings')}>Model settings</button>
        </div>
      {/if}
    </div>
    <form on:submit|preventDefault={ask}>
      <label class="question-label">Question
        <textarea class="dw-input" rows="2" maxlength={questionLimit} placeholder={scope.kind === 'results' ? 'What did I decide across these recordings?' : 'What did I decide in this recording?'} bind:this={questionInput} bind:value={question} readonly={Boolean(generation)}></textarea>
      </label>
      {#if question.length >= questionLimit - 50}<p class="dw-muted character-count">{question.length} / {questionLimit} characters</p>{/if}
      <div class="ask-actions">
        {#if generation}
          <button type="button" class="dw-btn-secondary dw-with-icon" bind:this={stopButton} on:click={stop}><AppIcon name="stop" size={16}/>Stop</button>
          <span class="dw-muted" role="status">Reviewing passages…</span>
        {:else}
          {#if failure?.code === 'stale_sources' && scope.passages?.length}
            <button type="button" class="dw-btn-secondary" on:click={() => dispatch('review')}>Review current transcript</button>
          {:else}
            <button type="submit" class="dw-btn-primary" disabled={!connected || !destination || !question.trim()}>{failure ? 'Try again' : 'Ask question'}</button>
          {/if}
          {#if stopped}<span class="dw-muted" role="status">Answer stopped.</span>{/if}
        {/if}
      </div>
    </form>
    {#if failure}
      <div class="ask-result">
        <p class="dw-error" role="alert">{failure.message}</p>
        {#if ['offline', 'destination_changed'].includes(failure.code)}<button type="button" class="dw-text-btn" on:click={() => dispatch('settings')}>Model settings</button>{/if}
      </div>
    {/if}
    {#if answer}
      <section class="ask-result" aria-label={previousAnswer ? 'Previous answer' : 'Answer'}>
        <div class="answer-title">
          <h3 bind:this={answerHeading} tabindex="-1">{previousAnswer ? 'Previous answer' : 'Answer'}</h3>
          {#if briefClaims.length}
            <button type="button" class="dw-btn-secondary dw-btn-compact dw-with-icon" bind:this={saveBriefButton} disabled={!connected || Boolean(generation)} on:click={saveToThread}>
              <AppIcon name="bookmark" size={16}/>Save to thread
            </button>
          {/if}
        </div>
        {#if previousAnswer}<p class="dw-muted evidence-count">{answerQuestion}</p>{/if}
        {#if answer.passageCount > 0}
          <p class="dw-muted evidence-count">Reviewed {answer.passageCount} {answer.passageCount === 1 ? 'passage' : 'passages'} from {answer.reviewedEntryCount} {answer.reviewedEntryCount === 1 ? 'recording' : 'recordings'}{scope.kind === 'results' && answer.entryCount > answer.reviewedEntryCount ? ` · ${answer.entryCount} matches in scope` : ''}{answer.narrowed && !scope.passages?.length ? ' · Limited passage coverage' : ''}</p>
        {/if}
        {#if answer.status === 'insufficient'}
          <p>I couldn’t find that in {scope.kind === 'results' ? 'these recordings' : scope.passages?.length ? 'the selected passages' : 'this recording'}.</p>
          {#if canWiden}<button type="button" class="dw-btn-secondary dw-btn-compact" on:click={() => dispatch('widen')}>Search a wider date range</button>{/if}
        {:else}
          <ol class="claims">
            {#each answer.claims as claim}
              <li>
                <p>{claim.text}</p>
                <div class="claim-sources">
                  {#each claim.sourceIds as id}
                    {@const source = sourceById.get(id)}
                    {#if source}{@render sourceActions(source, true)}{/if}
                  {/each}
                </div>
              </li>
            {/each}
          </ol>
        {/if}
        {#if sourceById.size}
          <details bind:open={sourcesOpen} class="ask-sources dw-disclosure">
            <summary>Sources · {sourceById.size}</summary>
            <ol>
              {#each [...sourceById.values()] as source (source.id)}
                <li>
                  <h4>{source.number}. {source.title}</h4>
                  <p class="dw-muted">{[dateLabel(source), source.reference.source === 'original' ? 'Original' : 'Readable'].filter(Boolean).join(' · ')}</p>
                  <blockquote>{source.reference.quote}</blockquote>
                  {@render sourceActions(source)}
                </li>
              {/each}
            </ol>
          </details>
        {/if}
      </section>
    {/if}
  </div>
</section>

<ThreadPicker bind:target={briefTarget} {connected} headingId="ask-brief-picker-heading"
  on:saved={event => dispatch('briefsaved', event.detail)} on:openthread={openBrief}/>

<style>
  .ask-pane { display: flex; flex-direction: column; min-width: 0; min-height: 0; border: 1px solid var(--dw-border); border-radius: 8px; background: #121214; }
  .ask-pane.panel-hidden { display: none; }
  .ask-head { display: flex; align-items: center; flex-wrap: wrap; justify-content: space-between; gap: 6px 12px; padding: 8px 12px; border-bottom: 1px solid var(--dw-border); }
  .ask-head h2 { font-size: 1rem; font-weight: 600; }
  .ask-scroll { flex: 1; min-height: 0; overflow: auto; padding: clamp(12px, 2vw, 22px); overflow-wrap: anywhere; }
  .ask-scroll > * { max-width: 68ch; }
  .ask-scope { line-height: 1.5; font-size: .9rem; font-weight: 600; }
  .destination { margin: 4px 0 14px; line-height: 1.5; font-size: .8125rem; }
  .question-label { display: grid; gap: 4px; font-weight: 600; font-size: .875rem; }
  textarea { min-height: 3.5rem; width: 100%; resize: vertical; font: inherit; font-weight: 400; }
  .character-count { margin: 3px 0 0; font-size: .75rem; }
  .ask-actions, .source-actions, .claim-sources { display: flex; flex-wrap: wrap; align-items: center; gap: 6px 8px; }
  .ask-actions { margin-top: 8px; font-size: .85rem; }
  .ask-result { margin-top: 18px; border-top: 1px solid var(--dw-border); padding-top: 12px; line-height: 1.55; }
  .ask-result h3, .ask-result h4 { font-weight: 600; margin: 0; }
  .answer-title { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 6px 12px; }
  .evidence-count { margin: 0 0 8px; font-size: .8125rem; }
  .claims, .ask-sources ol { display: grid; list-style: none; padding: 0; margin: 8px 0; gap: 12px; }
  .claims li > p { margin: 0 0 4px; }
  .ask-sources { margin-top: 12px; }
  .ask-sources li { border-left: 2px solid var(--dw-border); padding-left: 12px; }
  .ask-sources li > p { margin: 0; font-size: .8125rem; }
  blockquote { margin: 4px 0 8px; white-space: pre-line; }
  @media (max-width: 959px), (pointer: coarse) {
    .ask-pane button { min-height: 44px; }
    textarea { font-size: 1rem; }
  }
</style>
