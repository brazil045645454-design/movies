'use strict';
// Spawns the server on a temp port/config and checks every endpoint. Run: npm test
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const assert = require('assert');

const PORT = 7391;
const BASE = `http://127.0.0.1:${PORT}`;
const CFG = path.join(os.tmpdir(), `directlink-test-${process.pid}.json`);
const ID = 'directlink_main';

// Deliberately nasty: encoded chars, '=' padding, '+', '%2F', repeated params, fragment-like text.
const SIGNED = 'https://acct.r2.cloudflarestorage.com/bucket/My%20Movie%20(2020).mkv' +
  '?X-Amz-Algorithm=AWS4-HMAC-SHA256&X-Amz-Credential=AKIDEXAMPLE%2F20300101%2Fauto%2Fs3%2Faws4_request' +
  '&X-Amz-Date=20300101T000000Z&X-Amz-Expires=3600&X-Amz-SignedHeaders=host' +
  '&X-Amz-Signature=abc123%2Bdef%3D%3D&x-id=GetObject';
const EXPIRED = 'https://bucket.s3.amazonaws.com/a.mp4?X-Amz-Date=20200101T000000Z&X-Amz-Expires=60&X-Amz-Signature=zzz';

const j = async (p, opts) => {
  const r = await fetch(BASE + p, opts);
  return { status: r.status, body: await r.json().catch(() => null), headers: r.headers };
};
const post = (body) => j('/api/config', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

(async () => {
  const srv = spawn(process.execPath, [path.join(__dirname, 'server.js')], {
    env: { ...process.env, PORT: PORT, HOST: '127.0.0.1', CONFIG_PATH: CFG, ADMIN_TOKEN: '' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let logs = '';
  srv.stdout.on('data', (d) => (logs += d));
  srv.stderr.on('data', (d) => (logs += d));

  try {
    for (let i = 0; i < 50; i++) { try { await fetch(BASE + '/api/status'); break; } catch { await new Promise(r => setTimeout(r, 100)); } }

    let r = await j('/manifest.json');
    assert.equal(r.status, 200);
    assert.equal(r.body.id, 'directlink_player');
    assert.deepEqual(r.body.idPrefixes, ['directlink_']);
    assert.ok(r.body.resources.includes('stream') && r.body.resources.includes('meta') && r.body.resources.includes('catalog'));
    assert.equal(r.headers.get('access-control-allow-origin'), '*');
    console.log('ok  manifest');

    r = await j('/catalog/movie/directlink_catalog.json');
    assert.deepEqual(r.body.metas, []);
    r = await j(`/stream/movie/${ID}.json`);
    assert.deepEqual(r.body.streams, []);
    r = await j(`/meta/movie/${ID}.json`);
    assert.equal(r.body.meta, null);
    console.log('ok  empty state (no URL configured)');

    for (const bad of ['', 'ftp://x.com/a.mp4', 'javascript:alert(1)', 'not a url', 'https://x.com/a b.mp4', 123]) {
      r = await post({ videoUrl: bad });
      assert.equal(r.status, 400, `should reject ${JSON.stringify(bad)}`);
    }
    console.log('ok  validation rejects bad input');

    r = await post({ videoUrl: SIGNED, title: 'Test Movie' });
    assert.equal(r.status, 200);
    assert.equal(r.body.configured, true);
    assert.equal(r.body.host, 'acct.r2.cloudflarestorage.com');
    assert.ok(!JSON.stringify(r.body).includes('Signature'), 'status must not leak the URL');
    console.log('ok  save');

    r = await j('/catalog/movie/directlink_catalog.json');
    assert.equal(r.body.metas.length, 1);
    assert.equal(r.body.metas[0].id, ID);
    assert.equal(r.body.metas[0].name, 'Test Movie');
    console.log('ok  catalog');

    r = await j(`/meta/movie/${ID}.json`);
    assert.equal(r.body.meta.name, 'Test Movie');
    console.log('ok  meta');

    r = await j(`/stream/movie/${ID}.json`);
    assert.equal(r.body.streams.length, 1);
    assert.equal(r.body.streams[0].title, 'Direct Link');
    assert.strictEqual(r.body.streams[0].url, SIGNED, 'URL must come back byte-for-byte identical');
    assert.deepEqual(r.body.streams[0].behaviorHints, { notWebReady: true }); // .mkv
    console.log('ok  stream (signed URL preserved exactly)');

    r = await j('/stream/movie/tt0111161.json');
    assert.deepEqual(r.body.streams, []);
    console.log('ok  foreign ids ignored');

    const stored = JSON.parse(fs.readFileSync(CFG, 'utf8'));
    assert.strictEqual(stored.videoUrl, SIGNED);
    console.log('ok  config.json holds exact URL');

    r = await post({ videoUrl: 'https://cdn.example.com/live/index.m3u8', title: '' });
    r = await j(`/stream/movie/${ID}.json`);
    assert.equal(r.body.streams[0].url, 'https://cdn.example.com/live/index.m3u8');
    assert.equal(r.body.streams[0].behaviorHints, undefined);
    console.log('ok  URL replaced with no restart');

    await post({ videoUrl: EXPIRED });
    r = await j(`/stream/movie/${ID}.json`);
    assert.deepEqual(r.body.streams, []);
    r = await j('/api/status');
    assert.equal(r.body.expired, true);
    console.log('ok  expired presigned URL returns no stream');

    r = await j('/api/config', { method: 'DELETE' });
    assert.equal(r.body.configured, false);
    console.log('ok  clear');

    assert.ok(!/Signature|X-Amz|cloudflarestorage/.test(logs), 'server logs must not contain URL parts');
    console.log('ok  logs contain no URL data');

    console.log('\nAll tests passed.');
  } catch (e) {
    console.error('\nFAILED:', e.message);
    console.error('--- server logs ---\n' + logs);
    process.exitCode = 1;
  } finally {
    srv.kill();
    try { fs.unlinkSync(CFG); } catch {}
  }
})();
