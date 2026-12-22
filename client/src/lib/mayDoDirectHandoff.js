import { MAX_MAY_DO_HANDOFF_ITEMS, MAY_DO_HANDOFF_SCHEMA, MAY_DO_HANDOFF_VERSION } from '../../../src/shared/mayDoHandoff.ts';
import { parseMayDoSourceOrigin } from '../../../src/shared/mayDoSource.ts';
import { MAY_DO_STATUSES } from '../../../src/shared/mayDoState.ts';

const protocol = { channel: 'dictawhisper-handoff', version: 1 };
const acknowledgementCounts = ['added', 'updated', 'unchanged', 'older'];
const startupWait = 20_000;
const archiveWait = 180_000;
const receiptWait = 20_000;

export const normalizeExoMetaCortexOrigin = parseMayDoSourceOrigin;

// HTTP on a trusted LAN can use getRandomValues even when randomUUID is unavailable.
function newId(crypto) {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 15) | 64;
  bytes[8] = (bytes[8] & 63) | 128;
  const hex = Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

function readArchive(message) {
  const { archiveId, archiveLabel } = message;
  if (typeof archiveId !== 'string' || !/^[\w-]{1,128}$/.test(archiveId)
    || typeof archiveLabel !== 'string' || !archiveLabel.trim() || archiveLabel.length > 128) return null;
  return { archiveId, archiveLabel };
}

function readSnapshots(snapshots, bundle, older) {
  if (!Array.isArray(snapshots) || snapshots.length !== bundle.items.length) return null;
  const key = ({ entryId, id }) => JSON.stringify([entryId, id]);
  const remaining = new Map(bundle.items.map(item => [key(item), item.status]));
  const confirmed = [];
  let newer = 0;
  for (const snapshot of snapshots) {
    if (!snapshot) return null;
    const { entryId, id, status, exportedAt } = snapshot;
    if (typeof entryId !== 'string' || typeof id !== 'string') return null;
    const itemKey = key(snapshot);
    if (!remaining.has(itemKey) || !MAY_DO_STATUSES.includes(status) || typeof exportedAt !== 'string') return null;
    const time = new Date(exportedAt);
    if (!Number.isFinite(time.valueOf()) || time.toISOString() !== exportedAt || exportedAt < bundle.exportedAt) return null;
    if (exportedAt === bundle.exportedAt && status !== remaining.get(itemKey)) return null;
    if (exportedAt > bundle.exportedAt) newer++;
    remaining.delete(itemKey);
    confirmed.push({ entryId, id, status, exportedAt });
  }
  return newer === older ? confirmed : null;
}

function readAcknowledgement(result, bundle) {
  if (!result || result.status !== 'ok'
    || !acknowledgementCounts.every(key => Number.isSafeInteger(result[key]) && result[key] >= 0)
    || acknowledgementCounts.reduce((total, key) => total + result[key], 0) !== bundle.items.length) return null;
  const snapshots = readSnapshots(result.snapshots, bundle, result.older);
  return { status: 'ok', added: result.added, updated: result.updated, unchanged: result.unchanged, older: result.older,
    ...(snapshots && { snapshots }) };
}

export function openMayDoDirectHandoff(address, { expectedArchiveId, onConnect, onArchive, onClose, browser = window } = {}) {
  const origin = normalizeExoMetaCortexOrigin(address);
  if (!origin) throw new Error('Enter the ExoMetaCortex address with HTTP or HTTPS and no page path.');
  const from = parseMayDoSourceOrigin(browser.location.origin);
  if (!from) throw new Error('Open DictaWhisper in a browser tab to connect to ExoMetaCortex.');

  const session = newId(browser.crypto);
  const url = new URL('/may-dos/dictawhisper/', origin);
  url.search = new URLSearchParams({ handoff: session, from, ...(expectedArchiveId && { archive: expectedArchiveId }) }).toString();
  const popup = browser.open(url.href, '_blank', 'popup,width=620,height=680');
  if (!popup) throw new Error('The browser blocked the ExoMetaCortex window. Allow pop-ups for DictaWhisper or download the file.');

  let disposed = false;
  let connected = false;
  let archive;
  let selectionTimer;
  let popupMonitor;
  let attempt;
  let pending;

  function finish(result, error) {
    if (!pending) return;
    const { timer, resolve, reject } = pending;
    pending = undefined;
    browser.clearTimeout(timer);
    if (error) reject(error);
    else resolve(result);
  }

  function close(error) {
    if (disposed) return;
    disposed = true;
    browser.removeEventListener('message', receive);
    browser.clearTimeout(selectionTimer);
    browser.clearInterval(popupMonitor);
    finish(null, error || new Error('The handoff window was closed.'));
    if (!popup.closed) popup.close();
    if (error) onClose?.(error);
  }

  function receive(event) {
    if (event.source !== popup || event.origin !== origin) return;
    const message = event.data;
    if (!message || message.channel !== protocol.channel || message.version !== protocol.version || message.session !== session) return;

    if (message.type === 'cancel') {
      close(new Error('The handoff was canceled in ExoMetaCortex. Choose an archive again or download the file.'));
    } else if (message.type === 'connected' && !connected) {
      connected = true;
      browser.clearTimeout(selectionTimer);
      selectionTimer = browser.setTimeout(() => close(new Error('No archive was chosen. Reopen ExoMetaCortex to choose one or download the file.')), archiveWait);
      onConnect?.();
    } else if (message.type === 'ready' && connected && !archive) {
      const chosen = readArchive(message);
      if (!chosen) return;
      if (expectedArchiveId && chosen.archiveId !== expectedArchiveId) {
        close(new Error('Choose the same archive that received these MayDos, or download the file.'));
        return;
      }
      archive = chosen;
      browser.clearTimeout(selectionTimer);
      onArchive?.({ ...archive });
    } else if (message.type === 'result' && pending && message.requestId === attempt.requestId && message.archiveId === archive.archiveId) {
      const result = readAcknowledgement(message.result, attempt.bundle);
      if (result) finish(result);
      else if (message.result?.status === 'error' && typeof message.result.message === 'string') {
        finish(null, new Error(message.result.message.trim().slice(0, 350) || 'ExoMetaCortex could not confirm the import. Try sending again or download the file.'));
      }
    }
  }

  browser.addEventListener('message', receive);
  selectionTimer = browser.setTimeout(() => close(new Error('ExoMetaCortex did not respond. Check its address, reopen the archive chooser, or download the file.')), startupWait);
  popupMonitor = browser.setInterval(() => {
    if (popup.closed) close(new Error('The ExoMetaCortex window closed or could not connect. Open it again or download the file.'));
  }, 500);

  async function send(bundle) {
    if (disposed || popup.closed || !archive) throw new Error('Open ExoMetaCortex and choose an archive before sending.');
    if (pending) throw new Error('Wait for ExoMetaCortex to confirm this handoff.');
    if (bundle?.schema !== MAY_DO_HANDOFF_SCHEMA || bundle.version !== MAY_DO_HANDOFF_VERSION
      || !Array.isArray(bundle.items) || !bundle.items.length || bundle.items.length > MAX_MAY_DO_HANDOFF_ITEMS) {
      throw new Error('Review and prepare a DictaWhisper handoff before sending.');
    }

    const snapshot = JSON.stringify(bundle);
    if (attempt && attempt.snapshot !== snapshot) {
      throw new Error('The reviewed MayDos changed. Choose the archive again to send this batch.');
    }
    attempt ??= { requestId: newId(browser.crypto), bundle: JSON.parse(snapshot), snapshot };
    return new Promise((resolve, reject) => {
      const timer = browser.setTimeout(() => finish(null, new Error('ExoMetaCortex did not confirm the import. Send the same batch again or download the file.')), receiptWait);
      pending = { timer, resolve, reject };
      try {
        popup.postMessage({ ...protocol, session, type: 'send', requestId: attempt.requestId, archiveId: archive.archiveId, bundle: attempt.bundle }, origin);
      } catch {
        finish(null, new Error('Could not reach the ExoMetaCortex window. Open it again or download the file.'));
      }
    });
  }

  return { send, close: () => close() };
}
