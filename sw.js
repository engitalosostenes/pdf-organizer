// Service worker: funcionamento offline e recebimento de PDFs compartilhados.
// Ao mudar algum arquivo do app, aumente a versão do CACHE para forçar a atualização.
const CACHE = 'pdf-organizer-v4';
const SHARE_INBOX = 'share-inbox';

// Arquivos do app que são guardados logo na instalação.
// Os demais (como os arquivos do OCR) são guardados na primeira vez em que são usados.
const ASSETS = [
  './',
  './index.html',
  './styles.css',
  './app.js',
  './db.js',
  './storage.js',
  './pdfutil.js',
  './ocr.js',
  './reader.js',
  './manifest.json',
  './vendor/pdf.min.mjs',
  './vendor/pdf.worker.min.mjs',
  './vendor/pdf_viewer.css',
  './vendor/pdf-lib.min.js',
  './vendor/fflate.mjs',
  './icons/icon-192.png',
  './icons/icon-512.png',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE).then((cache) => cache.addAll(ASSETS)).then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) =>
        Promise.all(keys.filter((k) => k !== CACHE && k !== SHARE_INBOX).map((k) => caches.delete(k)))
      )
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  const url = new URL(req.url);

  // Recebimento de PDFs pelo menu "Compartilhar" (manifest.json > share_target)
  if (req.method === 'POST' && url.pathname.endsWith('/share-target/')) {
    event.respondWith(handleShare(req));
    return;
  }

  if (req.method !== 'GET' || url.origin !== self.location.origin) return;

  event.respondWith(
    caches.match(req).then((cached) => {
      if (cached) return cached;
      return fetch(req).then((res) => {
        if (res.ok) {
          const copy = res.clone();
          caches.open(CACHE).then((cache) => cache.put(req, copy));
        }
        return res;
      });
    })
  );
});

async function handleShare(req) {
  try {
    const data = await req.formData();
    const files = data.getAll('files');
    const cache = await caches.open(SHARE_INBOX);
    let i = 0;
    for (const file of files) {
      if (!file || typeof file === 'string') continue;
      const key = new Request(`./${SHARE_INBOX}/${Date.now()}-${i++}`);
      await cache.put(
        key,
        new Response(file, {
          headers: {
            'Content-Type': 'application/pdf',
            'X-Name': encodeURIComponent(file.name || 'documento.pdf'),
          },
        })
      );
    }
  } catch (err) {
    console.error('Falha ao receber o arquivo compartilhado:', err);
  }
  return Response.redirect('./?share=1', 303);
}
