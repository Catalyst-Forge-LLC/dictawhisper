import assert from 'node:assert/strict';
import { webcrypto } from 'node:crypto';
import { test } from 'node:test';
import { normalizeExoMetaCortexOrigin, openMayDoDirectHandoff } from '../client/src/lib/mayDoDirectHandoff.js';
import { MAY_DO_HANDOFF_SCHEMA, MAY_DO_HANDOFF_VERSION } from '../src/shared/mayDoHandoff.ts';

const sender = 'http://192.168.1.3:7777';
const recipient = 'http://192.168.1.3:12360';
const bundle = { schema: MAY_DO_HANDOFF_SCHEMA, version: MAY_DO_HANDOFF_VERSION, exportedAt: '2026-12-21T14:00:00.000Z',
  items: [{ id: 'action-1', entryId: 'entry-1', title: 'Buy the bracket', status: 'selected' }] };
const ack = { status: 'ok', added: 1, updated: 0, unchanged: 0, older: 0 };

function fixture() {
  const messages: { payload: Record<string, unknown>; origin: string }[] = [];
  const popup = {
    closed: false,
    close() { this.closed = true; },
    postMessage(payload: Record<string, unknown>, origin: string) { messages.push({ payload, origin }); },
  };
  let bootUrl: URL;
  let listener: ((event: object) => void) | undefined;
  const clock = new Map<number, { run: () => void; delay: number }>();
  let sequence = 0;
  function startTimer(run: () => void, delay: number) {
    const id = ++sequence;
    clock.set(id, { run, delay });
    return id;
  }
  const browser = {
    location: { origin: sender },
    crypto: { getRandomValues: (bytes: Uint8Array) => webcrypto.getRandomValues(bytes) },
    open(href: string) { bootUrl = new URL(href); return popup; },
    addEventListener(type: string, receive: (event: object) => void) { assert.equal(type, 'message'); listener = receive; },
    removeEventListener(type: string, receive: (event: object) => void) {
      assert.equal(type, 'message');
      assert.equal(listener, receive);
      listener = undefined;
    },
    setTimeout: startTimer,
    setInterval: startTimer,
    clearTimeout: (id: number) => clock.delete(id),
    clearInterval: (id: number) => clock.delete(id),
  };
  function receive(data: object, event: { source?: object; origin?: string } = {}) {
    listener?.({ source: popup, origin: recipient, ...event,
      data: { channel: 'dictawhisper-handoff', version: 1, session: bootUrl.searchParams.get('handoff'), ...data } });
  }
  function runTimer(delay: number) {
    const selected = [...clock].find(([, timer]) => timer.delay === delay);
    assert.ok(selected);
    clock.delete(selected[0]);
    selected[1].run();
  }
  const ready = { type: 'ready', archiveId: 'demo', archiveLabel: 'Demo' };
  return { browser, popup, messages, receive, runTimer, clock, ready, bootUrl: () => bootUrl };
}

test('direct MayDo handoff validates the receiver address and emits no actions before explicit send', async () => {
  assert.equal(normalizeExoMetaCortexOrigin(recipient + '/'), recipient);
  for (const invalid of ['ftp://host', 'https://user:pass@host', 'https://host/path', 'https://host/?choice=x', 'https://%invalid']) {
    assert.equal(normalizeExoMetaCortexOrigin(invalid), null);
  }

  const f = fixture();
  const archives: object[] = [];
  const handoff = openMayDoDirectHandoff(recipient, { browser: f.browser, onArchive: archive => archives.push(archive) });
  const url = f.bootUrl();
  assert.equal(url.pathname, '/may-dos/dictawhisper/');
  assert.equal(url.searchParams.get('from'), sender);
  assert.match(url.searchParams.get('handoff')!, /^[a-f\d]{8}-[a-f\d]{4}-4[a-f\d]{3}-[89ab][a-f\d]{3}-[a-f\d]{12}$/);
  f.receive({ type: 'connected' }, { source: {} });
  f.receive(f.ready);
  assert.deepEqual(archives, []);
  await assert.rejects(handoff.send(bundle), /choose an archive/);
  f.receive({ type: 'connected' });
  f.receive(f.ready, { origin: 'https://other.example' });
  f.receive({ ...f.ready, session: 'stale' });
  assert.deepEqual(archives, []);
  f.receive(f.ready);
  f.receive({ ...f.ready, archiveId: 'personal' });
  assert.deepEqual(archives, [{ archiveId: 'demo', archiveLabel: 'Demo' }]);
  assert.deepEqual(f.messages, []);

  const receipt = handoff.send(bundle);
  const send = f.messages[0];
  assert.equal(send.origin, recipient);
  assert.equal(send.payload.archiveId, 'demo');
  assert.deepEqual(send.payload.bundle, bundle);
  let settled = false;
  void receipt.then(() => { settled = true; });
  const result = { type: 'result', requestId: send.payload.requestId, archiveId: 'demo', result: ack };
  f.receive(result, { source: {} });
  f.receive({ ...result, archiveId: 'personal' });
  f.receive({ ...result, requestId: 'another request' });
  f.receive({ ...result, result: { ...ack, added: 2 } });
  await Promise.resolve();
  assert.equal(settled, false);
  f.receive(result);
  assert.deepEqual(await receipt, ack);
  handoff.close();
  assert.equal(f.popup.closed, true);
  assert.equal(f.clock.size, 0);
});

test('an unconfirmed import retries the same payload and request identity', async () => {
  const f = fixture();
  const handoff = openMayDoDirectHandoff(recipient, { browser: f.browser });
  f.receive({ type: 'connected' });
  f.receive(f.ready);
  const initial = handoff.send(bundle);
  f.runTimer(20_000);
  await assert.rejects(initial, /did not confirm the import/);
  await assert.rejects(handoff.send({ ...bundle, exportedAt: '2026-12-21T14:01:00.000Z' }), /reviewed MayDos changed/);

  const repeat = handoff.send(bundle);
  assert.deepEqual(f.messages[0], f.messages[1]);
  f.receive({ type: 'result', archiveId: 'demo', requestId: f.messages[1].payload.requestId, result: ack });
  assert.deepEqual(await repeat, ack);
  handoff.close();
});

test('blocked, disconnected, and canceled pop-ups leave the file path available', async () => {
  const f = fixture();
  assert.throws(() => openMayDoDirectHandoff(recipient, { browser: { ...f.browser, open: () => null } }), /blocked/);

  let error: Error;
  openMayDoDirectHandoff(recipient, { browser: f.browser, onClose: failure => { error = failure; } });
  f.runTimer(20_000);
  assert.match(error!.message, /did not respond/);
  assert.equal(f.clock.size, 0);

  const second = fixture();
  const handoff = openMayDoDirectHandoff(recipient, { browser: second.browser, onClose: failure => { error = failure; } });
  second.receive({ type: 'connected' });
  second.receive(second.ready);
  const pending = handoff.send(bundle);
  second.receive({ type: 'cancel' });
  await assert.rejects(pending, /canceled/);
  assert.match(error!.message, /canceled/);
  assert.equal(second.clock.size, 0);
});

test('resending is bound to the tracked archive and accepts its newer per-action status', async () => {
  const wrong = fixture();
  let problem = '';
  const locked = openMayDoDirectHandoff(recipient, { browser: wrong.browser, expectedArchiveId: 'demo', onClose: error => { problem = error.message; } });
  assert.equal(wrong.bootUrl().searchParams.get('archive'), 'demo');
  wrong.receive({ type: 'connected' });
  wrong.receive({ ...wrong.ready, archiveId: 'personal' });
  assert.match(problem, /same archive/);
  await assert.rejects(locked.send(bundle), /choose an archive/);
  assert.deepEqual(wrong.messages, []);

  const f = fixture();
  const handoff = openMayDoDirectHandoff(recipient, { browser: f.browser, expectedArchiveId: 'demo' });
  f.receive({ type: 'connected' });
  f.receive(f.ready);
  const received = handoff.send(bundle);
  const snapshots = [{ entryId: 'entry-1', id: 'action-1', status: 'done', exportedAt: '2026-12-21T14:01:00.000Z' }];
  const confirmed = { ...ack, added: 0, older: 1, snapshots };
  const response = { type: 'result', archiveId: 'demo', requestId: f.messages[0].payload.requestId };
  f.receive({ ...response, result: confirmed });
  assert.deepEqual(await received, confirmed);

  const next = handoff.send(bundle);
  f.receive({ ...response, result: { ...confirmed, snapshots: [{ ...snapshots[0], id: 'other' }] } });
  const { snapshots: _, ...aggregate } = confirmed;
  assert.deepEqual(await next, aggregate);
  handoff.close();
});
