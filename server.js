// FitRoom server — zero-dependency Node.js (Node 18+).
// Serves the static frontend and proxies try-on requests to the Clothsy AI
// try-on API, so the API key never reaches the browser (per Clothsy docs).
//
// API (verified 2026-12-02, https://clothsyai.fabricvton.com/docs/api/):
//   POST /api/v1/images  (multipart field "file") -> { id, expiresAt }
//   POST /api/v1/tryons  (JSON, Idempotency-Key header, consent: true)
//                         -> 202 { id, status: "pending", pollUrl }
//   GET  /api/v1/tryons/{id} -> poll every 2-3s until success/failed; resultUrl
//   1 credit per finished try-on; failures are refunded automatically.
//   Limits: 12 try-ons/min, 30 uploads/min, JPEG/PNG only, <= 4 MB each.
//
// Without CLOTHSY_API_KEY the server runs in DEMO mode: the full try-on flow
// (upload -> start -> poll -> result screen) is exercised with a simulated
// result that is clearly labelled as a demo preview. No fake "AI result" is
// ever presented as real.

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const PORT = Number(process.env.PORT || 3000);
const API_KEY = (process.env.CLOTHSY_API_KEY || '').trim();
const API_BASE = 'https://api.clothsyai.fabricvton.com/api/v1';
const PUBLIC_DIR = path.join(__dirname, 'public');
const LIVE = Boolean(API_KEY);

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
};

// Garment image ids uploaded to Clothsy are cached in memory (valid 24h).
const garmentImageIds = new Map(); // garmentId -> { id, expiresAt }

function sendJson(res, status, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(body);
}

function readBody(req, maxBytes = 8 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size > maxBytes) {
        reject(new Error('BODY_TOO_LARGE'));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

function parseDataUrl(dataUrl) {
  const m = /^data:(image\/(?:jpeg|png));base64,([A-Za-z0-9+/=]+)$/.exec(dataUrl || '');
  if (!m) return null;
  return { contentType: m[1], buffer: Buffer.from(m[2], 'base64') };
}

async function clothsyUpload(buffer, contentType, filename) {
  const form = new FormData();
  form.append('file', new Blob([buffer], { type: contentType }), filename);
  const res = await fetch(`${API_BASE}/images`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${API_KEY}` },
    body: form,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(data.code || `UPLOAD_HTTP_${res.status}`);
    err.status = res.status;
    err.detail = data;
    throw err;
  }
  return data; // { id, expiresAt }
}

async function clothsyCreateTryon(personImageId, garmentImageId, title) {
  const res = await fetch(`${API_BASE}/tryons`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${API_KEY}`,
      'Idempotency-Key': crypto.randomUUID(),
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      personImageId,
      garmentImageId,
      title,
      consent: true,
    }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(data.code || `TRYON_HTTP_${res.status}`);
    err.status = res.status;
    err.detail = data;
    throw err;
  }
  return data; // { id, status: "pending", pollUrl }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function clothsyPoll(tryonId, maxAttempts = 40) {
  for (let i = 0; i < maxAttempts; i++) {
    const res = await fetch(`${API_BASE}/tryons/${tryonId}`, {
      headers: { Authorization: `Bearer ${API_KEY}` },
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const err = new Error(data.code || `POLL_HTTP_${res.status}`);
      err.status = res.status;
      err.detail = data;
      throw err;
    }
    if (data.status === 'success' || data.status === 'failed') return data;
    await sleep(2500);
  }
  throw new Error('TRYON_TIMEOUT');
}

async function handleTryon(req, res) {
  let raw;
  try {
    raw = await readBody(req);
  } catch (e) {
    return sendJson(res, 413, { error: 'Request body too large (max 8 MB).' });
  }
  let body;
  try {
    body = JSON.parse(raw.toString('utf8'));
  } catch {
    return sendJson(res, 400, { error: 'Invalid JSON body.' });
  }

  const { person, garmentId, title, consent } = body || {};
  if (consent !== true) {
    return sendJson(res, 400, { error: 'Consent is required: the person in the photo must be an adult who agreed to the try-on.' });
  }
  const photo = parseDataUrl(person);
  if (!photo || photo.buffer.length > 4 * 1024 * 1024) {
    return sendJson(res, 400, { error: 'Person photo must be a JPEG or PNG under 4 MB.' });
  }

  let catalog;
  try {
    catalog = JSON.parse(fs.readFileSync(path.join(PUBLIC_DIR, 'catalog.json'), 'utf8'));
  } catch {
    return sendJson(res, 500, { error: 'Catalog unavailable.' });
  }
  const garment = (catalog.garments || []).find((g) => g.id === garmentId);
  if (!garment) return sendJson(res, 400, { error: 'Unknown garment.' });

  // ---- DEMO MODE (no API key configured) ----
  // Exercises the whole flow with realistic timing. The result is the
  // uploaded photo itself, flagged demo:true — the UI labels it clearly as
  // a demo preview, never as a real AI try-on.
  if (!LIVE) {
    await sleep(1200); // simulate upload
    await sleep(2500); // simulate generation
    return sendJson(res, 200, {
      demo: true,
      mode: 'demo',
      resultUrl: person,
      garment: { id: garment.id, title: garment.title, price: garment.price },
      note: 'Demo preview: no Clothsy API key is configured, so this is not a real AI try-on. Set CLOTHSY_API_KEY to get real results.',
    });
  }

  // ---- LIVE MODE ----
  try {
    // 1. Upload the shopper's photo (free, id reusable for 24h).
    const personUpload = await clothsyUpload(photo.buffer, photo.contentType, 'shopper.jpg');

    // 2. Upload the garment image once, reuse the id while it is valid.
    let garmentEntry = garmentImageIds.get(garment.id);
    if (!garmentEntry || new Date(garmentEntry.expiresAt).getTime() < Date.now() + 60_000) {
      const garmentPath = path.join(PUBLIC_DIR, garment.image.replace(/^\//, ''));
      const garmentBuffer = fs.readFileSync(garmentPath);
      const ext = path.extname(garmentPath).toLowerCase();
      const contentType = ext === '.png' ? 'image/png' : 'image/jpeg';
      garmentEntry = await clothsyUpload(garmentBuffer, contentType, `${garment.id}${ext}`);
      garmentImageIds.set(garment.id, garmentEntry);
    }

    // 3. Start the try-on, then poll until it finishes.
    const tryon = await clothsyCreateTryon(
      personUpload.id,
      garmentEntry.id,
      title || garment.title,
    );
    const result = await clothsyPoll(tryon.id);

    if (result.status !== 'success' || !result.resultUrl) {
      return sendJson(res, 502, {
        error: 'The try-on failed on the Clothsy side. No credit was used; please try again.',
        code: result.error || result.code || 'TRYON_FAILED',
      });
    }
    return sendJson(res, 200, {
      demo: false,
      mode: 'live',
      resultUrl: result.resultUrl,
      tryonId: result.id,
      garment: { id: garment.id, title: garment.title, price: garment.price },
      note: 'AI-generated try-on image by Clothsy AI. Result link is valid for 24 hours.',
    });
  } catch (err) {
    console.error('[tryon]', err.message, err.detail || '');
    const status = err.status && err.status >= 400 && err.status < 500 ? err.status : 502;
    return sendJson(res, status, {
      error: `Clothsy API error: ${err.message}`,
      code: err.message,
    });
  }
}

function serveStatic(req, res) {
  const urlPath = decodeURIComponent(req.url.split('?')[0]);
  let filePath = path.join(PUBLIC_DIR, urlPath === '/' ? 'index.html' : urlPath);
  if (!filePath.startsWith(PUBLIC_DIR)) {
    res.writeHead(403);
    return res.end('Forbidden');
  }
  fs.readFile(filePath, (err, data) => {
    if (err) {
      res.writeHead(404, { 'Content-Type': 'text/plain' });
      return res.end('Not found');
    }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(filePath)] || 'application/octet-stream' });
    res.end(data);
  });
}

const server = http.createServer((req, res) => {
  if (req.method === 'GET' && req.url.startsWith('/api/status')) {
    return sendJson(res, 200, {
      mode: LIVE ? 'live' : 'demo',
      configured: LIVE,
      message: LIVE
        ? 'Clothsy API key configured — real AI try-ons enabled.'
        : 'Demo mode — no CLOTHSY_API_KEY set. Configure the key for real AI try-ons.',
    });
  }
  if (req.method === 'POST' && req.url.startsWith('/api/tryon')) {
    return handleTryon(req, res);
  }
  if (req.method === 'GET') return serveStatic(req, res);
  res.writeHead(405);
  res.end('Method not allowed');
});

server.listen(PORT, () => {
  console.log(`FitRoom running at http://localhost:${PORT} — mode: ${LIVE ? 'LIVE (Clothsy API)' : 'DEMO (no API key)'}`);
});
