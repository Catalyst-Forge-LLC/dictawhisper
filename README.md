<p align="center">
  <img src="https://dictawhisper.com/logo.png" alt="DictaWhisper logo" width="128" />
</p>

# DictaWhisper

**A searchable voice journal on your computer.** This local web app lets you record or import voice notes, find them later, read the transcript, and replay the recording. Optional cleanup and MayDos help you turn a note into readable text and suggested actions to review.

Transcribe locally with **Bark Pro** (English, default) or [faster-whisper](https://github.com/SYSTRAN/faster-whisper). Cleanup uses [ollanet](https://ollanet.dev) with the host you configure. Each recording and its neighboring `.json` form a journal entry; a synced phone folder is optional.

Set `ollanet.machine` and `ollanet.cleanModel` for cleanup. With both Ollama and an OpenAI-compatible server on the same machine, the model selects the endpoint. Use `host:port` to pin a specific server. Define custom OpenAI-compatible ports and credentials in Ollanet's configuration. Settings and Activity show cleanup readiness.

Install from a Git checkout ([below](#from-a-checkout)). Starting with 0.1.11, the npm package ships compiled JavaScript and the inbox UI. Earlier releases through 0.1.10 do not start from npm installations. The selected model and its Python runtime remain separate prerequisites.

**Docs:** [dictawhisper.com/docs](https://dictawhisper.com/docs) · **Site:** [dictawhisper.com](https://dictawhisper.com)

Follow the project history in the [origin journal](ORIGIN-JOURNAL.md).

## Find the note after you record it

![DictaWhisper Inbox with a searchable library on the left and the selected Kitchen repair plan transcript, timestamps, audio controls, and MayDos tab on the right.](https://raw.githubusercontent.com/Catalyst-Forge-LLC/dictawhisper/main/site/static/screenshots/dictawhisper-inbox.jpg)

Actual Inbox showing three fictional entries. The transcript, timestamps, and action suggestions are synthetic fixture data; this capture does not demonstrate transcription or cleanup quality. Select an entry to read it beside the library, search for it later, or review its suggested actions in MayDos.

## Before you clone

Exercised path: Windows, Node 22.13+ (checkout scripts use `--experimental-strip-types`), pnpm, and an NVIDIA GPU with CUDA. Bark Pro uses an isolated Python 3.11 / CUDA 12.8 / BF16 runtime; Whisper uses Python with [faster-whisper](https://github.com/SYSTRAN/faster-whisper). `ffmpeg` and `ffprobe` are required for audio assessment and preparation, including unfiltered mode. macOS and Linux are unverified. Bark CPU mode is available but unverified; Whisper CPU mode is slower. Cleanup via [ollanet](https://ollanet.dev) is optional.

## From a checkout

```bash
git clone https://github.com/Catalyst-Forge-LLC/dictawhisper.git
cd dictawhisper
cp config.example.json config.json
pnpm install
# Set up Bark Pro first (PowerShell; use your Python 3.11 path):
# & ./scripts/setup-bark.ps1 -Python C:/path/to/Python311/python.exe
pnpm run doctor
pnpm dev
```

Ready signal: `pnpm run doctor` exits 0, or only warnings remain. Then open [http://localhost:7777](http://localhost:7777). For Whisper instead, set `transcription.model` to `large-v3` or `turbo` and point `whisper.python` at its interpreter. Once running, change the default in **Settings → Transcription**. Cleanup host and model are optional; raw transcripts still work.

LocalSlip is optional. `pnpm dev` and `pnpm serve` read existing `dictawhisper` and `dictawhisper-api` claims when available; they do not create claims. Without LocalSlip, the UI uses 7777 and the API uses `http.port` (8008 by default). Startup names both endpoints and gives the UI proxy the same API port. Claim ports separately if you want named assignments.

## Quick start

```bash
pnpm dev     # API + UI  →  http://localhost:7777
pnpm start   # API only on 127.0.0.1:8008
```

Hit Record, or drag an audio file onto the page. Flags, HTTP, MCP, and `retranscribe` live in the [docs](https://dictawhisper.com/docs).

## What you get

Files are the database. Each note is the recording plus a neighboring `.json`. Bark loads per recording. Whisper keeps a worker loaded between its jobs. Audio and transcript files stay on this computer. Cleanup sends transcript text to the host in `ollanet.machine` and is skipped when that is empty. Meaning search sends passage text and search queries to the embedding host approved in **Settings → Search**. Choose this computer or a specific trusted host for passage indexing. The inbox is loopback by default. `http.tailscale` puts the same page on your tailnet. Playback follows cleaned paragraphs using the transcription engine’s word timing estimates. If cleanup is skipped or fails, the inbox shows **raw only** or **cleanup failed**, and **Retry** is available. Transcription requires the selected engine’s local runtime.

## Capture and Activity

Record opens the compact capture panel and requests the microphone. Stop keeps a draft in the current tab; Save recording sends it, and Discard releases it without saving. Failed saves retain playback, download, and retry. Download unsaved audio before leaving the tab if you need to keep it.

Import accepts multiple WebM, MP3, M4A, WAV, or OGG files up to 80 MiB each, with two simultaneous uploads and per-file outcomes. Saved means the server acknowledged the audio bytes; transcription and cleanup continue separately. Imports never overwrite an existing audio file or sidecar. Stable upload identities let retries reconcile an unknown previous outcome.

Activity shows actual processing stages, sync eligibility deadlines, failures with specific recovery actions, recent completions, and bulk-job progress. Open a newly saved entry there to play it before its transcript is ready. System diagnostics run when expanded or explicitly refreshed. After a server restart, files still waiting to finish syncing are rechecked automatically against their latest write time. Queued or running processing appears as Interrupted and requires explicit resume; existing transcripts remain readable.

## Read, search, and listen

Select a card to read its full entry in the right pane. The entry list and detail pane scroll separately. On narrow screens, **Back to entries** returns to the cards. Hover over a transcript passage (or focus it with the keyboard) to copy its text; its timestamp still plays the audio.

Library and search results load in pages of 50. **Load more** keeps the current reading position, and reader **Next** continues onto the next page. Word searches show an exact matching count and sort the full matching set before paging. Meaning searches label their bounded ranked results; **Search words only** switches to exhaustive word matching. If results change or a ranked snapshot expires, **Refresh results** keeps the selected entry open.

When a word or meaning match belongs to a passage, the result shows the source excerpt. Open it to jump to the passage in **Readable** or **Original**, or use **Play** to listen at the displayed time. Estimated times are labeled. Use **Save moment** on the passage to return to it from **Saved moments** in the library. A moment stays with its recording when you move it. If the transcript or audio changes, DictaWhisper shows what can still be opened or played. A metadata match opens the recording.

To fix a misheard word, use the pencil on the passage, choose **Replay passage** to listen again, and edit the text in place. **Save correction** updates Readable and word search. It can also create a Readable view from an Original-only transcript. **Undo correction** reverses the last save while it’s current. The Original view retains the transcription model’s words.

Corrections travel with the entry through cleanup and retranscription. If a new model version changes the passage too much to place an edit safely, the saved wording stays in **Corrections needing review** and in word search. Open that result to review the saved edit against the current transcript.

In **Review correction**, compare the saved edit with a passage in the current Readable transcript. Play the current cue when it has timing, or use a nearby Original cue to help locate it. Choose the passage, edit its wording, then **Reapply correction**. **Undo reapply** returns the edit to its previous anchor while that revision is current.

To find an idea you remember in different words, select **Build passage index** in **Settings → Search**. DictaWhisper uses a separate embedding model from the model used for cleanup. It indexes eligible transcripts in the background, including passages near the end of long recordings. Search can use indexed passages as they become available. **Refresh matches** updates a search you already have open. **Pause passage indexing** stops the build and keeps the passages already indexed for that model. Changing the embedding destination or model requires approval to resume. Word search stays available across the whole library, including while the model is offline.

Choose **Ask this recording** in the reader or **Ask these results** after searching. You can also select up to 12 transcript passages and use **Ask selected passages**. The panel shows the scope and the configured Ollanet model and host. On submit, DictaWhisper sends the question and up to 12 source excerpts to that host. If the scope uses meaning search, the question can also be used to find passages through the approved embedding host. The answer shows how many passages it reviewed and links each claim to its source. Open or play a citation, then choose **Back to answer** to return. **Stop** cancels the request. You can save a cited excerpt as a moment or keep the findings you choose as a brief.

From an answer with sources, choose **Save to thread**, check the findings to keep, and choose or create a thread. Reopen it under **Threads → Saved briefs** to read or edit the title and text, or to play its cited passages. Saved briefs include a copy of the cited text and are available from the journal server with the model offline. When a transcript has changed, a citation can still play the saved time if the original audio matches.

Open **Review this week** near Dates, or from the search controls when the library rail is closed. Pick an inclusive range to see saved moments from recordings with a known day in that range. For an older recording with an unknown day, choose **More → Assign recording date…** in its reader. **Generate review** sends up to 12 Original excerpts to the displayed Ollanet host and shows decisions and open questions with citations. The review shows how much it sampled. Open a citation or select **Play** to listen from its timestamp, then choose **Back to review** to keep reading. Saved moments are available with the model offline, and generated reviews stay in the current view.

To try a cleanup model, open **More → Compare cleanup** in a recording, or **Settings → Cleanup and MayDos → Try on selected recordings** for up to five recordings. Choose a model available on your configured Ollanet machine and check its destination before previewing. The model receives Original transcript text. Compare the preview with the current Readable transcript, switch to Original, and listen to the recording where needed. Check flagged names, amounts, dates, negation, or omissions before choosing **Use this reading**. **Undo cleanup** is available while that version is still current. You can pause a batch and resume it from Settings. Use **Review MayDos** for any follow-up extraction.

Open **Chapters** in a longer recording and select **Generate chapters**. DictaWhisper sends excerpts sampled across the recording to the displayed Ollanet host. Each chapter opens its source passage, and timed chapters offer **Play**. Previously generated chapters remain available offline while their source still matches.

Choose **Record follow-up** from an entry or a saved moment. Review the source and optionally add a subject before starting the microphone. The subject appears in Activity while the new recording waits for transcription. Its link opens the earlier recording or saved moment and works with the model offline.

Open **Related** in a recording to see existing follow-ups and recordings that share distinctive phrases in Original. Each suggestion gives a reason and a passage you can open or play when audio is available. Dismiss a suggestion to hide it from that recording, or use **Undo**. Related works with the model offline.

Use **Add to thread** from a related suggestion or saved moment, or **More → Add recording to thread…** from the reader. Find the resulting timeline under **Threads** in the library. Recordings and moments keep their own links, and known recording dates determine the order. Remove items from a thread or delete the thread while keeping the underlying recordings and moments. Thread links live in `.dictawhisper/threads.json` beside the journal index.

From a thread, choose **What changed?** and **Compare passages** to see how decisions and questions developed. Review the full thread or select specific links first. DictaWhisper uses a bounded set of dated excerpts and shows the Ollanet host that receives them. A selected saved moment contributes just its passage. Each supported change shows **Earlier** and **Later** evidence, with controls to open or play the sources and return to the thread. The comparison uses different known recording days to establish order.

After stopping a recording, **Resume draft** opens it again at the same address in the same browser profile, including after a reload. Play it, save it, or discard it. The draft retains its follow-up link and its upload identity, so a retry can find an upload the server already accepted. A new browser recording keeps the date and time it started, including when you save it later. If the browser cannot retain the draft, use **Download recording** while the audio is still open in the tab.

Use **Settings → My Words** to save preferred spellings and optional aliases. In the reader, highlight a name and choose **More → Remember this spelling**, or select one passage and choose **Remember this spelling**. Review and save the pair. Word search looks for either spelling as a whole phrase and shows the original wording. Preferred spellings guide future Whisper transcriptions as hints. Existing transcripts stay as recorded.

## Improve difficult recordings

New imports automatically measure audio levels over time, then keep adequate audio unfiltered, boost quiet speech, or level uneven volume. Preparation preserves pauses and timestamps in a PCM WAV working copy. The configured model is used (default **Bark Pro**) with speech gating off to include faint speech. Sidecars record preparation, source identity, model and pipeline version. Suspect passages have listening signals; Whisper can also produce up to three short alternate passes. The reader's **Transcription details** disclosure exposes the evidence. These signals are not an accuracy score. Automatic noise reduction remains off; the manual preset is available below. Set `audio.preprocess` to false for unfiltered preparation.

For quiet, uneven, or noisy recordings, use the reader's **More → Improve audio & retranscribe…** action. Prepare an audio preview from the original when available, switch between original and enhanced at the same position, then create a candidate with **Bark Pro**, **Whisper large-v3** or **turbo**. The action starts with your saved default. Review and accept the candidate or keep your current version. Preparation uses FFmpeg and a lossless working copy without trimming silence. Your title, stars, tags, MayDo decisions, and original recordings remain saved. Existing MayDo timings are cleared until refreshed against the new transcript. Reopen the action to check progress or undo acceptance before further transcript changes. Readable cleanup is a separate action after acceptance. See [audio improvement behavior and verification](docs/AUDIO_IMPROVEMENT.md).

## Retranscribe an existing library

Open **Settings → Transcription → Retranscribe library** (also in Data and maintenance). Select a year or all years, Bark Pro, large-v3 or turbo, and older-pipeline entries, flagged entries, or all entries. **Preview eligible entries** reads sidecars and source metadata without running models. Already-current entries and missing sources are accounted for. Prepared audio and saved versions require extra disk space.

Choose **Review before replacing**, or explicitly choose **Replace entries without review signals** to update unflagged entries with saved previous versions while holding flagged candidates for review. Optionally queue readable text, tags and MayDos for replacements. Then Start the previewed batch. Progress and candidate review are available in **Activity**; only 50 result summaries load at a time. Stop finishes the current entry. Restart never automatically starts a saved batch: Resume continues its checkpoints and Retry failed only targets failures. Current titles, stars, tags and MayDo decisions are retained. Undo is conditional on no later transcript/cleanup changes; earlier sidecars remain saved even when automatic Undo is blocked. A first import has no earlier transcript to undo.

## Choose the default model

**Settings → Transcription → Default transcription model → Save default model** chooses Bark Pro (English), Whisper large-v3 (multilingual) or Whisper turbo. Bark Pro is the default when `transcription.model` is absent. Saving persists to the loaded config and takes effect for the next transcription without restarting. Imports, browser captures, Activity retries and the retranscribe CLI use that choice. Improvement attempts and new batches start with it; running jobs and saved batch scopes retain their selected model. `DICTA_TRANSCRIPTION_MODEL` can explicitly override and lock the choice for a process; `WHISPER_MODEL` no longer selects the default engine.

Bark has native estimated word and passage timing. Timed candidates—including earlier comparison-only candidates—can be accepted with **Use new audio & transcript**, followed by optional Readable cleanup or Undo. Untimed candidates remain available for listening and export but cannot replace an entry. A normal import without usable timing fails safely and retains the audio for retry; select Whisper in Settings if needed. No automatic fallback or library-wide retranscription happens when you change the default.

Install once in PowerShell with `& ./scripts/setup-bark.ps1 -Python 'C:/path/to/Python311/python.exe'`, then restart DictaWhisper. The separate `.venv-bark` uses pinned PyTorch/Transformers and model weights; it does not change the Whisper runtime. The exercised setup uses NVIDIA CUDA/BF16. Full setup, limitations and test evidence: [Bark setup and behavior guide](docs/BARK_EXPERIMENT.md).

## Review MayDos and extract older entries

Cleanup also extracts **MayDos**: possible actions stated in the transcript, including tentative intentions. Each starts as **Suggested** and can become **Selected**, **Done**, or **Dismissed**. Its source quote and available audio timing stay with it. Re-extraction preserves IDs and your status choices, keeping decided items even when the model omits them. Filter entries by any MayDos or a particular status.

Open **MayDos → Actions** to review individual actions across recordings. Switch between **Selected**, **Suggested**, **Done**, and **Dismissed**, or narrow the worklist by recording dates and tags. Use **Entries** to browse recordings with MayDos and review them in the reader. DictaWhisper remembers the Actions or Entries choice in this browser.

Choose **Compare duplicates** to see possible repeats side by side, including their individual statuses and source quotes. Open or play either source when available, then use **Back to MayDos** to continue. Check the actions you want together and choose **Save group**. Reopen it from **Review group** to change membership or ungroup. Grouping preserves each action’s status and source. Suggestions use local action titles and work with the model offline.

To share chosen actions, use **MayDos → Actions → Handoff to ExoMetaCortex**. Check up to 50, then **Review handoff**. Enter the ExoMetaCortex address and choose the destination archive in its window. Return to DictaWhisper and choose **Send to** the named archive. The review remembers the ExoMetaCortex address in this browser. Use an address you trust and a DictaWhisper source address the device can open.

The same review offers **Download**. In ExoMetaCortex, open **MayDos → From DictaWhisper**, choose the file, and confirm the destination archive. Both paths preserve the MayDos’ statuses and source links. When a passage can no longer be located, the link opens the recording’s MayDos if the recording is still available. Run another handoff to bring over later status changes.

Open **MayDos → Actions → Sent MayDos** to see the last confirmed status for each archive alongside its current DictaWhisper status. Filter to **Status changed**, choose an archive if you use several, and **Review changed MayDos** to resend just those items to that archive. A review includes up to 50 changes and you can remove individual items before sending. History starts with direct sends confirmed by both updated apps. You can review file imports in ExoMetaCortex.

In a recording’s MayDos tab, use Select, Mark done, Reopen, or Restore. More offers every status, and Undo is available for five seconds. Expand **Source quote** to copy it. **Play source** appears when timing is available.

Extract again refreshes suggestions while retaining stable IDs and selected, completed, and dismissed decisions. Out-of-date and failed extraction are explicit. Saved actions remain usable when the optional cleanup model is unavailable.

Use **MayDos → More → Extract from older entries** or **Tools** for backfill. Preview the scope and configured model, then Start. Unchanged entries are skipped by default. Activity and the MayDos view expose progress and recovery. Stop finishes the current entry; Resume continues saved scope; Retry failed processes only failures. Restarted work shows Interrupted and requires explicit Resume. Closing a panel does not stop extraction.

Backfill scope and acknowledged outcomes are saved on disk; extracted actions remain in each entry’s sidecar. Resume continues unfinished work and retries failed entries from that saved scope. Retry failed targets failures only. If progress cannot be saved, the job stops with a storage error so you can repair it before continuing.

## Recover entries and check settings

Reader More → Move to Trash waits for a verified whole-entry bundle receipt, then offers eight-second Undo. Settings → Data and maintenance restores later; collisions keep both. Replacement requires a preview and saves the existing bundle in Trash. Assign recording date moves all variants together and records confirmed date provenance. New entries and edits receive stable IDs; explicit legacy backfill is available in maintenance.

Settings shows effective folders, models, processing destinations, search coverage, and MCP configuration. The default transcription model is editable here and saves immediately. Edit the loaded file and restart for other configuration options. Maintenance includes scoped MayDo extraction, reviewed cleanup retries, tag merge preview/apply, and check-only audio scanning with separate reviewed marking. Help follows search, reading/listening, capture, MayDos, and recovery tasks. On small screens access Help through Settings.

For HTTP pagination, sidecar fields, and backfill actions, see the [HTTP reference](https://dictawhisper.com/docs/http).

## Development

```bash
pnpm test
pnpm typecheck
pnpm build       # compiled runtime and packaged inbox
pnpm site:dev
```

Site (FilePress + docs mount): `pnpm --dir site ship`

<!-- xfacts-label -->

## xFacts label

- **AppFacts:** [viewer](https://appfacts.dev/v#af1.eNpVkltr3DAQhf-KmKcWtGvyqqeASaG5lFDnrZQwK0-8imVJaMbemGX_e5H31n0Tc74ZnTnSHiYwdxoCDgQGWmcFd1vHiTJokDmV6o42ClNS35rm93fQwIIyMhhAK24i0OCdpcCFffn5diRsD2YPHkM3YleUtzlRY7NLotUjTng-v86yjQE05DGIW2z8ii2tP_k_7SPjQLuYezDQTOSFnpxo9fCVMjEvN87eha7IddNoVTcNaEAHBj6QhfLqtJZW0XsMJKDBxmEYg7MoLgYwwNH2JGsX4aChpcRg_uyhKPe8XPrJVe9KZypzcwxCoVVXcwd9xOniq4AbtH3hmPJE-QLd-jqxkjHwkoyLQVHoXKBLx9V5Qb0flF0siEo5WmIuCZzh6zJHPBP6VQlY3a595u-H2JJfBn5JylGijb7itj_1v9Sv6lxWPKYUs8Dhr4bN6HxbHjuh7bGj9wEDdpTBQAppKFlmSpGdxDyDga1IYlNVnZPtuFnbOFQ1CvqZZfUj5o5Wz891dfMVD_8Ay7foKw) · [raw](https://github.com/Catalyst-Forge-LLC/dictawhisper/blob/main/APP_FACTS.md)
- **ToolFacts:** [viewer](https://toolfacts.dev/v#tf1.eNrFlE1v2zAMhv-KoHM-1h2zY4YCA1JgQAfsUBSBKjG2WltyKdppEOS_76XSYB9Yz7kksfiSLx_G1NFOdnUzs8n1ZFf2a_TifraxDMTmbv3d3BNPxHZmA03UZRxDtXbiukMRc5u5IQQhKTEnhD4tbhafcVLEyVhw4LzESTVd9JSKmtx9-4Hnl5gCHno_zMvFhMckURs5WnojP8q5aJe96-YDZ0-lQCbsUhkyC2JFQsz2NLOeKRDSXVc0n-l1jDiyq4dHRKlhzUVAqKOehA9ITjlRZSsSk1O38q6XnLXOw_EymaCT2Z8nsy3k2LeKGQNtabcjLwrL5IJikEMUXrvYUcGgqNdOPcan4USyz_zy2_-djFBih_YJ_qjbD1kAZFfCI0E08pDr_O6ru5kyJmoSRMU8HQxKhjIz4hp8Zjbqrb1_MUwycipmcNIiFhwyLkKXgnGmtBimGZimSHsM8__UDclW7a7FfUsCbKRWaGXWNrzjSqbMY4qvIyKu_IPuO3KJghF6k8qs9B-CdrHItiquRLpBA7VFE5ORlsxzBobrzD4C1GesycfdM3ktes3WE-1Jv-q7uYuM37XzPOiOgQNs9W8I7mCwzA3p6yq4RezpcWbb3NPgGi3XigxltVz-Sbjwua8gsIyS6yZfdA1sxidVLC-31LzeUvPNZv1XlXqPjMljG8IZ4_QLRYvHeA) · [raw](https://github.com/Catalyst-Forge-LLC/dictawhisper/blob/main/TOOL_FACTS.md)

## License

MIT · [Catalyst Forge LLC](https://www.catalystforge.com)

[See the rest of the Catalyst Forge shelf.](https://catalystforge.com/tools/)
