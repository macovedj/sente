import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { build } from '../scripts/build.js';

const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function readPngDimensions(buf) {
  assert.ok(buf.length >= 24, 'PNG buffer too short');
  assert.equal(buf.subarray(0, 8).equals(PNG_MAGIC), true, 'invalid PNG signature');
  assert.equal(buf.subarray(12, 16).toString('ascii'), 'IHDR', 'missing IHDR chunk');
  return {
    width: buf.readUInt32BE(16),
    height: buf.readUInt32BE(20),
  };
}

test('manifest.webmanifest meets Android/Pixel PWA installability requirements and PNG icons match declared sizes', () => {
  const manifest = JSON.parse(readFileSync(new URL('../manifest.webmanifest', import.meta.url), 'utf8'));
  assert.equal(manifest.name, 'GoTogether');
  assert.equal(manifest.short_name, 'GoTogether');
  assert.equal(manifest.start_url, '/');
  assert.equal(manifest.scope, '/');
  assert.equal(manifest.display, 'standalone');
  assert.ok(Array.isArray(manifest.icons) && manifest.icons.length >= 4);

  const has = (sizes, purpose) => manifest.icons.some(
    (i) => i.type === 'image/png' && i.sizes === sizes && i.purpose === purpose,
  );
  assert.equal(has('192x192', 'any'), true);
  assert.equal(has('512x512', 'any'), true);
  assert.equal(has('192x192', 'maskable'), true);
  assert.equal(has('512x512', 'maskable'), true);

  for (const icon of manifest.icons) {
    assert.ok(icon.src.startsWith('/'), `icon src must be root-relative: ${icon.src}`);
    const [expW, expH] = icon.sizes.split('x').map(Number);
    const bytes = readFileSync(new URL(`..${icon.src}`, import.meta.url));
    const { width, height } = readPngDimensions(bytes);
    assert.deepEqual([width, height], [expW, expH], `PNG dimensions mismatch for ${icon.src}`);
  }
});

test('index.html, sw.js, and build() wire up PWA assets cleanly without caching /api/', async () => {
  const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  assert.match(html, /<link\s+rel="manifest"\s+href="\/manifest\.webmanifest"\s*\/>/);
  assert.match(html, /<link\s+rel="apple-touch-icon"\s+href="\/icons\/icon-192\.png"\s*\/>/);

  const sw = readFileSync(new URL('../sw.js', import.meta.url), 'utf8');
  assert.match(sw, /addEventListener\(['"]fetch['"]/);
  assert.match(sw, /startsWith\(['"]\/api\/['"]\)/);

  const tmp = mkdtempSync(join(tmpdir(), 'gt-pwa-'));
  try {
    await build(tmp);
    const distManifest = JSON.parse(readFileSync(join(tmp, 'manifest.webmanifest'), 'utf8'));
    const distSw = readFileSync(join(tmp, 'sw.js'), 'utf8');
    assert.equal(distSw, sw);
    for (const icon of distManifest.icons) {
      const distIcon = readFileSync(join(tmp, icon.src.replace(/^\//, '')));
      assert.equal(distIcon.subarray(0, 8).equals(PNG_MAGIC), true);
    }
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});
