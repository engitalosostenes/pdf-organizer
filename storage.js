// Armazenamento dos arquivos PDF.
// Preferência: OPFS (sistema de arquivos privado do navegador, aguenta arquivos grandes).
// Se não estiver disponível, guarda o Blob no IndexedDB.
import { db } from './db.js';

const canOpfs = !!navigator.storage?.getDirectory;

async function dir() {
  return navigator.storage.getDirectory();
}

export async function savePdf(id, blob) {
  if (canOpfs) {
    try {
      const handle = await (await dir()).getFileHandle(`${id}.pdf`, { create: true });
      const writable = await handle.createWritable();
      await writable.write(blob);
      await writable.close();
      await db.put('files', { id, storage: 'opfs' });
      return;
    } catch (err) {
      console.warn('OPFS indisponível, usando IndexedDB:', err);
    }
  }
  await db.put('files', { id, storage: 'idb', blob });
}

export async function loadPdf(id) {
  const rec = await db.get('files', id);
  if (!rec) return null;
  if (rec.storage === 'opfs') {
    const handle = await (await dir()).getFileHandle(`${id}.pdf`);
    return handle.getFile();
  }
  return rec.blob;
}

export async function deletePdf(id) {
  const rec = await db.get('files', id);
  if (rec?.storage === 'opfs') {
    try {
      await (await dir()).removeEntry(`${id}.pdf`);
    } catch {
      // arquivo já removido
    }
  }
  await db.del('files', id);
}
