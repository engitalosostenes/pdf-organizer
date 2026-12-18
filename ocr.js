// OCR para PDFs escaneados (Tesseract.js, idioma português), tudo offline.
// Os arquivos do Tesseract ficam em vendor/tesseract e são carregados sob demanda.
import { renderPageToCanvas } from './pdfutil.js';

let loadingLib = null;
function loadTesseract() {
  if (window.Tesseract) return Promise.resolve(window.Tesseract);
  if (!loadingLib) {
    loadingLib = new Promise((resolve, reject) => {
      const s = document.createElement('script');
      s.src = './vendor/tesseract/tesseract.min.js';
      s.onload = () => resolve(window.Tesseract);
      s.onerror = () => reject(new Error('Não foi possível carregar o OCR.'));
      document.head.append(s);
    });
  }
  return loadingLib;
}

// Reconhece o texto de todas as páginas. onProgress(página, total, pctDaPágina)
export async function recognizePages(pdf, onProgress) {
  const Tesseract = await loadTesseract();
  const worker = await Tesseract.createWorker('por', 1, {
    workerPath: './vendor/tesseract/worker.min.js',
    corePath: './vendor/tesseract/core/',
    langPath: './vendor/tesseract/lang/',
    gzip: true,
    logger: () => {},
  });

  const pages = [];
  try {
    for (let n = 1; n <= pdf.numPages; n++) {
      const canvas = await renderPageToCanvas(pdf, n, 1600);
      const { data } = await worker.recognize(canvas);
      pages.push((data.text || '').trim());
      if (onProgress) onProgress(n, pdf.numPages);
    }
  } finally {
    await worker.terminate();
  }
  return pages;
}
