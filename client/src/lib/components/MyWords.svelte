<script>
  import { createEventDispatcher, onMount, tick } from 'svelte';
  import AppIcon from './AppIcon.svelte';
  import { MY_WORD_LENGTH_LIMIT } from '../../../../src/shared/myWords.ts';

  export let connected = false;
  export let suggestion = null;

  const dispatch = createEventDispatcher();
  const endpoint = '/settings/my-words';
  let snapshot;
  let field, addButton;
  let editing = false, editingId = '', spelling = '', aliases = '', sourceExcerpt = '';
  let loading = false, saving = false, error = '', message = '';
  let seenSuggestion;

  $: if (suggestion && seenSuggestion !== suggestion) {
    seenSuggestion = suggestion;
    edit(null, suggestion);
  }

  async function read(body) {
    const options = body === undefined ? { cache: 'no-store' } : {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    };
    const response = await fetch(endpoint, options);
    const data = await response.json();
    if (!response.ok) throw Object.assign(new Error(data.error || 'My Words is unavailable. Try again.'), { status: response.status });
    return data;
  }

  async function reload() {
    if (loading) return;
    loading = true;
    error = '';
    try {
      snapshot = await read();
      if (editing && sourceExcerpt) { await tick(); field?.focus(); }
    } catch (failure) {
      error = failure.message || 'Could not load My Words.';
    } finally {
      loading = false;
    }
  }

  async function edit(entry, fromPassage) {
    editing = true;
    editingId = entry?.id || '';
    spelling = entry?.spelling || '';
    aliases = entry?.aliases.join('\n') || fromPassage?.alias || '';
    sourceExcerpt = fromPassage?.excerpt || '';
    error = '';
    message = '';
    await tick();
    field?.focus();
  }

  async function closeEditor() {
    editing = false;
    error = '';
    await tick();
    addButton?.focus();
  }

  async function update(action, entry) {
    if (!snapshot || !connected || saving) return;
    const payload = action === 'remove'
      ? { action, revision: snapshot.revision, id: entry.id }
      : { action, revision: snapshot.revision, word: {
        id: editingId || undefined, spelling: spelling.trim(),
        aliases: aliases.split(/\r?\n/).map(value => value.trim()).filter(Boolean),
      } };
    const name = action === 'remove' ? entry.spelling : payload.word.spelling;
    error = '';
    message = '';
    saving = true;
    try {
      snapshot = await read(payload);
      dispatch('change');
      if (action === 'save' || editingId === entry?.id) await closeEditor();
      else if (!editing) { await tick(); addButton?.focus(); }
      message = action === 'remove' ? `Removed ${name}.` : `Saved ${name}.`;
    } catch (failure) {
      error = failure.message || 'Could not update My Words.';
      if (failure.status === 409) {
        try { snapshot = await read(); } catch { /* Keep the edited fields available. */ }
      }
    } finally {
      saving = false;
    }
  }

  onMount(reload);
</script>

<p>Add preferred spellings for names and terms you use. Other spellings help word search find how they appeared in past transcripts. Whisper uses a short list of preferred spellings as hints for future transcriptions.</p>
{#if loading && !snapshot}<p class="dw-muted" role="status">Loading My Words…</p>{/if}
{#if error}<p class="dw-error" role="alert">{error} {#if !snapshot}<button class="dw-text-btn" on:click={reload}>Retry</button>{/if}</p>{/if}
{#if message}<p class="dw-status dw-tone-success" role="status">{message}</p>{/if}
{#if snapshot}
  {#if editing}
    <form class="word-editor" aria-label={editingId ? 'Edit word' : 'Add word'} on:submit|preventDefault={() => update('save')}>
      {#if sourceExcerpt}<blockquote class="dw-muted">{sourceExcerpt}</blockquote>{/if}
      <label>Preferred spelling<input bind:this={field} bind:value={spelling} class="dw-input" autocomplete="off" spellcheck="false" maxlength={MY_WORD_LENGTH_LIMIT} required readonly={saving}/></label>
      <label>Other spellings <span class="dw-muted">(optional, one per line)</span><textarea bind:value={aliases} class="dw-input" rows="3" spellcheck="false" readonly={saving}></textarea></label>
      <div class="word-actions"><button class="dw-btn-primary" disabled={!connected || saving || !spelling.trim()}>{saving ? 'Saving…' : 'Save word'}</button><button type="button" class="dw-btn-secondary" disabled={saving} on:click={closeEditor}>Cancel</button></div>
    </form>
  {:else}
    <button type="button" bind:this={addButton} class="dw-btn-primary dw-with-icon" disabled={!connected || saving} on:click={() => edit(null)}><AppIcon name="rename" size={16}/>Add a word</button>
  {/if}
  {#if snapshot.entries.length}
    <ul class="word-list" aria-label="Saved spellings">
      {#each snapshot.entries as entry (entry.id)}
        <li>
          <div><strong>{entry.spelling}</strong>{#if entry.aliases.length}<p class="dw-muted">{entry.aliases.join(' · ')}</p>{/if}</div>
          <div class="word-actions">
            <button type="button" class="dw-btn-secondary dw-btn-compact" aria-label={`Edit ${entry.spelling}`} disabled={!connected || saving} on:click={() => edit(entry)}>Edit</button>
            <button type="button" class="dw-text-btn" aria-label={`Remove ${entry.spelling}`} disabled={!connected || saving} on:click={() => update('remove', entry)}>Remove</button>
          </div>
        </li>
      {/each}
    </ul>
  {:else if !editing}<p class="dw-muted">No saved spellings yet.</p>{/if}
{/if}

<style>
  .word-editor { display:grid; gap:10px; padding:12px; border:1px solid var(--dw-border); border-radius:8px; max-width:36rem; }
  .word-editor label { display:grid; gap:4px; }
  .word-editor blockquote { margin:0; padding-inline-start:10px; border-inline-start:2px solid var(--dw-border); overflow-wrap:anywhere; }
  .word-actions { display:flex; flex-wrap:wrap; gap:8px; align-items:center; }
  .word-list { list-style:none; padding:0; margin:0; max-width:44rem; }
  .word-list li { display:flex; flex-wrap:wrap; justify-content:space-between; align-items:center; gap:8px; padding:8px 0; border-bottom:1px solid var(--dw-border); overflow-wrap:anywhere; }
  .word-list p { margin:2px 0 0; }
  @media (max-width: 959px), (pointer: coarse) { button { min-height:44px; } }
</style>
