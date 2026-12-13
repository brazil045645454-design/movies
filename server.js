'use strict';

const fs = require('fs');
const path = require('path');
const express = require('express');
const { addonBuilder, getRouter } = require('stremio-addon-sdk');

const PORT = Number(process.env.PORT) || 7000;
const HOST = process.env.HOST || '0.0.0.0';
const ADMIN_TOKEN = process.env.ADMIN_TOKEN || ''; // optional: protects the config API
const CONFIG_PATH = process.env.CONFIG_PATH || path.join(__dirname, 'config.json');

const ITEM_ID = 'directlink_main';
const CATALOG_ID = 'directlink_catalog';
const MAX_URL_LENGTH = 4096;

/* ------------------------------------------------------------------ */
/* Config storage (plain JSON file, read fresh on every request)       */
/* ------------------------------------------------------------------ */

const EMPTY_CONFIG = { videoUrl: '', title: '', updatedAt: null };

function readConfig() {
  try {
    const parsed = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8'));
    return {
      videoUrl: typeof parsed.videoUrl === 'string' ? parsed.videoUrl : '',
      title: typeof parsed.title === 'string' ? parsed.title : '',
      updatedAt: parsed.updatedAt || null,
    };
  } catch (_) {
    return { ...EMPTY_CONFIG };
  }
}

function writeConfig(cfg) {
  // Write to a temp file then rename, so a crash can't leave half a file.
  const tmp = CONFIG_PATH + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(cfg, null, 2));
  fs.renameSync(tmp, CONFIG_PATH);
}

if (!fs.existsSync(CONFIG_PATH)) writeConfig({ ...EMPTY_CONFIG });

/* ------------------------------------------------------------------ */
/* URL helpers. The URL is stored and returned EXACTLY as submitted.   */
/* We only parse it to check the protocol; we never use parsed.href.   */
/* ------------------------------------------------------------------ */

function validateVideoUrl(raw) {
  if (typeof raw !== 'string') return 'URL must be a string.';
  const url = raw.trim();
  if (!url) return 'URL is empty.';
  if (url.length > MAX_URL_LENGTH) return `URL is longer than ${MAX_URL_LENGTH} characters.`;
  if (/[\s\u0000-\u001f]/.test(url)) return 'URL contains spaces or control characters. Copy it again without line breaks.';
  let parsed;
  try {
    parsed = new URL(url);
  } catch (_) {
    return 'That does not look like a valid URL.';
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return 'Only http:// and https:// URLs are allowed.';
  return null;
}

// Best-effort expiry check for AWS SigV4 presigned URLs (S3 and Cloudflare R2).
// Returns true only when the URL clearly says it has expired.
function isExpired(url) {
  try {
    const q = new URL(url).searchParams;
    const date = q.get('X-Amz-Date');
    const expires = Number(q.get('X-Amz-Expires'));
    if (date && Number.isFinite(expires) && expires > 0) {
      const m = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z$/.exec(date);
      if (m) {
        const start = Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]);
        return Date.now() > start + expires * 1000;
      }
    }
  } catch (_) { /* ignore */ }
  return false;
}

// Stremio's web player can't decode these containers; the desktop/mobile apps can.
function behaviorHintsFor(url) {
  try {
    const ext = path.extname(new URL(url).pathname).toLowerCase();
    if (ext === '.mkv' || ext === '.avi') return { notWebReady: true };
  } catch (_) { /* ignore */ }
  return undefined;
}

function hostOf(url) {
  try { return new URL(url).host; } catch (_) { return ''; }
}

/* ------------------------------------------------------------------ */
/* Stremio addon                                                       */
/* ------------------------------------------------------------------ */

const manifest = {
  id: 'directlink_player',
  version: '1.0.0',
  name: 'DirectLink Player',
  description: 'Plays a single direct video URL that you configure on the addon\'s web page.',
  resources: ['catalog', 'meta', 'stream'],
  types: ['movie'],
  idPrefixes: ['directlink_'],
  catalogs: [{ type: 'movie', id: CATALOG_ID, name: 'DirectLink Player' }],
  behaviorHints: { configurable: false },
};

const builder = new addonBuilder(manifest);

// No caching: URL changes should show up immediately.
const NO_CACHE = { cacheMaxAge: 0, staleRevalidate: 0, staleError: 0 };

function currentMeta(cfg) {
  return { id: ITEM_ID, type: 'movie', name: cfg.title || 'DirectLink Video' };
}

builder.defineCatalogHandler(({ type, id }) => {
  if (type !== 'movie' || id !== CATALOG_ID) return Promise.resolve({ metas: [], ...NO_CACHE });
  const cfg = readConfig();
  if (!cfg.videoUrl) return Promise.resolve({ metas: [], ...NO_CACHE });
  return Promise.resolve({ metas: [currentMeta(cfg)], ...NO_CACHE });
});

builder.defineMetaHandler(({ type, id }) => {
  if (type !== 'movie' || id !== ITEM_ID) return Promise.resolve({ meta: null, ...NO_CACHE });
  const cfg = readConfig();
  if (!cfg.videoUrl) return Promise.resolve({ meta: null, ...NO_CACHE });
  return Promise.resolve({
    meta: { ...currentMeta(cfg), description: 'Direct link configured in DirectLink Player.' },
    ...NO_CACHE,
  });
});

builder.defineStreamHandler(({ type, id }) => {
  if (type !== 'movie' || id !== ITEM_ID) return Promise.resolve({ streams: [], ...NO_CACHE });
  const cfg = readConfig();
  if (!cfg.videoUrl) return Promise.resolve({ streams: [], ...NO_CACHE });
  if (isExpired(cfg.videoUrl)) {
    console.warn('Configured URL has expired; returning no streams.');
    return Promise.resolve({ streams: [], ...NO_CACHE });
  }
  const stream = { title: 'Direct Link', url: cfg.videoUrl };
  const hints = behaviorHintsFor(cfg.videoUrl);
  if (hints) stream.behaviorHints = hints;
  return Promise.resolve({ streams: [stream], ...NO_CACHE });
});

/* ------------------------------------------------------------------ */
/* Web server: config page + config API + addon routes                 */
/* ------------------------------------------------------------------ */

const app = express();
app.disable('x-powered-by');

function requireToken(req, res, next) {
  if (!ADMIN_TOKEN) return next();
  if (req.get('x-admin-token') === ADMIN_TOKEN) return next();
  res.status(401).json({ error: 'Admin token required or incorrect.' });
}

// Never returns the full URL, only its host.
function publicStatus() {
  const cfg = readConfig();
  const configured = Boolean(cfg.videoUrl);
  return {
    configured,
    expired: configured && isExpired(cfg.videoUrl),
    title: cfg.title,
    host: configured ? hostOf(cfg.videoUrl) : '',
    updatedAt: cfg.updatedAt,
    tokenRequired: Boolean(ADMIN_TOKEN),
    itemId: ITEM_ID,
  };
}

app.get('/api/status', (_req, res) => {
  res.set('Cache-Control', 'no-store');
  res.json(publicStatus());
});

app.post('/api/config', requireToken, express.json({ limit: '16kb' }), (req, res) => {
  res.set('Cache-Control', 'no-store');
  const body = req.body || {};
  const rawUrl = typeof body.videoUrl === 'string' ? body.videoUrl.trim() : body.videoUrl;
  const title = typeof body.title === 'string' ? body.title.trim().slice(0, 200) : '';

  const problem = validateVideoUrl(rawUrl);
  if (problem) return res.status(400).json({ error: problem });

  try {
    writeConfig({ videoUrl: rawUrl, title, updatedAt: new Date().toISOString() });
  } catch (err) {
    console.error('Failed to save config:', err.code || err.message);
    return res.status(500).json({ error: 'Could not save config to disk.' });
  }
  res.json(publicStatus());
});

app.delete('/api/config', requireToken, (_req, res) => {
  res.set('Cache-Control', 'no-store');
  try {
    writeConfig({ ...EMPTY_CONFIG });
  } catch (err) {
    console.error('Failed to clear config:', err.code || err.message);
    return res.status(500).json({ error: 'Could not clear config.' });
  }
  res.json(publicStatus());
});

// Invalid JSON bodies etc. Never echo the request body back or log it.
app.use((err, _req, res, next) => {
  if (err && (err.type === 'entity.parse.failed' || err.type === 'entity.too.large')) {
    return res.status(400).json({ error: 'Invalid request body.' });
  }
  next(err);
});

app.use(express.static(path.join(__dirname, 'public')));
app.use(getRouter(builder.getInterface()));

app.listen(PORT, HOST, () => {
  console.log(`DirectLink Player running on port ${PORT}`);
  console.log(`Config page:  http://localhost:${PORT}/`);
  console.log(`Manifest URL: http://localhost:${PORT}/manifest.json`);
  if (!ADMIN_TOKEN) console.log('Tip: set ADMIN_TOKEN to password-protect the config API if this is reachable from the internet.');
});
