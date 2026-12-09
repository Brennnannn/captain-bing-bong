'use strict';

// Downloads model files on first use into <userData>/models, verifying
// SHA-256. Interrupted downloads resume from a .part file.

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

/** Hash an existing file (used to verify, and to seed a resumed download). */
function hashFile(file, hash = crypto.createHash('sha256')) {
  return new Promise((resolve, reject) => {
    fs.createReadStream(file)
      .on('data', (d) => hash.update(d))
      .on('error', reject)
      .on('end', () => resolve(hash));
  });
}

/**
 * Ensure `spec` (see config.MODELS) exists and is intact in `dir`.
 * Returns the file path.
 *
 * @param {object} spec
 * @param {string} dir
 * @param {{ fetch?: typeof fetch, onProgress?: (received: number, total: number) => void, signal?: AbortSignal }} [opts]
 *   fetch defaults to Electron's net.fetch, which honors the system proxy.
 */
async function ensureModel(spec, dir, { fetch: fetchImpl, onProgress = () => {}, signal } = {}) {
  const file = path.join(dir, spec.file);
  const part = file + '.part';
  fs.mkdirSync(path.dirname(file), { recursive: true }); // spec.file may name a subfolder

  if (fs.existsSync(file)) {
    // Size check only on the hot path; the full hash ran when it was downloaded.
    if (fs.statSync(file).size === spec.size) return file;
    fs.rmSync(file);
  }

  const doFetch = fetchImpl || require('electron').net.fetch;
  let have = fs.existsSync(part) ? fs.statSync(part).size : 0;
  if (have > spec.size) {
    fs.rmSync(part);
    have = 0;
  }

  let hash = crypto.createHash('sha256');
  const headers = {};
  if (have > 0) {
    hash = await hashFile(part, hash);
    headers.Range = `bytes=${have}-`;
  }

  if (have < spec.size) {
    const res = await doFetch(spec.url, { headers, signal });
    if (have > 0 && res.status === 200) {
      // Server ignored the range: start over.
      have = 0;
      hash = crypto.createHash('sha256');
    } else if (!res.ok) {
      throw new Error(`Download failed: HTTP ${res.status} for ${spec.name}`);
    }

    const out = fs.createWriteStream(part, { flags: have > 0 ? 'a' : 'w' });
    const done = new Promise((resolve, reject) => out.on('finish', resolve).on('error', reject));
    let received = have;
    try {
      const reader = res.body.getReader();
      for (;;) {
        const { done: end, value } = await reader.read();
        if (end) break;
        hash.update(value);
        received += value.length;
        if (!out.write(value)) await new Promise((r) => out.once('drain', r));
        onProgress(received, spec.size);
      }
    } finally {
      out.end();
      await done;
    }
  }

  const digest = hash.digest('hex');
  if (digest !== spec.sha256) {
    fs.rmSync(part, { force: true });
    throw new Error(`${spec.name} failed its checksum; it will be downloaded again next time.`);
  }
  fs.renameSync(part, file);
  return file;
}

/** Whether `spec` is already downloaded (cheap: size check only, like ensureModel's hot path). */
function hasModel(spec, dir) {
  const file = path.join(dir, spec.file);
  try {
    return fs.statSync(file).size === spec.size;
  } catch {
    return false;
  }
}

module.exports = { ensureModel, hasModel };
