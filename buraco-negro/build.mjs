#!/usr/bin/env node
/*
 * build.mjs — Gera as versões em ARQUIVO ÚNICO (abrem com duplo clique, sem servidor):
 *   ../Buraco Negro 3D.html      (desktop)
 *   ../Buraco Negro Mobile.html  (celular)
 *
 * Os dois compartilham o mesmo motor (física, shaders, renderer e controlador); só a
 * interface muda. Sem dependências: apenas Node ≥ 18.
 *
 *   node build.mjs            → gera os dois arquivos
 *   node build.mjs --watch    → refaz ao salvar qualquer arquivo em src/
 */
import { readFileSync, writeFileSync, watch, existsSync } from 'node:fs';
import { execSync } from 'node:child_process';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.dirname(fileURLToPath(import.meta.url));
const read = p => readFileSync(path.join(root, p), 'utf8');

const SHADERS = {
  vert: 'fullscreen.vert.glsl',
  trace: 'trace.frag.glsl',
  shade: 'shade.frag.glsl',
  bloomDown: 'bloom_down.frag.glsl',
  bloomUp: 'bloom_up.frag.glsl',
  composite: 'composite.frag.glsl',
};

const CORE_JS = [
  'src/physics/kerr.js',
  'src/physics/color.js',
  '@lut',
  '@shaders',
  'src/render/renderer.js',
  'src/app/params.js',
  'src/app/presets.js',
  'src/app/scene.js',
  'src/app/controller.js',
  'src/ui/common/icons.js',
  'src/ui/common/controls.js',
  'src/ui/common/orbitplot.js',
  'src/ui/common/tour.js',
];

const TARGETS = [
  {
    name: 'desktop',
    template: 'src/ui/desktop/index.html',
    css: ['src/ui/common/base.css', 'src/ui/desktop/desktop.css'],
    js: [...CORE_JS, 'src/ui/desktop/desktop.js'],
    out: '../Buraco Negro 3D.html',
  },
  {
    name: 'mobile',
    template: 'src/ui/mobile/index.html',
    css: ['src/ui/common/base.css', 'src/ui/mobile/mobile.css'],
    js: [...CORE_JS, 'src/ui/mobile/mobile.js'],
    out: '../Buraco Negro Mobile.html',
  },
];

function gitRev() {
  try { return execSync('git rev-parse --short HEAD', { cwd: root, stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim(); }
  catch (_) { return 'dev'; }
}

/** Lê um shader resolvendo as diretivas "//@include nome" (arquivo nome.glsl). */
export function readShader(file) {
  return read('src/render/shaders/' + file)
    .replace(/^\/\/@include (\w+)$/gm, (_, name) => read(`src/render/shaders/${name}.glsl`));
}

function shaderModule() {
  const obj = Object.fromEntries(Object.entries(SHADERS).map(([k, f]) => [k, readShader(f)]));
  return `// Shaders GLSL (gerado a partir de src/render/shaders/*.glsl)\nconst SHADERS = ${JSON.stringify(obj, null, 1)};\n`;
}

/**
 * Tabela de corpo negro pré-calculada (Planck × CIE 1931, 1024 temperaturas): evita ~0,1–0,4 s
 * de cálculo na abertura, principalmente no celular. O renderer recalcula se ela faltar.
 */
function lutModule() {
  const Color = createRequire(import.meta.url)('./src/physics/color.js');
  const lut = Color.buildLUT(1024, 2.7, 7.7);
  const b64 = Buffer.from(lut.data.buffer, lut.data.byteOffset, lut.data.byteLength).toString('base64');
  return `// Tabela de corpo negro pré-calculada pelo build (src/physics/color.js)\nconst BB_LUT = ${JSON.stringify({ N: lut.N, log10Min: lut.log10Min, log10Max: lut.log10Max, b64 })};\n`;
}

function bundleJS(files) {
  const body = files.map(f => (f === '@shaders' ? shaderModule() : f === '@lut' ? lutModule() : `// ---- ${f} ----\n${read(f)}`)).join('\n');
  // Tudo num escopo próprio; '</script' não pode aparecer dentro de <script>.
  return `(() => {\n'use strict';\n${body}\n})();`.replace(/<\/script/gi, '<\\/script');
}

function build() {
  const t0 = Date.now();
  const banner = `<!--\n  ARQUIVO GERADO por buraco-negro/build.mjs (${new Date().toISOString().slice(0, 10)}, ${gitRev()}).\n  Não edite aqui: altere os fontes em buraco-negro/src e rode "npm run build".\n-->`;
  const help = read('src/ui/common/help.html');
  for (const t of TARGETS) {
    if (!existsSync(path.join(root, t.template))) { console.warn(`⚠ ${t.name}: template ausente, ignorado`); continue; }
    const css = t.css.map(read).join('\n');
    const js = bundleJS(t.js);
    const html = read(t.template)
      .replace('<!--@BANNER-->', () => banner)
      .replace('/*@CSS*/', () => css)
      .replace('/*@JS*/', () => js)
      .replace('<!--@HELP-->', () => help);
    const out = path.join(root, t.out);
    writeFileSync(out, html);
    console.log(`✔ ${t.name.padEnd(8)} → ${path.relative(process.cwd(), out)}  (${(html.length / 1024).toFixed(0)} KiB)`);
  }
  console.log(`build concluído em ${Date.now() - t0} ms`);
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) build();

if (isMain && process.argv.includes('--watch')) {
  let timer = 0;
  console.log('observando src/ …');
  watch(path.join(root, 'src'), { recursive: true }, () => {
    clearTimeout(timer);
    timer = setTimeout(() => { try { build(); } catch (e) { console.error(e.message); } }, 120);
  });
}
