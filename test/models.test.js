'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { ensureModel } = require('../src/speech/models');

const data = crypto.randomBytes(300_000);
const spec = {
  name: 'Test model',
  file: 'model.bin',
  url: 'https://example.invalid/model.bin',
  sha256: crypto.createHash('sha256').update(data).digest('hex'),
  size: data.length,
};

// Fake fetch serving `data` in small chunks; honors Range unless told not to.
function fakeFetch({ honorRange = true, body = data } = {}) {
  const calls = [];
  const fn = async (url, { headers = {} } = {}) => {
    calls.push(headers);
    let start = 0;
    let status = 200;
    const m = /bytes=(\d+)-/.exec(headers.Range || '');
    if (m && honorRange) {
      start = Number(m[1]);
      status = 206;
    }
    const slice = body.subarray(start);
    let i = 0;
    const stream = new ReadableStream({
      pull(c) {
        if (i >= slice.length) return c.close();
        c.enqueue(new Uint8Array(slice.subarray(i, i + 8192)));
        i += 8192;
      },
    });
    return new Response(stream, { status });
  };
  fn.calls = calls;
  return fn;
}

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'cbb-models-'));

test('downloads, verifies, reports progress, then reuses the file', async () => {
  const dir = tmp();
  const fetch = fakeFetch();
  let last = 0;
  const file = await ensureModel(spec, dir, { fetch, onProgress: (r) => (last = r) });
  assert.ok(fs.readFileSync(file).equals(data));
  assert.strictEqual(last, data.length);
  await ensureModel(spec, dir, { fetch });
  assert.strictEqual(fetch.calls.length, 1, 'second call used the cached file');
});

test('resumes a partial download with a Range request', async () => {
  const dir = tmp();
  fs.writeFileSync(path.join(dir, 'model.bin.part'), data.subarray(0, 100_000));
  const fetch = fakeFetch();
  const file = await ensureModel(spec, dir, { fetch });
  assert.strictEqual(fetch.calls[0].Range, 'bytes=100000-');
  assert.ok(fs.readFileSync(file).equals(data));
});

test('restarts cleanly when the server ignores Range', async () => {
  const dir = tmp();
  fs.writeFileSync(path.join(dir, 'model.bin.part'), data.subarray(0, 100_000));
  const file = await ensureModel(spec, dir, { fetch: fakeFetch({ honorRange: false }) });
  assert.ok(fs.readFileSync(file).equals(data));
});

test('rejects a corrupted download and removes it', async () => {
  const dir = tmp();
  const bad = Buffer.from(data);
  bad[1234] ^= 0xff;
  await assert.rejects(ensureModel(spec, dir, { fetch: fakeFetch({ body: bad }) }), /checksum/);
  assert.deepStrictEqual(fs.readdirSync(dir), []);
});
