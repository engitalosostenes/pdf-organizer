// Camada de armazenamento local (IndexedDB). Tudo fica no próprio tablet.
// books:    metadados + capa
// files:    referência ao PDF (OPFS) ou o próprio Blob (fallback)
// texts:    texto de cada página, para busca, leitura em voz alta e OCR
// folders:  pastas
// notes:    marcadores, destaques e desenhos (uma entrada por livro)
// sessions: registro de sessões de leitura (para as estatísticas)
const NAME = 'pdf-organizer';
const VERSION = 2;
const STORES = ['books', 'files', 'texts', 'folders', 'notes', 'sessions'];

let dbp;

function open() {
  if (!dbp) {
    dbp = new Promise((resolve, reject) => {
      const req = indexedDB.open(NAME, VERSION);
      req.onupgradeneeded = () => {
        for (const s of STORES) {
          if (!req.result.objectStoreNames.contains(s)) {
            req.result.createObjectStore(s, { keyPath: 'id' });
          }
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }
  return dbp;
}

function run(store, mode, fn) {
  return open().then(
    (db) =>
      new Promise((resolve, reject) => {
        const tx = db.transaction(store, mode);
        const req = fn(tx.objectStore(store));
        tx.oncomplete = () => resolve(req.result);
        tx.onerror = () => reject(tx.error);
        tx.onabort = () => reject(tx.error);
      })
  );
}

export const db = {
  getAll: (store) => run(store, 'readonly', (s) => s.getAll()),
  get: (store, id) => run(store, 'readonly', (s) => s.get(id)),
  put: (store, value) => run(store, 'readwrite', (s) => s.put(value)),
  del: (store, id) => run(store, 'readwrite', (s) => s.delete(id)),
};
