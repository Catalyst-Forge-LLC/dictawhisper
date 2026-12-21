# DictaWhisper UX continuity review

Reviewed: 2026-11-22. Review complete; all implementation packets below are **Not started**.

Purpose: follow the month-count/calendar improvement with a whole-app opportunity pass. This is a review and implementation handoff, not a claim that the recommendations have shipped. It extends [APP_UX_SPEC.md](APP_UX_SPEC.md), preserving its delivered work and outstanding accessibility checks. UX12–UX18 are the status authority for this follow-up; UX15 develops the previously deferred UX09 cross-entry MayDo worklist rather than creating a second implementation of it.

The [local journal product direction](LOCAL_JOURNAL_UX_REVIEW.md) builds on these proposals with passage search, source-linked answers, cleanup comparison, and follow-up recordings. It tracks UX19–UX23 separately.

## Direction

Keep the library, compact results, and independent reader. The next improvement is to connect the capabilities DW already has: show useful context at the moment of choice, open the exact next step, and preserve the person's place when they return. Add a new surface only when it removes repeated work that the existing surfaces cannot handle well.

The calendar is a good example: a count helps choose a month; expansion reveals useful detail; a date leads directly to its recordings. Apply that reasoning to waiting recordings, recovery, tags, and MayDos. It does not imply putting a count or dashboard on everything.

Recommended order: **UX12 → UX13 → UX14**, then UX18 before extending calendar precision, followed by UX16, UX15, and UX17. UX15 is the largest new capability. UX12, UX13, and UX14 address recurring friction with bounded changes.

## Evidence and limits

Reviewed source for library/search/date navigation, reader and version notices, transcript review, MayDos, recording/import, Activity, Settings, Help, maintenance/recovery, journal indexing, and supporting HTTP/MCP contracts. Rendered inspection used the existing isolated `scripts/ux01-fixture.mjs`, with synthetic entries and mixed Activity states, at desktop 1280×720 and compact 390×844 sizes. No real journal was changed, no transcript accepted, and no model/batch processing was run.

Exercised: library → reader → MayDos; Activity with concurrent work and failures; Settings → Transcription → retranscription shortcut; compact reader; capture entry state. Opening Record requests microphone access immediately; no permission was granted and no recording was made. Capture/import completion, real file-settle timing, model accuracy, and production search ranking were source-reviewed rather than exercised. The synthetic search route returns canned candidates, so its response to an unmatched phrase does not establish production no-match behavior. The fixture also lacked the optional version-status route; its “Version status unavailable” message is not a production defect finding.

This is expert design assessment, not measured usability research or accessibility certification. Actual touch, screen-reader traversal, 200% browser zoom, and long-running real jobs still require verification during implementation. Browser evidence was retained privately as `dictawhisper-ux-review-maintenance.jpg`; it contains synthetic content only.

### Preserve these strengths

- Summary-first, server-filtered/paged entries; hydrate a selected entry, not thousands of sidecars in the browser.
- Independent list/reader scrolling, clear selection, Back to entries, retained reading position, and direct MayDo badge → entry tab behavior.
- Readable/Original, paragraph-preserving copy, passage selection/copy, playback speed/Follow, and bounded transcription-signal review.
- Original audio, explicit candidate acceptance, conflict protection, version recovery, and human-owned MayDo decisions.
- Stop → review → acknowledged Save, per-file import outcomes, recoverable Trash, stage-specific retries, and durable batch state.
- Existing shared line icons, dark surfaces, semantic colors, and task-oriented Help. Refine their use rather than redesigning the brand.

## Findings and priorities

P1 = recurring completion/recovery or trust problem worth addressing in the next wave. P2 = useful enhancement after the primary paths are coherent. Evidence labels distinguish rendered observation (UI), implementation evidence (Source), and proposed opportunity (Design).

| Finding | Evidence and user consequence | Recommendation | Packet |
| --- | --- | --- | --- |
| A saved recording has a weak path to immediate processing | Source: `PendingEntry.svelte` offers audio/status but no processing command; `ActivityDrawer.svelte` has Process now if stable. Activity groups waiting and running, and renders remaining time in raw seconds. | A compact waiting summary, human-readable time, and the same guarded command beside the pending recording. | UX12 / P1 |
| Different destinations share “Needs attention” | UI: header shows only failure count when work also exists. Source: library attention covers holding/unfiled/audio/cleanup issues; Activity covers job failures/interruption, including MayDo failures. | Make the category and unit explicit; connect organization issues and failed jobs without inventing a single inconsistent total. | UX13 / P1 |
| Shortcuts make people find the tool again | UI: Retranscribe older recordings opens Data and maintenance with Retranscribe older entries still closed. Source: maintenance disclosure state and section navigation are separate. | Typed destination requests open, reveal, and focus the intended panel; preserve contextual entry points. | UX13 / P1 |
| The same health response is treated differently | Source: `/health` returns structured checks with HTTP 503 for required failures. Activity throws before reading that body; Settings validates and displays its checks. | One diagnostics reader/renderer that retains useful checks on 503 and distinguishes transport/schema failure. | UX13 / P1 |
| Finding a rare tag can falsely appear impossible | Source: index tag list defaults to 200, caps at 500; Find a tag searches the returned list locally. | Search the full tag index before limiting results; distinguish library totals from filtered matches. | UX14 / P1 |
| No-match recovery is too broad | Source: the empty-state action resets search and filters together; tag AND behavior is explained in a CSS-hidden area. | Keep the query while widening filters, or clear only the query; show tag combination semantics beside active tags. | UX14 / P1 |
| A MayDo review session is organized around recordings | UI/Source: MayDos navigation filters entry cards; each entry has its own review. Direct badge-to-tab already helps. | Add a paginated action worklist within MayDos, keeping Entries as an alternate view. | UX15 / P2 |
| Reader tools remain visible outside their context | UI: MayDos still displays Copy transcript, Find in entry, and the full player before its content, particularly costly on compact screens. Source: these controls sit outside the transcript-tab condition. | Make the action row tab-specific; retain source playback and global entry actions. | UX16 / P2 |
| Transcript presentation, engine, timing, and audio source are separate concepts | Source: Readable/Original, candidate notices, Bark comparison and audio improvement each own part of this. Existing pending-version notices are useful. | A compact, truthful version summary and one review entry point; never imply approximate timing is exact alignment. | UX16 / P2 |
| Repeated filter setups have no named home | Source: session/URL state exists; no named saved-view surface. | Optional browser-local saved views, reusing the canonical filter state. | UX17 / P2 |
| Day navigation can imply more date certainty than legacy data provides | Source: `journalQueryLib.dayOf()` assigns month-only folder records to day 01 and otherwise uses file mtime; `JournalIndex.years()` aggregates that day. Card presentation can label inference, but day counts carry no precision. | Separate known recording days, month-only records, and inferred file dates before extending exact-day promises. | UX18 / P1 trust prerequisite |
| Help and settings framing lag current capabilities | Source: difficult-audio Help describes large-v3/turbo but omits current Bark/default behavior. General Settings mostly explains the layout. | Update task guidance and use a compact effective-settings summary with exact destination links. | UX13 / P1 help, P2 summary |

## Delivery tracker

| Phase | Packets | Status | Notes/issues and next milestone |
| --- | --- | --- | --- |
| A: Connect everyday work | UX12, UX13, UX14 | Not started | Begin with the saved/waiting recording path. No production interactions verified by this review. |
| B: Strengthen reading and date trust | UX18, UX16 | Not started | Date provenance needs additive index support; version UI must reuse existing acceptance safeguards. |
| C: Reduce repeated review/setup | UX15, UX17 | Worklist continued in UX27 | UX27 owns the MayDo worklist. Saved views are still proposed. |

| Packet | State | Dependencies | Notes/issues | Acceptance/evidence |
| --- | --- | --- | --- | --- |
| UX12 Waiting recordings | Not started | Existing activity/process-now contract | Keep file stability checks and queue policy. | C12, pending |
| UX13 Recovery destinations | Not started | Existing health/settings/activity contracts | Keep category counts separate until identity/deduplication is defined. | C13, pending |
| UX14 Search/tag clarity | Not started | Add complete tag lookup contract | Do not search only loaded summaries or cap before matching. | C14, pending |
| UX15 MayDo worklist | Continued in UX27 | See the [UX27 worklist](LOCAL_JOURNAL_UX_REVIEW.md#ux27--review-maydos-across-recordings) | Develops deferred UX09 with source-backed duplicate grouping. | C15 shared with UX27 |
| UX16 Focused reader | Not started | Existing version/reader state | Do not rename raw engine output “verbatim” or silently accept candidates. | C16, pending |
| UX17 Saved views | Not started | UX14 canonical scope semantics | Needs preference schema/version and unavailable-filter handling. | C17, pending |
| UX18 Honest date precision | Not started | Add date provenance to derived index | Preserve legacy clients/sorting while exposing uncertainty. | C18, pending |

Update each row with date, changed files, checks, observed outcomes, residual issues, and commit when implemented. Mark Needs review when functional checks pass but required rendered/input checks remain. A review or existing reusable component does not make a packet Verified.

## UX12: Make waiting recordings actionable where they are found

**Result:** after recording/importing or opening DW, the person can find waiting audio and request earlier processing without hunting through tools.

1. Add a compact summary only while relevant work exists: for example “2 waiting · 1 processing” near Activity or the library result heading. Clicking Waiting opens the matching Activity subset. Show separate failure information when present; do not let it erase the running/waiting indication. Do not prepend all pending files to every search result.
2. Pending entry shows “Waiting for file to finish changing”, “Ready to check in 21 min”, and **Process now**. Put the guard in adjacent help: “Checks that the file is stable before starting.” Use seconds only for the final minute and absolute ready time as secondary detail. At zero, say “Ready for the next check”, not Processing until acknowledged.
3. Reuse one client command/state path from Activity and PendingEntry. Disable only while a request is pending, disconnected, or the stage is ineligible. On 409/file-still-changing, retain the recording and show the specific reason. On an uncertain network outcome, refresh job state before repeating the request. Queue-disabled is a separate reason; Process now must not silently enable queues.
4. Keep the configured 30-minute policy and server stability guard. No bulk bypass action in this packet. After capture Save, existing Open entry leads to this actionable pending state; View activity lands on this item/subset rather than unrelated historical failures.
5. Keep usable audio/reader content mounted during updates. Completion updates the same selection when its transcript becomes available. Do not steal focus, auto-start playback, or jump another reader to the new entry.

Owners: `ActivityDrawer.svelte`, `PendingEntry.svelte`, `AudioRecorder.svelte`, shell Activity trigger, shared `activityState.js`, existing process-now HTTP handler and activity store. A proposed shared command helper is appropriate; a new queue is not.

**C12 acceptance:** fixture cases for a 21-minute wait, a newly written file, concurrent processing/failure, disabled queue, disconnect during request, and completion while another entry is open. Verify both entry points invoke the same guarded operation, repeated clicks do not duplicate work, countdown wording is honest, and selected/list/audio positions survive. Exercise keyboard and compact layout.

## UX13: Give recovery and settings precise destinations

**Result:** a message or shortcut leads to the relevant remedy with enough context to act.

1. Distinguish **Processing issues** in Activity from **Library issues** in the rail. Explain the latter with labeled subsets: Unfiled, Holding, Audio problems, Cleanup problems. Provide a direct link from Library issues to Processing issues for jobs with no indexed entry. Keep existing filters and usable originals. Do not treat all original-only entries, suggested MayDos, or optional unconfigured cleanup as failures.
2. Count jobs as jobs and entries as entries. Compute entry counts across the appropriate indexed scope; a single entry with two issue types contributes once to an overall entry total and may appear in both labeled subsets. Do not sum per-category counts into a false unique total. Until complete aggregates exist, omit the total rather than count the loaded page.
3. Introduce a small destination type such as `{section, panel?, itemId?}` for Settings/Activity navigation. Retranscription opens `Data and maintenance/transcription`, tag maintenance opens `.../tags`, cleanup configuration opens `Cleanup and MayDos`, and recovery opens its exact subset. Expand and reveal the target, then focus its heading or first appropriate control. Opening a panel must not start a batch, model draft, or write automatically. Back/Close returns to the originating control and retains library state.
4. Share diagnostics response parsing. Read structured health checks on 200 or 503; validate the shape. Show failed required transcription checks and degraded optional cleanup distinctly. A malformed body/network outage gets a separate retry state. Preserve copyable diagnostic details without placing raw config in daily screens.
5. Settings General can become a compact **Current setup**: effective default model, cleanup availability, watched locations, and links to their real settings. Distinguish display-only values from editable controls. The model chooser already saves immediately with server acknowledgment; preserve it. Closing with an unsaved model change must either retain it explicitly or offer Discard/Keep editing. Do not add fake editable fields for the remaining configuration.
6. Refresh Help using current task paths: Bark as configured default, Whisper alternatives, automatic preparation plus manual presets, estimated timing limits, review/acceptance and readable cleanup. Preserve local-processing, recovery and data-retention explanations. Link Help to exact destinations rather than a generic Settings landing page.

Owners: `SettingsDrawer.svelte`, `ActivityDrawer.svelte`, `HelpDrawer.svelte`, `Transcriptions.svelte`, shell drawer dispatch, `/health`, `JournalIndex.filterSql()` and additive issue aggregates. Share definitions/types so frontend and agent-facing results cannot disagree about “attention”. Existing MCP remains read-only; no new mutation tools implied.

**C13 acceptance:** one shortcut opens the correct expanded section at desktop/compact size; Close restores focus. A 503 health fixture with valid checks remains actionable; malformed JSON does not masquerade as a healthy service. One entry with multiple errors, one failed unindexed job, and a usable original-only entry produce honest categories. Check Help against actual available controls and confirm no model work starts merely by opening recovery.

## UX14: Make search narrowing and recovery self-explanatory

**Result:** a person knows the current scope, can find an uncommon tag, and can widen a search without rebuilding it.

1. Keep the result summary and removable filter chips close to search. For multiple tags, show “All selected tags” at the chip group. Preserve current AND behavior; introducing OR would require an explicit server contract and separate decision.
2. In no-match state, show the query and active restrictions, **Clear filters** (retain query and named view), **Clear search** (retain filters), and, when a named view restricts results, **Search entire library** (retain query, clear narrowing scope). Show only applicable actions. Reuse canonical state helpers and history behavior. Do not invent “12 matches without filters” without an actual count query.
3. Replace local-only Find a tag with an indexed full-vocabulary lookup. Query before limit; return `{items, hasMore, countScope}` with bounded pages. Show “Library totals” for global counts, including whether Holding/Trash are excluded. Keep the current short frequent-tag list for idle browsing and retain selected tags even when outside that list. No all-sidecar browser hydration.
4. Keep date-navigation totals explicitly global. If contextual date counts are added later, label them Matches and use the same full server query scope; do not silently switch count meanings. Avoid disabled duplicate Starred/MayDos buttons when their named view already expresses the condition; the scope label should carry that meaning.

Owners: `Transcriptions.svelte`, canonical filter/query helpers, `/notes/tags`, `JournalIndex.tags()`, relevant metadata types. Frontend-only changes cannot satisfy full tag lookup.

**C14 acceptance:** a tag below the first 500 by frequency is findable; selected rare tags remain visible; two tags clearly mean AND. Test query+date+starred no-match recovery, named MayDos scope, history Back, paging beyond 50, and stale network responses. Counts must use their documented scope and selected entry must not be silently replaced.

## UX15: Review MayDos across recordings

The worklist and duplicate review now belong to [UX27](LOCAL_JOURNAL_UX_REVIEW.md#ux27--review-maydos-across-recordings). The earlier proposal is retained below.

**Result:** MayDos supports deciding what to do, with recordings as evidence and context.

Within the existing MayDos destination add **Actions / Entries**. Keep Entries as the current recording list. Make Actions the default for this destination after first-use explanation; remember the chosen presentation as a browser preference. Selected and Suggested are separate labeled filters with counts; start on Selected when there are selected actions, otherwise Suggested. Done and Dismissed remain available under a completed/history filter. Never promote a suggestion automatically.

Each action row contains its title, status, recording title/date, and a short source-quote preview. Primary action follows the existing status mapping; retain Dismiss, reversible status changes, row-level save errors, and Undo. **Open source** opens the existing reader at its MayDo/quote context; returning preserves list scroll/filter/focus. Playback uses real saved timing and explains missing/estimated timing. Add Copy selected actions only after explicit selection, in displayed order; do not introduce bulk status changes in the first implementation.

Add a server-owned paginated action query keyed by stable entry identity plus MayDo ID. Index validated sidecar actions and status summaries; apply date/tag/status filters before paging. Reuse acknowledged status writes and concurrency expectations, then reconcile the worklist after successful writes. Do not flatten the first page of entry summaries in the browser or regenerate actions for this view. Keep source quotes and human decisions intact on re-extraction.

Owners: `MayDoReview.svelte` shared row/status behavior, `Transcriptions.svelte` named view, proposed `MayDoWorklist.svelte`, `JournalIndex`, MayDo routes/shared state. Stable IDs and source provenance support later ExoMetaCortex integration; synchronization itself stays out of this packet.

**C15 acceptance:** action from entry beyond page 50 appears; every status has an accessible path; a failed/concurrent write preserves the previous decision and useful row; Undo works; opening/returning from source retains context. Test 0 selected but many suggested, all done, deleted/moved entries, missing timing, and extraction while reviewing.

## UX16: Keep reader controls tied to the current task

**Result:** content in every tab begins promptly, and the version being read/listened to is understandable.

1. Transcript keeps Readable/Original, Copy transcript, Find, passage selection, and audio controls. MayDos shows its review actions; Tags shows tag editing. Move transcript-only controls out of the MayDos/Tags primary row. Keep entry-wide More and previous/next/back. Preserve keyboard discoverability and all copy/export capabilities.
2. In MayDos, keep a compact audio control when playing a source; otherwise the row-level Play source reveals it on demand. Switching tabs does not accidentally restart playback. On compact screens keep current playback accessible without reserving the entire player area before every inactive tab.
3. Use the existing version notice as the entry point for **Transcript versions**. Clearly separate current transcription engine/date, Readable cleanup presentation, candidate readiness, audio source/preparation, and timing quality. Expand details on demand. Keep explicit compare/use/undo and source-change guards from audio improvement; do not build a competing acceptance path. “Original” means the original transcription view, not a guarantee of verbatim accuracy.
4. For long transcripts, add **Return to playback** when the person scrolls away from the active passage. Do not re-enable Follow unless asked. Preserve the current manual-scroll behavior and reader position. A full generated outline is deferred until there is a demonstrated navigation need and reliable source anchoring.
5. Quiet completed-only MayDo card badges: use neutral “1 saved MayDo” rather than amber “0 active / 1 saved”; active counts remain explicit. Preserve the direct badge-to-tab shortcut. Replace user-facing “raw only” with “Original only”, retaining technical field names in diagnostics.

Owners: `NoteCard.svelte`, `EntryReader.svelte`, existing audio review/version components and shared presentation helpers. Consolidate UI routing, not the distinct underlying concepts or preservation guarantees.

**C16 acceptance:** Transcript/MayDos/Tags at 390, 768, 1280 and 1920 widths; no hidden essential action or overlapping player; keyboard and touch equivalents for hover controls. Candidate + usable saved transcript + approximate timing remain accurately labeled. Return to playback works after manual scroll without changing Follow. Copy preserves paragraphs; selecting passages, accepting a candidate and status Undo retain existing contracts.

## UX17: Save useful views without creating another organizer

Add **Save view…** for the current query/filter/sort combination, followed by a small Saved views disclosure in the rail. Require a name; allow rename/delete. Store versioned preferences in this browser and state that scope. Save query, named view, date restriction, tags, status and sort; exclude selected entry, page cursor, loaded data, audio time and transient dialogs.

Start with absolute date ranges. Relative Today/This week views require an explicit library-timezone and day-boundary contract; do not quietly turn a saved absolute range into a moving target. Restore through the existing canonical state path. Preserve filters whose tag has since disappeared, explain the empty result, and offer editing rather than silently broadening it. Browser Back must work normally. No sync/account service or saved transcript payload.

**C17 acceptance:** saved view survives browser restart; renamed/deleted view leaves journal data untouched; old preference schema and storage failure recover; refreshing a saved view starts a fresh server query; no stale cursor or off-screen selected entry is restored accidentally.

## UX18: Make calendar precision match the source

Retain month totals, but add explicit derived provenance: confirmed recording date, date from filename, month-only folder, or inferred file timestamp. Preserve existing source metadata; do not overwrite sidecars merely to rebuild the index. Keep a compatibility day/sort key for older clients while exposing precision separately to the new calendar.

Within a month, exact or date-derived recording days populate the calendar under their documented provenance. Month-only recordings appear in a **Day unknown · N** row that filters that subset; inferred file dates have a clearly labeled separate inclusion option/group. Their counts still reconcile with the month's documented total. Do not label a fallback day 01 as an exact recording day. If no month is known independently of mtime, expose it under an inferred-date grouping, not a known recording month.

Own the additive index schema/rebuild, API types, date filtering, and rail grouping together. Resolve timezone policy explicitly: date-only recording metadata remains that day; timestamps convert by the documented library timezone; file-mtime fallback remains visibly inferred. Existing URLs must retain compatibility or have an explicit migration. Date correction remains a human decision with clear effects on grouping.

**C18 acceptance:** exact filename date, confirmed date, month-only folder, inferred mtime, leap February, timezone boundary, and undated legacy records. Counts reconcile across months/unknown-day groups; no records disappear; old client callers still work; rebuilding leaves source sidecars byte-identical.

## Shared icon, color, density and accessibility direction

Keep `AppIcon.svelte` and current semantic tokens. Use amber for selection/active emphasis, neutral for saved/inactive information, informational treatment for pending work, success for acknowledged completion, and danger for actual failure or destructive action. Pair every status with words or a meaningful icon; color alone must not distinguish state. Verify token use in disabled/hover/focus/selected states rather than assuming nominal colors pass contrast.

Use the same icon for the same action in cards, reader, Activity and Settings. Keep visible labels on navigation and uncommon commands. Icon-only compact controls need accessible names and a touch/keyboard-discoverable explanation. Counts use tabular numerals and align at the trailing edge; never let long titles collide with them. Eliminate redundant control rows before shrinking fonts or targets.

Each implementing packet checks 390px compact layout, keyboard focus/return, native select options, error wrapping and long titles. Use larger desktop widths for pane composition. Verify actual 200% zoom and physical touch separately; a narrow viewport is not proof of either. Retain reduced-motion behavior and usable offline reading.

## Starting prompt

> Implement UX12 from docs/UX_CONTINUITY_REVIEW.md. Read repository instructions, the current app UX spec, activity/process-now routes, capture state, and pending reader first. Use one shared guarded command from Activity and PendingEntry; keep the existing settle policy, file-stability checks, disabled-queue behavior and acknowledged job semantics. Add compact waiting/processing discoverability and human-readable countdowns without pushing search results down or stealing selection. Verify C12 with isolated fixtures and desktop/compact keyboard checks, preserve unrelated changes, update the packet tracker with evidence and remaining issues, and commit this completed batch. Do not run bulk processing against the real journal or publish.

## Review execution note

2026-11-22: Source and synthetic rendered review completed. The app's existing architecture remains the recommended foundation. Small recovery/discoverability fixes take precedence over a dashboard, new navigation rail, new transcription engine, or broad visual refresh. New packet implementation has not begun. Reusable opportunity-review guidance was carried separately into UXcalibur; app-specific journal content and evidence were not added to the public skill.
