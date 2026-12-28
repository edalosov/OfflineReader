// Bundles the browser code into dist/ and stamps the service worker with a
// content hash, so a changed build replaces the cached app on every device.
import { build } from 'esbuild';
import { createHash } from 'node:crypto';
import { cpSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';

rmSync('dist', { recursive: true, force: true });
cpSync('public', 'dist', { recursive: true });
await build({
  entryPoints: ['src/app.js'],
  outfile: 'dist/app.js',
  bundle: true,
  minify: true,
  format: 'esm',
  target: ['es2022', 'safari16'],
  logLevel: 'warning',
});

const files = readdirSync('dist').filter((f) => f !== 'sw.js').sort();
const hash = createHash('sha256');
for (const f of [...files, 'sw.js']) hash.update(f).update(readFileSync(`dist/${f}`));
const shell = files.map((f) => (f === 'index.html' ? '/' : `/${f}`));
writeFileSync(
  'dist/sw.js',
  readFileSync('dist/sw.js', 'utf8')
    .replace('__VERSION__', hash.digest('hex').slice(0, 12))
    .replace('__SHELL__', JSON.stringify(shell)),
);
