import { cp, mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

export async function build(outDir = 'dist') {
  await mkdir(join(outDir, 'vendor'), { recursive: true });
  await cp('index.html', join(outDir, 'index.html'));
  await cp('favicon.svg', join(outDir, 'favicon.svg'));
  await cp('manifest.webmanifest', join(outDir, 'manifest.webmanifest'));
  await cp('sw.js', join(outDir, 'sw.js'));
  await cp('icons', join(outDir, 'icons'), { recursive: true });
  await cp('src', join(outDir, 'src'), { recursive: true });
  await cp('data', join(outDir, 'data'), { recursive: true });
  for (const font of ['plus-jakarta-sans', 'space-grotesk']) {
    const src = `node_modules/@fontsource-variable/${font}`;
    const dest = join(outDir, 'vendor', font);
    await mkdir(dest, { recursive: true });
    await cp(`${src}/index.css`, `${dest}/index.css`);
    await cp(`${src}/files`, `${dest}/files`, { recursive: true });
    await cp(`${src}/LICENSE`, `${dest}/LICENSE`);
  }
  for (const file of ['goban-engine.js', 'goban-engine.js.LICENSE.txt']) {
    await cp(`node_modules/goban-engine/build/${file}`, join(outDir, 'vendor', file));
  }
  await writeFile(join(outDir, 'vendor', 'goban-module.js'), 'export default globalThis["goban-engine"];\n');
}

if (import.meta.main) { await build(); console.log('Built dist/'); }
