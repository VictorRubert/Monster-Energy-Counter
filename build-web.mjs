import { cp, mkdir, writeFile } from 'node:fs/promises';

let project;
try {
  project = new URL(process.env.SUPABASE_URL?.trim());
} catch {
  throw new Error('Configure SUPABASE_URL com a URL HTTPS do projeto.');
}
if (project.protocol !== 'https:' || project.username || project.password
    || project.pathname !== '/' || project.search || project.hash) {
  throw new Error('Configure SUPABASE_URL com a URL HTTPS do projeto.');
}
const supabaseKey = process.env.SUPABASE_PUBLISHABLE_KEY?.trim();
if (!/^sb_publishable_[\w-]+$/.test(supabaseKey ?? '')) {
  throw new Error('Configure SUPABASE_PUBLISHABLE_KEY com a chave pública publishable.');
}
await mkdir('dist/assets', { recursive: true });
for (const path of ['index.html', 'styles.css', 'app.js', 'catalog.js', 'recognition.js', 'store.js',
  'barcodes.json', 'assets/ultra-white.webp', 'assets/monster-mark.png', 'assets/vision/original.webp',
  'assets/vision/pipeline.webp', 'assets/monster-link-preview.png', 'assets/monster-loading.gif', 'vendor']) {
  await cp(path, `dist/${path}`, { recursive: path === 'vendor' });
}
await writeFile('dist/config.js', `export const config = ${JSON.stringify({ supabaseUrl: project.origin, supabaseKey })};\n`);
