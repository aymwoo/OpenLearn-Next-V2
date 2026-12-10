/**
 * 构建 ext-points-mall（Issue IL1B7P · M4）的安装 ZIP。
 *
 * 与 ext-interactive-lab 同构：esbuild 把服务端入口打成 ESM，JSZip 组装
 * manifest.json / index.js / storage/mall.html。`storage/` 前缀下的条目
 * 才会被安装端落盘，`view` 才能被宿主拼成 /plugins/<uuid>/storage/mall.html。
 */
import esbuild from 'esbuild';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import JSZip from 'jszip';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..');
const PLUGIN_ROOT = path.join(REPO_ROOT, 'packages/points-mall');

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

export async function buildPointsMallZip(opts = {}) {
  const serverJs = await bundleServer();
  const manifest = JSON.parse(fs.readFileSync(path.join(PLUGIN_ROOT, 'manifest.json'), 'utf-8'));
  const effectiveManifest = { ...manifest, ...(opts.manifestOverrides || {}) };
  const viewHtml = fs.readFileSync(path.join(PLUGIN_ROOT, 'public/mall.html'), 'utf-8');
  const adminHtml = fs.readFileSync(path.join(PLUGIN_ROOT, 'public/admin.html'), 'utf-8');

  const zip = new JSZip();
  zip.file('manifest.json', JSON.stringify(effectiveManifest, null, 2));
  zip.file('index.js', serverJs);
  zip.file('storage/mall.html', viewHtml);
  zip.file('storage/admin.html', adminHtml);
  return zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
}

async function main() {
  const version = JSON.parse(fs.readFileSync(path.join(PLUGIN_ROOT, 'manifest.json'), 'utf-8')).version;
  const name = `ext-points-mall-${version}.zip`;
  const zipBuffer = await buildPointsMallZip();

  const assetsDir = path.join(REPO_ROOT, 'assets');
  fs.mkdirSync(assetsDir, { recursive: true });
  const assetsZip = path.join(assetsDir, name);
  fs.writeFileSync(assetsZip, zipBuffer);
  console.log(`[build-points-mall] Generated: ${assetsZip} (${zipBuffer.length} bytes)`);

  const distDir = path.join(REPO_ROOT, 'dist/plugins');
  fs.mkdirSync(distDir, { recursive: true });
  const distZip = path.join(distDir, name);
  fs.writeFileSync(distZip, zipBuffer);
  console.log(`[build-points-mall] Generated: ${distZip} (${zipBuffer.length} bytes)`);
}

const isDirectRun = process.argv[1] && path.resolve(process.argv[1]) === __filename;
if (isDirectRun) {
  main().catch((err) => {
    console.error('[build-points-mall] Build failed:', err);
    process.exit(1);
  });
}
