<script>
  import { createEventDispatcher } from 'svelte';
  import AppIcon from './AppIcon.svelte';

  export let open = false;
  export let items = [];
  export let connected = false;
  export let loading = false;
  export let hasMore = false;
  export let error = '';
  export let busy = '';
  export let message = '';

  const dispatch = createEventDispatcher();
  let panel;

  function clock(seconds) {
    const time = Math.floor(seconds);
    return `${Math.floor(time / 60)}:${String(time % 60).padStart(2, '0')}`;
  }

  function key(moment) { return `${moment.entryId}:${moment.id}`; }

  export function focusMoment(id, play = false) {
    const row = [...(panel?.querySelectorAll('[data-moment]') || [])]
      .find(element => element.dataset.moment === id);
    const button = (play ? row?.querySelector('[data-play-moment]') : null)
      || row?.querySelector('button')
      || panel?.querySelector('summary');
    button?.focus({ preventScroll: true });
    return Boolean(button);
  }
</script>

<details bind:this={panel} bind:open on:toggle={event => { if (event.currentTarget.open) dispatch('load'); }}>
  <summary class="dw-with-icon"><AppIcon name="bookmark" size={16}/>Saved moments
    <span class="chevron" aria-hidden="true"><AppIcon name="chevron" size={14}/></span>
  </summary>
  {#if loading && !items.length}<p class="dw-muted" role="status">Loading saved moments…</p>
  {:else if error}<p class="dw-error" role="alert">{error} <button class="dw-text-btn" on:click={() => dispatch('load')}>Retry</button></p>
  {:else if !items.length}<p class="dw-muted">Save a passage from any transcript to find it here.</p>{/if}
  {#if message}<p class="dw-muted" role="status">{message}</p>{/if}
  {#if items.length}
    <ul>
      {#each items as moment (key(moment))}
        <li data-moment={key(moment)} aria-busy={busy === key(moment)}>
          <button class="moment-title dw-text-btn" disabled={!connected || Boolean(busy)} on:click={() => dispatch('openmoment', { moment, play: false })}>{moment.label || moment.title || 'Recording'}</button>
          {#if moment.label && moment.title}<span class="dw-muted recording-title">{moment.title}</span>{/if}
          <p class="quote">{moment.quote}</p>
          {#if moment.textStale}<p class="dw-muted">Earlier transcript</p>{/if}
          {#if moment.audioStale}<p class="dw-muted">Original audio unavailable or changed</p>{/if}
          <div class="actions">
            {#if Number.isFinite(moment.start) && moment.timing !== 'unavailable' && !moment.audioStale}
              <button class="dw-text-btn dw-with-icon" data-play-moment disabled={!connected || Boolean(busy)} on:click={() => dispatch('openmoment', { moment, play: true })}><AppIcon name="play" size={14}/>{moment.timing === 'estimated' ? 'Play around ' : 'Play '}{clock(moment.start)}</button>
            {/if}
            <button class="dw-text-btn dw-with-icon" disabled={!connected || Boolean(busy)} on:click={() => dispatch('followup', moment)}><AppIcon name="mic" size={14}/>Record follow-up</button>
            <button class="dw-text-btn dw-with-icon" disabled={!connected || Boolean(busy)} on:click={() => dispatch('addtothread', moment)}><AppIcon name="link" size={14}/>Add to thread</button>
            <button class="dw-text-btn" aria-label={`Remove saved moment from ${moment.label || moment.title || 'recording'}`} disabled={!connected || Boolean(busy)} on:click={() => dispatch('remove', moment)}>Remove</button>
          </div>
        </li>
      {/each}
    </ul>
  {/if}
  {#if hasMore}<button class="dw-text-btn" disabled={loading} on:click={() => dispatch('more')}>{loading ? 'Loading…' : 'More saved moments'}</button>{/if}
</details>

<style>
  details { padding: 4px 0; }
  summary { min-height: 36px; cursor: pointer; list-style: none; font-size: .875rem; }
  summary::-webkit-details-marker { display: none; }
  .chevron { margin-left: auto; color: var(--dw-text-muted); }
  details[open] .chevron { transform: rotate(90deg); }
  ul { list-style: none; margin: 0; padding: 0; }
  li { border-top: 1px solid var(--dw-border); padding: 7px 0; overflow-wrap: anywhere; }
  .moment-title { font-weight: 600; text-align: left; max-width: 100%; }
  .recording-title, p { display: block; font-size: .8125rem; margin: 2px 0; }
  .quote { display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 3; overflow: hidden; }
  .actions { display: flex; flex-wrap: wrap; gap: 6px; align-items: center; }
  @media (max-width: 959px), (pointer: coarse) {
    summary, button { min-height: 44px; }
  }
</style>
