# DictaWhisper origin journal

How can a quick recording become something you can actually find and use again? The project was [extracted from Chilon](https://github.com/Catalyst-Forge-LLC/dictawhisper/commit/8c288fc). Its [first daily workflow](https://github.com/Catalyst-Forge-LLC/dictawhisper/commit/0fc2570) put browser recording and the local journal together.

## 2026-12-20 · Cleanup follows the model

A machine could be available while the configured cleanup model lived on a different endpoint. DictaWhisper had grown a private port list to handle that gap. Cleanup and its health check now follow Ollanet's model-aware selection and keep the chosen endpoint for the request. A synthetic journal pipeline verified both backends and schema fallback. The next check is a real cleanup on each configured runner after updating Ollanet. [Integration test](test/ollanetEndpoint.test.ts)

LocalHelm status and the read-only Publish plan resolved the public root package at 0.1.20. Root `package.json` owns the version, root `README.md` supplies npm documentation, and `npm pack` runs the `pnpm build` prepack step. The client directory supplies UI build inputs. This change needs a new release version.

## 2026-12-20 · Search finds the moment

A search test found a recording whose Readable view omitted the word we were looking for. The words were still there in Original. Showing the matching passage made it possible to go straight from that result to the words and audio, and to save the moment for later. The next question is how to provide the same handoff when someone remembers the idea but uses different words. [UX19 verification and follow-up](docs/LOCAL_JOURNAL_UX_REVIEW.md#ux19a-execution--2026-12-20)
