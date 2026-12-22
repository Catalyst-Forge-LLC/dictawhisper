<script>
  import AppIcon from './AppIcon.svelte';
  import { onMount, onDestroy, tick, createEventDispatcher } from 'svelte';
  import { inboxPath, isFilenameQuery, parseCueHash, parseInboxUrl, tightenFilenameHits } from '../inboxUrl.js';
  import { parseMayDoSourceParams } from '../../../../src/shared/mayDoSource.ts';
  import { adjacentEntry, chooseCalendarDate, chooseCustomDate, clearOptionalFilters, createWorkspaceSession, MAY_DO_STATUSES, scopeOf, workspaceKey } from '../workspaceState.js';
  import { displayName } from '../markPreview.js';
  import NoteList from './NoteList.svelte';
  import OrganizationDialog from './OrganizationDialog.svelte';
  let organizationFile='', organizationMode='date', trashUndo=null, trashTimer, trashBusy=false;
  const removalReceipts=new Map();
  onDestroy(()=>{clearTimeout(trashTimer);clearTimeout(tagTimer);});
  let tagUndo=null, tagTimer, tagBusy=false;
  import NoteCard from './NoteCard.svelte';
  import LibraryRail from './LibraryRail.svelte';
  import DateNavigation from './DateNavigation.svelte';
  import { MONTHS, calendarDayLabel, initialReviewRange, selectedCalendarDay } from '../calendar.js';
  import EntryListPane from './EntryListPane.svelte';
  import PendingEntry from './PendingEntry.svelte';
  import EntryReader from './EntryReader.svelte';
  import JournalAsk from './JournalAsk.svelte';
  import JournalReview from './JournalReview.svelte';
  import JournalThreads from './JournalThreads.svelte';
  import ThreadPicker from './ThreadPicker.svelte';
  import MayDoWorklist from './MayDoWorklist.svelte';
  import SavedMoments from './SavedMoments.svelte';
  import FollowUpSource from './FollowUpSource.svelte';
  import { entryPresentation } from '../entryPresentation.js';
  import { passageSearchNotice } from '../passageSearchPresentation.js';

  const dispatch = createEventDispatcher();
  export let mayDoJob = null;
  export let transcriptions = [];
  export let socket;
  export let connected = false;
  export let activityItems = [];
  export let activityReady = false;
  export let entryIntent = null;
  export let passageSettingsVersion = 0;
  let handledIntent=0, reconcilingPending=false, reconciledVersion='', pendingItem=null;
  export let noteFilter = 'all';

  let selectedFile = '';
  let noteCache = {};
  let noteList;
  let entryScroll;
  let searchInput;
  let detailHeading;
  let filterButton;
  let restoringReader = false;
  let readerState = { tab: 'transcript', scroll: 0, time: 0 };
  let session = createWorkspaceSession();
  let returnFocusFile = '';
  let returnFocusPlay = false;
  let returnMoment = null;
  let committedKey = '';
  let requestBusy = false;
  let searchController;
  let browseController;
  let historyReplay = false;
  let navigationRequest = 0;
  let incomingMayDo = null;
  let incomingMayDoRequest;
  let incomingMayDoMessage = '';
  let incomingMayDoError = '';
  let browseSort = '';
  let wasSearching = false;
  let compactMedia;
  let pendingAnchor = null;
  let showRaw = {};
  let mayDoFilter = '';
  let mayDoStatuses = [];
  let folderFilter = '';
  let detailLoading = false;
  let detailError = '';
  let detailRequest = 0;
  let detailScroll;
  let libraryView = 'library';
  export let navigationOpen = false;
  let filtersOpen = false;
  let tagSearch = '';
  let browseRequest = 0;
  let filterRequest = 0;
  let browseBusy = false;
  let selectedTags = [];
  let showSingletons = false;
  let showAllFrequent = false;
  let searchQuery = '';
  let filterYear = '';
  let filterMonth = '';
  let since = '';
  let until = '';
  let sortChoice = '';
  let modeChoice = '';
  let starredOnly = false;
  let inboxError = '';
  let indexReady = false;
  let indexing = false;
  let pagedIndex = false;
  let remoteHits = null;
  let entryPage = null;
  let pagePassageSettingsVersion = 0;
  let pageParams = '';
  let moreBusy = false;
  let cursorExpired = false;
  let moreError = '';
  let moreController;
  let pagingComplete;
  let moreRequest = 0;
  let landCue = null;
  let selectedPassage = null;
  let reviewCorrectionRequest = null;
  let correctionReviewSequence = 0;
  let passageRequest = null;
  let selectedMoment = null;
  let askSession = null;
  let askPanel;
  let askSequence = 0;
  let reviewSession = null;
  let reviewPanel;
  let reviewSourceFile = '';
  let reviewShortcut;
  let overlay = '';
  let threadSession = null;
  let threadsPanel;
  let threadShortcut;
  let threadId = '';
  let threadsVersion = 0;
  let threadTarget = null;
  let threadSourceFile = '';
  let relatedSource = null;
  let mayDoPresentation = 'actions';
  let worklistMounted = false;
  let worklistPanel;
  let worklistVersion = 0;
  let worklistSource = false;
  let worklistScroll = 0;
  let savedMoments;
  let momentsOpen = false;
  let moments = [];
  let momentCursor = '';
  let momentsLoading = false;
  let momentsError = '';
  let momentsMessage = '';
  let momentBusy = '';
  let momentsRequest = 0;
  let searchTimer;
  let lastSearchKey = '';
  let lastBrowseKey = '';
  let tagRows = [];
  let yearCounts = [];
  let noteBusy = {};
  let journalMeta = null;
  let applyingUrl = false;
  const TAG_CLOUD_CAP = 12;

  function folderOf(jsonFile) {
    const norm = String(jsonFile || '').replace(/\\/g, '/');
    if (/\/_holding(?:\/|$)/i.test(norm)) return { year: null, month: null, key: 'holding' };
    if (/\/_unfiled(?:\/|$)/i.test(norm)) return { year: null, month: null, key: 'unfiled' };
    const inPath = norm.match(/\/(\d{4})\/(\d{2})(?:\/|$)/);
    if (inPath) return { year: inPath[1], month: inPath[2], key: `${inPath[1]}-${inPath[2]}` };
    const base = norm.split('/').pop() || '';
    const inName = base.match(/^(\d{4})-(\d{2})-\d{2}/);
    if (inName) return { year: inName[1], month: inName[2], key: `${inName[1]}-${inName[2]}` };
    return { year: null, month: null, key: 'other' };
  }

  function groupLabel(group) {
    if (group.key === 'holding') return 'Holding';
    if (group.key === 'unfiled') return 'Unfiled';
    if (group.key === 'other') return 'Other';
    const monthName = MONTHS[Number(group.month) - 1] || group.month;
    return `${monthName} ${group.year}`;
  }

  function tagsOf(item) {
    const tags = item.transcriptionJson?.tags;
    return Array.isArray(tags) ? tags.map((tag) => String(tag).trim()).filter(Boolean) : [];
  }

  function groupTranscriptions(list) {
    const map = new Map();
    for (const item of list) {
      const folder = folderOf(item.jsonFile);
      if (!map.has(folder.key)) map.set(folder.key, { ...folder, items: [] });
      map.get(folder.key).items.push(item);
    }
    for (const group of map.values()) {
      group.items.sort((a, b) => displayName(b.jsonFile).localeCompare(displayName(a.jsonFile)));
    }
    const specialKeys = new Set(['holding', 'unfiled', 'other']);
    const dated = [...map.values()].filter((group) => !specialKeys.has(group.key));
    dated.sort((a, b) => b.key.localeCompare(a.key));
    const special = ['holding', 'unfiled', 'other'].map((key) => map.get(key)).filter(Boolean);
    return [...special.filter((group) => group.key !== 'other'), ...dated, ...special.filter((group) => group.key === 'other')];
  }

  function buildTagCloud(list) {
    const counts = new Map();
    for (const item of list) {
      for (const tag of tagsOf(item)) {
        counts.set(tag, (counts.get(tag) || 0) + 1);
      }
    }
    const max = Math.max(1, ...counts.values());
    return [...counts.entries()]
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
      .map(([tag, count]) => ({
        tag,
        count,
        size: `${0.8 + (count / max) * 0.7}rem`,
      }));
  }

  function toggleTag(tag) {
    selectedTags = selectedTags.includes(tag)
      ? selectedTags.filter((item) => item !== tag)
      : [...selectedTags, tag];
  }

  async function postJson(url, body) {
    const response = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) { const error = new Error(data.error || `request failed (${response.status})`); error.code = data.code; throw error; }
    return data;
  }

  function noteFromHit(hit) {
    if (hit?.transcriptionJson && !hit.transcriptionJson._partial) return hit;
    const json = hit.transcriptionJson || {};
    return {
      jsonFile: hit.jsonFile,
      basename: hit.basename || displayName(hit.jsonFile),
      day: hit.day || json.day || '',
      snippet: hit.snippet || json.snippet || '',
      cue: hit.cue ?? json.cue ?? null,
      evidence: hit.evidence,
      transcriptionJson: {
        entryId: hit.entryId || json.entryId,
        displayTitle: hit.displayTitle || json.displayTitle,
        tags: hit.tags || json.tags || [],
        preview: hit.preview || json.preview || '',
        hasCleaned: hit.hasCleaned ?? json.hasCleaned,
        audioError: hit.audioError || json.audioError || null,
        mayDoActiveCount: hit.mayDoActiveCount ?? json.mayDoActiveCount ?? 0,
        mayDoCount: hit.mayDoCount ?? json.mayDoCount ?? json.mayDos?.length ?? 0,
        mayDoTotalCount: hit.mayDoTotalCount ?? json.mayDoTotalCount ?? hit.mayDoCount ?? json.mayDoCount ?? 0,
        mayDoStatusCounts: hit.mayDoStatusCounts ?? json.mayDoStatusCounts,
        mayDoStatuses: hit.mayDoStatuses || json.mayDoStatuses || [],
        starred: Boolean(hit.starred ?? json.starred),
        _partial: json._partial !== false,
        ...json,
        tags: hit.tags || json.tags || [],
        starred: Boolean(hit.starred ?? json.starred),
      },
    };
  }

  function mergeNotes(notes, { replace = false } = {}) {
    const incoming = (notes || []).map(noteFromHit).map(note => {
      const cached = noteCache[note.jsonFile];
      return cached ? { ...note, ...cached, day: note.day || cached.day } : note;
    });
    if (replace) {
      transcriptions = incoming;
      return;
    }
    const map = new Map(transcriptions.map((note) => [note.jsonFile, note]));
    for (const note of incoming) {
      const current = map.get(note.jsonFile);
      if (current?.transcriptionJson && !current.transcriptionJson._partial && note.transcriptionJson?._partial) {
        continue;
      }
      map.set(note.jsonFile, note);
    }
    transcriptions = [...map.values()];
  }

  async function fetchJson(url, signal) {
    const response = await fetch(url, { signal });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) { const error = new Error(data.error || `request failed (${response.status})`); error.code = data.code; throw error; }
    return data;
  }

  function momentKey(moment) { return `${moment.entryId}:${moment.id}`; }

  async function loadMoments(append = false) {
    if (append && (momentsLoading || !momentCursor)) return;
    const request = ++momentsRequest;
    momentsLoading = true;
    momentsError = '';
    const suffix = append ? `&cursor=${encodeURIComponent(momentCursor)}` : '';
    try {
      const data = await fetchJson(`/notes/moments?limit=20${suffix}`);
      if (request !== momentsRequest) return;
      if (!Array.isArray(data.items)) throw new Error('Saved moments are unavailable. Restart DictaWhisper and refresh.');
      const next = data.items;
      moments = append
        ? [...new Map([...moments, ...next].map(item => [momentKey(item), item])).values()]
        : next;
      momentCursor = data.hasMore ? data.nextCursor : '';
    } catch (error) {
      if (request === momentsRequest) momentsError = error.message;
    } finally {
      if (request === momentsRequest) momentsLoading = false;
    }
  }

  async function saveMoment(file, reference) {
    const locator = reference.quoteFingerprint ? { passage: reference } : reference;
    const data = await postJson('/notes/moments', { file, ...locator });
    if (!data.moment?.id) throw new Error('The server did not confirm the save. Restart DictaWhisper and try again.');
    if (momentsOpen) void loadMoments();
    return data.moment;
  }

  async function openSavedMoment({ moment, play }, origin = 'library') {
    const navigation = ++navigationRequest;
    const key = momentKey(moment);
    momentBusy = key;
    momentsError = '';
    momentsMessage = '';
    try {
      const params = new URLSearchParams({ entryId: moment.entryId, id: moment.id });
      const data = await fetchJson(`/notes/moments/open?${params}`);
      if (navigation !== navigationRequest) return;
      const current = data.moment;
      if (!current?.file) throw new Error('Could not open this saved moment. Refresh the list and retry.');
      if (window.innerWidth < 1200) navigationOpen = false;
      const audioOnly = !current.reference && !current.audioStale && Number.isFinite(current.start)
        ? { start: current.start, end: current.end, timing: current.timing, audioRevision: current.audioRevision }
        : null;
      if (origin !== 'library') markSource(origin, current.file);
      await openEntry({ file: current.file, reference: current.reference, audioOnly,
        play, moment: current, momentOrigin: origin === 'library' ? { key, play } : null }, { focus: true });
    } catch (error) {
      if (navigation !== navigationRequest) return;
      if (origin === 'review') reviewPanel?.showMomentError(error.message);
      else if (origin === 'thread') threadsPanel?.showMomentError(error.message);
      else momentsError = error.message;
    } finally {
      if (momentBusy === key) momentBusy = '';
    }
  }

  function recordFollowUp(moment) {
    if (moment) {
      dispatch('followup', { entryId: moment.entryId, momentId: moment.id, title: moment.title || moment.label || 'Saved moment', quote: moment.quote });
    } else if (selectedNote && !selectedNote.transcriptionJson?._pending) {
      dispatch('followup', { file: selectedFile, entryId: selectedNote.transcriptionJson?.entryId, title: entryPresentation(selectedNote).title });
    }
  }

  async function removeSavedMoment(moment) {
    momentBusy = momentKey(moment);
    momentsError = '';
    momentsMessage = '';
    try {
      const data = await postJson('/notes/moments/remove', { entryId: moment.entryId, id: moment.id });
      if (data.ok !== true) throw new Error('The server did not confirm removal. Refresh the list and retry.');
      // Ignore a list request that started before this removal was acknowledged.
      momentsRequest += 1;
      momentsLoading = false;
      const position = moments.findIndex(item => momentKey(item) === momentBusy);
      moments = moments.filter(item => momentKey(item) !== momentBusy);
      momentsMessage = 'Saved moment removed.';
      momentBusy = '';
      await tick();
      const nearby = moments[Math.max(0, Math.min(position, moments.length - 1))];
      savedMoments?.focusMoment(nearby ? momentKey(nearby) : '');
    } catch (error) {
      momentsError = error.message;
    } finally {
      momentBusy = '';
    }
  }

  async function loadMeta() {
    try {
      const [years, tags, stats] = await Promise.all([
        fetchJson('/notes/years'),
        fetchJson('/notes/tags?includeSingletons=1'),
        fetchJson('/notes/stats'),
      ]);
      yearCounts = years.years || [];
      tagRows = tags.tags || [];
      journalMeta = stats;
    } catch {
      if (!yearCounts.length) yearCounts = [];
      if (!tagRows.length) tagRows = buildTagCloud(transcriptions).map(({ tag, count }) => ({ tag, count }));
    }
  }

  function isHitMode() {
    return Boolean(searchQuery.trim() || since || until || filterYear || folderFilter || libraryView !== 'library' ||
      starredOnly || mayDoFilter || mayDoStatuses.length || selectedTags.length || noteFilter === 'unreadable');
  }

  function journalSearchMode(meta) {
    return meta?.search?.mode || (Number(meta?.embedded || 0) > 0 && meta?.search?.semantic !== false ? 'hybrid' : 'lex');
  }

  function effectiveSort() { return sortChoice || (searchQuery.trim() ? 'relevance' : 'recent'); }

  async function switchSearchMode(mode) {
    modeChoice = mode;
    await tick();
    searchInput?.focus({ preventScroll: true });
  }

  function inboxState() {
    return { q: searchQuery, tags: selectedTags, view: libraryView, mayDos: mayDoFilter, mayDoStatuses,
      folder: folderFilter, year: filterYear, month: filterMonth, since, until, sort: sortChoice, mode: modeChoice,
      unreadable: noteFilter === 'unreadable', starred: starredOnly, file: selectedFile, cue: landCue };
  }

  function saveSession() {
    try { sessionStorage.setItem('dw.workspace.v1', JSON.stringify(session.serialize())); } catch { /* Session is still usable in memory. */ }
  }

  function saveListAnchor(preferredFile = '') {
    const captured = noteList?.captureAnchor(preferredFile);
    const anchor = captured ? { ...captured, loaded: visibleItems.length } : null;
    if (anchor && committedKey) session.anchors.set(committedKey, anchor);
    return anchor || session.anchors.get(committedKey) || null;
  }

  function saveReader(pause = false) {
    if (!selectedFile || restoringReader || overlay || actionsVisible) return;
    const mountedFile = detailScroll?.querySelector('[data-entry-key]')?.dataset.entryKey;
    const audio = mountedFile === selectedFile ? detailScroll?.querySelector('audio') : null;
    const current = { ...readerState, scroll: mountedFile === selectedFile ? detailScroll.scrollTop : readerState.scroll,
      time: audio?.dataset.positionRestored === 'true' ? audio.currentTime : readerState.time };
    if (pause) audio?.pause();
    session.readers.set(selectedFile, current);
    readerState = current;
  }

  function historySnapshot() {
    saveReader();
    saveSession();
    // Browser history restores the source position without storing excerpt text.
    const passage = selectedPassage ? { ...selectedPassage, quote: undefined } : null;
    return { version: 1, anchor: session.anchors.get(committedKey) || null, returnFocusFile,
      returnFocusPlay, returnMoment, passage,
      reader: selectedFile ? session.reader(selectedFile) : null, browseSort,
      worklistSource: libraryView === 'maydos' && mayDoPresentation === 'actions' && worklistSource };
  }

  function writeInboxUrl(kind = 'replace') {
    if (applyingUrl || historyReplay || !indexReady || incomingMayDo || kind === 'none') return;
    const next = inboxPath(inboxState());
    const current = `${location.pathname}${location.search}${location.hash}`;
    const state = { ...history.state, dwWorkspace: historySnapshot() };
    if (kind === 'push' && current !== next) history.pushState(state, '', next);
    else history.replaceState(state, '', next);
  }

  function assignFilters(state) {
    searchQuery = state.q; selectedTags = state.tags; mayDoFilter = state.mayDos;
    mayDoStatuses = state.mayDoStatuses; folderFilter = state.folder; libraryView = state.view;
    filterYear = state.year; filterMonth = state.month; since = state.since; until = state.until;
    sortChoice = state.sort; modeChoice = state.mode; starredOnly = state.starred;
    noteFilter = state.unreadable ? 'unreadable' : 'all';
  }

  function applyInboxUrl(search = location.search) {
    applyingUrl = true;
    clearIncomingMayDo();
    const params = new URLSearchParams(search);
    const hasMayDoLink = params.has('sourceEntry') || params.has('sourceMayDo');
    const parsed = parseInboxUrl(hasMayDoLink ? 'view=maydos' : params);
    if (hasMayDoLink) {
      incomingMayDo = parseMayDoSourceParams(params);
      if (!incomingMayDo) incomingMayDoError = 'This MayDo source link is incomplete or invalid.';
    }
    assignFilters(parsed);
    landCue = hasMayDoLink ? null : parseCueHash(location.hash);
    applyingUrl = false;
    return parsed;
  }

  function clearIncomingMayDo() {
    incomingMayDoRequest?.abort();
    incomingMayDoRequest = undefined;
    incomingMayDo = null;
    incomingMayDoError = '';
    incomingMayDoMessage = '';
  }

  async function openIncomingMayDo() {
    if (!incomingMayDo || incomingMayDoRequest) return;
    const request = new AbortController();
    incomingMayDoRequest = request;
    incomingMayDoError = '';
    try {
      const source = await fetchJson(`/notes/may-dos/source?${new URLSearchParams(incomingMayDo)}`, request.signal);
      if (incomingMayDoRequest !== request) return;
      if (!source.file) throw new Error('Could not open this MayDo source. Try again.');
      if (source.issue === 'maydo_unavailable') incomingMayDoMessage = 'The linked MayDo is unavailable. The original recording is open.';
      else if (source.issue === 'passage_unavailable') incomingMayDoMessage = 'The linked passage is unavailable. The recording’s MayDos are open.';
      worklistSource = mayDoActions;
      await openEntry({ file: source.file, reference: source.reference, tab: source.reference ? 'transcript' : 'maydos' }, { kind: 'none', focus: true });
    } catch (error) {
      if (incomingMayDoRequest === request) incomingMayDoError = error.message || 'Could not open this MayDo source. Try again.';
    } finally {
      if (incomingMayDoRequest === request) incomingMayDoRequest = undefined;
    }
  }

  async function restoreList(anchor) {
    if (mayDoActions) return;
    if (!anchor || !visibleItems.some(note => note.jsonFile === anchor.key)) {
      entryScroll?.scrollTo({ top: 0 });
      return;
    }
    await tick();
    await noteList?.restoreAnchor(anchor);
  }

  async function resultsArrived(key) {
    committedKey = key;
    await tick();
    await restoreList(pendingAnchor || session.anchors.get(key));
    pendingAnchor = null;
  }

  async function loadBrowse() { return runRemoteFilter(); }

  function searchParams(state) {
    const params = new URLSearchParams({ page: '1', limit: '50' });
    const q = state.q.trim();
    const scope = scopeOf(state);
    if (q) params.set('q', q);
    if (scope.mayDos === 'any') params.set('mayDos', 'any');
    else for (const status of scope.mayDos) params.append('mayDoStatus', status);
    if (scope.folder) params.set('folder', scope.folder);
    if (scope.attention) params.set('attention', '1');
    for (const tag of state.tags) params.append('tag', tag);
    if (state.unreadable) params.set('unreadable', '1');
    if (scope.starred) params.set('starred', '1');
    for (const field of ['since', 'until', 'year', 'month']) if (scope[field]) params.set(field, scope[field]);
    params.set('sort', effectiveSort());
    if (q) {
      const mode = isFilenameQuery(q) ? 'lex' : state.mode || (journalMeta && journalSearchMode(journalMeta));
      // Before stats arrive, the server still knows its configured default.
      if (mode) params.set('mode', mode);
    }
    return params;
  }

  async function runRemoteFilter() {
    const request = ++filterRequest;
    const state = inboxState();
    const key = workspaceKey(state);
    const requestedPassageSettingsVersion = passageSettingsVersion;
    inboxError = ''; requestBusy = true;
    searchController?.abort(); moreController?.abort(); moreRequest += 1; moreBusy = false;
    searchController = new AbortController();
    try {
      const params = searchParams(state);
      let data = await fetchJson(`/notes/search?${params}`, searchController.signal);
      if (request !== filterRequest) return;
      const passageCoverage = data.passageCoverage;
      const wantedAnchor = pendingAnchor || session.anchors.get(key);
      const items = [...data.items];
      // Reconstruct only enough pages to restore a previously visited list position.
      while (wantedAnchor && data.hasMore && items.length < (wantedAnchor.loaded || 50) && !items.some(item => item.jsonFile === wantedAnchor.key)) {
        const continuation = new URLSearchParams(params); continuation.set('cursor', data.nextCursor);
        data = await fetchJson(`/notes/search?${continuation}`, searchController.signal);
        if (request !== filterRequest) return;
        items.push(...data.items);
      }
      saveListAnchor();
      remoteHits = items.map(noteFromHit);
      entryPage = { ...data, passageCoverage };
      pagePassageSettingsVersion = requestedPassageSettingsVersion;
      pageParams = params.toString(); cursorExpired = false; moreError = '';
      await resultsArrived(key);
    } catch (error) {
      if (request === filterRequest && error.name !== 'AbortError') inboxError = error.message || String(error);
    } finally { if (request === filterRequest) requestBusy = false; }
  }

  async function loadMore() {
    if (moreBusy || requestBusy || committedKey !== searchKey || cursorExpired || !entryPage?.hasMore) return false;
    const request = ++moreRequest; const filter = filterRequest;
    moreBusy = true; moreError = '';
    moreController?.abort(); moreController = new AbortController();
    const keepPagingFocus = Boolean(document.activeElement?.closest('.paging-controls'));
    const params = new URLSearchParams(pageParams); params.set('cursor', entryPage.nextCursor);
    try {
      const data = await fetchJson(`/notes/search?${params}`, moreController.signal);
      if (request !== moreRequest || filter !== filterRequest) return false;
      const anchor = saveListAnchor();
      const existing = new Set(remoteHits.map(note => note.jsonFile));
      remoteHits = [...remoteHits, ...data.items.map(noteFromHit).filter(note => !existing.has(note.jsonFile))];
      // Report coverage at the time these results were ranked, even if another
      // batch has completed by the time the next page arrives.
      entryPage = { ...data, passageCoverage: entryPage?.passageCoverage };
      await tick(); await restoreList(anchor);
      if (keepPagingFocus && !data.hasMore) pagingComplete?.focus({ preventScroll: true });
      return true;
    } catch (error) {
      if (request === moreRequest && filter === filterRequest && error.name !== 'AbortError') {
        cursorExpired = error.code === 'cursor_expired' || error.code === 'invalid_cursor';
        moreError = error.message || String(error);
      }
      return false;
    } finally { if (request === moreRequest) moreBusy = false; }
  }

  async function refreshResults() {
    pendingAnchor = saveListAnchor();
    await runRemoteFilter();
  }

  export function refreshWordMatches() {
    if (indexReady && searching) return refreshResults();
  }

  async function refreshPassageMatches(event) {
    if (requestBusy) return;
    const trigger = event.currentTarget;
    const restoreFocus = document.activeElement === trigger;
    await refreshResults();
    if (restoreFocus && !trigger.isConnected && document.activeElement === document.body) {
      searchInput?.focus({ preventScroll: true });
    }
  }

  function scheduleFilter(key) {
    saveListAnchor();
    if (key !== lastSearchKey) clearIncomingMayDo();
    lastSearchKey = key;
    filterRequest += 1; browseRequest += 1; browseBusy = false;
    searchController?.abort(); browseController?.abort(); moreController?.abort(); moreRequest += 1; moreBusy = false;
    requestBusy = true;
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => { writeInboxUrl(); void runRemoteFilter(); }, 180);
  }

  function submitSearch() {
    clearTimeout(searchTimer);
    lastSearchKey = workspaceKey(inboxState());
    writeInboxUrl();
    void runRemoteFilter();
  }

  $: searching = Boolean(searchQuery.trim());
  $: if (indexReady && searching !== wasSearching) {
    if (searching) { browseSort = sortChoice; sortChoice = ''; }
    else sortChoice = browseSort;
    wasSearching = searching;
  }
  $: filterState = { q: searchQuery, tags: selectedTags, view: libraryView, mayDos: mayDoFilter, mayDoStatuses,
    folder: folderFilter, year: filterYear, month: filterMonth, since, until, sort: sortChoice, mode: modeChoice,
    unreadable: noteFilter === 'unreadable', starred: starredOnly };
  $: searchKey = workspaceKey(filterState);
  $: if (indexReady && searchKey !== lastSearchKey && !historyReplay) scheduleFilter(searchKey);
  $: showHits = isHitMode(searchKey);
  $: defaultSearchMode = journalSearchMode(journalMeta);
  $: requestedSearchMode = modeChoice || defaultSearchMode;
  $: canChooseMeaning = Boolean(journalMeta?.search?.passageCoverage
    ? journalMeta.search.passageCoverage.state !== 'disabled'
    : Number(journalMeta?.embedded || 0) > 0 && journalMeta?.search?.semantic !== false);
  $: passageCoverage = searching && !isFilenameQuery(searchQuery) && committedKey === searchKey
    ? entryPage?.passageCoverage : undefined;
  $: passageSettingsChanged = passageSettingsVersion !== pagePassageSettingsVersion;
  $: coverageText = passageCoverage
    ? passageSearchNotice(passageCoverage, entryPage.mode, requestedSearchMode, passageSettingsChanged) : '';
  $: coverageNeedsSettings = passageCoverage && ['idle', 'paused', 'offline', 'disabled'].includes(passageCoverage.state);
  $: refreshMeaning = passageCoverage && requestedSearchMode !== 'lex' &&
    (passageSettingsChanged || ['building', 'offline'].includes(passageCoverage.state) ||
      (passageCoverage.state === 'ready' && entryPage.mode === 'lex'));
  $: groups = groupTranscriptions(transcriptions);
  $: tagCloud = tagRows.length
    ? (() => {
        const max = Math.max(1, ...tagRows.map((row) => row.count));
        return tagRows.map(({ tag, count }) => ({
          tag,
          count,
          size: `${0.8 + (count / max) * 0.7}rem`,
        }));
      })()
    : buildTagCloud(transcriptions);
  $: frequentTags = tagCloud.filter((item) => item.count > 1);
  $: singletonTags = tagCloud.filter((item) => item.count === 1);
  $: visibleTags = (() => {
    const pool = tagSearch.trim()
      ? tagCloud.filter(item => item.tag.toLowerCase().includes(tagSearch.trim().toLowerCase()))
      : showSingletons ? tagCloud : frequentTags;
    const capped = showAllFrequent || tagSearch.trim() ? pool : pool.slice(0, TAG_CLOUD_CAP);
    const extraSelected = tagCloud.filter(
      (item) => selectedTags.includes(item.tag) && !capped.some((shown) => shown.tag === item.tag)
    );
    return [...capped, ...extraSelected];
  })();
  $: browseItems = transcriptions.filter(note => folderOf(note.jsonFile).key !== 'holding').sort((a, b) => {
    const order = (b.day || displayName(b.jsonFile)).localeCompare(a.day || displayName(a.jsonFile)) || b.jsonFile.localeCompare(a.jsonFile);
    return effectiveSort(searchKey) === 'oldest' ? -order : order;
  });
  $: visibleItems = remoteHits !== null ? remoteHits : browseItems;
  $: selectedNote = selectedFile ? noteCache[selectedFile] || transcriptions.find(note => note.jsonFile === selectedFile) || remoteHits?.find(note => note.jsonFile === selectedFile) : null;
  $: outsideResults = Boolean(selectedFile && indexReady && !requestBusy && !browseBusy && committedKey === searchKey && !visibleItems.some(note => note.jsonFile === selectedFile));
  $: scope = scopeOf(filterState);
  $: activeStatuses = scope.mayDos === 'any' ? [] : scope.mayDos;
  $: optionalFilters = Boolean(mayDoFilter || mayDoStatuses.length || filterYear || selectedTags.length || since || until || starredOnly || noteFilter === 'unreadable' || folderFilter);
  $: viewLabel = { library: 'Library', starred: 'Starred', maydos: 'MayDos', attention: 'Needs attention' }[libraryView];
  $: calendarDay = selectedCalendarDay(since, until);
  $: statusLine = viewLabel + (calendarDay ? ' · ' + calendarDayLabel(calendarDay) : filterYear ? ' · ' + filterYear + (filterMonth ? ' · ' + MONTHS[Number(filterMonth) - 1] : '') : '') + ' · ' +
    (requestBusy || browseBusy || !indexReady ? 'Updating entries…' : committedKey !== searchKey ? 'Could not update entries · previous results shown' : entryPage ? (entryPage.countKind === 'ranked' ? visibleItems.length + ' shown from ' + entryPage.total + ' ranked results · maximum ' + entryPage.candidateLimit : visibleItems.length + ' of ' + entryPage.total + ' entries') : 'Loading entries…');

  $: canAskResults = Boolean(connected && searching && !requestBusy && !browseBusy && committedKey === searchKey && visibleItems.length && pageParams);
  $: mayDoActions = libraryView === 'maydos' && mayDoPresentation === 'actions';
  $: if (mayDoActions) worklistMounted = true;
  $: actionsVisible = mayDoActions && !worklistSource && !overlay;
  $: actionFilters = { year: scope.year, month: scope.month, since: scope.since, until: scope.until, tags: selectedTags };
  $: hasActionFilters = Boolean(filterYear || since || until || selectedTags.length);
  $: backTo = threadSession && threadSourceFile === selectedFile ? 'thread'
    : relatedSource?.to === selectedFile ? 'related'
    : reviewSession && reviewSourceFile === selectedFile ? 'review'
    : mayDoActions && worklistSource ? 'maydos'
    : askSession ? 'answer' : '';

  $: selectedActivity = activityItems.find(item=>item.jsonFile===selectedFile) || (pendingItem?.jsonFile===selectedFile ? pendingItem : null);
  $: if(indexReady && entryIntent && entryIntent.intentId!==handledIntent){handledIntent=entryIntent.intentId;void openEntry({file:entryIntent.jsonFile,tab:entryIntent.tab},{focus:true});}
  $: if(indexReady && selectedActivity?.hasTranscript && selectedNote?.transcriptionJson?._pending && !reconcilingPending && reconciledVersion!==selectedActivity.id+':'+selectedActivity.updatedAt) reconcilePending(selectedActivity);
  async function reconcilePending(item){reconciledVersion=item.id+':'+item.updatedAt;reconcilingPending=true;saveReader(true);restoringReader=true;try{await hydrateNote(item.jsonFile);await tick();if(selectedFile===item.jsonFile)detailScroll.scrollTop=readerState.scroll;}catch(error){if(selectedFile===item.jsonFile)detailError=error.message;}finally{if(selectedFile===item.jsonFile)restoringReader=false;reconcilingPending=false;}}

  function setDates(date) {
    filterYear = date.year; filterMonth = date.month; since = date.since; until = date.until;
  }

  function activateOverlay(name) {
    saveReader(true);
    saveListAnchor();
    detailScroll?.querySelector('audio')?.pause();
    if (name !== 'ask' && window.innerWidth < 1200) navigationOpen = false;
    overlay = name;
  }

  async function showAsk() {
    activateOverlay('ask');
    await tick();
    askPanel?.focusPanel();
  }

  function askResults(event) {
    if (!canAskResults) return;
    const params = new URLSearchParams(pageParams);
    params.delete('cursor');
    // If the search fell back to words, preserve the scope visible to the user.
    if (entryPage?.mode) params.set('mode', entryPage.mode);
    const search = params.toString();
    if (askSession?.scope.kind === 'results' && askSession.scope.search === search) {
      void showAsk();
      return;
    }
    const tags = params.getAll('tag');
    const dateScoped = Boolean(params.get('since') || params.get('until') || params.get('year'));
    const dateScope = calendarDay ? calendarDayLabel(calendarDay) : filterYear
      ? [filterMonth && MONTHS[Number(filterMonth) - 1], filterYear].filter(Boolean).join(' ')
      : [since && `From ${since}`, until && `Through ${until}`].filter(Boolean).join(' · ');
    const scopeDetails = [
      `Results for “${params.get('q')}”`,
      viewLabel, dateScope, tags.length ? `Tags ${tags.join(', ')}` : '',
      params.has('starred') && libraryView !== 'starred' && 'Starred',
      params.has('unreadable') && 'Unreadable entries',
      params.has('folder') && params.get('folder') !== 'active' && (params.get('folder') === 'holding' ? 'Holding' : 'Unfiled'),
      params.has('mayDos') && libraryView !== 'maydos' && 'Has MayDos',
      ...params.getAll('mayDoStatus').map(status => `MayDos ${status}`),
    ].filter(Boolean).join(' · ');
    askSession = {
      id: ++askSequence, title: 'Ask these results', scope: { kind: 'results', search },
      scopeDetails, key: committedKey, dateScoped, trigger: event.currentTarget, originFile: selectedFile,
    };
    void showAsk();
  }

  function askRecording(event) {
    if (!selectedFile || !selectedNote || !connected) return;
    const { selectors, trigger } = event.detail;
    if (askSession?.scope.kind === 'recording' && askSession.scope.file === selectedFile
      && JSON.stringify(askSession.scope.passages) === JSON.stringify(selectors)) {
      void showAsk();
      return;
    }
    const entry = entryPresentation(selectedNote);
    const kindLabel = selectors ? `${selectors.length} selected ${selectors.length === 1 ? 'passage' : 'passages'}` : '';
    askSession = {
      id: ++askSequence, title: selectors ? 'Ask selected passages' : 'Ask this recording',
      scope: { kind: 'recording', file: selectedFile, passages: selectors },
      scopeDetails: [entry.title, entry.dateLabel, kindLabel].filter(Boolean).join(' · '),
      trigger, originFile: selectedFile,
    };
    void showAsk();
  }

  async function closeAsk() {
    const sessionToClose = askSession;
    if (!sessionToClose) return;
    const returnToList = sessionToClose.scope.kind === 'results' && selectedFile && selectedFile !== sessionToClose.originFile;
    const closeReader = returnToList ? closeDetail() : null;
    askSession = null;
    overlay = '';
    await closeReader;
    await tick();
    const target = sessionToClose.trigger?.getClientRects().length ? sessionToClose.trigger
      : sessionToClose.scope.kind === 'recording' && selectedFile ? detailHeading : searchInput;
    target?.focus({ preventScroll: true });
  }

  async function openAskSource({ detail: { source, play } }) {
    markSource('answer', source.file);
    await openEntry({ file: source.file, reference: source.reference, play }, { focus: true });
  }

  async function showReview() {
    activateOverlay('review');
    await tick();
    reviewPanel?.focusPanel();
  }

  function openReview(event) {
    if (!reviewSession) reviewSession = {
      range: initialReviewRange(filterState), trigger: event.currentTarget, originFile: selectedFile, returnToActions: actionsVisible,
    };
    void showReview();
  }

  async function closeReview() {
    const closed = reviewSession;
    if (!closed) return;
    navigationRequest += 1;
    reviewSession = null;
    overlay = '';
    reviewSourceFile = '';
    await restoreOverlayOrigin(closed);
    if (closed.returnToActions) worklistSource = false;
    await tick();
    const trigger = closed.trigger?.getClientRects().length ? closed.trigger : null;
    (trigger || (selectedFile && compactMedia?.matches ? detailHeading : reviewShortcut || searchInput))?.focus({ preventScroll: true });
  }

  function openReviewSource({ detail: { source, play } }) {
    markSource('review', source.file);
    void openEntry({ file: source.file, reference: source.reference, play }, { focus: true });
  }

  async function restoreOverlayOrigin(closed) {
    if (selectedFile === closed.originFile) return;
    if (closed.originFile) await openEntry({ file: closed.originFile, tab: session.reader(closed.originFile).tab }, { focus: true });
    else if (selectedFile) await closeDetail();
  }

  function markSource(origin, file) {
    reviewSourceFile = origin === 'review' ? file : '';
    threadSourceFile = origin === 'thread' ? file : '';
    relatedSource = origin === 'related' ? { from: selectedFile, to: file } : null;
  }

  function openRelatedSource({ detail: { source, play } }) {
    markSource('related', source.file);
    void openEntry({ file: source.file, reference: source.reference, tab: 'transcript', play }, { focus: true });
  }

  async function backToRelated() {
    const file = relatedSource?.from;
    if (!file) return;
    relatedSource = null;
    await openEntry({ file, tab: 'related' }, { focus: true });
    detailScroll?.querySelector('[data-related-tab]')?.focus({ preventScroll: true });
  }

  function addRecordingToThread(event) { threadTarget = event.detail; }

  function addMomentToThread({ detail: moment }) {
    threadTarget = { entryId: moment.entryId, momentId: moment.id, title: moment.label || moment.title };
  }

  async function showThreads() {
    activateOverlay('threads');
    await tick();
    threadsPanel?.focusPanel();
  }

  function openThreads(event) {
    if (!threadSession) threadSession = {
      originFile: selectedFile, priorOverlay: overlay, trigger: event.currentTarget, returnToActions: actionsVisible,
    };
    if (event.detail?.threadId) {
      threadId = { id: event.detail.threadId, briefId: event.detail.briefId };
      threadsVersion += 1;
    }
    void showThreads();
  }

  function openSavedBrief({ detail }) {
    threadSession = { originFile: selectedFile, priorOverlay: 'ask', returnToActions: false };
    openThreads({ detail });
  }

  async function closeThreads() {
    const closed = threadSession;
    if (!closed) return;
    navigationRequest += 1;
    threadSession = null;
    overlay = '';
    threadSourceFile = '';
    await restoreOverlayOrigin(closed);
    if (closed.returnToActions) worklistSource = false;
    if (closed.priorOverlay === 'review' && reviewSession) return showReview();
    if (closed.priorOverlay === 'ask' && askSession) return showAsk();
    await tick();
    const trigger = closed.trigger?.getClientRects?.().length ? closed.trigger : null;
    const shortcut = threadShortcut?.getClientRects().length ? threadShortcut : null;
    (trigger || shortcut || (selectedFile ? detailHeading : searchInput))?.focus({ preventScroll: true });
  }

  function openThreadSource({ detail: { source, play } }) {
    markSource('thread', source.file);
    void openEntry({ file: source.file, reference: source.reference, audioOnly: source.audioOnly, tab: 'transcript', play }, { focus: true });
  }

  const returnActions = { thread: showThreads, review: showReview, answer: showAsk, related: backToRelated, maydos: closeDetail };

  function setMayDoPresentation(presentation) {
    if (presentation === mayDoPresentation) return;
    saveListAnchor();
    saveReader(true);
    mayDoPresentation = presentation;
    worklistSource = false;
    try { localStorage.setItem('dw.maydo-presentation', presentation); } catch { /* Use the view in memory. */ }
    void tick().then(() => {
      if (presentation === 'entries') void restoreList(session.anchors.get(committedKey));
      else entryScroll?.scrollTo({ top: worklistScroll });
    });
  }

  async function focusMayDoWorklist() {
    await tick();
    entryScroll?.scrollTo({ top: worklistScroll });
    worklistPanel?.focusPanel();
  }

  function openMayDoSource({ detail: { item, play } }) {
    markSource('maydos', item.file);
    void openEntry({ file: item.file, reference: item.reference, tab: item.reference ? 'transcript' : 'maydos', play }, { focus: true });
  }

  async function reviewAskTranscript() {
    const file = askSession?.scope.file;
    await closeAsk();
    if (!file || selectedFile !== file) return;
    try {
      await hydrateNote(file);
    } catch (error) {
      if (selectedFile === file) detailError = error.message || String(error);
    }
    if (selectedFile === file) detailHeading?.focus({ preventScroll: true });
  }

  async function widenAnswerSearch() {
    if (!askSession?.dateScoped || askSession.key !== searchKey) return;
    await closeAsk();
    setDates(chooseCalendarDate(''));
    searchInput?.focus({ preventScroll: true });
  }
  function jumpDate(date) {
    setDates(date); if (window.innerWidth < 1200) navigationOpen = false;
    if (compactMedia?.matches) void tick().then(() => {
      if (actionsVisible) worklistPanel?.focusPanel();
      else (selectedFile ? detailHeading : searchInput)?.focus({ preventScroll: true });
    });
  }
  function toggleMayDoStatus(status) {
    const current = scopeOf(inboxState()).mayDos;
    mayDoStatuses = (Array.isArray(current) ? current : []).includes(status)
      ? current.filter(value => value !== status) : [...(Array.isArray(current) ? current : []), status];
    mayDoFilter = mayDoStatuses.length ? '' : libraryView === 'maydos' ? 'any' : '';
  }
  function setSort(value) { sortChoice = value; if (!searchQuery.trim()) browseSort = value; }

  function chooseLibrary(view) {
    if (view === 'maydos' && mayDoActions) {
      if (window.innerWidth < 1200) navigationOpen = false;
      overlay = '';
      if (worklistSource) void closeDetail();
      else {
        if (incomingMayDo) {
          clearIncomingMayDo();
          writeInboxUrl('push');
        }
        void focusMayDoWorklist();
      }
      return;
    }
    navigationRequest += 1;
    saveListAnchor(); saveReader(); writeInboxUrl();
    clearIncomingMayDo();
    worklistSource = false;
    if (overlay === 'threads') overlay = '';
    assignFilters(clearOptionalFilters({ ...inboxState(), view, q: '', sort: '', mode: '' }));
    browseSort = ''; wasSearching = false; if (window.innerWidth < 1200) navigationOpen = false;
    writeInboxUrl('push');
    if (view === 'maydos' && mayDoPresentation === 'actions') void focusMayDoWorklist();
    else if (compactMedia?.matches) void tick().then(() => (selectedFile ? detailHeading : searchInput)?.focus({ preventScroll: true }));
  }

  function applyNote(data) {
    if (!data?.jsonFile) return data;
    const summary = transcriptions.find(note => note.jsonFile === data.jsonFile) || remoteHits?.find(note => note.jsonFile === data.jsonFile);
    const entrySummary = { ...summary };
    delete entrySummary.snippet;
    delete entrySummary.cue;
    delete entrySummary.evidence;
    data = { ...entrySummary, ...data, day: data.day || summary?.day };
    noteCache = { ...noteCache, [data.jsonFile]: data };
    transcriptions = transcriptions.map(note => note.jsonFile === data.jsonFile ? data : note);
    if (remoteHits) remoteHits = remoteHits.map(note => note.jsonFile === data.jsonFile ? { ...note, ...data } : note);
    return data;
  }

  async function hydrateNote(jsonFile) {
    const response = await fetch(`/note?file=${encodeURIComponent(jsonFile)}&_=${Date.now()}`);
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || 'failed to load note');
    return applyNote(data);
  }

  function correctionChanged(event) {
    applyNote(event.detail);
    scheduleFilter(searchKey);
  }

  async function openEntry(selection, { kind = 'push', focus = false, keepFocus = false, cue } = {}) {
    const intent = typeof selection === 'string' ? { file: selection } : selection;
    const jsonFile = intent.file;
    const hit = kind === 'none' ? null : remoteHits?.find(note => note.jsonFile === jsonFile);
    const reference = intent.reference ?? (!intent.tab && !intent.moment && hit?.evidence?.kind === 'passage' ? hit.evidence.reference : null);
    const correctionId = intent.correctionId ?? (!intent.tab && !intent.moment && hit?.evidence?.kind === 'correction' ? hit.evidence.correctionId : null);
    const jump = Boolean(reference || intent.audioOnly);
    focus = !keepFocus && (focus || Boolean(intent.keyboard) || Boolean(compactMedia?.matches));
    if (!jsonFile) return;
    const enteringWorklistSource = mayDoActions && kind !== 'none' && !worklistSource;
    if (enteringWorklistSource && actionsVisible) worklistScroll = entryScroll?.scrollTop || 0;
    if (selectedFile === jsonFile && !detailError && !jump && !intent.moment) {
      const closedOverlay = Boolean(overlay);
      overlay = '';
      if (enteringWorklistSource) {
        worklistSource = true;
        writeInboxUrl();
      }
      if (intent.tab) onReaderTab({ detail: { tab: intent.tab } });
      if (correctionId) {
        onReaderTab({ detail: { tab: 'transcript' } });
        reviewCorrectionRequest = { id: correctionId, requestId: ++correctionReviewSequence };
        return;
      }
      if (focus || closedOverlay) {
        await tick();
        detailHeading?.focus({ preventScroll: true });
      }
      return;
    }
    if (kind !== 'none') navigationRequest += 1;
    const anchor = saveListAnchor(jsonFile);
    saveReader(true);
    overlay = '';
    if (kind !== 'none') {
      writeInboxUrl();
      clearIncomingMayDo();
    }
    if (enteringWorklistSource) worklistSource = true;
    const request = ++detailRequest;
    selectedFile = jsonFile;
    returnFocusFile = jsonFile;
    returnFocusPlay = Boolean(intent.returnFocusPlay ?? intent.play);
    returnMoment = intent.momentOrigin || null;
    selectedPassage = reference;
    reviewCorrectionRequest = null;
    selectedMoment = intent.moment || null;
    passageRequest = null;
    if (reference) showRaw = { ...showRaw, [jsonFile]: reference.source === 'original' };
    const targetReader = { ...session.reader(jsonFile) };
    if (jump || intent.moment || correctionId) targetReader.tab = 'transcript';
    else if (intent.tab) targetReader.tab = intent.tab;
    else if (kind !== 'none' && libraryView === 'maydos') targetReader.tab = 'maydos';
    readerState = targetReader; restoringReader = true;
    const neededHydration = !noteCache[jsonFile];
    detailLoading = neededHydration; detailError = '';
    landCue = jump || hit?.evidence || intent.moment ? null : cue !== undefined ? cue : hit?.cue ?? null;
    writeInboxUrl(kind);
    await tick();
    if (request !== detailRequest) return;
    await restoreList(anchor);
    if (request !== detailRequest) return;
    if (!neededHydration) { if (landCue == null && !jump) detailScroll.scrollTop = targetReader.scroll; restoringReader = false; }
    if (focus) detailHeading?.focus({ preventScroll: true });
    else if (!keepFocus) {
      await new Promise(resolve => requestAnimationFrame(resolve));
      if (request === detailRequest && (document.activeElement === document.body || entryScroll?.contains(document.activeElement))) noteList?.focusEntry(jsonFile, intent.play);
    }
    try {
      let item = activityItems.find(item=>item.jsonFile===jsonFile);
      if (!activityReady && !item) {
        const snapshot = await fetchJson('/notes/activity');
        item = snapshot.items?.find(item=>item.jsonFile===jsonFile);
      }
      if (request !== detailRequest || selectedFile !== jsonFile) return;
      if (item && !item.hasTranscript) {
        pendingItem=item;
        applyNote({jsonFile,transcriptionJson:{displayTitle:item.followUp?.subject || item.originalName || '',_pending:true}});
        return;
      }
      await hydrateNote(jsonFile);
      if (request !== detailRequest || selectedFile !== jsonFile) return;
      if (jump) passageRequest = { reference, audioOnly: intent.audioOnly, play: Boolean(intent.play), focus, requestId: request };
      if (correctionId) reviewCorrectionRequest = { id: correctionId, requestId: ++correctionReviewSequence };
    } catch (error) {
      if (request === detailRequest) detailError = error.message || String(error);
    } finally {
      if (request === detailRequest) {
        detailLoading = false;
        await tick();
        if (neededHydration && selectedFile === jsonFile && landCue == null && !jump) detailScroll.scrollTop = targetReader.scroll;
        restoringReader = false;
      }
    }
  }

  async function restoreCardFocus(file, play = false, momentOrigin = null) {
    if (momentOrigin) {
      navigationOpen = true;
      momentsOpen = true;
      await tick();
      // The compact rail first focuses its Close button when it opens.
      await new Promise(resolve => requestAnimationFrame(resolve));
      if (savedMoments?.focusMoment(momentOrigin.key, momentOrigin.play)) return;
    }
    await tick();
    await restoreList(session.anchors.get(committedKey));
    if (!noteList?.focusEntry(file, play)) {
      const nearest = visibleItems.find(note => note.jsonFile === session.anchors.get(committedKey)?.key) || visibleItems[0];
      if (!nearest || !noteList?.focusEntry(nearest.jsonFile)) searchInput?.focus({ preventScroll: true });
    }
  }

  async function closeDetail() {
    navigationRequest += 1;
    saveReader(true); saveListAnchor(); writeInboxUrl();
    clearIncomingMayDo();
    const returnToWorklist = mayDoActions && worklistSource;
    worklistSource = false;
    const file = returnFocusFile || selectedFile;
    const play = returnFocusPlay;
    const momentOrigin = returnMoment;
    detailRequest += 1; restoringReader = false; selectedFile = ''; detailLoading = false; detailError = ''; landCue = null;
    selectedPassage = null; passageRequest = null; selectedMoment = null; reviewCorrectionRequest = null;
    returnFocusPlay = false; returnMoment = null;
    writeInboxUrl('push');
    if (returnToWorklist) await focusMayDoWorklist();
    else await restoreCardFocus(file, play, momentOrigin);
  }

  async function stepEntry(direction) {
    const selected = selectedFile; const key = searchKey;
    let file = adjacentEntry(visibleItems, selected, direction);
    if (!file && direction === 1 && visibleItems.some(note => note.jsonFile === selected)) {
      if (await loadMore()) file = adjacentEntry(visibleItems, selected, direction);
    }
    if (file && selectedFile === selected && searchKey === key) void openEntry(file, { kind: 'replace', keepFocus: true });
  }

  function onReaderTab(event) {
    readerState = { ...readerState, tab: event.detail.tab };
    session.readers.set(selectedFile, { ...readerState }); saveSession();
  }

  async function saveTitle(file, displayTitle) {
    noteBusy = { ...noteBusy, [file]: true };
    try { const data = await postJson('/note', { file, displayTitle }); applyNote(data); }
    finally { noteBusy = { ...noteBusy, [file]: false }; }
  }

  async function extractNoteMayDos(jsonFile) {
    if (!connected) throw new Error('Reconnect before extracting actions.');
    const data = await postJson('/notes/may-dos/extract', { file: jsonFile });
    applyNote(data); worklistVersion += 1; await loadMeta();
    if (isHitMode()) await runRemoteFilter();
  }
  async function setMayDoStatus(jsonFile, id, status, expectedStatus) {
    if (!connected) throw new Error('Reconnect before changing this action.');
    const data = await postJson('/note', { file: jsonFile, mayDo: { id, status, expectedStatus } });
    applyNote(data); worklistVersion += 1; void loadMeta();
    if (isHitMode()) void runRemoteFilter();
  }

  async function withNoteBusy(jsonFile, work) {
    if(!connected){inboxError='Connection lost. Reconnect before changing this entry.';return;}
    noteBusy[jsonFile] = true;
    noteBusy = noteBusy;
    inboxError = '';
    try {
      await work();
    } catch (error) {
      inboxError = error.message || String(error);
    } finally {
      noteBusy[jsonFile] = false;
      noteBusy = noteBusy;
    }
  }

  async function retryCleanup(jsonFile) {
    await withNoteBusy(jsonFile, async () => {
      await postJson('/process/force', { file: jsonFile });
      await hydrateNote(jsonFile);
    });
  }

  async function skipNoteCleanup(jsonFile) {
    await withNoteBusy(jsonFile, async () => {
      await postJson('/process/skip', { file: jsonFile });
      await hydrateNote(jsonFile);
    });
  }

  async function resolveHolding(jsonFile, action) {
    organizationMode=action==='unfile'?'unfile':action==='rename'?'file':'date';organizationFile=jsonFile;
  }

  async function appliedOrganization(data) {
    if(data.keptExisting){removeAcknowledged(data.jsonFile);return;}
    const old=data.oldJsonFile,state=session.readers.get(old),wasSelected=selectedFile===old;
    removeAcknowledged(old,false);if(state)session.readers.set(data.jsonFile,state);applyNote(data);
    if(wasSelected){selectedFile=data.jsonFile;readerState=state||readerState;history.replaceState(null,'',inboxPath(inboxState()));}
    await loadMeta();await loadBrowse();
    if(wasSelected)await openEntry(data.jsonFile,{kind:'none',keepFocus:true});
  }
  function removeAcknowledged(file, close=true) {
    saveListAnchor();transcriptions=transcriptions.filter(note=>note.jsonFile!==file);
    if(remoteHits)remoteHits=remoteHits.filter(note=>note.jsonFile!==file);
    delete noteCache[file];noteCache={...noteCache};
    if(close&&selectedFile===file)closeDetail();
  }
  async function deleteTranscription(jsonFile) {
    await withNoteBusy(jsonFile,async()=>{
      let requestId=removalReceipts.get(jsonFile);if(!requestId){requestId=crypto.randomUUID();removalReceipts.set(jsonFile,requestId);}
      const data=await postJson('/notes/trash/remove',{file:jsonFile,requestId});
      removeAcknowledged(jsonFile);removalReceipts.delete(jsonFile);
      clearTimeout(trashTimer);trashUndo=data;trashTimer=setTimeout(()=>trashUndo=null,8000);await loadMeta();
    });
  }
  async function undoTrash() {
    if(!trashUndo||trashBusy)return;clearTimeout(trashTimer);trashBusy=true;inboxError='';
    try{const data=await postJson('/notes/trash/restore',{id:trashUndo.trashId});applyNote(data);trashUndo=null;await loadMeta();await loadBrowse();}
    catch(error){inboxError=error.message+' Open Settings → Trash to retry.';}
    finally{trashBusy=false;}
  }

  async function copyTranscription(transcription) {
    try {
      const item = await hydrateNote(transcription.jsonFile);
      const json = item?.transcriptionJson || {};
      const fromCues = (json.playbackCues || [])
        .map((cue) => String(cue.text || '').trim())
        .filter(Boolean);
      const text =
        (fromCues.length ? fromCues.join('\n\n') : '') ||
        String(json.cleanedTranscription || json.preview || '');
      await navigator.clipboard.writeText(text);
    } catch (error) {
      console.error(error);
    }
  }

  async function starNote(jsonFile, next) {
    await withNoteBusy(jsonFile, async () => {
      const data = await postJson('/note', { file: jsonFile, starred: next });
      applyNote(data);
      await loadMeta();
      if (isHitMode()) await runRemoteFilter();
    });
  }

  async function saveTags(jsonFile, tags) {
    await withNoteBusy(jsonFile, async () => {
      const previous=[...((await hydrateNote(jsonFile))?.transcriptionJson?.tags||[])];
      const data = await postJson('/note', { file: jsonFile, tags });
      applyNote(data);
      clearTimeout(tagTimer);tagUndo={file:jsonFile,previous,expected:data.transcriptionJson.tags};tagTimer=setTimeout(()=>tagUndo=null,5000);
      await loadMeta();
      if (isHitMode()) await runRemoteFilter();
    });
  }
  async function undoTags(){if(!tagUndo||tagBusy)return;clearTimeout(tagTimer);tagBusy=true;
    try{const data=await postJson('/note',{file:tagUndo.file,tags:tagUndo.previous,expectedTags:tagUndo.expected});applyNote(data);tagUndo=null;await loadMeta();if(isHitMode())await runRemoteFilter();}
    catch(error){inboxError=error.message;}finally{tagBusy=false;}
  }

  function onAudioTime(item, event) {
    item.transcriptionJson._currentTime = event.currentTarget.currentTime;
    if (!restoringReader && item.jsonFile === selectedFile && event.currentTarget === detailScroll?.querySelector('audio')) { readerState = { ...readerState, time: event.currentTarget.currentTime }; session.readers.set(selectedFile, readerState); }
  }

  function clearSearch() {
    searchQuery = '';
  }

  function clearFilters() { assignFilters(clearOptionalFilters(inboxState())); }
  function resetView() {
    assignFilters(clearOptionalFilters({ ...inboxState(), q: '', sort: '', mode: '' }));
    browseSort = ''; wasSearching = false;
  }

  function upsertNote(data) {
    if (!data?.jsonFile) return;
    const i = transcriptions.findIndex((note) => note.jsonFile === data.jsonFile);
    if (i >= 0) {
      const current = transcriptions[i];
      if (data.transcriptionJson?._partial && current.transcriptionJson && !current.transcriptionJson._partial) {
        transcriptions[i] = {
          ...current,
          transcriptionJson: {
            ...current.transcriptionJson,
            tags: data.transcriptionJson.tags,
            starred: data.transcriptionJson.starred,
          },
        };
      } else {
        transcriptions[i] = data;
      }
      transcriptions = transcriptions;
    } else {
      transcriptions = [...transcriptions, data];
    }
  }

  function onNotesIndex(data) {
    indexing = Boolean(data?.indexing);
    if (data?.reload) {
      pagedIndex = true;
      const file = selectedFile;
      void (isHitMode() ? runRemoteFilter() : loadBrowse()).then(() => {
        if (file && selectedFile === file && !selectedNote?.transcriptionJson?._pending) return hydrateNote(file);
      }).catch((error) => {
        inboxError = error.message || String(error);
      });
      return;
    }
    if (remoteHits !== null) { scheduleFilter(searchKey); void loadMeta(); return; }
    if (data?.paged) {
      pagedIndex = true;
      mergeNotes(data.notes);
    } else if (data?.notes) {
      mergeNotes(data.notes, { replace: !pagedIndex });
    }
    if (selectedFile && !selectedNote?.transcriptionJson?._pending) void hydrateNote(selectedFile).catch(() => {});
    void loadMeta();
  }

  function onTranscription(data) {
    upsertNote(data);
    if (worklistMounted) worklistVersion += 1;
    scheduleFilter(searchKey);
    if (data?.jsonFile && selectedFile === data.jsonFile && !selectedNote?.transcriptionJson?._pending) void hydrateNote(data.jsonFile).catch(error=>detailError=error.message);
  }

  async function onPopState() {
    const navigation = ++navigationRequest;
    saveListAnchor(); saveReader(true);
    overlay = '';
    clearTimeout(searchTimer);
    historyReplay = true;
    const previousFile = selectedFile;
    const previousPlay = returnFocusPlay;
    const previousMoment = returnMoment;
    const parsed = applyInboxUrl();
    const snapshot = history.state?.dwWorkspace;
    worklistSource = Boolean(parsed.file && snapshot?.worklistSource);
    browseSort = snapshot?.browseSort || (!parsed.q.trim() ? parsed.sort : '');
    wasSearching = Boolean(parsed.q.trim());
    if (snapshot?.reader && parsed.file && !session.readers.has(parsed.file)) session.readers.set(parsed.file, snapshot.reader);
    returnFocusFile = snapshot?.returnFocusFile || previousFile;
    pendingAnchor = snapshot?.anchor || session.anchors.get(workspaceKey(inboxState()));
    selectedFile = '';
    if (parsed.file) void openEntry({ file: parsed.file, reference: snapshot?.passage, momentOrigin: snapshot?.returnMoment,
      returnFocusPlay: snapshot?.returnFocusPlay }, { kind: 'none', focus: true, cue: landCue });
    else {
      detailRequest += 1; restoringReader = false; detailLoading = false; detailError = '';
      selectedPassage = null; passageRequest = null; selectedMoment = null;
      returnFocusPlay = false; returnMoment = null;
      if (incomingMayDo) void openIncomingMayDo();
    }
    await tick();
    lastSearchKey = workspaceKey(inboxState());
    historyReplay = false;
    await runRemoteFilter();
    if (navigation !== navigationRequest || incomingMayDo) return;
    if (reviewSession && previousFile === reviewSourceFile && (parsed.file || '') === reviewSession.originFile) {
      await showReview();
    } else if (threadSession && previousFile === threadSourceFile && (parsed.file || '') === threadSession.originFile) {
      await showThreads();
    } else if (actionsVisible) await focusMayDoWorklist();
    else if (!parsed.file) await restoreCardFocus(returnFocusFile, previousPlay, previousMoment);
  }

  function saveWorkspace() { saveListAnchor(); saveReader(); saveSession(); }

  function onPaneResize() {
    if (compactMedia.matches && !actionsVisible && entryScroll?.contains(document.activeElement) && selectedFile) detailHeading?.focus({ preventScroll: true });
  }

  onMount(() => {
    navigationOpen = window.innerWidth >= 1200;
    try {
      const saved = JSON.parse(sessionStorage.getItem('dw.workspace.v1') || '{}');
      if (saved.version === 1) session = createWorkspaceSession(saved);
      if (localStorage.getItem('dw.maydo-presentation') === 'entries') mayDoPresentation = 'entries';
    } catch { /* Ignore obsolete or unavailable storage. */ }
    compactMedia = window.matchMedia('(max-width: 959px)');
    compactMedia.addEventListener('change', onPaneResize);
    const parsed = applyInboxUrl();
    wasSearching = Boolean(parsed.q.trim());
    browseSort = !wasSearching ? parsed.sort : '';
    committedKey = workspaceKey(inboxState());
    pendingAnchor = history.state?.dwWorkspace?.anchor || session.anchors.get(committedKey);
    indexReady = true;
    lastSearchKey = committedKey;
    socket.on('notes-index', onNotesIndex); socket.on('transcription', onTranscription);
    window.addEventListener('popstate', onPopState);
    window.addEventListener('pagehide', saveWorkspace);
    void runRemoteFilter();
    void loadMeta();
    const snapshot = history.state?.dwWorkspace;
    worklistSource = Boolean(parsed.file && snapshot?.worklistSource);
    if (incomingMayDo) void openIncomingMayDo();
    else if (parsed.file) void openEntry({ file: parsed.file, reference: snapshot?.passage, momentOrigin: snapshot?.returnMoment,
      returnFocusPlay: snapshot?.returnFocusPlay }, { kind: 'none', cue: landCue });
    writeInboxUrl();
    return () => {
      saveListAnchor(); saveReader(true); saveSession();
      socket.off('notes-index', onNotesIndex); socket.off('transcription', onTranscription);
      window.removeEventListener('popstate', onPopState); window.removeEventListener('pagehide', saveWorkspace); compactMedia.removeEventListener('change', onPaneResize);
      clearTimeout(searchTimer); filterRequest += 1; browseRequest += 1; detailRequest += 1; momentsRequest += 1;
      searchController?.abort(); browseController?.abort(); moreController?.abort(); incomingMayDoRequest?.abort(); moreRequest += 1; moreBusy = false;
    };
  });
</script>
<OrganizationDialog bind:file={organizationFile} initialMode={organizationMode} {connected} on:applied={event=>appliedOrganization(event.detail)} />
<ThreadPicker bind:target={threadTarget} {connected} on:saved={() => threadsVersion += 1} on:openthread={openThreads} />
{#if tagUndo}<div class="trash-undo tag-undo" role="status">Tags saved. <button class="dw-btn-secondary" disabled={!connected||tagBusy} on:click={undoTags}>{tagBusy?'Restoring tags…':'Undo tag change'}</button></div>{/if}
{#if trashUndo}<div class="trash-undo" role="status">Entry moved to Trash. <button class="dw-btn-secondary" disabled={!connected||trashBusy} on:click={undoTrash}>{trashBusy?'Restoring…':'Undo'}</button><button class="dw-text-btn" on:click={()=>{trashUndo=null;dispatch('opentrash');}}>Open Trash</button></div>{/if}

<svelte:window on:keydown={event => { if(!event.target.closest?.('input,textarea,select,[contenteditable=true]') && !document.querySelector('dialog[open]')){if(event.key==='/'){event.preventDefault();searchInput?.focus();}else if(event.key==='?'){event.preventDefault();dispatch('help');}}  if (event.key === 'Escape' && filtersOpen && event.target.closest?.('#note-filters')) { filtersOpen = false; filterButton.focus(); } }} />

<section class="transcriptions" class:rail-open={navigationOpen}>
  <LibraryRail bind:open={navigationOpen}>
    <div class="library-body">
      <p class="dw-eyebrow">Library</p>
      <nav class="library-links" aria-label="Library views">
        <button class:is-active={libraryView === 'library'} aria-current={libraryView === 'library' ? 'page' : undefined} on:click={() => chooseLibrary('library')}><AppIcon name="library"/><span class="nav-label">Library</span></button>
        <button class:is-active={libraryView === 'starred'} aria-current={libraryView === 'starred' ? 'page' : undefined} on:click={() => chooseLibrary('starred')}><AppIcon name="star"/><span class="nav-label">Starred</span><span class="nav-count">{journalMeta?.starred || 0}</span></button>
        <button class:is-active={libraryView === 'maydos'} aria-current={libraryView === 'maydos' ? 'page' : undefined} on:click={() => chooseLibrary('maydos')}><AppIcon name="maydos"/><span class="nav-label">MayDos</span></button>
        <button class:is-active={libraryView === 'attention'} aria-current={libraryView === 'attention' ? 'page' : undefined} on:click={() => chooseLibrary('attention')}><AppIcon name="attention"/><span class="nav-label">Needs attention</span></button>
        <button class:is-active={overlay === 'threads'} aria-expanded={overlay === 'threads'} bind:this={threadShortcut} on:click={openThreads}><AppIcon name="link"/><span class="nav-label">Threads</span></button>
      </nav>
      <SavedMoments bind:this={savedMoments} bind:open={momentsOpen} items={moments} {connected}
        loading={momentsLoading} hasMore={Boolean(momentCursor)} busy={momentBusy} error={momentsError} message={momentsMessage}
        on:load={() => loadMoments()} on:more={() => loadMoments(true)}
        on:openmoment={event => openSavedMoment(event.detail)} on:remove={event => removeSavedMoment(event.detail)}
        on:followup={event => recordFollowUp(event.detail)} on:addtothread={addMomentToThread} />
        {#if tagCloud.length}
    <details class="tags-card">
      <summary><span class="dw-with-icon"><AppIcon name="tags" size={16}/>Tags</span></summary>
      <input class="dw-input tag-search" type="search" bind:value={tagSearch} placeholder="Find a tag…" aria-label="Find a tag" />
      <div class="tags-head">
        <p class="dw-eyebrow">Tags</p>
        <p class="dw-muted">
          {visibleTags.length} shown
          {#if !showSingletons && singletonTags.length}
            · {singletonTags.length} single-use hidden
          {/if}
          {#if !showAllFrequent && (showSingletons ? tagCloud : frequentTags).length > TAG_CLOUD_CAP}
            · {(showSingletons ? tagCloud : frequentTags).length - TAG_CLOUD_CAP} more
          {/if}
        </p>
      </div>
      {#if selectedTags.length}
        <div class="tags-filter">
          <span class="dw-muted">AND {selectedTags.join(' + ')}</span>
        </div>
      {/if}
      <div class="tag-cloud-body">
        {#each visibleTags as item}
          <button
            type="button"
            class="dw-chip"
            class:is-active={selectedTags.includes(item.tag)}
            on:click={() => toggleTag(item.tag)}
          >
            {item.tag}
            <span class="dw-chip-count">{item.count}</span>
          </button>
        {/each}
      </div>
      <div class="tag-cloud-more">
        {#if !showAllFrequent && (showSingletons ? tagCloud : frequentTags).length > TAG_CLOUD_CAP}
          <button type="button" class="dw-btn-secondary dw-btn-compact" on:click={() => (showAllFrequent = true)}>
            Show all {(showSingletons ? tagCloud : frequentTags).length} listed tags
          </button>
        {/if}
        {#if singletonTags.length}
          <button type="button" class="dw-btn-secondary dw-btn-compact" on:click={() => (showSingletons = !showSingletons)}>
            {showSingletons ? 'Hide single-use tags' : `Show ${singletonTags.length} single-use tags`}
          </button>
        {/if}
      </div>
      <button class="dw-text-btn" on:click={()=>dispatch('maintenance')}>Manage tags in Settings</button>
    </details>
  {/if}
      <p class="dw-eyebrow date-heading">Dates</p>
      <button type="button" class="dw-btn-secondary dw-btn-compact dw-with-icon review-date-action" aria-expanded={overlay === 'review'} on:click={openReview}><AppIcon name="date" size={16}/>Review this week</button>
      <DateNavigation years={yearCounts} year={filterYear} month={filterMonth} {since} {until} on:select={event => jumpDate(event.detail)} />



    </div>
  </LibraryRail>
  <div class="entry-workspace" class:with-detail={!mayDoActions && (selectedFile || overlay)}>
    <EntryListPane loading={!mayDoActions && (requestBusy || moreBusy)} hiddenOnMobile={Boolean(!mayDoActions && (selectedFile || overlay))}
      hidden={mayDoActions && !actionsVisible} regionName={mayDoActions ? 'MayDo actions' : 'Entry cards'}
      bind:scrollElement={entryScroll} on:scroll={() => saveListAnchor()}>
    <div slot="search" class="dw-card search-card">
      {#if libraryView === 'maydos'}
        <div class="maydo-view-status">
          <div class="dw-segmented" role="group" aria-label="MayDo presentation">
            <button type="button" class:is-on={mayDoActions} aria-pressed={mayDoActions} on:click={() => setMayDoPresentation('actions')}>Actions</button>
            <button type="button" class:is-on={!mayDoActions} aria-pressed={!mayDoActions} on:click={() => setMayDoPresentation('entries')}>Entries</button>
          </div>
          {#if mayDoActions}<button class="dw-btn-secondary dw-btn-compact dw-with-icon" class:filters-active={hasActionFilters}
            aria-expanded={filtersOpen} bind:this={filterButton} aria-controls="note-filters" on:click={() => (filtersOpen = !filtersOpen)}><AppIcon name="filter" size={16}/>Date filters</button>{/if}
          <details><summary>More</summary><button class="dw-text-btn" on:click={() => dispatch('backfill')}>Extract from older entries</button></details>
          {#if mayDoJob?.id && (mayDoJob.running || mayDoJob.remaining || mayDoJob.failed)}<button class="dw-text-btn" on:click={() => dispatch('backfill')}>Backfill · {mayDoJob.state} · {mayDoJob.processed}/{mayDoJob.total}</button>{/if}
        </div>
      {/if}
      {#if !mayDoActions}
      <div class="search">
        <span class="search-symbol"><AppIcon name="search" size={18}/></span>
        <input class="dw-input" type="search" bind:this={searchInput} bind:value={searchQuery} on:keydown={event => { if (event.key === 'Enter') submitSearch(); }} placeholder="Search entries" aria-label="Search entries" />
        {#if searchQuery}<button class="dw-text-btn clear-search" aria-label="Clear search" title="Clear search" on:click={clearSearch}><AppIcon name="close" size={16}/></button>{/if}
      </div>
      <div class="results-toolbar">
        <p class="dw-muted status-line" role="status">{statusLine}</p>
        <button class="dw-chip" class:is-active={scope.mayDos === 'any' || activeStatuses.length > 0} aria-pressed={scope.mayDos === 'any' || activeStatuses.length > 0} disabled={libraryView === 'maydos'} title={libraryView === 'maydos' ? 'MayDos view includes entries with actions' : 'Filter entries with any saved MayDos'} on:click={() => { mayDoFilter = mayDoFilter ? '' : 'any'; mayDoStatuses = []; }}><AppIcon name="maydos" size={14}/>MayDos</button>
        <button class="dw-chip" class:is-active={scope.starred} aria-pressed={scope.starred} disabled={libraryView === 'starred'} title={libraryView === 'starred' ? 'Starred view includes starred entries' : 'Filter starred entries'} on:click={() => (starredOnly = !starredOnly)}><AppIcon name="star" size={14}/>Starred</button>
        <button class="dw-btn-secondary dw-btn-compact" class:filters-active={Boolean(optionalFilters)} aria-expanded={filtersOpen} bind:this={filterButton} aria-controls="note-filters" on:click={() => (filtersOpen = !filtersOpen)}><AppIcon name="filter" size={16}/>Filters</button>
        {#if !navigationOpen}<button type="button" class="dw-btn-secondary dw-btn-compact dw-with-icon review-date-action" bind:this={reviewShortcut} aria-expanded={overlay === 'review'} on:click={openReview}><AppIcon name="date" size={16}/>Review this week</button>{/if}
        {#if canAskResults}<button class="dw-btn-secondary dw-btn-compact dw-with-icon" on:click={askResults}><AppIcon name="sparkles" size={16}/>Ask these results</button>{/if}
        {#if askSession && !overlay && !selectedFile}<button class="dw-text-btn dw-with-icon" on:click={showAsk}><AppIcon name="sparkles" size={16}/>Back to answer</button>{/if}
        <label class="sort-label">Sort
          <select class="dw-input dw-select" value={effectiveSort(searchKey)} on:change={event => setSort(event.target.value)}>
            <option value="recent">Newest first</option><option value="oldest">Oldest first</option>
            {#if searchQuery.trim()}<option value="relevance">Best match</option>{/if}
          </select>
        </label>
      </div>
      {#if passageCoverage}
        <div class="passage-search-status">
          <p class="dw-muted" role="status">{coverageText}</p>
          {#if refreshMeaning}<button class="dw-text-btn" aria-disabled={requestBusy} on:click={refreshPassageMatches}>Refresh matches</button>{/if}
          {#if coverageNeedsSettings}<button class="dw-text-btn" on:click={() => dispatch('configuresearch')}>Search settings</button>{/if}
          {#if requestedSearchMode === 'lex' && canChooseMeaning}
            <button class="dw-text-btn" on:click={() => switchSearchMode('hybrid')}>Search words and meaning</button>
          {:else if requestedSearchMode !== 'lex' && entryPage.mode !== 'lex'}
            <button class="dw-text-btn" on:click={() => switchSearchMode('lex')}>Search words only</button>
          {/if}
        </div>
      {/if}
      {/if}
      {#if mayDoActions ? hasActionFilters : optionalFilters}
        <div class="active-filters" aria-label="Active filters">
          {#if !mayDoActions}
            {#if mayDoFilter}<button class="dw-chip is-active" on:click={() => (mayDoFilter = '')}>MayDos · {mayDoFilter === 'any' ? 'Any status' : mayDoFilter} ×</button>{/if}
            {#each mayDoStatuses as status}<button class="dw-chip is-active" aria-label={`Remove ${status} status filter`} on:click={() => { mayDoStatuses = mayDoStatuses.filter(value => value !== status); }}>{status} ×</button>{/each}
          {/if}
          {#if filterYear}<button class="dw-chip is-active" aria-label="Remove date filter" on:click={() => setDates(chooseCalendarDate(''))}>{filterYear}{filterMonth ? ' · ' + MONTHS[Number(filterMonth) - 1] : ''} ×</button>{/if}
          {#each selectedTags as tag}<button class="dw-chip is-active" aria-label={'Remove tag ' + tag} on:click={() => toggleTag(tag)}>{tag} ×</button>{/each}
          {#if calendarDay}
            <button class="dw-chip is-active" aria-label="Remove day filter" on:click={() => setDates(chooseCalendarDate(''))}>{calendarDayLabel(calendarDay)} ×</button>
          {:else}
            {#if since}<button class="dw-chip is-active" on:click={() => (since = '')}>From {since} ×</button>{/if}
            {#if until}<button class="dw-chip is-active" on:click={() => (until = '')}>To {until} ×</button>{/if}
          {/if}
          {#if !mayDoActions}
            {#if starredOnly}<button class="dw-chip is-active" on:click={() => (starredOnly = false)}>Starred ×</button>{/if}
            {#if noteFilter === 'unreadable'}<button class="dw-chip is-active" on:click={() => (noteFilter = 'all')}>Unreadable audio ×</button>{/if}
            {#if folderFilter}<button class="dw-chip is-active" on:click={() => (folderFilter = '')}>{folderFilter} ×</button>{/if}
          {/if}
          <button class="dw-text-btn" on:click={clearFilters}>Clear filters</button>
        </div>
      {/if}
      {#if filtersOpen}
        <div class="filter-row" id="note-filters" role="group" aria-label={mayDoActions ? 'MayDo dates' : 'Entry filters'}>
          {#if !mayDoActions}<fieldset class="maydo-filters"><legend>MayDo statuses (any selected)</legend>
            <label><input type="checkbox" checked={mayDoFilter === 'any'} on:change={event => { mayDoFilter = event.target.checked ? 'any' : ''; mayDoStatuses = []; }} />Any saved MayDos</label>
            {#each MAY_DO_STATUSES as status}<label><input type="checkbox" checked={activeStatuses.includes(status)} on:change={() => toggleMayDoStatus(status)} />{status[0].toUpperCase() + status.slice(1)}</label>{/each}
          </fieldset>{/if}
          <label class="filter-field">Year<select class="dw-input dw-select" value={filterYear} on:change={event => setDates(chooseCalendarDate(event.target.value))}><option value="">All years</option>{#each yearCounts as row}<option value={row.year}>{row.year}</option>{/each}</select></label>
          <label class="filter-field">Month<select class="dw-input dw-select" value={filterMonth} on:change={event => setDates(chooseCalendarDate(filterYear, event.target.value))} disabled={!filterYear}><option value="">All months</option>{#each MONTHS as month, index}<option value={String(index + 1).padStart(2, '0')}>{month}</option>{/each}</select></label>
          <label class="filter-field">From<input class="dw-input dw-select" type="date" value={since} on:change={event => setDates(chooseCustomDate(event.target.value, until))} /></label>
          <label class="filter-field">To<input class="dw-input dw-select" type="date" value={until} on:change={event => setDates(chooseCustomDate(since, event.target.value))} /></label>
          {#if !mayDoActions}
          <label class="filter-field">Folder<select class="dw-input dw-select" bind:value={folderFilter}><option value="">View default</option><option value="unfiled">Unfiled</option><option value="holding">Holding</option></select></label>
          <label class="filter-field"><input type="checkbox" checked={noteFilter === 'unreadable'} on:change={event => (noteFilter = event.target.checked ? 'unreadable' : 'all')} />Unreadable audio</label>
          {#if canChooseMeaning || modeChoice}<label class="filter-field">Search mode
            <select class="dw-input dw-select" value={modeChoice} on:change={event => (modeChoice = event.target.value)}>
              <option value="">Default · {{ lex: 'Words only', hybrid: 'Words and meaning', semantic: 'Meaning only' }[defaultSearchMode]}</option>
              <option value="lex">Search words only</option>
              <option value="hybrid">Words and meaning</option>
            </select>
          </label>{/if}
          {/if}
          <button class="dw-text-btn" on:click={clearFilters}>Clear filters</button>
          {#if !mayDoActions}<button class="dw-text-btn" on:click={resetView}>Reset view</button>{/if}
          <button class="dw-btn-secondary dw-btn-compact" on:click={() => { filtersOpen = false; filterButton.focus(); }}>Close filters</button>
        </div>
      {/if}
    </div>
    {#if !selectedFile && incomingMayDoError}
      <p class="dw-error" role="alert">{incomingMayDoError} {#if incomingMayDo}<button class="dw-text-btn" on:click={openIncomingMayDo}>Retry opening source</button>{/if}</p>
    {:else if !selectedFile && incomingMayDoRequest}
      <p class="dw-muted" role="status">Opening MayDo source…</p>
    {/if}
    {#if worklistMounted}
      <MayDoWorklist bind:this={worklistPanel} {connected} hidden={!actionsVisible} filters={actionFilters} version={worklistVersion}
        saveStatus={setMayDoStatus} on:source={openMayDoSource} />
    {/if}
    {#if !mayDoActions}
            {#if inboxError}<p class="dw-error" role="alert">{inboxError} <button class="dw-text-btn" on:click={refreshResults}>Retry updating entries</button></p>{/if}
    {#if !visibleItems.length && (requestBusy || browseBusy || !indexReady)}
      <p class="dw-empty">{showHits ? 'Searching…' : 'Loading notes…'}</p>
    {:else if !visibleItems.length}
      <p class="dw-empty">{indexing ? 'Indexing notes…' : 'No notes match this view.'} {#if searchQuery || filterYear || selectedTags.length || starredOnly || mayDoFilter || mayDoStatuses.length}<button class="dw-text-btn" on:click={() => { resetView(); }}>Reset search and filters</button>{/if}</p>
    {:else}
      <section class="notes" aria-label={showHits ? 'Matching notes' : 'Journal entries'}>
                  <NoteList
            items={visibleItems} {activityItems}
            variant={showHits ? 'hit' : 'note'}
            query={searchQuery}
            {selectedTags}
            {selectedFile}
            compact={Boolean(selectedFile)}
            bind:this={noteList}
            {showRaw}
            noteBusy={connected ? noteBusy : Object.fromEntries(visibleItems.map(item=>[item.jsonFile,true]))}
            landFile={selectedFile}
            {landCue}
            on:toggle={(event) => openEntry(event.detail)}
            on:star={(event) => starNote(event.detail.jsonFile, event.detail.starred)}
            on:tag={(event) => toggleTag(event.detail)}
            on:savetags={(event) => saveTags(event.detail.jsonFile, event.detail.tags)}
            on:raw={(event) => {
              showRaw[event.detail.jsonFile] = event.detail.show;
              showRaw = showRaw;
            }}
            on:time={(event) => onAudioTime(event.detail.item, event.detail.event)}
            on:copy={(event) => copyTranscription(event.detail)}
            on:retry={(event) => retryCleanup(event.detail)}
            on:skip={(event) => skipNoteCleanup(event.detail)}
            on:resolve={(event) => resolveHolding(event.detail.jsonFile, event.detail.action)}
            on:delete={(event) => deleteTranscription(event.detail)}
          />
      </section>
    {/if}
    {/if}
    <div slot="paging" class="paging-controls" aria-live="polite">
      {#if !mayDoActions}
      {#if moreError}<p class="dw-error" role="alert">{moreError}</p>{/if}
      {#if cursorExpired}<button class="dw-btn-secondary" disabled={requestBusy} on:click={refreshResults}>Refresh results</button>
      {:else if entryPage?.hasMore}<button class="dw-btn-secondary" disabled={requestBusy || moreBusy || committedKey !== searchKey} on:click={loadMore}>{moreBusy ? 'Loading more…' : moreError ? 'Retry loading more' : 'Load more'}</button>{/if}
      {#if entryPage && !entryPage.hasMore && entryPage.total > 50}<p bind:this={pagingComplete} tabindex="-1">All {entryPage.total} {entryPage.countKind === 'ranked' ? 'ranked results' : 'entries'} loaded.</p>{/if}
      {#if !passageCoverage && entryPage?.countKind === 'ranked' && searching}<button class="dw-text-btn" on:click={() => switchSearchMode('lex')}>Search words only</button>{/if}
      {/if}
    </div>
    </EntryListPane>
      {#if selectedFile}
        <EntryReader title={entryPresentation(selectedNote || { jsonFile: selectedFile }).title} dateLabel={entryPresentation(selectedNote || { jsonFile: selectedFile }).dateLabel} starred={Boolean(selectedNote?.transcriptionJson?.starred)} busy={!connected || Boolean(noteBusy[selectedFile]) || Boolean(selectedNote?.transcriptionJson?._pending)} previousDisabled={requestBusy || committedKey !== searchKey || !adjacentEntry(visibleItems, selectedFile, -1)} nextDisabled={requestBusy || committedKey !== searchKey || (!adjacentEntry(visibleItems, selectedFile, 1) && (!entryPage?.hasMore || cursorExpired || !visibleItems.some(note => note.jsonFile === selectedFile)))} panelHidden={Boolean(overlay || actionsVisible)} {backTo} bind:heading={detailHeading} bind:scrollElement={detailScroll} on:scroll={() => saveReader()} on:previous={() => stepEntry(-1)} on:next={() => stepEntry(1)} on:close={closeDetail} on:backto={event => returnActions[event.detail]?.()} on:star={() => starNote(selectedFile, !selectedNote?.transcriptionJson?.starred)}>
            {#if cursorExpired}<p class="outside-results" role="status">Results changed or expired. <button class="dw-text-btn" disabled={requestBusy} on:click={refreshResults}>Refresh results</button></p>
            {:else if moreError}<p class="dw-error" role="alert">{moreError} <button class="dw-text-btn" on:click={loadMore}>Retry loading more</button></p>{/if}
            {#if outsideResults && !mayDoActions}<p class="outside-results" role="status">This entry is outside the current results. <button class="dw-text-btn" on:click={closeDetail}>Close entry</button></p>{/if}
            {#if selectedMoment?.textStale || selectedMoment?.audioStale}
              <p class="outside-results" role="status">{selectedMoment.textStale ? 'The transcript changed since you saved this moment.' : ''} {selectedMoment.audioStale ? 'The saved audio position is unavailable.' : ''}</p>
            {/if}
            {#if incomingMayDoMessage}<p class="outside-results" role="status">{incomingMayDoMessage}</p>{/if}
            {#if detailError}<p class="dw-error" role="alert">{detailError}</p><button class="dw-btn-secondary" on:click={() => { void openEntry({ file: selectedFile, reference: selectedPassage }, { kind: 'none', keepFocus: true }); }}>Retry opening entry</button>
            {:else if detailLoading}<p class="dw-empty">Loading entry…</p>
            {:else if selectedNote}
              {@const link = selectedNote.transcriptionJson?.followUp || selectedActivity?.followUp}
              {#if link}{#key selectedFile}
                <FollowUpSource {link} {connected} on:source={event => openEntry(event.detail, { focus: true })} />
              {/key}{/if}
              {#if !selectedNote.transcriptionJson?._pending}
                <div class="entry-links">
                  <button class="follow-up-entry dw-text-btn dw-with-icon" disabled={!connected} on:click={() => recordFollowUp(selectedMoment)}><AppIcon name="mic" size={16}/>Record follow-up</button>
                  {#if selectedMoment}<button class="follow-up-entry dw-text-btn dw-with-icon" disabled={!connected} on:click={() => addMomentToThread({ detail: selectedMoment })}><AppIcon name="link" size={16}/>Add moment to thread</button>{/if}
                </div>
              {/if}
              {#if selectedNote.transcriptionJson?._pending && selectedActivity}<PendingEntry item={selectedActivity} savedTime={readerState.time} on:time={event=>onAudioTime(selectedNote,event.detail)} />
              {:else}{#key selectedFile}
                <NoteCard transcription={selectedNote} variant="detail" activityItem={selectedActivity} expanded={true} selected={true} query={searchQuery} {selectedTags} showRaw={Boolean(showRaw[selectedFile])} busy={!connected || Boolean(noteBusy[selectedFile]) || Boolean(selectedNote?.transcriptionJson?._pending)} detailTab={readerState.tab} savedTime={readerState.time} on:tab={onReaderTab} saveDisplayTitle={saveTitle} {landCue} {passageRequest} {saveMoment} {connected} saveMayDoStatus={setMayDoStatus} extractMayDos={extractNoteMayDos} on:configurecleanup={() => dispatch('configurecleanup')} askEnabled={connected} on:ask={askRecording}
            refreshTranscript={() => hydrateNote(selectedFile)} {reviewCorrectionRequest} on:correctionchanged={correctionChanged}
                              on:toggle={(event) => openEntry(event.detail)}
            on:chapterpassage={event => openEntry(event.detail, { focus: true })}
            on:source={openRelatedSource}
            on:addtothread={addRecordingToThread}
            on:star={(event) => starNote(event.detail.jsonFile, event.detail.starred)}
            on:tag={(event) => toggleTag(event.detail)}
            on:savetags={(event) => saveTags(event.detail.jsonFile, event.detail.tags)}
            on:raw={(event) => {
              showRaw[event.detail.jsonFile] = event.detail.show;
              showRaw = showRaw;
            }}
            on:time={(event) => onAudioTime(event.detail.item, event.detail.event)}
            on:copy={(event) => copyTranscription(event.detail)}
            on:retry={(event) => retryCleanup(event.detail)}
            on:skip={(event) => skipNoteCleanup(event.detail)}
            on:resolve={(event) => resolveHolding(event.detail.jsonFile, event.detail.action)}
            on:delete={(event) => deleteTranscription(event.detail)}

                  on:extractmaydos={event => extractNoteMayDos(event.detail)}
                  on:versionchanged={() => hydrateNote(selectedFile).catch(error => detailError = error.message)}
                  on:rememberspelling={event => dispatch('rememberspelling', event.detail)}
                  on:maydostatus={event => setMayDoStatus(event.detail.jsonFile, event.detail.id, event.detail.status)}
                />
              {/key}{/if}
            {:else}<p class="dw-empty">This entry is unavailable.</p>{/if}
        </EntryReader>
      {/if}
      {#if askSession}
        {#key askSession.id}
          <JournalAsk bind:this={askPanel} scope={askSession.scope} title={askSession.title} scopeDetails={askSession.scopeDetails}
            hidden={overlay !== 'ask'} {connected} canWiden={Boolean(askSession.dateScoped && askSession.key === searchKey)}
            on:close={closeAsk} on:source={openAskSource} on:review={reviewAskTranscript} on:widen={widenAnswerSearch} on:settings={() => dispatch('configurecleanup')}
            on:briefsaved={() => threadsVersion += 1} on:openbrief={openSavedBrief}
          />
        {/key}
      {/if}
      {#if reviewSession}
        <JournalReview bind:this={reviewPanel} range={reviewSession.range} hidden={overlay !== 'review'} {connected}
          on:close={closeReview} on:source={openReviewSource} on:moment={event => openSavedMoment(event.detail, 'review')} on:addtothread={addMomentToThread}
          on:settings={() => dispatch('configurecleanup')} />
      {/if}
      {#if threadSession}
        <JournalThreads bind:this={threadsPanel} hidden={overlay !== 'threads'} {connected} {threadId} {threadsVersion}
          returnLabel={threadSession.priorOverlay === 'ask' ? 'Back to answer' : threadSession.priorOverlay === 'review' ? 'Back to review' : undefined}
          on:close={closeThreads} on:source={openThreadSource} on:moment={event => openSavedMoment(event.detail, 'thread')}
          on:settings={() => dispatch('configurecleanup')} />
      {/if}
  </div>
</section>

<style lang="scss">
  .trash-undo { position: fixed; z-index: 90; bottom: 16px; left: 50%; transform: translateX(-50%); width: max-content; max-width: calc(100vw - 24px); display: flex; align-items: center; flex-wrap: wrap; gap: 8px; padding: 10px 14px; color: var(--dw-text); background:var(--dw-surface); border: 1px solid var(--dw-border); border-radius: 12px; box-shadow: 0 6px 24px #0008; }
  .tag-undo { bottom: 100px; }
  .follow-up-entry { margin: 0 0 4px; }
  .entry-links { display: flex; flex-wrap: wrap; gap: 4px 10px; }
  @media (max-width: 959px), (pointer: coarse) { .follow-up-entry { min-height: 44px; } }
  .trash-undo button { min-height: 44px; }

  .paging-controls { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; padding: 8px 0; }
  .paging-controls:empty { display: none; }
  .paging-controls p { flex-basis: 100%; }
  .paging-controls p:focus { outline: 1px solid var(--dw-accent); outline-offset: 3px; }
  .paging-controls button { min-height: 44px; }
  .transcriptions { height: 100%; min-height: 0; display: grid; grid-template-columns: minmax(0, 1fr); gap: 12px; align-items: stretch; }
  .library-body { display: flex; flex-direction: column; gap: 0.65rem; }
  .library-links { display: flex; flex-direction: column; gap: 0.2rem; }
  .library-links button { display: flex; align-items: center; justify-content: space-between; width: 100%; border: 0; border-radius: 0.5rem; padding: 0.5rem 0.65rem; background: transparent; color: var(--dw-text-muted); font: inherit; font-size: 0.875rem; cursor: pointer; text-align: left; }
  .library-links button:hover { background: var(--dw-bg-hover); color: var(--dw-text); }
  .library-links button.is-active { background: rgb(245 158 11 / 0.12); color: var(--dw-accent-bright); }
  .library-links button { justify-content: flex-start; gap: 10px; min-height: 44px; }
  .library-links .nav-label { flex: 1; }
  .library-links .nav-count { font-size: 0.75rem; font-variant-numeric: tabular-nums; }
  .date-heading { margin-top: 0.6rem; }
  @media (max-width: 959px), (pointer: coarse) { .review-date-action { min-height: 44px; } }
  summary { cursor: pointer; padding: 0.5rem 0; color: var(--dw-text); font-size: 0.875rem; }
  .outside-results { font-size: 0.8125rem; padding: 0.5rem; border-bottom: 1px solid var(--dw-border); }
  .maydo-filters { display: flex; flex-wrap: wrap; gap: 0.5rem; border: 1px solid var(--dw-border); border-radius: 0.5rem; padding: 0.5rem; max-width: 100%; }
  .maydo-filters legend, .maydo-filters label { font-size: 0.8125rem; }
  .tags-card { border-top: 1px solid var(--dw-border); padding-top: 0.35rem; }
  .tag-search { margin: 0.25rem 0 0.65rem; padding: 0.45rem 0.6rem; font-size: 0.8125rem; }
  .tags-head { display: none; }
  .tags-filter { display: none; }
  .tag-cloud-body, .tag-cloud-more { display: flex; flex-wrap: wrap; gap: 0.35rem; }
  .tag-cloud-body { max-height: 20rem; overflow-y: auto; }
  .tag-cloud-body .dw-chip { max-width: 100%; overflow-wrap: anywhere; text-align: left; white-space: normal; }
  .tag-cloud-more { margin-top: 0.65rem; }
  .search-card { padding: 8px; margin-bottom: 8px; box-shadow: none; }
  .search { display: flex; align-items: center; position:relative; gap: 0.5rem; } .search-symbol{position:absolute;left:12px;pointer-events:none;color:var(--dw-text-muted);} .search .dw-input{padding-left:38px;padding-right:44px;} .clear-search{position:absolute;right:4px;width:36px;min-height:40px;display:grid;place-items:center;} .filters-active{border-color:var(--dw-accent);color:var(--dw-accent-bright);}
  .search .dw-input { min-width: 0; }
  .search .dw-text-btn { flex-shrink: 0; }
  .passage-search-status { display: flex; flex-wrap: wrap; align-items: baseline; gap: 2px 10px; margin-top: 4px; font-size: .8125rem; }
  .passage-search-status p { margin: 0; }
  @media (max-width: 959px), (pointer: coarse) { .passage-search-status button { min-height: 44px; } }
  .results-toolbar { display: flex; align-items: center; flex-wrap: wrap; gap: 0.5rem; margin-top: 0.65rem; }
  .status-line { margin-right: auto; font-size: 0.8125rem; font-variant-numeric: tabular-nums; }
  .sort-label { display: flex; align-items: center; gap: 0.4rem; color: var(--dw-text-muted); font-size: 0.8125rem; }
  .dw-select { width: auto; min-width: 8rem; padding: 0.4rem 0.6rem; font-size: 0.8125rem; }
  .active-filters { display: flex; flex-wrap: wrap; gap: 0.35rem; margin-top: 0.65rem; }
  .filter-row { display: flex; flex-wrap: wrap; align-items: end; gap: 0.65rem; padding-top: 0.85rem; margin-top: 0.75rem; border-top: 1px solid var(--dw-border); }
  .filter-field { display: flex; flex-direction: column; gap: 0.25rem; color: var(--dw-text-muted); font-size: 0.75rem; }
  .notes { display: flex; flex-direction: column; gap: 0.5rem; }
  .dw-error { margin-bottom: 0.75rem; }
  .entry-workspace { min-width: 0; min-height: 0; display: grid; grid-template-columns: minmax(0, 1fr); gap: 12px; }
  .entry-workspace.with-detail { grid-template-columns: 360px minmax(440px, 1fr); }
  .status-line { flex-basis: 100%; }
  .sort-label { margin-left: auto; }
  @media (min-width: 1200px) { .transcriptions.rail-open { grid-template-columns: 220px minmax(0, 1fr); } }
  @media (min-width: 960px) and (max-width: 1199px) { .entry-workspace.with-detail { grid-template-columns: 320px minmax(0, 1fr); } }
  @media (max-width: 959px), (pointer: coarse) { .outside-results button, .dw-error button { min-height: 44px; } }
  @media (max-width: 959px) {
    .entry-workspace, .entry-workspace.with-detail { grid-template-columns: minmax(0, 1fr); gap: 8px; }
    .search { flex-wrap: wrap; }
  }
</style>
