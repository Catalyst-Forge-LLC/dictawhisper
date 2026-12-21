import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { config } from '../src/config.ts';
import { JournalIndex, EntryCursorError, setJournalIndex } from '../src/lib/journalIndexLib.ts';
import { searchJournalPage } from '../src/lib/journalService.ts';
import { updateMyWords } from '../src/lib/myWordsLib.ts';
import { markEntryRanges } from '../client/src/lib/entryPresentation.js';

test('managed spellings search both ways as whole phrases and cite literal matched words', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dw-my-words-search-'));
  const previous = {
    index: config.journal.index,
    roots: config.watch.roots,
    drop: config.watch.browserDropFolder,
    synonyms: config.whisper.promptTerms,
  };
  config.journal.index = path.join(root, 'journal.sqlite');
  config.watch.roots = [root];
  config.watch.browserDropFolder = root;
  config.whisper.promptTerms = ['Marin'];
  const index = new JournalIndex(config.journal.index);
  setJournalIndex(index);
  t.after(() => {
    setJournalIndex(null);
    index.close();
    config.journal.index = previous.index;
    config.watch.roots = previous.roots;
    config.watch.browserDropFolder = previous.drop;
    config.whisper.promptTerms = previous.synonyms;
    fs.rmSync(root, { recursive: true, force: true });
  });

  function fixture(day: string, text: string) {
    const file = path.join(root, day + ' Recording.json');
    fs.writeFileSync(file, JSON.stringify({ text, segments: [{ text, start: 80, end: 90 }] }));
    fs.writeFileSync(file.replace(/\.json$/, '.wav'), 'audio revision fixture');
    assert.ok(index.upsertSidecar(file));
    return file;
  }
  const normal = fixture('2026-11-01', 'Avery Quinn checked the manifest.');
  const alias = fixture('2026-11-02', 'Averée Quinn double checked <the> manifest later.');
  fixture('2026-11-03', 'Averée called Quinn to review the manifest.');
  fixture('2026-11-04', 'Avery Queen reviewed the manifest.');
  fixture('2026-11-05', 'Avery Quinnell checked the manifest.');
  const maren = fixture('2026-11-06', 'Maren brought a bag.');
  const marin = fixture('2026-11-07', 'Marin brought a bag.');
  const paths = (page: Awaited<ReturnType<typeof searchJournalPage>>) => page.items.map(hit => hit.jsonFile).sort();
  const search = (query: string) => searchJournalPage({ query, mode: 'lex' });
  const original = fs.readFileSync(alias, 'utf8');

  const added = updateMyWords({ action: 'save', revision: 'empty', word: { spelling: 'Avery Quinn', aliases: ['Averee Quinn'] } });
  const names = updateMyWords({ action: 'save', revision: added.revision, word: { spelling: 'Maren', aliases: ['Mareen'] } });

  const canonical = await search('Avery Quinn manifest');
  assert.deepEqual(paths(canonical), [normal, alias].sort());
  assert.deepEqual(paths(await search('Averee Quinn manifest')), [normal, alias].sort());
  assert.deepEqual(paths(await search('Maren')), [maren]);
  assert.deepEqual(paths(await search('Marin')), [marin]);

  const evidence = canonical.items.find(hit => hit.jsonFile === alias)?.evidence;
  assert.ok(evidence?.kind === 'passage' && evidence.match === 'my-words');
  assert.equal(evidence.reference.start, 80);
  assert.deepEqual(evidence.highlights.map(({ from, to }) => evidence.reference.quote.slice(from, to)), ['Averée Quinn', 'manifest']);
  assert.equal(markEntryRanges(evidence.reference.quote, evidence.highlights), '<mark>Averée Quinn</mark> double checked &lt;the&gt; <mark>manifest</mark> later.');

  const page = await searchJournalPage({ query: 'Avery Quinn', mode: 'lex', limit: 1 });
  const cursor = page.nextCursor;
  assert.ok(cursor);
  updateMyWords({ action: 'save', revision: names.revision, word: { id: added.entries[0].id, spelling: 'Avery Quinn', aliases: [] } });
  assert.deepEqual(paths(await search('Avery Quinn')), [normal]);
  assert.ok(!paths(await search('Averee Quinn')).includes(normal));
  await assert.rejects(searchJournalPage({ query: 'Avery Quinn', mode: 'lex', limit: 1, cursor }),
    error => error instanceof EntryCursorError && error.code === 'cursor_expired');
  assert.equal(fs.readFileSync(alias, 'utf8'), original, 'vocabulary never rewrites a past transcript');
});
