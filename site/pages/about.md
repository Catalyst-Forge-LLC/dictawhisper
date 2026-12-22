---
title: "A searchable voice journal on your computer."
description: "Record or import voice notes, then find, read, and replay them in a searchable journal. DictaWhisper transcribes on your computer, keeps the recording beside its transcript, and offers optional cleanup and suggested actions you can review."
order: 1
---

<section class="stage" data-demo="case=garden view=tidy" aria-label="DictaWhisper overview">
<img class="rec" src="/art/recorder.webp" alt="" width="333" height="550">
<div class="casing">
<h1>A searchable voice journal on your computer.</h1>
<p class="lede">Record or import voice notes, then find, read, and replay them in a searchable journal. DictaWhisper transcribes on your computer and keeps the recording beside its transcript.</p>
<a class="cta" href="/install">Set up DictaWhisper</a>
<div class="player">
<label class="picker">Play <select data-pick="case"><option value="garden">A garden idea</option><option value="recipe">A family recipe</option><option value="client">After a client call</option></select></label>
<div class="window" aria-live="polite">
<p data-show="case=garden view=tidy">For the garden, I think we should move the tomatoes to the south bed. It gets sun in the afternoon.</p>
<p data-show="case=garden view=raw" hidden>Um, for the garden, I think we should move the tomatoes to the south bed. Yeah, that’s the bit that gets sun in the afternoon.</p>
<p class="file" data-show="case=garden view=tidy">Tagged garden and tomatoes, saved in walk-note.json</p>
<p class="file" data-show="case=garden view=raw" hidden>Transcribed from walk-note.webm</p>
<p data-show="case=recipe view=tidy" hidden>Nana says the secret is cold butter. Don’t knead it too long.</p>
<p data-show="case=recipe view=raw" hidden>Okay so, um, Nana says the secret is, like, cold butter. And you don’t, you don’t knead it too long. Cold butter. That’s the thing.</p>
<p class="file" data-show="case=recipe view=tidy" hidden>Tagged recipes and Nana, saved in nana-scones.json</p>
<p class="file" data-show="case=recipe view=raw" hidden>Transcribed from nana-scones.webm</p>
<p data-show="case=client view=tidy" hidden>The client wants the Friday walkthrough moved to ten, not nine. Bring the printed drawings.</p>
<p data-show="case=client view=raw" hidden>Right, so the, the client wants the Friday walkthrough moved to, uh, to ten. And bring the printed drawings. Ten, not nine.</p>
<p class="file" data-show="case=client view=tidy" hidden>Tagged client and Friday, saved in client-call.json</p>
<p class="file" data-show="case=client view=raw" hidden>Transcribed from client-call.webm</p>
</div>
<div class="keys" role="group" aria-label="Transcript">
<button type="button" data-set="view=raw" aria-pressed="false">Raw words</button>
<button type="button" data-set="view=tidy" aria-pressed="true">Tidied</button>
</div>
</div>
<p class="note">Requires local setup, including Node and the selected transcription engine’s Python runtime. The exercised path is Windows with an NVIDIA GPU. Cleanup and search may use another host if you configure one.</p>
</div>
</section>

<figure class="worked-example" id="note-example" tabindex="-1">
<figcaption>Keep the thought without replaying the whole walk</figcaption>
<p class="example-context">Fictional recording and cleanup. Both versions belong to the same note; the audio remains available when you need to check what was said.</p>
<section class="example-step" aria-labelledby="example-step-1">
<h2 id="example-step-1"><span>1 · Raw words</span> The useful thought is inside the ramble</h2>
<p><code>walk-note.webm</code> → transcription</p><blockquote><p>Um, for the garden, I think we should move the tomatoes to the south bed. Yeah, that’s the bit that gets sun in the afternoon.</p></blockquote>
</section>
<section class="example-step example-report" aria-labelledby="example-step-2">
<h2 id="example-step-2"><span>2 · Saved note excerpt</span> A readable version beside the recording</h2>
<p><code>walk-note.json</code> · selected fields</p><pre><code>{
  "cleanedTranscription": "For the garden, I think we should move the tomatoes to the south bed. It gets sun in the afternoon.",
  "tags": ["garden", "tomatoes"]
}</code></pre><p>The sidecar also keeps the raw transcript. Cleanup is optional.</p>
</section>
<section class="example-step" aria-labelledby="example-step-3">
<h2 id="example-step-3"><span>3 · Revisit in the inbox</span> Find the reason when you need it</h2>
<p>Search for <strong>tomatoes</strong>, open the note, and read the thought: move them to the south bed for afternoon sun.</p><p>Play <code>walk-note.webm</code> to check the wording. Copy the audio and JSON together to keep the note with its source.</p><p class="example-payoff">The recording becomes something you can find and reread.</p>
</section>
<p class="value-note">Illustrative text, not a transcription-quality benchmark. If cleanup is unavailable, the raw transcript remains useful; check important details against the recording.</p>
<p class="example-links"><a href="#where-the-files-live">See where the audio and notes live</a></p>
</figure>

## Read the note beside your library

![Actual DictaWhisper Inbox: searchable library, selected transcript with timestamps, audio controls, and MayDos tab.](/screenshots/dictawhisper-inbox.jpg)

The actual Inbox with fictional entries and synthetic transcript, timing, and action data. Select an entry to read it without leaving the library. The MayDos tab keeps possible actions alongside their source note. This capture shows the interface, not transcription or cleanup quality.

Package releases from 0.1.11 include compiled JavaScript and the inbox UI. Earlier npm releases do not start from an npm installation. Full prerequisites and setup are on [Install](/install).

## What you get

- Hit Record in the inbox, or drag an audio file onto the page. A phone folder that syncs in later (via [Syncthing](https://syncthing.net) or any folder sync) is optional.
- Copy the folder and you copied the journal. Open a note in any editor. There is nothing to export.
- Speech is transcribed on this computer. A second pass can tidy the prose here, or on another computer you already use. If that computer is off or offline, you still have the raw words.
- At home the inbox is a page on this machine. On [Tailscale](https://tailscale.com) the same page works from your phone.
- Readable paragraphs, a few tags, and playback that follows what you are reading.

## A normal day

1. Say something. Record in the inbox, or drop a file you already have.
2. DictaWhisper writes the words, then a cleaner pass that drops the ums and adds tags.
3. Open the inbox. Notes are grouped by month. The readable version is first; the raw speech is one click away.

If a phone app is also dropping files into a folder, those wait until the copy is finished. Browser recordings start right away.

## Where the words get tidied

<div class="mesh-panel">
  <p>Transcription happens on your desktop. Tidying the prose can happen here too, or on another machine with a stronger writing model. <a href="https://ollanet.dev">ollanet</a> is how DictaWhisper finds that helper.</p>
  <p>The recording and its notes stay on this computer. Cleanup text goes only to the computer you name in <code>ollanet.machine</code>. Search indexing embeds note text on this computer, and uses another computer only if you set <code>journal.embedHost</code>. If this computer has no embedding model, search matches words only.</p>
</div>

## Where the files live

Browser recordings and drops go under `watch.browserDropFolder` (default `./data/audio-files`). Optional phone folders are `watch.roots`. Each note is a pair:

```text
data/audio-files/2026-09-10_walk-note.webm
data/audio-files/2026-09-10_walk-note.webm.json
```

The JSON holds raw transcription text (`text`, `segments`) and, when cleanup ran, `cleanedTranscription` and tags. The inbox **Raw** control shows the transcript. **Sidecar** downloads that file. A search index may also live at `journal.index` (default `./data/journal.sqlite`). That index is not the journal. The pair is.

Sample names above are fictional.

## If cleanup is down

The inbox still lists the recording. Status can read **raw only**, **cleanup skipped**, or **cleanup failed**. **Retry** queues another cleanup pass. `pnpm retranscribe --reclean` does the same from the terminal. Doctor warns when ollanet is unreachable. Transcription still requires the selected engine’s runtime; cleanup availability is a separate check.

## Quick start

Read [Install](/install) for hardware first. Then:

```bash
git clone https://github.com/Catalyst-Forge-LLC/dictawhisper.git
cd dictawhisper
cp config.example.json config.json
pnpm install
pnpm run doctor
pnpm dev
```

Ready signal: doctor exits 0, or only warnings remain. Then open [http://localhost:7777](http://localhost:7777). Flags live in the [docs](/docs).

<div class="cta-row">
  <a class="cta cta-primary" href="/install">Get started →</a>
  <a class="cta cta-secondary" href="/writing">Read the posts</a>
</div>

Built by [Catalyst Forge LLC](https://catalystforge.com/tools/).

<script src="/demo.js" defer></script>
