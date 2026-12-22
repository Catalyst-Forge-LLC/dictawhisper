---
title: HTTP
---

File paths are resolved against configured roots, including existing parent realpaths. Internal `.dictawhisper` data stays out of the journal index and watchers. File operations return acknowledgments; callers must retain visible state until success.

| Method | Path | Purpose |
|---|---|---|
| GET | `/settings` | Effective read-only configuration, runtime paths, folder existence, capabilities, endpoints, local MCP command. Does not test model connections or create folders. |
| GET | `/health` | Shared doctor report with runtime/transcription/cleanup/search groups; `?fresh=1` explicitly reruns environment and connection checks. |
| GET | `/status` | Processing counts. |
| GET | `/notes/index` | Entry summaries. UI uses the paged search contract for the entire active library; legacy default index scope remains compatible. `all=1` requests all entries. |
| GET | `/notes/search` | `q`, repeated AND `tag`, dates/year/month, `folder`, `attention=1`, `starred=1`, `unreadable=1`, `mayDos`, repeated OR `mayDoStatus`, `sort`, `mode`. `page=1` returns `{hits,total,totalKind,hasMore,nextCursor,indexing}`; continue with the same normalized scope plus cursor. Lexical/filter pages cover exact global results. Ranked pages are bounded snapshots, label counts ranked, expire after 60 seconds, and return `cursor_expired` (409) for refresh. Legacy nonpaged response remains capped. |
| GET | `/notes/years`, `/notes/tags`, `/notes/stats` | Date/tag counts and derived index/embedding coverage. |
| GET | `/note?file=` | Full sidecar; `download=1` exports JSON. |
| POST | `/note` | `{file,displayTitle?,starred?,tags?,expectedTags?,mayDo?:{id,status,expectedStatus?}}`. Title changes do not rename audio. Conditional Undo rejects newer tags/status decisions. |
| POST | `/notes/transcript-corrections` | `{file,source,cueIndex,transcriptRevision,audioRevision?,expectedRevision,replacement}` saves a human correction to the reviewed passage. The current revision and cue are checked before writing. |
| POST | `/notes/transcript-corrections/remove` | `{file,id,expectedRevision}` removes a saved correction with revision checking. |
| POST | `/notes/transcript-corrections/reapply` | `{file,id,expectedRevision,cueIndex,transcriptRevision,audioRevision,replacement}` attaches a correction needing review to a confirmed current Readable passage. Use `null` for unavailable audio revision. |
| POST | `/notes/transcript-corrections/undo-reapply` | `{file,id,expectedRevision}` restores the previous anchor for the latest reapply when its receipt is still current. |
| GET | `/audio?file=` | Allowlisted audio; `download=1` downloads it. Reading remains possible when audio is missing. |
| POST | `/audio` | Multipart `file`/`audio`, optional `clipName`, `uploadId`. 202 acknowledges saved audio and Activity identity; does not mean transcription finished. |
| GET | `/audio/upload?uploadId=`, `/audio/capabilities` | Recover an upload receipt; supported formats/size capabilities. |
| GET | `/notes/activity` | Durable capture/processing summaries and MayDo backfill state. |
| POST | `/notes/activity/retry`, `/notes/activity/process-now` | Explicit retry/quiet-write-guarded processing for a saved Activity ID. |
| POST | `/transcribe/force`, `/process/force`, `/process/skip` | Retry transcription, retry cleanup, or retain Original and skip cleanup. |
| GET | `/notes/may-dos/capabilities` | Extraction availability and configuration remedy. |
| POST | `/notes/may-dos/extract` | `{file}` explicitly extracts grounded suggestions, preserving decided actions and current human edits. |
| POST | `/notes/may-dos/handoff` | `{origin,items:[{entryId?,file?,id,expectedStatus}]}` produces a versioned ExoMetaCortex import file for 1–50 explicitly chosen actions. A changed status or missing action fails the batch with `stale_maydo` (409). |
| GET | `/notes/may-dos/handoff/history` | `destination`, `state=changed\|current\|unavailable`, `cursor`, `limit`. Shows confirmed archive snapshots and compares each with the current local status. |
| POST | `/notes/may-dos/handoff/receipt` | Records an archive’s confirmed direct handoff as `{destination,sent,snapshots}`. `sent` and `snapshots` carry matching stable item identities. Older receipts leave newer confirmed snapshots in place. |
| GET | `/notes/may-dos/source` | `{entryId,id}` resolves a stable handoff link. Opens the current verified passage where available, or returns the recording for a MayDos fallback. |
| GET/POST | `/tools/may-dos/backfill` | Persisted scoped extraction job. POST Start `{year?,refresh?}`, or `{action:stop\|resume\|retry_failed,id}`. Stop finishes the current entry. Restart requires explicit Resume. |
| GET | `/notes/trash` | Retained bundles and recovery-needed receipts. |
| POST | `/notes/trash/remove` | `{file,requestId?}`. UUID receipt is idempotent for the same removal. Hash-verified bundle includes sidecar, working audio, `_original` and `_clean` variants. Acknowledgment supplies `trashId`, `entryId`, and original path. |
| POST | `/notes/trash/preview` | `{id}` restores to the original path or a collision-free Keep both name. |
| POST | `/notes/trash/restore` | `{id}` restores actual retained files. Keeps both on collision; no overwrite. |
| POST | `/notes/trash/recover` | `{id}` reconciles interrupted receipts only when retained bytes are accounted for; ambiguous copies are retained and full paths reported. |
| POST | `/notes/trash/purge` | `{id,confirmation:"DELETE AUDIO AND TRANSCRIPT"}`. Only acknowledged, unlocked Trash bundles; recovery bundles cannot be purged. |
| POST | `/notes/organization/preview` | `{file,date?,unfile?}` returns both entries, included files/sizes, destination, Keep both destination, and fingerprint. Recording date must be a real `YYYY-MM-DD`. |
| POST | `/notes/organization/apply` | Same scope plus `fingerprint`, `action:keep_both\|keep_existing\|replace`, and `confirmed:true` for replacement. Replacement first saves the existing bundle in Trash. Stale previews return 409. Moves preserve entry identity and reconcile the derived index. |
| POST | `/holding/resolve` | Compatibility `rename`/`unfile` move entire bundles; legacy `overwrite` is rejected in favor of reviewed preview/apply. |
| POST | `/tools/entries/identity` | Explicit legacy ID backfill; reports assigned/current/failed with paths. Busy entries remain retryable. |
| POST | `/tools/index/rebuild` | Rebuild words cache from configured roots; never retranscribes or calls an embedding model. |
| GET/POST | `/tools/probe` | Current pending-audio scan. UI uses check-only `{apply:false}`; legacy `{apply:true}` remains available to explicit API clients. |
| POST | `/tools/probe/mark` | `{files}` from the completed check-only scan, rechecked before unreadable metadata is written. Audio is retained. |
| POST | `/tags/consolidate/preview`, `/tags/consolidate/apply` | Proposed groups (including affected entry counts), then explicit reviewed groups. Model synonyms start unselected in Settings. Batch merge has no Undo. |

The irreversible `delete-transcription` socket event is deprecated and removes nothing. Use acknowledged Trash. Validation/conflict/file-operation failures report an error; retained-path details are included when reconciliation needs review.

## Search pagination and MayDo records

HTTP callers can opt into the page contract with `GET /notes/search?page=1`: `items`, `total`, `countKind` (`exact` or `ranked`), `hasMore`, `nextCursor`, and actual `mode`. Ranked responses also include `candidateLimit` (500) and `expiresAt` (60 seconds). Pass `cursor` with the same query/filter/sort parameters to continue. Cursor errors return `invalid_cursor` (400) or `cursor_expired` (409); refresh by omitting the cursor. Without `page=1`, the legacy `{ hits, count }` response remains available; its `count` is the returned array length, not a corpus total. Existing MCP search keeps its array response.

Sidecars store a `mayDos` array (ID, title, verb, source quote, audio start/end, status, and timestamps), plus `mayDoExtraction` version, source hash, model, host, and timestamp. Failures set `mayDoError` without replacing existing actions.

The handoff response uses `schema: "dictawhisper.maydo-handoff"`, `version: 1`, an `exportedAt` UTC timestamp, and `items` with stable recording and action IDs, their statuses and titles, and source context and links. An item needs either a stable `entryId` or an allowlisted sidecar `file`. A legacy recording gets an ID after the export selection is validated. Supply the HTTP(S) origin that the receiving device uses to open DictaWhisper. The response contains no sidecar paths, audio, or full transcript. Import the file explicitly in ExoMetaCortex.

Handoff history is stored in `.dictawhisper/maydo-handoff-history.json` beside the journal index. Its identity combines recipient origin, archive ID, recording ID, and MayDo ID. Receipt status and snapshot timestamps come from the direct acknowledgment. Missing local actions retain their last confirmed archive state and stay out of changed-only resend batches. Direct receipt storage includes labels and statuses. Passage quotes stay with the source sidecar and the approved handoff.

API clients retain `mayDoCount` and numeric `skipped` compatibility. Summaries also expose `mayDoTotalCount`, `mayDoStatusCounts`, and `skipReasons`. `POST /tools/may-dos/backfill` accepts `action: start | stop | resume | retry_failed`, plus `id` for stale-job protection; Start accepts `year` and `refresh`. `GET /notes/may-dos/capabilities` reports configuration availability without calling the model.

Activity history is stored in `.dictawhisper/activity.json` beneath the configured index directory. Backfill scope and acknowledged outcomes persist separately in `.dictawhisper/maydo-job.json`. Results remain in entry sidecars. After a restart, unfinished jobs are interrupted and require explicit Resume.

## Transcript corrections

Use the source, current `passageContext` revisions, and the passage’s zero-based cue number from the reader. `expectedRevision` is the sidecar’s `transcriptCorrectionsRevision`, or `""` for its first edit. `replacement` is the full corrected passage. The response includes the current `note`, the new `revision`, the saved `correction` when applicable, and placement status for the saved edits. Revision or audio conflicts return 409 with a recovery message.

The sidecar’s model transcript remains available as Original. DictaWhisper projects corrections onto Readable when their wording and context can be placed safely. Word search can return retained corrections awaiting review as `evidence.kind: "correction"` with a `correctionId`. This result opens the matching review. A reapply requires live Readable and audio revisions and preserves the original correction identity. Its response includes `canUndoReapply` for the current acknowledged revision. Playable passage evidence always uses current transcript and audio revisions.
