#!/usr/bin/env node
/**
 * Builds the single self-contained MCP App HTML document at dist/app.html
 * by bundling ui/app.ts (including @modelcontextprotocol/ext-apps) and minifying
 * ui/styles.css via esbuild, then inlining both into ui/index.html.
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import esbuild from 'esbuild';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');

export async function buildUi() {
  const jsResult = await esbuild.build({
    entryPoints: [path.join(ROOT, 'ui', 'app.ts')],
    bundle: true,
    minify: true,
    format: 'iife',
    target: ['es2022'],
    charset: 'utf8',
    write: false,
    platform: 'browser',
    define: {
      'process.env.NODE_ENV': '"production"',
    },
  });

  const jsCode = jsResult.outputFiles[0].text.replace(/<\/script/gi, '<\\/script');

  const rawCss = fs.readFileSync(path.join(ROOT, 'ui', 'styles.css'), 'utf8');
  const cssResult = await esbuild.transform(rawCss, {
    loader: 'css',
    minify: true,
  });
  const cssCode = cssResult.code.replace(/<\/style/gi, '<\\/style');

  const template = fs.readFileSync(path.join(ROOT, 'ui', 'index.html'), 'utf8');
  if (!template.includes('/* __INLINE_CSS__ */') || !template.includes('/* __INLINE_JS__ */')) {
    throw new Error('ui/index.html is missing required /* __INLINE_CSS__ */ or /* __INLINE_JS__ */ markers');
  }

  const finalHtml = template
    .replace('/* __INLINE_CSS__ */', () => cssCode)
    .replace('/* __INLINE_JS__ */', () => jsCode);

  const outDir = path.join(ROOT, 'dist');
  fs.mkdirSync(outDir, { recursive: true });
  const outPath = path.join(outDir, 'app.html');
  fs.writeFileSync(outPath, finalHtml, 'utf8');

  const bytes = Buffer.byteLength(finalHtml, 'utf8');
  console.log(`✦ Built ${path.relative(ROOT, outPath)} (${(bytes / 1024).toFixed(1)} KB)`);
  return { outPath, bytes };
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === __filename;
if (isMain) {
  buildUi().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
