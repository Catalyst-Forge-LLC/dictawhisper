const DATABASE = 'dictawhisper-capture';
const STORE = 'recording-draft';
const METADATA = 'metadata';
const AUDIO = 'audio';

function draftMetadata({ uploadId, elapsed, followUp, subject, filename }) {
  return {
    uploadId,
    elapsed: Math.max(0, Number(elapsed) || 0),
    filename: typeof filename === 'string' ? filename : '',
    subject: String(subject || '').slice(0, 160),
    followUp: followUp ? Object.fromEntries(
      ['file', 'entryId', 'momentId', 'title', 'quote']
        .filter(key => typeof followUp[key] === 'string').map(key => [key, followUp[key]]),
    ) : null,
  };
}

/** The browser's origin owns one recoverable draft. Audio and identity commit together. */
export function createCaptureDraftStorage({ indexedDB = () => globalThis.indexedDB } = {}) {
  let opening;

  function open() {
    if (opening) return opening;
    opening = new Promise((resolve, reject) => {
      const factory = indexedDB();
      if (!factory) throw new Error('Browser draft storage is unavailable.');
      const request = factory.open(DATABASE, 1);
      let blocked = false;
      request.onupgradeneeded = () => request.result.createObjectStore(STORE);
      request.onerror = () => reject(request.error || new Error('Browser draft storage could not open.'));
      request.onblocked = () => {
        blocked = true;
        reject(new Error('Another tab is blocking browser draft storage.'));
      };
      request.onsuccess = () => {
        const database = request.result;
        if (blocked) { database.close(); return; }
        database.onversionchange = () => { database.close(); opening = null; };
        resolve(database);
      };
    });
    return opening;
  }

  async function access(mode, work) {
    const db = await open();
    return new Promise((resolve, reject) => {
      const transaction = db.transaction(STORE, mode);
      let result, failure;
      const guard = work => {
        try { work(); }
        catch (error) { failure = error; transaction.abort(); }
      };
      transaction.oncomplete = () => resolve(result);
      transaction.onabort = () => reject(failure || transaction.error || new Error('Could not commit the browser draft.'));
      guard(() => work(transaction.objectStore(STORE), value => { result = value; }, guard));
    });
  }

  return {
    load() {
      return access('readonly', (store, finish, guard) => {
        const metadata = store.get(METADATA);
        const audio = store.get(AUDIO);
        audio.onsuccess = () => guard(() => {
          const value = metadata.result;
          const blob = audio.result;
          if (value?.uploadId && blob instanceof Blob && blob.size > 0) {
            finish({ ...draftMetadata(value), blob });
          } else {
            finish(null);
          }
        });
      });
    },
    save(draft) {
      return access('readwrite', (store, finish, guard) => {
        const read = store.get(METADATA);
        read.onsuccess = () => guard(() => {
          if (read.result && read.result.uploadId !== draft.uploadId) {
            finish(false);
            return;
          }
          store.put(draftMetadata(draft), METADATA);
          store.put(draft.blob, AUDIO);
          finish(true);
        });
      });
    },
    update(draft) {
      return access('readwrite', (store, finish, guard) => {
        const read = store.get(METADATA);
        read.onsuccess = () => guard(() => {
          const matches = read.result?.uploadId === draft.uploadId;
          if (matches) store.put(draftMetadata(draft), METADATA);
          finish(matches);
        });
      });
    },
    remove(uploadId) {
      return access('readwrite', (store, finish, guard) => {
        const read = store.get(METADATA);
        read.onsuccess = () => guard(() => {
          if (read.result?.uploadId === uploadId) {
            store.delete(METADATA);
            store.delete(AUDIO);
          }
          finish(true);
        });
      });
    },
    async close() {
      try { (await opening)?.close(); } catch { /* An unavailable store has nothing to close. */ }
      opening = null;
    },
  };
}
