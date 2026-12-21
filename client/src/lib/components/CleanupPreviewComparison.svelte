<script>
  import { onDestroy, onMount, tick } from 'svelte';
  import AppIcon from './AppIcon.svelte';

  export let comparison;

  const issueLabels = {
    names: 'Names', amounts: 'Amounts and numbers', dates: 'Dates',
    negation: 'Negation and uncertainty', omission: 'Possible omission',
  };
  let side = 'candidate', originalOpen = false, audio, audioError = '', originalPane, highlighted = -1;
  $: audioUrl = comparison.audioRevision
    ? `/audio?${new URLSearchParams({ file: comparison.file, rev: comparison.audioRevision })}`
    : '';
  $: if (audioUrl) audioError = '';
  $: originalParagraphs = splitParagraphs(comparison.original);

  function splitParagraphs(text) {
    return String(text || '').split(/\r?\n\s*\r?\n/).map(part => part.trim()).filter(Boolean);
  }

  const normalize = text => String(text || '').replace(/\s+/g, ' ').trim().toLocaleLowerCase();

  function excerptAnchor(paragraphs, excerpt) {
    const needle = normalize(excerpt);
    return needle.length >= 8 ? paragraphs.findIndex(paragraph => normalize(paragraph).includes(needle)) : -1;
  }

  async function checkOriginal(index) {
    chooseSide('original');
    highlighted = index;
    await tick();
    originalPane?.focus({ preventScroll: true });
    originalPane?.querySelector('[data-highlighted]')?.scrollIntoView({ block: 'nearest' });
  }

  function timeLabel(ms) {
    if (!Number.isFinite(ms) || ms < 0) return '';
    const seconds = Math.round(ms / 1000);
    return seconds < 60 ? `${seconds}s` : `${Math.floor(seconds / 60)}m ${seconds % 60}s`;
  }

  function chooseSide(next) {
    side = next;
    originalOpen = next === 'original';
  }

  onMount(() => {
    const pause = () => audio?.pause();
    window.addEventListener('dw-recording-started', pause);
    return () => window.removeEventListener('dw-recording-started', pause);
  });
  onDestroy(() => audio?.pause());
</script>

{#snippet paragraphs(text)}
  {#each splitParagraphs(text) as paragraph}
    <p>{paragraph}</p>
  {/each}
{/snippet}

<div class="review-bar">
  <section aria-label="Recording audio">
    <h3 class="dw-with-icon"><AppIcon name="waveform" size={16}/>Recording audio</h3>
    {#if audioUrl && !audioError}
      <audio bind:this={audio} controls preload="none" src={audioUrl} on:error={() => audioError = 'This audio could not be played. Refresh to check its current version.'}></audio>
    {:else}
      <p class="dw-muted">{audioError || 'Audio is unavailable for this recording.'}</p>
    {/if}
  </section>
  <div class="review-info">
    {#if comparison.issues?.length}
      <details class="review-issues">
        <summary class="dw-with-icon">
          <AppIcon name="attention" size={17}/>{comparison.issues.length} {comparison.issues.length === 1 ? 'place' : 'places'} to check
        </summary>
        <ul>
          {#each comparison.issues as issue}
            {@const reference = excerptAnchor(originalParagraphs, issue.excerpt)}
            <li><strong>{issueLabels[issue.kind] || 'Review'}</strong><p>{issue.message}</p>
              {#if issue.excerpt}<blockquote>{issue.excerpt}</blockquote>{/if}
              {#if reference >= 0}<button type="button" class="dw-text-btn dw-with-icon" on:click={() => checkOriginal(reference)}><AppIcon name="search" size={15}/>Show excerpt in Original</button>{/if}
            </li>
          {/each}
        </ul>
      </details>
    {:else}
      <p class="dw-muted">No automatic flags. Listen back if a passage looks unclear.</p>
    {/if}
    <p class="dw-muted">{[comparison.destination?.model, comparison.destination?.host, timeLabel(comparison.elapsedMs)].filter(Boolean).join(' · ')}</p>
  </div>
</div>

<div class="view-tools">
  <div class="dw-segmented desktop-switch" role="group" aria-label="Comparison transcript view">
    <button type="button" aria-pressed={!originalOpen} class:is-on={!originalOpen} on:click={() => chooseSide('candidate')}>Side by side</button>
    <button type="button" aria-pressed={originalOpen} class:is-on={originalOpen} on:click={() => chooseSide('original')}>Original</button>
  </div>
  <div class="dw-segmented narrow-switch" role="group" aria-label="Comparison transcript view">
    <button type="button" aria-pressed={side === 'current'} class:is-on={side === 'current'} on:click={() => chooseSide('current')}>Current</button>
    <button type="button" aria-pressed={side === 'candidate'} class:is-on={side === 'candidate'} on:click={() => chooseSide('candidate')}>Preview</button>
    <button type="button" aria-pressed={side === 'original'} class:is-on={side === 'original'} on:click={() => chooseSide('original')}>Original</button>
  </div>
</div>

{#if originalOpen}
  <section class="original" aria-label="Original transcript">
    <h3>Original transcript</h3>
    <!-- svelte-ignore a11y_no_noninteractive_tabindex (The scroll pane needs keyboard access.) -->
    <div class="reading" role="region" aria-label="Original transcript text" tabindex="0" bind:this={originalPane}>
      {#each originalParagraphs as paragraph, index}<p data-highlighted={highlighted === index ? '' : undefined}>{paragraph}</p>{/each}
    </div>
  </section>
{:else}
  <div class="parallel">
    <section class:narrow-hide={side !== 'current'} aria-label="Current Readable">
      <header><h3>Current Readable</h3>{#if comparison.currentModel || comparison.currentHost}<p class="dw-muted model">{[comparison.currentModel, comparison.currentHost].filter(Boolean).join(' · ')}</p>{/if}</header>
      <!-- svelte-ignore a11y_no_noninteractive_tabindex (The scroll pane needs keyboard access.) -->
      <div class="reading" role="region" aria-label="Current Readable text" tabindex="0">
        {#if comparison.current}{@render paragraphs(comparison.current)}{:else}<p class="dw-muted">This recording has no saved Readable transcript.</p>{/if}
      </div>
    </section>
    <section class:narrow-hide={side !== 'candidate'} aria-label="Cleanup preview">
      <header><h3>Cleanup preview</h3><p class="dw-muted model">{comparison.destination?.model || ''}</p></header>
      <!-- svelte-ignore a11y_no_noninteractive_tabindex (The scroll pane needs keyboard access.) -->
      <div class="reading candidate" role="region" aria-label="Cleanup preview text" tabindex="0">
        {@render paragraphs(comparison.candidate)}
      </div>
    </section>
  </div>
{/if}

<style>
  .review-bar { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); gap: 12px 20px; margin-bottom: 12px; }
  .review-bar h3 { margin: 0; }
  audio { display: block; width: 100%; height: 44px; margin-top: 5px; }
  h3 { font-weight: 600; font-size: .95rem; }
  .review-info p { margin: 4px 0 0; font-size: .8125rem; overflow-wrap: anywhere; }
  .review-issues { padding: 4px 10px; border: 1px solid var(--dw-border); border-radius: 8px; background: rgb(231 182 87 / .09); }
  .review-issues summary { display: list-item; cursor: pointer; font-weight: 600; color: var(--dw-accent-bright); padding-block: 5px; }
  .review-issues summary :global(svg) { margin-inline: 4px; }
  .review-issues ul { margin: 4px 0 8px; padding-left: 20px; }
  .review-issues li { margin-top: 6px; overflow-wrap: anywhere; }
  blockquote { margin: 4px 0 8px; padding-inline-start: 8px; border-left: 2px solid var(--dw-border); color: var(--dw-text-muted); }
  .view-tools { margin-bottom: 8px; }
  .narrow-switch { display: none; }
  .parallel { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 12px; }
  .parallel section { min-width: 0; }
  header { display: flex; align-items: baseline; flex-wrap: wrap; gap: 4px 8px; min-height: 27px; }
  .original h3 { margin: 0 0 6px; }
  .model { margin: 0; font-size: .75rem; overflow-wrap: anywhere; }
  .reading { width: 100%; padding: 12px 14px; border: 1px solid var(--dw-border); border-radius: 8px; background: var(--dw-surface-raised); min-height: 140px; max-height: clamp(175px, 40dvh, 450px); overflow: auto; scrollbar-gutter: stable; }
  .reading.candidate { border-color: var(--dw-accent); }
  .reading p { margin: 0; line-height: 1.57; white-space: pre-wrap; overflow-wrap: anywhere; }
  .reading p + p { margin-top: .9em; }
  .reading p[data-highlighted] { background: rgb(231 182 87 / .13); outline: 1px solid var(--dw-accent); border-radius: 3px; }
  .reading:focus-visible { outline: 2px solid var(--dw-focus); outline-offset: 2px; }
  @media (max-width: 700px) {
    .review-bar, .parallel { grid-template-columns: minmax(0, 1fr); }
    .desktop-switch, .narrow-hide { display: none; }
    .narrow-switch { display: inline-flex; }
    .narrow-switch button, .review-issues summary { min-height: 44px; }
    .reading { max-height: none; }
  }
</style>
