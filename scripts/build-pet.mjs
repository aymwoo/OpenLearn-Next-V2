/**
 * 构建 ext-pet（Issue IL1B7P · M5）的安装 ZIP。
 * 结构同 ext-points-mall：manifest.json / index.js / storage/pet.html。
 */
import esbuild from 'esbuild';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import JSZip from 'jszip';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..');
const PLUGIN_ROOT = path.join(REPO_ROOT, 'packages/pet');

async function bundleServer() {
  const result = await esbuild.build({
    entryPoints: [path.join(PLUGIN_ROOT, 'src/index.ts')],
    bundle: true,
    write: false,
    format: 'esm',
    platform: 'node',
    target: 'node18',
    external: ['@openlearn/plugin-sdk', 'better-sqlite3'],
    logLevel: 'silent',
  });
  return result.outputFiles[0].text;
}

export async function buildPetZip(opts = {}) {
  const serverJs = await bundleServer();
  const manifest = JSON.parse(fs.readFileSync(path.join(PLUGIN_ROOT, 'manifest.json'), 'utf-8'));
  const effectiveManifest = { ...manifest, ...(opts.manifestOverrides || {}) };
  const viewHtml = fs.readFileSync(path.join(PLUGIN_ROOT, 'public/pet.html'), 'utf-8');

  const zip = new JSZip();
  zip.file('manifest.json', JSON.stringify(effectiveManifest, null, 2));
  zip.file('index.js', serverJs);
  zip.file('storage/pet.html', viewHtml);
  return zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
}

async function main() {
  const version = JSON.parse(fs.readFileSync(path.join(PLUGIN_ROOT, 'manifest.json'), 'utf-8')).version;
  const name = `ext-pet-${version}.zip`;
  const zipBuffer = await buildPetZip();

  for (const dir of ['assets', 'dist/plugins']) {
    const outDir = path.join(REPO_ROOT, dir);
    fs.mkdirSync(outDir, { recursive: true });
    fs.writeFileSync(path.join(outDir, name), zipBuffer);
    console.log(`[build-pet] Generated: ${path.join(outDir, name)} (${zipBuffer.length} bytes)`);
  }
}

const isDirectRun = process.argv[1] && path.resolve(process.argv[1]) === __filename;
if (isDirectRun) {
  main().catch((err) => {
    console.error('[build-pet] Build failed:', err);
    process.exit(1);
  });
}
