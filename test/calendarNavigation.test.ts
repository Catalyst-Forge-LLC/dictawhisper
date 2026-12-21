import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { JournalIndex } from '../src/lib/journalIndexLib.ts';
import { calendarWeeks, calendarDayLabel, initialReviewRange, selectedCalendarDay } from '../client/src/lib/calendar.js';
import { chooseCustomDate, scopeOf } from '../client/src/lib/workspaceState.js';
import { buildInboxSearch, emptyInboxUrl, parseInboxUrl } from '../client/src/lib/inboxUrl.js';

test('weekly review defaults to seven local dates and inherits complete calendar scopes', () => {
  const today = new Date(2026, 0, 3, 23, 55);
  assert.deepEqual(initialReviewRange({}, today), { since: '2025-12-28', until: '2026-01-03' });
  assert.deepEqual(initialReviewRange({ year: '2024', month: '02' }, today), { since: '2024-02-01', until: '2024-02-29' });
  assert.deepEqual(initialReviewRange({ year: '2025' }, today), { since: '2025-01-01', until: '2025-12-31' });
  const custom = { since: '2026-01-11', until: '2026-01-15' };
  assert.deepEqual(initialReviewRange(custom, today), custom);
});

test('calendar totals cover the full index and track additions/removals using indexed dates', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dw-calendar-'));
  const index = new JournalIndex(path.join(root, 'journal.sqlite'));
  const write = (relative: string, extra = {}) => {
    const file = path.join(root, relative);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify({ text: 'Calendar fixture.', ...extra }));
    index.upsertSidecar(file);
    return file;
  };
  try {
    for (let i = 0; i < 65; i++) write(`2026/11/2026-11-22_${i}.json`);
    const removed = write('2026/11/2026-11-23_other.json');
    write('2026/12/2026-12-01_other.json');
    write('2024/02/2024-02-29_leap.json');
    // A user's date correction wins over the filename and folder.
    write('2025/01/2025-01-01_corrected.json', { recordedDate: '2026-11-22' });
    write('_holding/2026-11-22_held.json');
    write('_unfiled/2026-11-22_unfiled.json');
    write('.dictawhisper/trash/2026-11-22_trashed.json');
    assert.deepEqual(index.years(), [
      { year: '2026', count: 68, months: [
        { month: '11', count: 67, days: [{ day: '2026-11-22', count: 66 }, { day: '2026-11-23', count: 1 }] },
        { month: '12', count: 1, days: [{ day: '2026-12-01', count: 1 }] },
      ] },
      { year: '2024', count: 1, months: [{ month: '02', count: 1, days: [{ day: '2024-02-29', count: 1 }] }] },
    ]);
    const day = index.searchPage({ since: '2026-11-22', until: '2026-11-22', limit: 50 });
    assert.equal(day.total, 68); // Explicit range semantics also retain matching special-folder entries.
    assert.equal(day.items.length, 50);
    assert.ok(day.items.every(item => item.day === '2026-11-22'));
    assert.ok(day.hasMore);
    index.removeSidecar(removed);
    assert.equal(index.years()[0].months[0].count, 66);
    assert.equal(index.years()[0].months[0].days.length, 1);
  } finally { index.close(); fs.rmSync(root, { recursive: true, force: true }); }
});

test('calendars align weekdays, leap days, six-week months and empty days without timezone shifts', () => {
  const leap = calendarWeeks('2024', '02', [{ day: '2024-02-29', count: 3 }]);
  assert.equal(leap.length, 5);
  assert.equal(leap[0][4].date, '2024-02-01'); // Thursday
  assert.equal(leap[4][4].count, 3);
  assert.equal(leap.flat().filter(Boolean).length, 29);
  assert.equal(calendarWeeks('2025', '02').flat().filter(Boolean).length, 28);
  const november = calendarWeeks('2026', '11');
  assert.equal(november[0][0].date, '2026-11-01'); // Sunday
  assert.equal(november[0][0].count, 0);
  assert.equal(calendarWeeks('2026', '08').length, 6);
  assert.deepEqual(calendarWeeks('2026', '13'), []);
  assert.equal(calendarDayLabel('2026-11-22'), 'November 22, 2026');
});

test('a calendar day survives URL restoration, preserves other filters, and clears a previous month', () => {
  const state = { ...emptyInboxUrl(), q: 'meeting', tags: ['work'], view: 'starred', year: '2025', month: '12',
    ...chooseCustomDate('2026-11-22', '2026-11-22') };
  const restored = parseInboxUrl(buildInboxSearch(state));
  assert.equal(restored.q, 'meeting');
  assert.deepEqual(restored.tags, ['work']);
  assert.equal(scopeOf(restored).starred, true);
  assert.equal(restored.year, '');
  assert.equal(restored.month, '');
  assert.equal(selectedCalendarDay(restored.since, restored.until), '2026-11-22');
  assert.equal(selectedCalendarDay('2026-11-22', '2026-11-23'), '');
  assert.equal(selectedCalendarDay('2025-02-29', '2025-02-29'), '');
});
