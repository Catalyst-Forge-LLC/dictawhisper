# UX34 · Speaker attribution in DictaWhisper

**Draft for review · 2026-12-21 · Not started.** Based on repository inspection and upstream documentation. The proposed workflow, local runtime, and accuracy on DictaWhisper recordings are untested.

For someone revisiting a call or interview, the first win is hearing who made a commitment without replaying the entire recording. From one entry, choose **More → Label speakers**, play a suggested turn, name the speaker if useful, and correct any wrong assignment. Return later to the same playable turns with the model offline. Once that workflow earns trust, carry reviewed speaker information into passage search, Ask, saved briefs, and MayDos.

## What DictaWhisper can reuse

| Existing capability | Opportunity and constraint |
| --- | --- |
| Bark Pro and Whisper keep timed segments and can keep word timings. | Use the engine already selected for the recording. Bark timings are estimates. Older entries may contain only segment timings or plain text. [Recording types](../src/types/transcription.ts) · [Bark timing](BARK_EXPERIMENT.md) |
| Playback resolves the entry’s selected audio and checks its revision. | Run diarization against the same audio and clock used by **Play**, including an accepted enhancement. Both the audio and the separate transcript projection can change. [Audio resolution](../src/lib/audioLib.ts) · [Passage evidence](../src/lib/passageEvidenceLib.ts) |
| Passage search, citation navigation, and saved moments already jump into the reader. | Reuse the existing audio-only and verified-passage jumps. Keep speaker metadata outside the words, offsets, and fingerprints that make those links work. [Reader navigation](../client/src/lib/components/Transcriptions.svelte) · [Passage references](../src/shared/passageReference.ts) |
| Readable cleanup and corrections can reflow the same words into different paragraphs. | A paragraph can span multiple voices. Start in a dedicated **Speakers** panel and add speaker names to evidence only where the exact words can be attributed. [Alignment](../src/lib/alignLib.ts) · [Correction storage](../src/lib/transcriptCorrectionLib.ts) |
| Ask verifies quotes and UX33 saves editable briefs with durable citations. MayDo extraction assumes a personal recording. | Extend attribution at the evidence layer after review. Treat the speaker making a request and the person expected to act as separate facts. [Ask evidence](../src/lib/journalAnswerEvidenceLib.ts) · [Brief storage](../src/lib/journalBriefLib.ts) · [MayDo prompt](../src/prompts/mayDos.ts) |

## How it works

Transcription supplies words and their timing. Diarization listens for distinct voices and supplies anonymous speaker intervals on the audio clock. An alignment step relates the two where timing allows it. WhisperX illustrates this combination. DictaWhisper can evaluate diarization as an optional pass alongside its existing engines. [WhisperX architecture and limitations](https://github.com/m-bain/whisperX)

```mermaid
flowchart LR
  A[Recording audio] --> B[Bark Pro or Whisper]
  A --> C[Local diarization]
  B --> D[Timed Original words]
  C --> E[Anonymous speaker intervals]
  D --> F[Speaker turns with playable evidence]
  E --> F
  F --> G[User reviews and names turns]
  G --> H[Speaker-aware search, Ask, briefs, MayDos]
```

**Pilot engine.** Evaluate pyannote Community-1 in an isolated Python environment. Its gated download requires accepting the model terms and authenticating during setup. Pin the tested model revision and Python dependencies, keep setup separate from inference, and load the weights from disk. Use its regular diarization output to retain overlapping speakers. The exclusive output can help align words during single-speaker stretches. [Community-1 model card](https://huggingface.co/pyannote/speaker-diarization-community-1)

**Runtime.** Start with an explicit CPU run on the DictaWhisper server. Verify Windows Python, PyTorch, and FFmpeg compatibility with the actual runner. Prefer the existing FFmpeg executable for downmixing and resampling to 16 kHz mono, and test passing the resulting waveform to the model. Keep silence and all time offsets. If adding GPU later, use the existing ASR serialization in `whisperLib.ts` and measure contention with recording jobs. Disable model-library telemetry, confirm inference with the network blocked, and keep credentials, audio, transcripts, names, and voice embeddings out of diagnostic logs. [pyannote telemetry and waveform input](https://github.com/pyannote/pyannote-audio) · [TorchCodec setup](https://github.com/meta-pytorch/torchcodec#installing-torchcodec) · [Local ASR queue](../src/lib/whisperLib.ts)

## Reader workflow

1. **Start.** **More → Label speakers** opens the Speakers panel for the selected recording. Show **Find speakers** and a brief explanation that results are suggestions from this audio. A missing runtime or model shows **Speaker setup** with the missing prerequisite. An unavailable or changing audio file shows the reason and a way to return to the transcript. Opening the panel only reads status.
2. **Analyze.** **Find speakers** queues one run for this recording. Show **Waiting**, **Finding speakers…**, or **Processing interrupted** as appropriate. The person can cancel or return to the transcript and check the result later. Activity can link back to Speakers. Show stage text for work without measurable progress. Repeated starts for the same active run reopen its status. Save the first successful run as anonymous suggestions so they can be reopened later. An empty result says **No speech turns found**.
3. **Listen.** Show a chronological list with timestamp buttons, a text label, and an Original excerpt when supported. A label is `Speaker 1`, a name assigned in this recording, **Unknown**, or **Overlapping speech**. Use text and a neutral icon or accent to distinguish a **Suggested** turn from **Reviewed**. **Play 0:42** uses the existing audio player. **Open passage** appears when the jump can anchor to the transcript. **Back to speakers** restores the filter, scroll, and last control. After the first result is saved, the action becomes **More → Speakers**.
4. **Review.** Filter the list by speaker or **Needs review**. **Rename speaker** gives that recording’s group a display name. **Change speaker** fixes one turn, with choices for another group, a new group, **Unknown**, or **Overlapping speech**. **Confirm turn** marks a played, reviewed assignment. Naming a group leaves its other suggestions reviewable. A correction can be confirmed in the same save. Provide **Undo** for the latest acknowledged edit while its revision is current. Save and errors are announced inline, and a competing edit leaves the person’s draft available while they reload the current state.
5. **Reopen.** A saved result opens without starting the model. The panel stays compact on desktop and fits in the existing reader at 390 px, with wrapped controls, normal reading order, text alongside color, and keyboard access to play, edit, and return. Keep audio controls and timestamps near the row they act on. If a fresh analysis is requested after review, present it as a separate result until the person elects to replace the suggestions and reviews any unmatched edits.

## Data and behavior contracts

### Source and timing

- Resolve and authorize the current playback audio on the server. Capture its `audioRevision` before processing and recheck before publishing and on each play. If the recording moves, resolve the current path by stable `entryId`. An accepted enhancement or replacement with a different audio revision leaves old assignments readable as **Needs review** and hides their old play actions. An unchanged playable revision supports existing cues after reload or restore.
- Normalize model output to finite intervals in seconds on the playback clock. Reject reversed, out-of-range, or duplicate intervals and handle silence, overlap, and no speech explicitly. Order anonymous labels by first appearance for display within one recording. IDs survive edits and are scoped to the entry. A different recording’s `Speaker 1` has its own identity.
- In Original, start with a conservative match. A timed word interval must fit within one speaker’s interval, avoid any overlap interval, and map unambiguously to displayed text. Short words that straddle a boundary stay unresolved. Use **Overlapping speech** when voices compete and **Unknown** for missing or uncertain alignment. For an old entry with coarse segment timing, only show text with a turn when the whole segment fits one unambiguous interval. Otherwise retain playable audio turns and leave transcript attribution unresolved. A Readable paragraph crossing turn boundaries carries no single speaker label.
- Keep a separate projection revision over source timing and speaker data. Recompute the projection after retranscription or cleanup while the audio revision still matches. Keep audio turns and human label edits anchored to time. Leave changed text associations unresolved until the new timing supports them. A rename or correction of a speaker keeps transcript revisions, search offsets, embeddings, and passage links valid.

### Storage and operations

- Store the accepted speaker record in an optional versioned `speakerAttribution` section of the entry sidecar. It holds the audio revision, model and run provenance, bounded time intervals, recording-local speaker IDs and names, explicit review decisions, and its own revision. Raw model candidates and job state can use a private job directory keyed by job ID. Remove candidate artifacts when abandoned or purged. Follow the entry bundle’s move, Trash, restore, and purge rules. Keep full turn payloads out of the initial index and ordinary socket summaries. Load them on demand for the chosen entry.
- Read, run and cancel, and edit can share a small proposed `/notes/speakers` route group. `GET` returns the current revision, capabilities, job state, and scoped turn page. `POST` dispatches validated `start`, `cancel`, `rename`, `assign`, `confirm`, and `undo` actions. For legacy entries, assign an identity only when someone starts a run, using the existing explicit link helper. Separate view, run, and edit states so the last useful saved result remains readable when setup or a new run fails. Return stable job and turn IDs, explicit actionable errors, and the acknowledged revision. Keep an active run unique per entry and recheck identity and revision before accepting results. [Entry identity and allowed paths](../src/lib/journalEntryLinkLib.ts)
- Apply edits against the current audio and speaker revisions. Read fresh disk state for writes, reuse the entry operation checks, merge human speaker edits during cleanup/ASR writes, and preserve the winner when a linked operation races. Check forced transcription and audio rescue acceptance/Undo. The server should reject a stale edit and return the current state, leaving the client’s unsaved input available. [Entry operations](../src/lib/entryOperationLib.ts) · [Human edits](../src/lib/humanEditsLib.ts) · [Audio rescue](../src/lib/audioRescueService.ts)

## Where reviewed speakers help next

### Passage search, Ask, and briefs

Start with **Said by** inside one recording. It filters turns by recording-local speaker ID and can include **Unknown** and **Overlapping speech**. If a later library filter is useful, apply the recording and speaker scope on the server before ranking and pagination. Keep names outside transcript content and embeddings. Existing match, copy, and playback behavior continues to use the same quote and source references. [Journal index](../src/lib/journalIndexLib.ts) · [Passage indexing](../src/lib/journalPassageLib.ts)

For Ask, attribute a source only if the exact cited evidence fits one reviewed turn. Start with entire source excerpts whose timing supports that claim. The current model adapter retains source IDs after validating the proposed support quote, so attributing a narrower quote from a mixed excerpt requires exact offset and timing validation, including repeated text. Revalidate a speaker revision after inference and render the name from verified metadata. For model context, use temporary speaker IDs where needed and resolve display names locally. Existing spoken names may already appear in the excerpt. Use a dedicated structured attribution field and a source link so a name mentioned in the recording can’t become the reported speaker. [Ask evidence](../src/lib/journalAnswerEvidenceLib.ts) · [Ask response validation](../src/lib/journalAnswerModelLib.ts)

When **Save to thread** stores an attributed citation, retain the reviewed label and provenance at the time of save. If the current speaker assignment changes, show the saved label and a cue to check its current source. Keep the authored paragraphs as saved, including edits. The recording link, audio fallback, and offline reopen should behave as they do in UX33. Apply the same evidence rule before carrying attribution into weekly reviews, thread comparison, or a future export. [UX33](LOCAL_JOURNAL_UX_REVIEW.md#ux33--save-a-source-linked-brief) · [Brief storage](../src/lib/journalBriefLib.ts)

### MayDos from conversations

Add an explicit **Review conversation MayDos** entry point after the speaker review workflow has been tried. Keep **Said by**, **Possible owner**, and **Addressed to** separate. If Alex says “Jo, can you call the supplier?”, Alex is the speaker, Jo is the addressee and requested owner, and acceptance is still open. If Jo says “I’ll call tomorrow,” verified attribution can support Jo as the proposed owner. Quoted third parties, uncertain pronouns, and overlapping assent leave ownership unresolved. Keep confirmation in the user’s hands for any personal task or handoff.

The current MayDo jump may point to the first cue of a longer excerpt. Verify attribution across the full supporting words before assigning any speaker or suggested owner. Keep existing MayDo IDs, statuses, groups, exports, and ExoMetaCortex receipts intact. Start with optional local provenance and require a separate receiver contract before adding speaker or owner fields to handoff. Cover both the standalone extractor and the current combined cleanup path when adding the explicit conversation mode. [MayDo source paths](../src/lib/mayDoWorklistLib.ts) · [Standalone extractor](../src/lib/mayDoService.ts) · [Combined processing](../src/lib/transcriptionLib.ts) · [Handoff](../src/lib/mayDoHandoffLib.ts)

## Delivery tracker

| Phase | Packet | Status | Work and open issue | Evidence to record |
| --- | --- | --- | --- | --- |
| Feasibility | UX34a · Play suggested turns from one recording | Not started | Isolated runtime, single-entry job, actual playback clock, audio-only fallback, basic Speakers panel. Windows setup and CPU latency are open. | S1–S4. Synthetic fixtures plus an operator-chosen call. Record model/runtime, recording duration, elapsed time, memory, and missed or wrong assignments. |
| Review | UX34b · Rename, correct, and confirm | Not started | Revisioned edits, Undo, within-entry filter, reviewed state and reprocessing behavior. Check how often a cluster needs a turn-level fix. | S5–S7. A keyboard run on desktop and at 390 px, concurrent edits, audio replacement and undo. |
| Evidence | UX34c · Reviewed speakers in search, Ask, and briefs | Not started | Stage in-recording search before Ask and brief snapshots. Keep mixed excerpts usable without names. Evaluate whether library filtering is worth adding after that. | S8–S9. Same-name recordings, citation playback, changed label and stale in-flight result, saved brief with model offline. |
| Actions | UX34d · Conversation MayDos | Not started | Try attribution and user-reviewed owner suggestions with established handoff behavior. Assess whether ownership is usually explicit in real recordings. | S10. Requests, commitments, quotes, overlapping speech, preserved statuses and receipts. |

**Follow-up decisions.** Revisit optional GPU, multi-channel call input, longer recordings, and batch processing after the first two packets record real editing effort and runtime. Keep speaker matching scoped to the recording throughout this roadmap. Weekly reviews and thread comparisons can use UX33’s brief save independently, with named evidence following the UX34c gate.

### Packet handoff and dependencies

- **UX34a** owns a new local runner adapter and read/write service, a fixture-backed job lifecycle, and a minimal Speakers panel attached through `NoteCard.svelte` and `Transcriptions.svelte`. Reuse audio resolution, path policy, the existing player and source revision checks. Done when an explicitly initiated run produces playable, correctly timed anonymous turns, a recorded preflight runs offline, and fixture failures stay recoverable. Capture one real-call outcome only when the operator provides a recording for the evaluation.
- **UX34b** builds on the pilot’s stored results. Add versioned speaker edit operations, sidecar merge coverage, filter and review keyboard flows. Done when a real or synthetic turn can be named, corrected, confirmed and found after reload, and reprocessing boundaries pass S5–S7.
- **UX34c** depends on verified review and source mapping. Extend `journalAnswerEvidenceLib.ts`, `journalAnswerModelLib.ts`, and `journalBriefLib.ts` with optional structured speaker evidence, leaving existing references readable. For any library-wide filter, add an index-backed predicate with old-data and empty-state behavior. Done when speaker-aware evidence remains playable and saved attribution has an explicit history after a later correction.
- **UX34d** depends on reviewed evidence and an explicit conversation extraction mode. Extend the MayDo workflow to offer a proposed owner with supporting words. Verify status and receipt stability before any separately versioned handoff change.

## Acceptance scenarios

| ID | Trigger and fixture | Observable result |
| --- | --- | --- |
| S1 | Open an entry with old sidecar data and no model installed. Open **Label speakers**. | The transcript and playback work. Setup names the missing prerequisite. Opening Speakers starts no job and writes no sidecar. |
| S2 | Analyze a fixture with known alternating turns, quiet speech, a short interruption, silence, and overlap. Exercise both Bark and Whisper timings plus an entry without words. | Timestamps play the intended intervals. Unknown or mixed evidence stays explicitly unresolved. The old entry offers audio-only turns where needed, and Original text matches its pre-run copy. |
| S3 | Start twice, cancel, and simulate a restart during a run. Repeat with one recording moved and one audio revision changed while running. | There is one active job per eligible entry. Interrupted work is visible and retryable. Stale audio output never replaces the last usable result. No orphaned job or accepted sidecar data remains after purge. |
| S4 | Run the isolated model with its weights present and network blocked. If provided, sample one clear two-person call and one noisy or overlapping section. | The model uses the local files. A listening check reports speaker swaps, missed short turns, overlap handling, and effort to correct. Record time and memory on the actual host. Treat the sample as a feasibility check. |
| S5 | Name a cluster, correct a turn to a different speaker, confirm it, and refresh. Exercise Undo and a second browser with a competing edit. | Names and review state persist separately. Undo checks the latest revision. A stale save preserves both the acknowledged edit and the unsaved draft. |
| S6 | Regenerate Readable, force ASR over the same audio, then accept different playback audio and Undo. Include a speaker edit while cleanup is running. | Speaker decisions follow the original audio clock. A new text projection can require review. A changed recording withholds old named cues, and restoring a matching revision permits playback again. |
| S7 | At 390 px and with desktop keyboard controls, filter, play a turn, jump to its text, and go back. | The panel fits without horizontal scrolling. Counts and states have text labels, focus returns to the triggering control, and the filter and scroll stay in context. |
| S8 | Search two recordings with equal display names. Ask about a mixed passage, a person named in a quote, and a reviewed single-speaker passage. Change a speaker assignment mid-generation. | Names stay recording-scoped. Only verified evidence produces named attribution. Changed or ambiguous provenance returns playable evidence with no current named claim. |
| S9 | Save an attributed Ask citation into a brief. Edit the brief, rename or reassign the source turn, and reopen with the model disabled. | The brief keeps its edited wording and saved label, signals the changed attribution, and still plays evidence when the audio revision matches. Existing UX33 briefs open normally. |
| S10 | Extract possible actions from a request, acceptance, quotation, ambiguous “we,” and overlapping “yes.” Exercise a prior Done action and its receipt. | Speaker and owner are distinct and ambiguous ownership stays open. Existing actions retain their IDs, statuses, groups and receipt history. |

## Starting prompt for UX34a

> Implement UX34a from `docs/SPEAKER_ATTRIBUTION_SPEC.md`. Add an opt-in, single-entry preview of local speaker turns using the current recording audio and existing reader player. Use a deterministic fixture for turn boundaries, missing timing, overlap, no speech, and interrupted runs. Check source revisions before publishing. Keep outputs local and confirm offline inference after authorized model setup. Preserve existing transcription, cleanup, citations, and entry navigation. Run S1–S4, record actual results and any unresolved setup or real-audio checks in the tracker, and leave UX34b–d for their own packets.
