import { cp, mkdir, writeFile } from 'node:fs/promises';

export async function build() {
  await mkdir('dist/vendor', {recursive:true});
  await cp('index.html','dist/index.html');
  await cp('favicon.svg','dist/favicon.svg');
  await cp('manifest.webmanifest','dist/manifest.webmanifest');
  await cp('sw.js','dist/sw.js');
  await cp('icons','dist/icons',{recursive:true});
  await cp('src','dist/src',{recursive:true});
  await cp('data','dist/data',{recursive:true});
  for(const font of ['plus-jakarta-sans','space-grotesk']) {
    const src = `node_modules/@fontsource-variable/${font}`;
    const dest = `dist/vendor/${font}`;
    await mkdir(dest,{recursive:true});
    await cp(`${src}/index.css`,`${dest}/index.css`);
    await cp(`${src}/files`,`${dest}/files`,{recursive:true});
    await cp(`${src}/LICENSE`,`${dest}/LICENSE`);
  }
  for (const file of ['goban-engine.js','goban-engine.js.LICENSE.txt']) {
    await cp(`node_modules/goban-engine/build/${file}`,`dist/vendor/${file}`);
  }
  await writeFile('dist/vendor/goban-module.js','export default globalThis["goban-engine"];\n');
}

if (import.meta.main) { await build(); console.log('Built dist/'); }
