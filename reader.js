// Leitor de PDF: páginas, zoom (botões e pinça), duas páginas, modo noturno,
// sumário, marcadores, destaques, desenho à mão, leitura em voz alta e
// registro de sessões para as estatísticas.
import { db } from './db.js';
import { loadPdf } from './storage.js';
import { pdfjsLib } from './pdfutil.js';

const $ = (sel) => document.querySelector(sel);
const uid = () => crypto.randomUUID();
const clamp = (v, min, max) => Math.max(min, Math.min(max, v));

function el(tag, props = {}, text) {
  const node = document.createElement(tag);
  Object.assign(node, props);
  if (text != null) node.textContent = text;
  return node;
}

const R = {
  open: false,
  bookId: null,
  doc: null,
  page: 1,
  zoom: 1,
  twoPage: false,
  night: false,
  ink: false,
  eraser: false,
  color: '#dc2626',
  notes: null,
  texts: [],
  tasks: [],
  token: 0,
  viewed: new Set(),
  openedAt: 0,
  speaking: false,
  rate: 1,
  boxes: new Map(),
  onClose: null,
};

let pendingSel = null;

// ---------- Ciclo de vida ----------

export function initReader({ onClose }) {
  R.onClose = onClose;
  R.twoPage = localStorage.getItem('twoPage') === '1';
  R.night = localStorage.getItem('night') === '1';

  $('#closeReader').onclick = closeReader;
  $('#prevPage').onclick = () => { stopSpeech(); goTo(R.page - step()); };
  $('#nextPage').onclick = () => { stopSpeech(); goTo(R.page + step()); };
  $('#zoomIn').onclick = () => setZoom(R.zoom + 0.25);
  $('#zoomOut').onclick = () => setZoom(R.zoom - 0.25);
  $('#zoomReset').onclick = () => setZoom(1);
  $('#twoPageBtn').onclick = () => {
    R.twoPage = !R.twoPage;
    localStorage.setItem('twoPage', R.twoPage ? '1' : '0');
    applyModes();
    goTo(R.page);
  };
  $('#nightBtn').onclick = () => {
    R.night = !R.night;
    localStorage.setItem('night', R.night ? '1' : '0');
    applyModes();
  };
  $('#inkBtn').onclick = () => {
    R.ink = !R.ink;
    if (!R.ink) R.eraser = false;
    $('#hlPopup').hidden = true;
    applyModes();
  };
  $('#eraserBtn').onclick = () => { R.eraser = !R.eraser; applyModes(); };
  $('#inkColor').onchange = (e) => { R.color = e.target.value; };
  $('#bookmarkBtn').onclick = toggleBookmark;
  $('#marksBtn').onclick = openMarks;
  $('#tocBtn').onclick = openToc;
  $('#speakBtn').onclick = speakToggle;
  $('#speedSelect').onchange = (e) => { R.rate = Number(e.target.value); };

  const pop = $('#hlPopup');
  pop.addEventListener('pointerdown', (e) => e.preventDefault()); // mantém a seleção
  pop.onclick = createHighlight;

  wirePinch();
  wireSelection();
  wireKeys();
}

export function isReaderOpen() {
  return R.open;
}

export async function openBook(bookId, startPage = null) {
  const meta = await db.get('books', bookId);
  const blob = await loadPdf(bookId);
  if (!meta || !blob) {
    alert('Arquivo não encontrado.');
    return;
  }

  releaseDoc();
  R.bookId = bookId;
  R.doc = await pdfjsLib.getDocument({ data: new Uint8Array(await blob.arrayBuffer()) }).promise;
  R.texts = (await db.get('texts', bookId))?.pages || [];
  R.notes = (await db.get('notes', bookId)) || { id: bookId, bookmarks: [], highlights: [], ink: {} };
  R.notes.bookmarks ||= [];
  R.notes.highlights ||= [];
  R.notes.ink ||= {};
  R.viewed = new Set();
  R.openedAt = Date.now();
  R.open = true;

  $('#readerTitle').textContent = meta.title;
  $('#reader').hidden = false;

  meta.lastOpened = Date.now();
  await db.put('books', meta);

  applyModes();
  await goTo(clamp(startPage ?? meta.lastPage ?? 1, 1, R.doc.numPages));
}

export async function closeReader() {
  if (!R.open) return;
  stopSpeech();
  cancelTasks();

  const minutes = (Date.now() - R.openedAt) / 60000;
  if (minutes >= 0.2 && R.viewed.size) {
    await db.put('sessions', {
      id: uid(),
      bookId: R.bookId,
      date: new Date().toLocaleDateString('sv-SE'),
      minutes: Math.round(minutes * 10) / 10,
      pages: R.viewed.size,
    });
  }

  releaseDoc();
  R.open = false;
  $('#reader').hidden = true;
  R.onClose?.();
}

function releaseDoc() {
  cancelTasks();
  if (R.doc) R.doc.destroy();
  R.doc = null;
  $('#pages').innerHTML = '';
  R.boxes.clear();
}

function cancelTasks() {
  R.tasks.forEach((t) => t.cancel());
  R.tasks = [];
  R.token++;
}

// ---------- Páginas ----------

function step() {
  return R.twoPage ? 2 : 1;
}

function spreadPages() {
  const max = R.doc.numPages;
  const list = [R.page];
  if (R.twoPage && R.page + 1 <= max) list.push(R.page + 1);
  return list;
}

async function goTo(n) {
  if (!R.doc) return;
  n = clamp(n, 1, R.doc.numPages);
  R.page = n;
  spreadPages().forEach((p) => R.viewed.add(p));
  $('#pageInfo').textContent = `${spreadPages().join('–')} / ${R.doc.numPages}`;
  $('#bookmarkBtn').textContent = isBookmarked() ? '★' : '☆';

  await layout();

  const meta = await db.get('books', R.bookId);
  if (meta && meta.lastPage !== n) {
    meta.lastPage = n;
    await db.put('books', meta);
  }
}

function setZoom(z) {
  R.zoom = clamp(Math.round(z * 100) / 100, 0.5, 4);
  if (R.doc) layout();
}

async function layout() {
  cancelTasks();
  const token = R.token;
  const pagesEl = $('#pages');
  pagesEl.innerHTML = '';
  R.boxes.clear();

  const list = spreadPages();
  const avail = $('#canvasWrap').clientWidth - 24;
  const slot = list.length > 1 ? (avail - 12) / 2 : avail;

  for (const n of list) {
    const box = el('div', { className: 'page' });
    box.dataset.page = n;
    const ink = el('canvas', { className: 'ink' });
    box.append(el('canvas', { className: 'pdf' }), el('div', { className: 'textLayer' }), el('div', { className: 'hl' }), ink);
    pagesEl.append(box);
    R.boxes.set(n, box);
    attachInk(ink, n);
  }

  $('#zoomReset').textContent = Math.round(R.zoom * 100) + '%';
  await Promise.all(list.map((n) => renderPage(n, slot, token)));
}

async function renderPage(n, slot, token) {
  const page = await R.doc.getPage(n);
  if (token !== R.token) return;

  const base = page.getViewport({ scale: 1 });
  const cssScale = (slot / base.width) * R.zoom;
  const cssVp = page.getViewport({ scale: cssScale });
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const vp = page.getViewport({ scale: cssScale * dpr });

  const box = R.boxes.get(n);
  if (!box) return;
  box.style.width = cssVp.width + 'px';
  box.style.height = cssVp.height + 'px';

  const canvas = box.querySelector('canvas.pdf');
  canvas.width = Math.floor(vp.width);
  canvas.height = Math.floor(vp.height);
  canvas.style.width = cssVp.width + 'px';
  canvas.style.height = cssVp.height + 'px';

  const task = page.render({ canvasContext: canvas.getContext('2d'), viewport: vp });
  R.tasks.push(task);
  try {
    await task.promise;
  } catch (err) {
    if (err?.name === 'RenderingCancelledException') return;
    throw err;
  }
  if (token !== R.token) return;

  // Camada de texto: permite selecionar e destacar
  const tl = box.querySelector('.textLayer');
  tl.style.width = cssVp.width + 'px';
  tl.style.height = cssVp.height + 'px';
  tl.style.setProperty('--scale-factor', cssScale);
  tl.style.setProperty('--total-scale-factor', cssScale);
  const textLayer = new pdfjsLib.TextLayer({
    textContentSource: await page.getTextContent(),
    container: tl,
    viewport: cssVp,
  });
  await textLayer.render();
  if (token !== R.token) return;

  // Desenho à mão
  const ink = box.querySelector('canvas.ink');
  ink.width = Math.floor(cssVp.width * dpr);
  ink.height = Math.floor(cssVp.height * dpr);
  ink.style.width = cssVp.width + 'px';
  ink.style.height = cssVp.height + 'px';

  drawInk(n);
  drawHighlights(n);
}

function applyModes() {
  const pagesEl = $('#pages');
  pagesEl.classList.toggle('ink-mode', R.ink);
  pagesEl.classList.toggle('eraser', R.ink && R.eraser);
  pagesEl.classList.toggle('night', R.night);

  $('#inkBtn').classList.toggle('on', R.ink);
  $('#eraserBtn').hidden = !R.ink;
  $('#eraserBtn').classList.toggle('on', R.eraser);
  $('#inkColor').hidden = !R.ink;
  $('#twoPageBtn').classList.toggle('on', R.twoPage);
  $('#nightBtn').classList.toggle('on', R.night);
  $('#speakBtn').textContent = R.speaking ? 'Parar' : 'Ouvir';
}

// ---------- Desenho à mão ----------

function drawInk(n, extra = null) {
  const box = R.boxes.get(n);
  if (!box) return;
  const c = box.querySelector('canvas.ink');
  const ctx = c.getContext('2d');
  ctx.clearRect(0, 0, c.width, c.height);
  for (const s of R.notes.ink[n] || []) strokeOn(ctx, c, s);
  if (extra) strokeOn(ctx, c, extra);
}

function strokeOn(ctx, c, s) {
  if (!s.pts.length) return;
  ctx.strokeStyle = s.color;
  ctx.fillStyle = s.color;
  ctx.lineWidth = Math.max(1.5, s.width * c.width);
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  const [x0, y0] = s.pts[0];
  if (s.pts.length === 1) {
    ctx.beginPath();
    ctx.arc(x0 * c.width, y0 * c.height, ctx.lineWidth / 2, 0, Math.PI * 2);
    ctx.fill();
    return;
  }
  ctx.beginPath();
  ctx.moveTo(x0 * c.width, y0 * c.height);
  for (const [x, y] of s.pts.slice(1)) ctx.lineTo(x * c.width, y * c.height);
  ctx.stroke();
}

function attachInk(canvas, n) {
  let current = null;
  let erasing = false;

  const norm = (e) => {
    const r = canvas.getBoundingClientRect();
    return [(e.clientX - r.left) / r.width, (e.clientY - r.top) / r.height];
  };

  canvas.addEventListener('pointerdown', (e) => {
    if (!R.ink) return;
    e.preventDefault();
    canvas.setPointerCapture(e.pointerId);
    if (R.eraser) {
      erasing = true;
      eraseAt(n, norm(e));
      return;
    }
    current = { color: R.color, width: 0.004, pts: [norm(e)] };
    drawInk(n, current);
  });

  canvas.addEventListener('pointermove', (e) => {
    if (erasing) {
      eraseAt(n, norm(e));
      return;
    }
    if (!current) return;
    current.pts.push(norm(e));
    drawInk(n, current);
  });

  const end = () => {
    if (erasing) {
      erasing = false;
      return;
    }
    if (!current) return;
    (R.notes.ink[n] ||= []).push(current);
    current = null;
    saveNotes();
  };
  canvas.addEventListener('pointerup', end);
  canvas.addEventListener('pointercancel', end);
}

function eraseAt(n, [x, y]) {
  const list = R.notes.ink[n];
  if (!list?.length) return;
  const kept = list.filter((s) => !s.pts.some(([px, py]) => Math.hypot(px - x, py - y) < 0.02));
  if (kept.length !== list.length) {
    R.notes.ink[n] = kept;
    drawInk(n);
    saveNotes();
  }
}

// ---------- Destaques ----------

function wireSelection() {
  document.addEventListener('selectionchange', () => {
    const pop = $('#hlPopup');
    if (!R.open || R.ink) {
      pop.hidden = true;
      pendingSel = null;
      return;
    }
    const sel = window.getSelection();
    if (!sel || sel.isCollapsed || !sel.rangeCount) {
      pop.hidden = true;
      pendingSel = null;
      return;
    }
    const range = sel.getRangeAt(0);
    const anchor = range.commonAncestorContainer;
    const node = anchor.nodeType === 1 ? anchor : anchor.parentElement;
    const box = node?.closest?.('.page');
    if (!box) {
      pop.hidden = true;
      pendingSel = null;
      return;
    }
    pendingSel = {
      box,
      page: Number(box.dataset.page),
      text: sel.toString().trim(),
      range: range.cloneRange(),
    };
    const r = range.getBoundingClientRect();
    pop.hidden = false;
    pop.style.left = r.left + r.width / 2 + 'px';
    pop.style.top = (r.top > 110 ? r.top - 48 : r.bottom + 10) + 'px';
  });
}

function createHighlight() {
  if (!pendingSel) return;
  const { box, page, text, range } = pendingSel;
  const pb = box.getBoundingClientRect();
  const rects = [...range.getClientRects()]
    .filter((r) => r.width > 0 && r.height > 0)
    .map((r) => {
      const x = clamp((r.left - pb.left) / pb.width, 0, 1);
      const y = clamp((r.top - pb.top) / pb.height, 0, 1);
      const w = clamp(r.width / pb.width, 0, 1 - x);
      const h = clamp(r.height / pb.height, 0, 1 - y);
      return [x, y, w, h];
    })
    .filter(([, , w, h]) => w > 0 && h > 0);

  if (rects.length) {
    R.notes.highlights.push({
      id: uid(),
      page,
      rects,
      text: text.slice(0, 200),
      color: 'rgba(250, 204, 21, 0.45)',
    });
    saveNotes();
    drawHighlights(page);
  }
  window.getSelection()?.removeAllRanges();
  $('#hlPopup').hidden = true;
  pendingSel = null;
}

function drawHighlights(n) {
  const box = R.boxes.get(n);
  if (!box) return;
  const layer = box.querySelector('.hl');
  layer.innerHTML = '';
  for (const h of R.notes.highlights.filter((h) => h.page === n)) {
    for (const [x, y, w, hh] of h.rects) {
      const d = el('div', { className: 'hl-rect' });
      d.style.left = x * 100 + '%';
      d.style.top = y * 100 + '%';
      d.style.width = w * 100 + '%';
      d.style.height = hh * 100 + '%';
      d.style.background = h.color;
      layer.append(d);
    }
  }
}

// ---------- Marcadores ----------

function isBookmarked() {
  return R.notes?.bookmarks.some((b) => b.page === R.page);
}

function toggleBookmark() {
  const i = R.notes.bookmarks.findIndex((b) => b.page === R.page);
  if (i >= 0) R.notes.bookmarks.splice(i, 1);
  else R.notes.bookmarks.push({ id: uid(), page: R.page, label: `Página ${R.page}` });
  $('#bookmarkBtn').textContent = isBookmarked() ? '★' : '☆';
  saveNotes();
}

function openMarks() {
  const list = $('#marksList');
  list.innerHTML = '';
  const bms = [...R.notes.bookmarks].sort((a, b) => a.page - b.page);
  const hls = [...R.notes.highlights].sort((a, b) => a.page - b.page);
  if (!bms.length && !hls.length) {
    list.textContent = 'Nenhuma marcação ainda. Use ☆ para marcar a página ou selecione um texto para destacar.';
  }

  for (const b of bms) {
    list.append(markRow(`★ Página ${b.page}`, b.label, b.page, async () => {
      R.notes.bookmarks = R.notes.bookmarks.filter((x) => x.id !== b.id);
      await saveNotes();
      openMarks();
    }));
  }
  for (const h of hls) {
    list.append(markRow(`Destaque · página ${h.page}`, h.text || '(sem texto)', h.page, async () => {
      R.notes.highlights = R.notes.highlights.filter((x) => x.id !== h.id);
      await saveNotes();
      drawHighlights(h.page);
      openMarks();
    }));
  }
  $('#marksDialog').showModal();
}

function markRow(title, sub, page, onDelete) {
  const row = el('div', { className: 'mark-row' });
  const go = el('button', { className: 'hit' }, '');
  go.append(el('strong', {}, title), el('small', {}, sub));
  go.onclick = () => {
    $('#marksDialog').close();
    stopSpeech();
    goTo(page);
  };
  const del = el('button', { className: 'danger small' }, 'Excluir');
  del.onclick = onDelete;
  row.append(go, del);
  return row;
}

// ---------- Sumário ----------

async function openToc() {
  const list = $('#tocList');
  list.innerHTML = '';
  const outline = await R.doc.getOutline().catch(() => null);
  if (!outline?.length) {
    list.textContent = 'Este PDF não tem sumário interno.';
  } else {
    await renderOutline(outline, 0, list);
  }
  $('#tocDialog').showModal();
}

async function renderOutline(items, depth, container) {
  for (const item of items) {
    const page = await resolvePage(item.dest);
    const btn = el('button', { className: 'hit' }, item.title || '(sem título)');
    btn.style.paddingLeft = 12 + depth * 16 + 'px';
    btn.disabled = !page;
    btn.onclick = () => {
      $('#tocDialog').close();
      stopSpeech();
      goTo(page);
    };
    container.append(btn);
    if (item.items?.length) await renderOutline(item.items, depth + 1, container);
  }
}

async function resolvePage(dest) {
  try {
    let d = dest;
    if (typeof d === 'string') d = await R.doc.getDestination(d);
    if (!Array.isArray(d)) return null;
    return (await R.doc.getPageIndex(d[0])) + 1;
  } catch {
    return null;
  }
}

// ---------- Pinça para zoom ----------

function wirePinch() {
  const wrap = $('#canvasWrap');
  const pts = new Map();
  let startDist = 0;
  let startZoom = 1;

  const dist = () => {
    const [a, b] = [...pts.values()];
    return Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY) || 1;
  };

  wrap.addEventListener('pointerdown', (e) => {
    if (R.ink) return;
    pts.set(e.pointerId, e);
    if (pts.size === 2) {
      startDist = dist();
      startZoom = R.zoom;
    }
  });

  wrap.addEventListener('pointermove', (e) => {
    if (!pts.has(e.pointerId)) return;
    pts.set(e.pointerId, e);
    if (pts.size === 2 && startDist) {
      R.zoom = clamp(startZoom * (dist() / startDist), 0.5, 4);
      $('#zoomReset').textContent = Math.round(R.zoom * 100) + '%';
    }
  });

  const end = (e) => {
    if (!pts.has(e.pointerId)) return;
    pts.delete(e.pointerId);
    if (startDist) {
      startDist = 0;
      setZoom(R.zoom);
    }
  };
  wrap.addEventListener('pointerup', end);
  wrap.addEventListener('pointercancel', end);
}

// ---------- Leitura em voz alta ----------

function speakToggle() {
  if (R.speaking) {
    stopSpeech();
    return;
  }
  if (!('speechSynthesis' in window)) {
    alert('Este navegador não tem leitura em voz alta.');
    return;
  }
  R.speaking = true;
  applyModes();
  speakSpread();
}

function speakSpread() {
  if (!R.speaking) return;
  const pages = spreadPages();
  const text = pages.map((n) => R.texts[n - 1] || '').join(' ').replace(/\s+/g, ' ').trim();
  const next = pages[pages.length - 1] + 1;

  if (!text) {
    // Página sem texto (por exemplo, escaneada sem OCR): pula para a próxima
    if (next <= R.doc.numPages) {
      goTo(next).then(speakSpread);
    } else {
      stopSpeech();
    }
    return;
  }

  const u = new SpeechSynthesisUtterance(text);
  u.lang = 'pt-BR';
  u.rate = R.rate;
  u.onend = () => {
    if (!R.speaking) return;
    if (next > R.doc.numPages) stopSpeech();
    else goTo(next).then(speakSpread);
  };
  speechSynthesis.speak(u);
}

function stopSpeech() {
  if (!R.speaking && !('speechSynthesis' in window)) return;
  R.speaking = false;
  window.speechSynthesis?.cancel();
  applyModes();
}

// ---------- Teclado ----------

function wireKeys() {
  document.addEventListener('keydown', (e) => {
    if (!R.open || document.querySelector('dialog[open]')) return;
    if (e.key === 'ArrowRight' || e.key === 'PageDown') { stopSpeech(); goTo(R.page + step()); }
    if (e.key === 'ArrowLeft' || e.key === 'PageUp') { stopSpeech(); goTo(R.page - step()); }
    if (e.key === 'Escape') closeReader();
  });

  let timer;
  window.addEventListener('resize', () => {
    clearTimeout(timer);
    timer = setTimeout(() => { if (R.open) layout(); }, 200);
  });
}

async function saveNotes() {
  if (R.notes) await db.put('notes', R.notes);
}
