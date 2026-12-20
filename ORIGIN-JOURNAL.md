# DictaWhisper origin journal

How can a quick recording become something you can actually find and use again? The project was [extracted from Chilon](https://github.com/Catalyst-Forge-LLC/dictawhisper/commit/8c288fc). Its [first daily workflow](https://github.com/Catalyst-Forge-LLC/dictawhisper/commit/0fc2570) put browser recording and the local journal together.

## 2026-12-20 · Cleanup follows the model

A machine could be available while the configured cleanup model lived on a different endpoint. DictaWhisper had grown a private port list to handle that gap. Cleanup and its health check now follow Ollanet's model-aware selection and keep the chosen endpoint for the request. A synthetic journal pipeline verified both backends and schema fallback. The next check is a real cleanup on each configured runner after updating Ollanet. [Integration test](test/ollanetEndpoint.test.ts)

LocalHelm status and the read-only Publish plan resolved the public root package at 0.1.20. Root `package.json` owns the version, root `README.md` supplies npm documentation, and `npm pack` runs the `pnpm build` prepack step. The client directory supplies UI build inputs. This change needs a new release version.
