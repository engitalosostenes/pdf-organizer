import * as pdfjsLib from './vendor/pdf.min.mjs';
import * as fflate from './vendor/fflate.mjs';
import { db } from './db.js';

pdfjsLib.GlobalWorkerOptions.workerSrc = './vendor/pdf.worker.min.mjs';

// ---------- Utilitários ----------
const $ = (sel) => document.querySelector(sel);
const field = (name) => $('#editForm').querySelector(`[name="${name}"]`);
const enc = (s) => new TextEncoder().encode(s);
const dec = (u) => new TextDecoder().decode(u);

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

// ---------- Estado ----------
const state = {
  books: [],
  folders: [],
  folder: 'all', // 'all' | 'none' | id de pasta
  query: '',
};

async function load() {
  state.books = await db.getAll('books');
  state.folders = (await db.getAll('folders')).sort((a, b) =>
    a.name.localeCompare(b.name, 'pt-BR')
  );
  renderFolders();
  renderGrid();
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
    if (f.id !== 'all') row.dataset.dropFolder = f.id; // alvo para arrastar cards
    const btn = el('button', {
      className: 'folder' + (state.folder === f.id ? ' active' : ''),
      title: f.name,
    }, `${f.name} (${count})`);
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
  const folder = { id: crypto.randomUUID(), name: name.trim() };
  await db.put('folders', folder);
  await load();
};

// ---------- Biblioteca ----------
function visibleBooks() {
  const q = state.query.trim().toLowerCase();
  return state.books
    .filter((b) => {
      if (state.folder === 'none' && b.folderId) return false;
      if (state.folder !== 'all' && state.folder !== 'none' && b.folderId !== state.folder) return false;
      if (!q) return true;
      return [b.title, b.author, ...(b.tags || [])].join(' ').toLowerCase().includes(q);
    })
    .sort((a, b) => (b.lastOpened || 0) - (a.lastOpened || 0) || a.title.localeCompare(b.title, 'pt-BR'));
}

function renderGrid() {
  const grid = $('#grid');
  grid.innerHTML = '';
  const list = visibleBooks();
  $('#empty').hidden = list.length > 0;

  for (const b of list) {
    const card = el('article', { className: 'card' });

    const cover = el('img', { className: 'cover', alt: '', draggable: false });
    if (b.cover) cover.src = b.cover;

    const info = el('div', { className: 'info' });
    const pct = b.pages ? Math.round(((b.lastPage || 1) / b.pages) * 100) : 0;
    const fill = el('span');
    fill.style.width = pct + '%';
    const bar = el('div', { className: 'bar' });
    bar.append(fill);

    info.append(
      el('strong', {}, b.title),
      el('small', {}, `${b.author || 'Autor desconhecido'} · ${b.pages} p.`),
      el('small', { className: 'tags' }, (b.tags || []).map((t) => '#' + t).join(' ')),
      bar,
    );

    const editBtn = el('button', { className: 'edit', title: 'Editar' }, '✎');
    editBtn.onclick = (e) => {
      e.stopPropagation();
      openEdit(b);
    };

    card.append(cover, info, editBtn);
    card.onclick = () => {
      if (Date.now() - lastDragEnd < 400) return; // não abre o PDF logo após arrastar
      openBook(b.id);
    };
    attachDrag(card, b);
    grid.append(card);
  }
}

$('#searchInput').addEventListener('input', (e) => {
  state.query = e.target.value;
  renderGrid();
});

// ---------- Arrastar entre pastas ----------
// Usa eventos de ponteiro, então funciona com mouse e com toque no tablet.
// No toque, segure o card por cerca de meio segundo antes de arrastar,
// para não atrapalhar a rolagem da grade.
const drag = { active: false, book: null, ghost: null, card: null };
let lastDragEnd = 0;

// Impede a rolagem da tela enquanto um card está sendo arrastado
window.addEventListener(
  'touchmove',
  (e) => {
    if (drag.active) e.preventDefault();
  },
  { passive: false }
);

function attachDrag(card, book) {
  card.addEventListener('contextmenu', (e) => e.preventDefault());
  // Impede o arrasto nativo do navegador (da capa, por exemplo), que cancelaria nosso arrasto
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
      startDrag(book, card, x, y);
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
          cleanup(); // no toque, movimento antes do toque longo é rolagem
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

function startDrag(book, card, x, y) {
  drag.active = true;
  drag.book = book;
  drag.card = card;
  drag.ghost = el('div', { className: 'drag-ghost' }, book.title);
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
  drag.book = null;
  drag.card = null;
  drag.ghost = null;
  document.querySelectorAll('.drop-target').forEach((n) => n.classList.remove('drop-target'));
  lastDragEnd = Date.now();
}

async function endDrag(x, y) {
  const book = drag.book;
  const target = dropTargetAt(x, y);
  clearDrag();
  if (!book || !target) return;

  const folderId = target.dataset.dropFolder === 'none' ? null : target.dataset.dropFolder;
  if ((book.folderId || null) === folderId) return;

  book.folderId = folderId;
  await db.put('books', book);

  const folderName = folderId
    ? state.folders.find((f) => f.id === folderId)?.name ?? 'pasta'
    : 'Sem pasta';
  setProgress(`"${book.title}" movido para ${folderName}.`);
  setTimeout(() => setProgress(''), 2500);
  await load();
}

// ---------- Importação ----------
$('#importBtn').onclick = () => $('#fileInput').click();

$('#fileInput').onchange = (e) => {
  const files = [...e.target.files];
  e.target.value = '';
  importFiles(files);
};

async function importFiles(fileList) {
  const files = fileList.filter(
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
      await importOne(file, folderId);
    } catch (err) {
      console.error(err);
      alert(`Falha ao importar ${file.name}: ${err.message}`);
    }
  }

  setProgress('');
  await load();
}

async function importOne(file, folderId) {
  const buf = await file.arrayBuffer();
  // PDF.js pode transferir o buffer, então passamos uma cópia.
  const pdf = await pdfjsLib.getDocument({ data: new Uint8Array(buf.slice(0)) }).promise;

  try {
    const meta = await pdf.getMetadata().catch(() => ({ info: {} }));
    const info = meta.info || {};
    const id = crypto.randomUUID();

    const coverCanvas = await renderPageToCanvas(pdf, 1, 320);
    const cover = coverCanvas.toDataURL('image/jpeg', 0.8);

    const pages = [];
    for (let n = 1; n <= pdf.numPages; n++) {
      const page = await pdf.getPage(n);
      const content = await page.getTextContent();
      pages.push(content.items.map((it) => it.str ?? '').join(' '));
      page.cleanup();
      if (n % 10 === 0) setProgress(`Indexando texto… ${n}/${pdf.numPages}`);
    }

    const title = ((info.Title || '').trim()) || file.name.replace(/\.pdf$/i, '');

    await db.put('files', { id, blob: new Blob([buf], { type: 'application/pdf' }) });
    await db.put('texts', { id, pages });
    await db.put('books', {
      id,
      title,
      author: (info.Author || '').trim(),
      folderId,
      tags: [],
      fileName: file.name,
      pages: pdf.numPages,
      cover,
      lastPage: 1,
      lastOpened: 0,
      addedAt: Date.now(),
    });
  } finally {
    pdf.destroy();
  }
}

async function renderPageToCanvas(pdf, num, cssWidth) {
  const page = await pdf.getPage(num);
  const base = page.getViewport({ scale: 1 });
  const vp = page.getViewport({ scale: cssWidth / base.width });
  const canvas = document.createElement('canvas');
  canvas.width = Math.floor(vp.width);
  canvas.height = Math.floor(vp.height);
  await page.render({ canvasContext: canvas.getContext('2d'), viewport: vp }).promise;
  page.cleanup();
  return canvas;
}

// ---------- Leitor ----------
const reader = { id: null, doc: null, page: 1, task: null, token: 0 };

async function openBook(id, pageOverride) {
  const book = state.books.find((b) => b.id === id);
  const rec = await db.get('files', id);
  if (!book || !rec) {
    alert('Arquivo não encontrado.');
    return;
  }

  releaseReader();
  reader.id = id;
  reader.doc = await pdfjsLib.getDocument({
    data: new Uint8Array(await rec.blob.arrayBuffer()),
  }).promise;

  $('#readerTitle').textContent = book.title;
  $('#reader').hidden = false;

  const start = pageOverride ?? book.lastPage ?? 1;
  book.lastOpened = Date.now();
  await db.put('books', book);
  await goToPage(Math.min(start, reader.doc.numPages));
}

async function goToPage(n) {
  if (!reader.doc) return;
  n = Math.max(1, Math.min(n, reader.doc.numPages));
  reader.page = n;

  const token = ++reader.token;
  if (reader.task) reader.task.cancel();

  const canvas = $('#pdfCanvas');
  const wrap = $('#canvasWrap');
  const page = await reader.doc.getPage(n);
  if (token !== reader.token) return;

  const base = page.getViewport({ scale: 1 });
  const cssWidth = wrap.clientWidth - 24;
  const dpr = window.devicePixelRatio || 1;
  const vp = page.getViewport({ scale: (cssWidth / base.width) * dpr });

  canvas.width = Math.floor(vp.width);
  canvas.height = Math.floor(vp.height);
  canvas.style.width = cssWidth + 'px';
  canvas.style.height = (cssWidth * base.height) / base.width + 'px';

  reader.task = page.render({ canvasContext: canvas.getContext('2d'), viewport: vp });
  try {
    await reader.task.promise;
  } catch (err) {
    if (err?.name !== 'RenderingCancelledException') console.error(err);
    return;
  }
  if (token !== reader.token) return;

  $('#pageInfo').textContent = `${n} / ${reader.doc.numPages}`;

  // Guarda a última página lida
  const book = state.books.find((b) => b.id === reader.id);
  if (book && book.lastPage !== n) {
    book.lastPage = n;
    await db.put('books', book);
  }
}

function releaseReader() {
  reader.token++;
  if (reader.task) reader.task.cancel();
  if (reader.doc) reader.doc.destroy();
  reader.doc = null;
  reader.id = null;
}

function closeReader() {
  releaseReader();
  $('#reader').hidden = true;
  renderFolders();
  renderGrid();
}

$('#closeReader').onclick = closeReader;
$('#prevPage').onclick = () => goToPage(reader.page - 1);
$('#nextPage').onclick = () => goToPage(reader.page + 1);

document.addEventListener('keydown', (e) => {
  if ($('#reader').hidden) return;
  if (e.key === 'ArrowRight' || e.key === 'PageDown') goToPage(reader.page + 1);
  if (e.key === 'ArrowLeft' || e.key === 'PageUp') goToPage(reader.page - 1);
  if (e.key === 'Escape') closeReader();
});

let resizeTimer;
window.addEventListener('resize', () => {
  clearTimeout(resizeTimer);
  resizeTimer = setTimeout(() => {
    if (reader.doc && !$('#reader').hidden) goToPage(reader.page);
  }, 200);
});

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

$('#deleteBookBtn').onclick = async () => {
  const book = state.books.find((b) => b.id === editingId);
  if (!book) return;
  if (!confirm(`Excluir "${book.title}"? Isso não pode ser desfeito.`)) return;

  await db.del('books', book.id);
  await db.del('files', book.id);
  await db.del('texts', book.id);
  $('#editDialog').close();
  await load();
};

// ---------- Busca no texto ----------
let searchTimer;

$('#fullTextBtn').onclick = () => {
  $('#fullTextInput').value = '';
  $('#fullTextResults').innerHTML = '';
  $('#searchDialog').showModal();
  $('#fullTextInput').focus();
};

$('#fullTextInput').addEventListener('input', () => {
  clearTimeout(searchTimer);
  searchTimer = setTimeout(runFullTextSearch, 300);
});

async function runFullTextSearch() {
  const q = $('#fullTextInput').value.trim().toLowerCase();
  const out = $('#fullTextResults');
  out.innerHTML = '';

  if (q.length < 3) {
    out.textContent = 'Digite pelo menos 3 letras.';
    return;
  }

  let hits = 0;
  const LIMIT = 200;

  outer: for (const book of state.books) {
    const rec = await db.get('texts', book.id);
    if (!rec) continue;

    for (let i = 0; i < rec.pages.length; i++) {
      const text = rec.pages[i];
      const idx = text.toLowerCase().indexOf(q);
      if (idx === -1) continue;

      const start = Math.max(0, idx - 60);
      const snippet = text.slice(start, idx + q.length + 60).replace(/\s+/g, ' ');

      const row = el('button', { className: 'hit' });
      row.append(
        el('strong', {}, `${book.title} — p. ${i + 1}`),
        el('small', {}, `…${snippet}…`)
      );
      row.onclick = () => {
        $('#searchDialog').close();
        openBook(book.id, i + 1);
      };
      out.append(row);

      hits++;
      if (hits >= LIMIT) {
        out.append(el('small', {}, `Mostrando os primeiros ${LIMIT} resultados.`));
        break outer;
      }
    }
  }

  if (hits === 0) out.textContent = 'Nenhum resultado.';
}

// ---------- Backup ----------
$('#exportBtn').onclick = async () => {
  setProgress('Gerando backup…');
  try {
    const files = {};
    files['library.json'] = enc(
      JSON.stringify({
        version: 1,
        exportedAt: new Date().toISOString(),
        folders: state.folders,
        books: state.books,
      })
    );

    for (const b of state.books) {
      const rec = await db.get('files', b.id);
      if (rec) files[`files/${b.id}.pdf`] = new Uint8Array(await rec.blob.arrayBuffer());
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
  const file = e.target.files[0];
  e.target.value = '';
  if (!file) return;
  if (!confirm('Restaurar o backup adiciona os PDFs do arquivo à biblioteca atual. Continuar?')) return;

  setProgress('Restaurando backup…');
  try {
    const entries = fflate.unzipSync(new Uint8Array(await file.arrayBuffer()));
    const lib = JSON.parse(dec(entries['library.json']));

    for (const f of lib.folders || []) await db.put('folders', f);

    let restored = 0;
    for (const b of lib.books || []) {
      const pdfBytes = entries[`files/${b.id}.pdf`];
      if (!pdfBytes) continue;
      await db.put('files', { id: b.id, blob: new Blob([pdfBytes], { type: 'application/pdf' }) });
      const txt = entries[`texts/${b.id}.json`];
      if (txt) await db.put('texts', { id: b.id, pages: JSON.parse(dec(txt)) });
      await db.put('books', b);
      restored++;
    }

    await load();
    alert(`Backup restaurado: ${restored} PDF(s).`);
  } catch (err) {
    alert('Não foi possível restaurar o backup: ' + err.message);
  } finally {
    setProgress('');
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

function isValidHex(c) {
  return typeof c === 'string' && /^#[0-9a-f]{6}$/i.test(c);
}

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
  // Texto sobre a cor de destaque fica escuro em cores claras e branco em cores escuras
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

load();
