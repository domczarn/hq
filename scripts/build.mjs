// Builds the web app into ./dist (Cloudflare serves it as static assets).
import { build } from 'esbuild';
import { cpSync, mkdirSync, readFileSync, writeFileSync, rmSync, readdirSync } from 'node:fs';
import { createHash } from 'node:crypto';

rmSync('dist', { recursive: true, force: true });
mkdirSync('dist/fonts', { recursive: true });

await build({
  entryPoints: ['src/web/main.jsx'], bundle: true, minify: true, sourcemap: false, format: 'esm', target: ['es2022', 'safari16'],
  outfile: 'dist/app.js', jsx: 'automatic', jsxImportSource: 'preact', legalComments: 'none',
  external: ['/fonts/*'], logLevel: 'warning', loader: { '.png': 'dataurl', '.svg': 'dataurl' },
});

const v = createHash('sha256').update(readFileSync('dist/app.js')).update(readFileSync('dist/app.css')).digest('hex').slice(0, 10);
for (const f of readdirSync('public')) {
  const src = 'public/' + f;
  if (/\.(html|js)$/.test(f)) writeFileSync('dist/' + f, readFileSync(src, 'utf8').replaceAll('__V__', v));
  else cpSync(src, 'dist/' + f, { recursive: true });
}
for (const f of ['geist-sans/Geist-Variable.woff2', 'geist-mono/GeistMono-Variable.woff2'])
  cpSync('node_modules/geist/dist/fonts/' + f, 'dist/fonts/' + f.split('/')[1]);
console.log('built', v);
