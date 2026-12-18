// Tela principal: biblioteca, pastas, arrastar, seleção múltipla, ferramentas
// de PDF, estatísticas, aparência, backup e recebimento de arquivos compartilhados.
import { db } from './db.js';
import { savePdf, loadPdf, deletePdf } from './storage.js';
import {
  openDocument,
  extractTexts,
  renderCover,
  splitPdf,
  mergePdfs,
  rotatePdf,
} from './pdfutil.js';
import { recognizePages } from './ocr.js';
import { initReader, openBook } from './reader.js';
import * as fflate from './vendor/fflate.mjs';

// ---------- Utilitários ----------
const $ = (sel) => document.querySelector(sel);
const field = (name) => $('#editForm').querySelector(`[name="${name}"]`);
const enc = (s) => new TextEncoder().encode(s);
const dec = (u) => new TextDecoder().decode(u);
const uid = () => crypto.randomUUID();

function el(tag, props = {}, text) {
  const node = document.createElement(tag);
  Object.assign(node, props);
  if (text != null) node.textContent = text;
  return node;
}

function setProgress(text) {
  const box = $('#progress');
  box.textContent = text || '';
  box.hidden = !text;
}

function download(blob, name) {
  const url = URL.createObjectURL(blob);
  const a = el('a', { href: url, download: name });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}

function dateStamp() {
  return new Date().toISOString().slice(0, 16).replace(/[T:]/g, '-');
}

const progressOf = (b) => (b.pages ? (b.lastPage || 1) / b.pages : 0);
const statusOf = (b) => {
  if (!b.lastOpened) return 'unread';
  return b.pages && b.lastPage >= b.pages ? 'done' : 'reading';
};

// ---------- Estado ----------
const state = {
  books: [],
  folders: [],
  folder: 'all', // 'all' | 'none' | id de pasta
  query: '',
  sort: 'recent',
  status: 'all',
  selectMode: false,
  selected: new Set(), // ids, na ordem em que foram selecionados
};

let lastDragEnd = 0;

async function load() {
  state.books = await db.getAll('books');
  state.folders = (await db.getAll('folders')).sort((a, b) =>
    a.name.localeCompare(b.name, 'pt-BR')
  );
  state.selected = new Set([...state.selected].filter((id) => state.books.some((b) => b.id === id)));
  renderFolders();
  renderGrid();
  renderBulk();
}

// ---------- Pastas ----------
function renderFolders() {
  const nav = $('#folders');
  nav.innerHTML = '';

  const entries = [
    { id: 'all', name: 'Todos os PDFs' },
    { id: 'none', name: 'Sem pasta' },
    ...state.folders,
  ];

  for (const f of entries) {
    const count =
      f.id === 'all'
        ? state.books.length
        : f.id === 'none'
          ? state.books.filter((b) => !b.folderId).length
          : state.books.filter((b) => b.folderId === f.id).length;

    const row = el('div', { className: 'folder-row' });
    if (f.id !== 'all') row.dataset.dropFolder = f.id; // alvo para arrastar

    const btn = el(
      'button',
      { className: 'folder' + (state.folder === f.id ? ' active' : ''), title: f.name },
      `${f.name} (${count})`
    );
    btn.onclick = () => {
      state.folder = f.id;
      renderFolders();
      renderGrid();
    };
    row.append(btn);

    if (f.id !== 'all' && f.id !== 'none') {
      const ren = el('span', { className: 'mini', title: 'Renomear pasta' }, '✎');
      ren.onclick = async (e) => {
        e.stopPropagation();
        const name = prompt('Novo nome da pasta:', f.name);
        if (!name || !name.trim()) return;
        f.name = name.trim();
        await db.put('folders', f);
        await load();
      };

      const del = el('span', { className: 'mini', title: 'Excluir pasta' }, '🗑');
      del.onclick = async (e) => {
        e.stopPropagation();
        if (!confirm(`Excluir a pasta "${f.name}"? Os PDFs dela voltam para "Sem pasta".`)) return;
        for (const b of state.books.filter((b) => b.folderId === f.id)) {
          b.folderId = null;
          await db.put('books', b);
        }
        await db.del('folders', f.id);
        if (state.folder === f.id) state.folder = 'all';
        await load();
      };
      row.append(ren, del);
    }
    nav.append(row);
  }
}

$('#newFolderBtn').onclick = async () => {
  const name = prompt('Nome da nova pasta:');
  if (!name || !name.trim()) return;
  await db.put('folders', { id: uid(), name: name.trim() });
  await load();
};

// ---------- Biblioteca ----------
function visibleBooks() {
  const q = state.query.trim().toLowerCase();
  const sorters = {
    recent: (a, b) => (b.lastOpened || 0) - (a.lastOpened || 0),
    title: (a, b) => a.title.localeCompare(b.title, 'pt-BR'),
    author: (a, b) =>
      (a.author || '').localeCompare(b.author || '', 'pt-BR') || a.title.localeCompare(b.title, 'pt-BR'),
    progress: (a, b) => progressOf(b) - progressOf(a),
    added: (a, b) => (b.addedAt || 0) - (a.addedAt || 0),
  };

  return state.books
    .filter((b) => {
      if (state.folder === 'none' && b.folderId) return false;
      if (state.folder !== 'all' && state.folder !== 'none' && b.folderId !== state.folder) return false;
      if (state.status !== 'all' && statusOf(b) !== state.status) return false;
      if (!q) return true;
      return [b.title, b.author, ...(b.tags || [])].join(' ').toLowerCase().includes(q);
    })
    .sort(sorters[state.sort]);
}

function renderGrid() {
  const grid = $('#grid');
  grid.innerHTML = '';
  const list = visibleBooks();
  $('#empty').hidden = list.length > 0;

  for (const b of list) {
    const selected = state.selected.has(b.id);
    const card = el('article', { className: 'card' + (selected ? ' selected' : '') });

    const cover = el('img', { className: 'cover', alt: '', draggable: false });
    if (b.cover) cover.src = b.cover;

    const info = el('div', { className: 'info' });
    const fill = el('span');
    fill.style.width = Math.round(progressOf(b) * 100) + '%';
    const bar = el('div', { className: 'bar' });
    bar.append(fill);

    info.append(
      el('strong', {}, b.title),
      el('small', {}, `${b.author || 'Autor desconhecido'} · ${b.pages} p.`),
      el('small', { className: 'tags' }, (b.tags || []).map((t) => '#' + t).join(' ')),
      bar
    );

    const editBtn = el('button', { className: 'edit', title: 'Editar' }, '✎');
    editBtn.onclick = (e) => {
      e.stopPropagation();
      openEdit(b);
    };

    const check = el('span', { className: 'check' }, selected ? '✓' : '');
    check.hidden = !state.selectMode;

    card.append(cover, info, editBtn, check);
    card.onclick = () => {
      if (Date.now() - lastDragEnd < 400) return; // não abre o PDF logo após arrastar
      if (state.selectMode) {
        toggleSelect(b.id);
        return;
      }
      openBook(b.id).catch((err) => alert('Não foi possível abrir: ' + err.message));
    };
    attachDrag(card, b);
    grid.append(card);
  }
}

$('#searchInput').addEventListener('input', (e) => {
  state.query = e.target.value;
  renderGrid();
});

$('#sortSelect').onchange = (e) => {
  state.sort = e.target.value;
  renderGrid();
};

$('#statusSelect').onchange = (e) => {
  state.status = e.target.value;
  renderGrid();
};

// ---------- Seleção múltipla ----------
function toggleSelect(id) {
  if (state.selected.has(id)) state.selected.delete(id);
  else state.selected.add(id);
  renderGrid();
  renderBulk();
}

$('#selectBtn').onclick = () => {
  state.selectMode = !state.selectMode;
  if (!state.selectMode) state.selected.clear();
  $('#selectBtn').classList.toggle('on', state.selectMode);
  $('#selectBtn').textContent = state.selectMode ? 'Concluir seleção' : 'Selecionar';
  renderGrid();
  renderBulk();
};

function renderBulk() {
  const bar = $('#bulkBar');
  bar.hidden = !state.selectMode;
  const n = state.selected.size;
  $('#bulkCount').textContent = `${n} selecionado(s)`;
  $('#mergeBtn').disabled = n < 2;
  $('#bulkTag').disabled = n === 0;
  $('#bulkMove').disabled = n === 0;
  $('#bulkDelete').disabled = n === 0;

  const sel = $('#bulkFolder');
  const current = sel.value;
  sel.innerHTML = '';
  sel.append(el('option', { value: '' }, 'Sem pasta'));
  for (const f of state.folders) sel.append(el('option', { value: f.id }, f.name));
  if ([...sel.options].some((o) => o.value === current)) sel.value = current;
}

$('#bulkMove').onclick = async () => {
  const folderId = $('#bulkFolder').value || null;
  for (const id of state.selected) {
    const b = state.books.find((x) => x.id === id);
    if (b) {
      b.folderId = folderId;
      await db.put('books', b);
    }
  }
  await load();
};

$('#bulkTag').onclick = async () => {
  const input = prompt('Tags para adicionar (separadas por vírgula):');
  if (!input) return;
  const tags = input.split(',').map((t) => t.trim()).filter(Boolean);
  for (const id of state.selected) {
    const b = state.books.find((x) => x.id === id);
    if (!b) continue;
    b.tags = [...new Set([...(b.tags || []), ...tags])];
    await db.put('books', b);
  }
  await load();
};

$('#bulkDelete').onclick = async () => {
  if (!confirm(`Excluir ${state.selected.size} PDF(s)? Isso não pode ser desfeito.`)) return;
  for (const id of state.selected) await removeBook(id);
  state.selected.clear();
  await load();
};

$('#mergeBtn').onclick = async () => {
  const ids = [...state.selected];
  if (ids.length < 2) return;
  setProgress('Juntando PDFs…');
  try {
    const parts = [];
    let texts = [];
    for (const id of ids) {
      const blob = await loadPdf(id);
      parts.push(new Uint8Array(await blob.arrayBuffer()));
      texts = texts.concat((await db.get('texts', id))?.pages || []);
    }
    const title = prompt('Título do PDF unido:', 'Documento unido');
    if (!title) return;
    const merged = await mergePdfs(parts);
    await addBookFromBytes(merged, {
      title: title.trim(),
      folderId: state.folder !== 'all' && state.folder !== 'none' ? state.folder : null,
      texts,
    });
    state.selectMode = false;
    state.selected.clear();
    $('#selectBtn').classList.remove('on');
    $('#selectBtn').textContent = 'Selecionar';
    await load();
  } catch (err) {
    alert('Não foi possível juntar: ' + err.message);
  } finally {
    setProgress('');
  }
};

// ---------- Arrastar entre pastas ----------
// Usa eventos de ponteiro: funciona com mouse e com toque.
// No toque, segure o card por cerca de meio segundo antes de arrastar,
// para não atrapalhar a rolagem da grade.
const drag = { active: false, books: [], ghost: null, card: null };

window.addEventListener(
  'touchmove',
  (e) => {
    if (drag.active) e.preventDefault();
  },
  { passive: false }
);

function attachDrag(card, book) {
  card.addEventListener('contextmenu', (e) => e.preventDefault());
  // Impede o arrasto nativo do navegador, que cancelaria o nosso
  card.addEventListener('dragstart', (e) => e.preventDefault());

  card.addEventListener('pointerdown', (e) => {
    if (e.target.closest('.edit')) return;
    if (e.pointerType === 'mouse' && e.button !== 0) return;

    const touch = e.pointerType !== 'mouse';
    const pointerId = e.pointerId;
    const x0 = e.clientX;
    const y0 = e.clientY;
    let started = false;
    let timer = null;

    const begin = (x, y) => {
      started = true;
      // Se o card faz parte da seleção, arrasta todos os selecionados
      const books =
        state.selectMode && state.selected.has(book.id)
          ? [...state.selected].map((id) => state.books.find((b) => b.id === id)).filter(Boolean)
          : [book];
      startDrag(books, card, x, y);
    };

    if (touch) timer = setTimeout(() => begin(x0, y0), 500);

    function cleanup() {
      clearTimeout(timer);
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onCancel);
    }

    function onMove(ev) {
      if (ev.pointerId !== pointerId) return;
      if (!started) {
        const dist = Math.hypot(ev.clientX - x0, ev.clientY - y0);
        if (dist < (touch ? 12 : 6)) return;
        if (touch) {
          cleanup(); // movimento antes do toque longo é rolagem
          return;
        }
        begin(ev.clientX, ev.clientY);
      }
      moveDrag(ev.clientX, ev.clientY);
    }

    function onUp(ev) {
      if (ev.pointerId !== pointerId) return;
      cleanup();
      if (started) endDrag(ev.clientX, ev.clientY);
    }

    function onCancel(ev) {
      if (ev.pointerId !== pointerId) return;
      cleanup();
      if (started) clearDrag();
    }

    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onCancel);
  });
}

function startDrag(books, card, x, y) {
  drag.active = true;
  drag.books = books;
  drag.card = card;
  const label = books.length > 1 ? `${books.length} PDFs` : books[0].title;
  drag.ghost = el('div', { className: 'drag-ghost' }, label);
  document.body.append(drag.ghost);
  card.classList.add('dragging');
  if (navigator.vibrate) navigator.vibrate(15);
  moveDrag(x, y);
}

function moveDrag(x, y) {
  if (!drag.ghost) return;
  drag.ghost.style.left = x + 'px';
  drag.ghost.style.top = y + 'px';
  const target = dropTargetAt(x, y);
  document.querySelectorAll('.drop-target').forEach((n) => {
    if (n !== target) n.classList.remove('drop-target');
  });
  if (target) target.classList.add('drop-target');
}

function dropTargetAt(x, y) {
  const node = document.elementFromPoint(x, y);
  return node ? node.closest('[data-drop-folder]') : null;
}

function clearDrag() {
  drag.active = false;
  drag.card?.classList.remove('dragging');
  drag.ghost?.remove();
  drag.books = [];
  drag.card = null;
  drag.ghost = null;
  document.querySelectorAll('.drop-target').forEach((n) => n.classList.remove('drop-target'));
  lastDragEnd = Date.now();
}

async function endDrag(x, y) {
  const books = drag.books;
  const target = dropTargetAt(x, y);
  clearDrag();
  if (!books.length || !target) return;

  const folderId = target.dataset.dropFolder === 'none' ? null : target.dataset.dropFolder;
  const toMove = books.filter((b) => (b.folderId || null) !== folderId);
  if (!toMove.length) return;

  for (const b of toMove) {
    b.folderId = folderId;
    await db.put('books', b);
  }

  const folderName = folderId
    ? state.folders.find((f) => f.id === folderId)?.name ?? 'pasta'
    : 'Sem pasta';
  const what = toMove.length > 1 ? `${toMove.length} PDFs` : `"${toMove[0].title}"`;
  setProgress(`${what} movido para ${folderName}.`);
  setTimeout(() => setProgress(''), 2500);
  state.selected.clear();
  await load();
}

// ---------- Importação ----------
async function addBookFromBytes(
  bytes,
  { title, author = '', folderId = null, texts = null, fileName = 'documento.pdf', onProgress = null }
) {
  const blob = new Blob([bytes], { type: 'application/pdf' });
  const pdf = await openDocument(blob);
  try {
    const meta = await pdf.getMetadata().catch(() => ({ info: {} }));
    const info = meta.info || {};
    const id = uid();
    const cover = await renderCover(pdf);
    const pageTexts = texts ?? (await extractTexts(pdf, onProgress));

    await savePdf(id, blob);
    await db.put('texts', { id, pages: pageTexts });
    await db.put('books', {
      id,
      title: (title || (info.Title || '').trim() || fileName.replace(/\.pdf$/i, '')).trim(),
      author: (author || info.Author || '').trim(),
      folderId,
      tags: [],
      fileName,
      pages: pdf.numPages,
      cover,
      lastPage: 1,
      lastOpened: 0,
      addedAt: Date.now(),
    });
    return id;
  } finally {
    pdf.destroy();
  }
}

$('#importBtn').onclick = () => $('#fileInput').click();

// Só limpamos o seletor depois de ler os arquivos. No Android, limpar antes
// invalida os arquivos escolhidos e a leitura falha com "file not found".
$('#fileInput').onchange = async (e) => {
  const input = e.target;
  try {
    await importFiles([...input.files]);
  } finally {
    input.value = '';
  }
};

async function importFiles(fileList) {
  const files = [...fileList].filter(
    (f) => f.type === 'application/pdf' || f.name.toLowerCase().endsWith('.pdf')
  );
  if (!files.length) {
    alert('Nenhum PDF selecionado.');
    return;
  }

  const folderId = state.folder !== 'all' && state.folder !== 'none' ? state.folder : null;

  for (let i = 0; i < files.length; i++) {
    const file = files[i];
    setProgress(`Importando ${i + 1}/${files.length}: ${file.name}`);
    try {
      await addBookFromBytes(new Uint8Array(await file.arrayBuffer()), {
        fileName: file.name,
        folderId,
        onProgress: (n, total) => setProgress(`Indexando texto… ${n}/${total}`),
      });
    } catch (err) {
      console.error(err);
      alert(`Falha ao importar ${file.name}: ${err.message}`);
    }
  }

  setProgress('');
  await load();
}

// Recebe PDFs enviados pelo menu "Compartilhar" do Android (ver sw.js)
async function importShared() {
  if (!('caches' in window)) return;
  const cache = await caches.open('share-inbox');
  const keys = await cache.keys();
  if (!keys.length) return;

  const files = [];
  for (const key of keys) {
    const res = await cache.match(key);
    const name = decodeURIComponent(res.headers.get('X-Name') || 'documento.pdf');
    files.push(new File([await res.blob()], name, { type: 'application/pdf' }));
    await cache.delete(key);
  }
  await importFiles(files);
}

// ---------- Editar ----------
let editingId = null;

function openEdit(book) {
  editingId = book.id;
  field('title').value = book.title;
  field('author').value = book.author || '';
  field('tags').value = (book.tags || []).join(', ');

  const sel = field('folderId');
  sel.innerHTML = '';
  sel.append(el('option', { value: '' }, 'Sem pasta'));
  for (const f of state.folders) sel.append(el('option', { value: f.id }, f.name));
  sel.value = book.folderId || '';

  $('#editDialog').showModal();
}

$('#editForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  if (e.submitter?.value === 'cancel') {
    $('#editDialog').close();
    return;
  }
  const book = state.books.find((b) => b.id === editingId);
  if (!book) return;

  book.title = field('title').value.trim() || book.title;
  book.author = field('author').value.trim();
  book.folderId = field('folderId').value || null;
  book.tags = field('tags').value.split(',').map((t) => t.trim()).filter(Boolean);

  await db.put('books', book);
  $('#editDialog').close();
  await load();
});

async function removeBook(id) {
  await db.del('books', id);
  await deletePdf(id);
  await db.del('texts', id);
  await db.del('notes', id);
}

$('#deleteBookBtn').onclick = async () => {
  const book = state.books.find((b) => b.id === editingId);
  if (!book) return;
  if (!confirm(`Excluir "${book.title}"? Isso não pode ser desfeito.`)) return;
  await removeBook(book.id);
  $('#editDialog').close();
  await load();
};

$('#toolsFromEdit').onclick = () => {
  const id = editingId;
  $('#editDialog').close();
  openTools(id);
};

// ---------- Ferramentas do PDF ----------
let toolsBookId = null;

function openTools(bookId) {
  const b = state.books.find((x) => x.id === bookId);
  if (!b) return;
  toolsBookId = bookId;
  $('#toolsTitle').textContent = b.title;
  for (const id of ['splitFrom', 'splitTo', 'rotFrom', 'rotTo']) {
    const input = $('#' + id);
    input.max = b.pages;
    input.min = 1;
  }
  $('#splitFrom').value = 1;
  $('#splitTo').value = b.pages;
  $('#rotFrom').value = 1;
  $('#rotTo').value = b.pages;
  $('#toolsStatus').textContent = '';
  $('#toolsDialog').showModal();
}

function rangeFrom(fromId, toId, max) {
  const from = Number($(`#${fromId}`).value);
  const to = Number($(`#${toId}`).value);
  if (!Number.isInteger(from) || !Number.isInteger(to) || from < 1 || to > max || from > to) {
    throw new Error(`Informe um intervalo válido, entre 1 e ${max}.`);
  }
  return { from, to };
}

function toolStatus(text) {
  $('#toolsStatus').textContent = text;
}

$('#splitBtn').onclick = async () => {
  const b = state.books.find((x) => x.id === toolsBookId);
  try {
    const { from, to } = rangeFrom('splitFrom', 'splitTo', b.pages);
    toolStatus('Criando PDF com as páginas escolhidas…');
    const blob = await loadPdf(b.id);
    const bytes = await splitPdf(new Uint8Array(await blob.arrayBuffer()), from, to);
    const allTexts = (await db.get('texts', b.id))?.pages || [];
    await addBookFromBytes(bytes, {
      title: `${b.title} (p. ${from}–${to})`,
      folderId: b.folderId,
      texts: allTexts.slice(from - 1, to),
    });
    toolStatus('PDF criado na biblioteca.');
    await load();
  } catch (err) {
    toolStatus(err.message);
  }
};

$('#rotateBtn').onclick = async () => {
  const b = state.books.find((x) => x.id === toolsBookId);
  try {
    const { from, to } = rangeFrom('rotFrom', 'rotTo', b.pages);
    const angle = Number($('#rotAngle').value);
    toolStatus('Girando páginas…');
    const blob = await loadPdf(b.id);
    const bytes = await rotatePdf(new Uint8Array(await blob.arrayBuffer()), from, to, angle);
    const newBlob = new Blob([bytes], { type: 'application/pdf' });
    await savePdf(b.id, newBlob);

    const pdf = await openDocument(newBlob);
    b.cover = await renderCover(pdf);
    pdf.destroy();
    await db.put('books', b);
    toolStatus('Páginas giradas.');
    await load();
  } catch (err) {
    toolStatus(err.message);
  }
};

$('#ocrBtn').onclick = async () => {
  const b = state.books.find((x) => x.id === toolsBookId);
  if (!b) return;
  if (!confirm('O reconhecimento de texto pode levar vários minutos em PDFs grandes. Deixe o tablet carregando. Continuar?')) return;
  try {
    toolStatus('Carregando o reconhecimento de texto…');
    const blob = await loadPdf(b.id);
    const pdf = await openDocument(blob);
    try {
      const pages = await recognizePages(pdf, (n, total) =>
        toolStatus(`Reconhecendo texto: página ${n} de ${total}…`)
      );
      await db.put('texts', { id: b.id, pages });
      const found = pages.filter(Boolean).length;
      toolStatus(`OCR concluído: texto encontrado em ${found} de ${pages.length} páginas.`);
    } finally {
      pdf.destroy();
    }
    await load();
  } catch (err) {
    toolStatus('Não foi possível concluir o OCR: ' + err.message);
  }
};

// ---------- Estatísticas ----------
$('#statsBtn').onclick = async () => {
  const sessions = await db.getAll('sessions');
  const perDay = {};
  for (const s of sessions) {
    perDay[s.date] ||= { min: 0, pages: 0 };
    perDay[s.date].min += s.minutes;
    perDay[s.date].pages += s.pages;
  }

  const dates = [];
  for (let i = 13; i >= 0; i--) {
    const d = new Date();
    d.setDate(d.getDate() - i);
    dates.push(d.toLocaleDateString('sv-SE'));
  }

  const max = Math.max(1, ...dates.map((d) => perDay[d]?.min || 0));
  const body = $('#statsBody');
  body.innerHTML = '';
  for (const d of dates) {
    const v = perDay[d] || { min: 0, pages: 0 };
    const fill = el('span');
    fill.style.width = (v.min / max) * 100 + '%';
    const bar = el('div', { className: 'stat-bar' });
    bar.append(fill);
    const row = el('div', { className: 'stat-row' });
    row.append(
      el('small', {}, d.slice(5)),
      bar,
      el('small', {}, `${Math.round(v.min)} min · ${v.pages} p.`)
    );
    body.append(row);
  }

  const totalMin = sessions.reduce((a, s) => a + s.minutes, 0);
  const totalPages = sessions.reduce((a, s) => a + s.pages, 0);
  const finished = state.books.filter((b) => b.pages && b.lastPage >= b.pages).length;
  $('#statsSummary').textContent =
    `Total: ${Math.round(totalMin)} min · ${totalPages} páginas vistas · ` +
    `${finished} livro(s) concluído(s) · ${state.books.length} na biblioteca`;
  $('#statsDialog').showModal();
};

// ---------- Backup ----------
$('#exportBtn').onclick = async () => {
  setProgress('Gerando backup…');
  try {
    const files = {};
    files['library.json'] = enc(
      JSON.stringify({
        version: 2,
        exportedAt: new Date().toISOString(),
        folders: state.folders,
        books: state.books,
        notes: await db.getAll('notes'),
        sessions: await db.getAll('sessions'),
      })
    );

    for (const b of state.books) {
      const blob = await loadPdf(b.id);
      if (blob) files[`files/${b.id}.pdf`] = new Uint8Array(await blob.arrayBuffer());
      const txt = await db.get('texts', b.id);
      if (txt) files[`texts/${b.id}.json`] = enc(JSON.stringify(txt.pages));
    }

    const zipped = fflate.zipSync(files, { level: 0 });
    download(new Blob([zipped], { type: 'application/zip' }), `pdf-organizer-backup-${dateStamp()}.zip`);
  } catch (err) {
    alert('Falha ao gerar o backup: ' + err.message);
  } finally {
    setProgress('');
  }
};

$('#importBackupBtn').onclick = () => $('#backupInput').click();

$('#backupInput').onchange = async (e) => {
  const input = e.target;
  const file = input.files[0];
  if (!file) return;
  if (!confirm('Restaurar o backup adiciona os PDFs do arquivo à biblioteca atual. Continuar?')) {
    input.value = '';
    return;
  }

  setProgress('Restaurando backup…');
  try {
    const entries = fflate.unzipSync(new Uint8Array(await file.arrayBuffer()));
    const lib = JSON.parse(dec(entries['library.json']));

    for (const f of lib.folders || []) await db.put('folders', f);

    let restored = 0;
    for (const b of lib.books || []) {
      const pdfBytes = entries[`files/${b.id}.pdf`];
      if (!pdfBytes) continue;
      await savePdf(b.id, new Blob([pdfBytes], { type: 'application/pdf' }));
      const txt = entries[`texts/${b.id}.json`];
      if (txt) await db.put('texts', { id: b.id, pages: JSON.parse(dec(txt)) });
      await db.put('books', b);
      restored++;
    }
    for (const n of lib.notes || []) await db.put('notes', n);
    for (const s of lib.sessions || []) await db.put('sessions', s);

    await load();
    alert(`Backup restaurado: ${restored} PDF(s).`);
  } catch (err) {
    alert('Não foi possível restaurar o backup: ' + err.message);
  } finally {
    setProgress('');
    input.value = '';
  }
};

// ---------- Aparência ----------
const DEFAULT_ACCENT = '#2563eb';
const PRESETS = [
  { name: 'Azul', color: '#2563eb' },
  { name: 'Verde', color: '#16a34a' },
  { name: 'Roxo', color: '#7c3aed' },
  { name: 'Laranja', color: '#ea580c' },
  { name: 'Vermelho', color: '#dc2626' },
  { name: 'Turquesa', color: '#0d9488' },
  { name: 'Grafite', color: '#374151' },
];

const isValidHex = (c) => typeof c === 'string' && /^#[0-9a-f]{6}$/i.test(c);

function isLightColor(hex) {
  const n = parseInt(hex.slice(1), 16);
  const r = (n >> 16) & 255;
  const g = (n >> 8) & 255;
  const b = n & 255;
  return (0.299 * r + 0.587 * g + 0.114 * b) / 255 > 0.6;
}

function currentAccent() {
  const saved = localStorage.getItem('accent');
  return isValidHex(saved) ? saved : DEFAULT_ACCENT;
}

function applyAccent(color) {
  const root = document.documentElement;
  root.style.setProperty('--accent', color);
  root.style.setProperty('--on-accent', isLightColor(color) ? '#111827' : '#ffffff');
  document.querySelector('meta[name="theme-color"]').setAttribute('content', color);
}

function saveAccent(color) {
  localStorage.setItem('accent', color);
  applyAccent(color);
  renderSwatches();
}

function renderSwatches() {
  const box = $('#swatches');
  const current = currentAccent();
  box.innerHTML = '';
  for (const p of PRESETS) {
    const sw = el('button', {
      type: 'button',
      className: 'swatch' + (p.color === current ? ' current' : ''),
      title: p.name,
    });
    sw.style.background = p.color;
    sw.onclick = () => saveAccent(p.color);
    box.append(sw);
  }
  $('#customColor').value = current;
}

$('#appearanceBtn').onclick = () => {
  renderSwatches();
  $('#appearanceDialog').showModal();
};

$('#customColor').addEventListener('input', (e) => saveAccent(e.target.value));
$('#resetAccent').onclick = () => saveAccent(DEFAULT_ACCENT);

applyAccent(currentAccent());

// ---------- Inicialização ----------
if (navigator.storage?.persist) navigator.storage.persist();

if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('sw.js').catch((err) => console.error('SW falhou:', err));
}

initReader({ onClose: () => load() });

load().then(() => importShared()).then(() => {
  if (new URLSearchParams(location.search).has('share')) history.replaceState(null, '', './');
});
