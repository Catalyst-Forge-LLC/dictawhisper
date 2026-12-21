# DictaWhisper origin journal

How can a quick recording become something you can actually find and use again? The project was [extracted from Chilon](https://github.com/Catalyst-Forge-LLC/dictawhisper/commit/8c288fc). Its [first daily workflow](https://github.com/Catalyst-Forge-LLC/dictawhisper/commit/0fc2570) put browser recording and the local journal together.

## 2026-12-20 · Cleanup follows the model

A machine could be available while the configured cleanup model lived on a different endpoint. DictaWhisper had grown a private port list to handle that gap. Cleanup and its health check now follow Ollanet's model-aware selection and keep the chosen endpoint for the request. A synthetic journal pipeline verified both backends and schema fallback. The next check is a real cleanup on each configured runner after updating Ollanet. [Integration test](test/ollanetEndpoint.test.ts)

LocalHelm status and the read-only Publish plan resolved the public root package at 0.1.20. Root `package.json` owns the version, root `README.md` supplies npm documentation, and `npm pack` runs the `pnpm build` prepack step. The client directory supplies UI build inputs. This change needs a new release version.

## 2026-12-20 · Search finds the moment

A search test found a recording whose Readable view omitted the word we were looking for. The words were still there in Original. Showing the matching passage made it possible to go straight from that result to the words and audio, and to save the moment for later. The next question is how to provide the same handoff when someone remembers the idea but uses different words. [UX19 verification and follow-up](docs/LOCAL_JOURNAL_UX_REVIEW.md#ux19a-execution--2026-12-20)

In a synthetic follow-up, searching for “prevent flooding” led to a passage about a gravel trench near the end of a recording. It opened at the cue, played on request, and could be bookmarked in the same way as a word match. The longer recordings changed what needed indexing. The app now builds passage coverage in the background with an explicitly approved embedding destination. The next question is which model and passage lengths surface the most useful evidence in everyday recordings. [Meaning search verification](docs/LOCAL_JOURNAL_UX_REVIEW.md#ux19b-execution--2026-12-20)

The source link became part of the answer itself. In a synthetic fixture, a question about flooding led back to the exact recommendation in the transcript. A second test showed how two dated recordings can disagree and each keep its own citation. That made it possible to check an answer by listening without losing the answer or its search scope. The next question is whether the configured model reliably preserves those distinctions in everyday recordings. [Ask verification](docs/LOCAL_JOURNAL_UX_REVIEW.md#ux20-execution--2026-12-20)

Trying a new cleanup model raises a different question. A polished reading can change what the speaker meant. In a synthetic comparison, the preview changed both a dollar amount and whether it had been approved. The side-by-side view surfaced both changes while the old Readable stayed in place. A small sample can now be reviewed against Original and the audio before any replacement. The next question is which improvements Qwen4 delivers consistently enough to keep. [Cleanup comparison verification](docs/LOCAL_JOURNAL_UX_REVIEW.md#ux21-execution--2026-12-20)

## 2026-12-21 · Pick up an earlier thought

A synthetic recording had its drainage plan at the end. A generated chapter opened that passage, and a follow-up started from the saved moment carried the source back into the new recording before transcription was ready. The two paths made returning to a thought and continuing it part of the same flow. The next question is how useful these links become after people have built a few real chains of recordings. [Chapters and follow-up verification](docs/LOCAL_JOURNAL_UX_REVIEW.md#ux22-execution--2026-12-21)

Recovering a stopped recording turned out to mean recovering its identity too. A synthetic test lost the response after the server accepted a follow-up. After a reload the draft still had its subject and could recover the existing receipt. The same pass gave the journal a place to remember spellings, so an earlier transcription can be found under its preferred spelling while the original words stay available for comparison. [Capture and vocabulary verification](docs/LOCAL_JOURNAL_UX_REVIEW.md#ux23-execution--2026-12-21)

A date-range review combined a saved moment with decisions and questions from separate recordings. In the synthetic journal, a question near the end of a longer note opened and played at 1:25. Turning off the model still left the saved moment playable. The next question is which excerpts best surface the decisions and unresolved threads people want to revisit in a real journal. [Weekly review verification](docs/LOCAL_JOURNAL_UX_REVIEW.md#ux24-execution--2026-12-21)

A synthetic garage diary and supplier call mentioned the same mounting bracket. The related-recording view could explain the connection with words from the recordings, and the thread kept both a whole recording and a bookmarked passage after reload. That gave a connection a place to become something the person chose to keep. The next question is which connections people find worth keeping in their own journals. [Related recordings and thread verification](docs/LOCAL_JOURNAL_UX_REVIEW.md#ux25-execution--2026-12-21)

The synthetic garage thread now shows the point where a plan changed and the answer to a question the earlier diary left open. Both sides lead back to the words and the audio. A third recording had no known day, so the comparison left it out of the sequence. The next question is whether the sampled passages capture changes that matter in a real thread. [Thread comparison verification](docs/LOCAL_JOURNAL_UX_REVIEW.md#ux26-execution--2026-12-21)

The garage diary proposed buying a bracket. In the later supplier call, the speaker had already ordered it. A side-by-side MayDo comparison played both passages, and the saved group kept one action Selected and the other Done. This made it possible to collect the evidence for one action while preserving what each recording had contributed. The next question is how often similarly worded actions in a real journal are the same commitment. [MayDo worklist verification](docs/LOCAL_JOURNAL_UX_REVIEW.md#ux27-execution--2026-12-21)

The same two synthetic actions reached an ExoMetaCortex archive with their different statuses. Following the supplier action back opened its recording paused at the relevant sentence. This was the first handoff where the destination kept the action and the original journal could still answer where it came from. The next question is how often a fresh import is needed once people use the handoff in their own journals. [ExoMetaCortex handoff verification](docs/LOCAL_JOURNAL_UX_REVIEW.md#ux28-execution--2026-12-21)
