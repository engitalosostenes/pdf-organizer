// Funções de PDF: abrir, extrair texto, gerar capa, dividir, juntar e girar.
import * as pdfjsLib from './vendor/pdf.min.mjs';

pdfjsLib.GlobalWorkerOptions.workerSrc = './vendor/pdf.worker.min.mjs';
export { pdfjsLib };

// pdf-lib é carregado como script comum (global window.PDFLib)
const PDFLib = () => window.PDFLib;

export async function openDocument(blob) {
  const buf = await blob.arrayBuffer();
  return pdfjsLib.getDocument({ data: new Uint8Array(buf) }).promise;
}

export async function extractTexts(pdf, onProgress) {
  const pages = [];
  for (let n = 1; n <= pdf.numPages; n++) {
    const page = await pdf.getPage(n);
    const content = await page.getTextContent();
    pages.push(content.items.map((it) => it.str ?? '').join(' '));
    page.cleanup();
    if (onProgress && n % 10 === 0) onProgress(n, pdf.numPages);
  }
  return pages;
}

export async function renderPageToCanvas(pdf, num, cssWidth) {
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

export async function renderCover(pdf) {
  const canvas = await renderPageToCanvas(pdf, 1, 320);
  return canvas.toDataURL('image/jpeg', 0.8);
}

// Páginas são contadas a partir de 1, inclusivas.
export async function splitPdf(bytes, from, to) {
  const src = await PDFLib().PDFDocument.load(bytes, { ignoreEncryption: true });
  const out = await PDFLib().PDFDocument.create();
  const idx = [];
  for (let i = from - 1; i <= to - 1; i++) idx.push(i);
  const pages = await out.copyPages(src, idx);
  pages.forEach((p) => out.addPage(p));
  return new Uint8Array(await out.save());
}

export async function mergePdfs(listOfBytes) {
  const out = await PDFLib().PDFDocument.create();
  for (const bytes of listOfBytes) {
    const src = await PDFLib().PDFDocument.load(bytes, { ignoreEncryption: true });
    const pages = await out.copyPages(src, src.getPageIndices());
    pages.forEach((p) => out.addPage(p));
  }
  return new Uint8Array(await out.save());
}

export async function rotatePdf(bytes, from, to, degrees) {
  const doc = await PDFLib().PDFDocument.load(bytes, { ignoreEncryption: true });
  const pages = doc.getPages();
  for (let i = from - 1; i <= to - 1; i++) {
    const p = pages[i];
    const current = p.getRotation().angle;
    p.setRotation(PDFLib().degrees((current + degrees) % 360));
  }
  return new Uint8Array(await doc.save());
}
