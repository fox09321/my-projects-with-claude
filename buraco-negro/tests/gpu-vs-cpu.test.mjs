// Teste GPU × CPU: o shader (float32, na GPU) deve concordar com o integrador de referência
// em JS (float64) pixel a pixel. Requer Playwright + Chromium:  npm run test:gpu
//
// Foi este teste que revelou que sin/cos de GPU (erro ~1e-4) quebravam o vínculo polar na
// condição inicial e criavam uma costura no eixo da imagem.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { readShader } from '../build.mjs';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const rd = f => readFileSync(path.join(root, f), 'utf8');

import { createRequire } from 'node:module';

// Playwright é opcional: instalação local (npm i -D playwright) ou global via NODE_PATH
let playwright = null;
try { playwright = await import('playwright'); } catch (_) {
  try { playwright = createRequire(import.meta.url)('playwright'); } catch (_) { /* ausente: teste pulado */ }
}

const CONFIGS = [
  { name: 'padrão (a=0,9, 8°)', P: {} },
  { name: 'Kerr extremo de perfil', P: { spin: 0.998, elev: 0.5, fov: 34 } },
  { name: 'retrógrado visto de cima', P: { spin: -0.7, elev: 45, dist: 20 } },
  { name: 'câmera a 3° do polo', P: { spin: 0.5, elev: 87, fov: 60 } },
  { name: 'câmera em órbita (aberração)', P: { spin: 0.9, elev: 6, dist: 7, fov: 95, camVel: 0.45 } },
];

test('GPU × CPU: direções no céu e captura concordam', { skip: !playwright && 'playwright não instalado' }, async () => {
  const browser = await playwright.chromium.launch();
  try {
    const page = await browser.newPage();
    await page.setContent('<canvas id="c" width="4" height="4"></canvas>');
    for (const f of ['src/physics/kerr.js', 'src/physics/color.js', 'src/app/params.js', 'src/app/scene.js']) {
      await page.addScriptTag({ content: rd(f).replace(/^const (\w+) =/m, 'window.$1 =') });
    }
    const frag = readShader('trace.frag.glsl').replace('#version 300 es', '#version 300 es\n#define DEBUG_OUTPUT 1');
    for (const cfg of CONFIGS) {
      const r = await page.evaluate(({ vert, frag, cfg }) => {
        const W = 96, H = 64;
        const gl = document.getElementById('c').getContext('webgl2');
        if (!gl.getExtension('EXT_color_buffer_float')) return { error: 'sem EXT_color_buffer_float' };
        const sh = (t, s) => { const o = gl.createShader(t); gl.shaderSource(o, s); gl.compileShader(o); if (!gl.getShaderParameter(o, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(o)); return o; };
        const p = gl.createProgram();
        gl.attachShader(p, sh(gl.VERTEX_SHADER, vert)); gl.attachShader(p, sh(gl.FRAGMENT_SHADER, frag));
        gl.bindAttribLocation(p, 0, 'aPos'); gl.linkProgram(p); gl.useProgram(p);
        gl.bindVertexArray(gl.createVertexArray());
        gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
        gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
        gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
        const tex = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, tex);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, W, H, 0, gl.RGBA, gl.FLOAT, null);
        gl.bindFramebuffer(gl.FRAMEBUFFER, gl.createFramebuffer());
        gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
        const P = {}; for (const q of PARAMS) if ('def' in q) P[q.id] = q.def;
        Object.assign(P, { disk: false, animate: false }, cfg.P);
        const U = Scene.traceUniforms(P, 0, QUALITY.medium);
        Object.assign(U, { uRes: [W, H], uJitter: [0, 0], uPixAng: 2 * U.uTanHalf / Math.min(W, H) });
        const n = gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS);
        for (let i = 0; i < n; i++) {
          const info = gl.getActiveUniform(p, i), loc = gl.getUniformLocation(p, info.name), v = U[info.name];
          if (v === undefined) continue;
          ({ [gl.FLOAT]: () => gl.uniform1f(loc, v), [gl.FLOAT_VEC2]: () => gl.uniform2fv(loc, v), [gl.FLOAT_VEC3]: () => gl.uniform3fv(loc, v),
             [gl.FLOAT_VEC4]: () => gl.uniform4fv(loc, v) }[info.type] || (() => gl.uniform1i(loc, v)))();
        }
        gl.viewport(0, 0, W, H);
        gl.drawArrays(gl.TRIANGLES, 0, 3);
        const px = new Float32Array(W * H * 4);
        gl.readPixels(0, 0, W, H, gl.RGBA, gl.FLOAT, px);
        const errs = []; let statusMismatch = 0, total = 0;
        for (let j = 0; j < H; j++) for (let i = 0; i < W; i++) {
          const k = (j * W + i) * 4;
          const pp = [(i + 0.5 - W / 2) / (Math.min(W, H) / 2), (j + 0.5 - H / 2) / (Math.min(W, H) / 2)];
          const d = [-1, -U.uTanHalf * pp[1], U.uTanHalf * pp[0]], dn = Math.hypot(...d);
          const ref = Kerr.traceRay({ a: U.uSpin, rObs: U.uCamPos[0], thObs: U.uCamPos[1], phObs: U.uCamPos[2],
            nCam: d.map(x => x / dn), vCam: U.uCamVel, eps: U.uEps, rEsc: U.uREsc, maxSteps: U.uMaxSteps });
          const gpuEscaped = Math.floor(px[k + 3]) === 2;
          total++;
          if (gpuEscaped !== (ref.status === 'escaped')) { statusMismatch++; continue; }
          if (!gpuEscaped) continue;
          const g = [px[k], px[k + 1], px[k + 2]];
          errs.push(Math.acos(Math.min(1, g[0] * ref.dir[0] + g[1] * ref.dir[1] + g[2] * ref.dir[2])) * 180 / Math.PI);
        }
        errs.sort((a, b) => a - b);
        return { median: errs[errs.length >> 1], p99: errs[Math.floor(errs.length * 0.99)], max: errs[errs.length - 1], statusMismatch, total, n: errs.length };
      }, { vert: rd('src/render/shaders/fullscreen.vert.glsl'), frag, cfg });
      assert.ok(!r.error, r.error);
      const msg = `${cfg.name}: mediana ${r.median.toFixed(4)}°, p99 ${r.p99.toFixed(3)}°, máx ${r.max.toFixed(2)}°, status divergente ${r.statusMismatch}/${r.total}`;
      console.log('  ' + msg);
      assert.ok(r.median < 0.01, msg);
      assert.ok(r.p99 < 0.25, msg);                       // raios caóticos rente ao anel de fótons podem divergir
      assert.ok(r.statusMismatch / r.total < 0.01, msg);
    }
  } finally {
    await browser.close();
  }
});

test('cache de geodésicas: re-sombrear o G-buffer reproduz o traçado completo', { skip: !playwright && 'playwright não instalado' }, async () => {
  const browser = await playwright.chromium.launch();
  try {
    const page = await browser.newPage();
    await page.setContent('<canvas id="c" width="4" height="4"></canvas>');
    for (const f of ['src/physics/kerr.js', 'src/physics/color.js', 'src/app/params.js', 'src/app/scene.js']) {
      await page.addScriptTag({ content: rd(f).replace(/^const (\w+) =/m, 'window.$1 =') });
    }
    const src = {
      vert: rd('src/render/shaders/fullscreen.vert.glsl'),
      trace: readShader('trace.frag.glsl'),
      gbuf: readShader('trace.frag.glsl').replace('#version 300 es', '#version 300 es\n#define GBUFFER 1'),
      shade: readShader('shade.frag.glsl'),
    };
    for (const P of [{ spin: 0.9, elev: 8 }, { spin: 0.95, elev: 4, doppler: false, gravz: false, profile: 'art', tPeak: 5600 }, { spin: -0.5, elev: 35, turb: 0.3, opacity: 0.4 }]) {
      const r = await page.evaluate(({ src, Pset }) => {
        const W = 120, H = 80;
        const gl = document.getElementById('c').getContext('webgl2');
        gl.getExtension('EXT_color_buffer_float');
        const prog = fs => {
          const sh = (t, s) => { const o = gl.createShader(t); gl.shaderSource(o, s); gl.compileShader(o); if (!gl.getShaderParameter(o, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(o)); return o; };
          const p = gl.createProgram(); gl.attachShader(p, sh(gl.VERTEX_SHADER, src.vert)); gl.attachShader(p, sh(gl.FRAGMENT_SHADER, fs));
          gl.bindAttribLocation(p, 0, 'aPos'); gl.linkProgram(p); return p;
        };
        // cria texturas na unidade 7 para não desvincular a tabela de corpo negro da unidade 0
        const tex = (f32) => { gl.activeTexture(gl.TEXTURE7); const t = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, t);
          gl.texImage2D(gl.TEXTURE_2D, 0, f32 ? gl.RGBA32F : gl.RGBA16F, W, H, 0, gl.RGBA, f32 ? gl.FLOAT : gl.HALF_FLOAT, null);
          gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST); return t; };
        gl.bindVertexArray(gl.createVertexArray());
        gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
        gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
        gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
        const lut = BlackbodyColor.buildLUT(1024, 2.7, 7.7);
        const lt = gl.createTexture(); gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, lt);
        const bindLut = () => { gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, lt); };
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, 1024, 1, 0, gl.RGBA, gl.FLOAT, lut.data);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
        const P = {}; for (const q of PARAMS) if ('def' in q) P[q.id] = q.def;
        Object.assign(P, Pset);
        const U = Scene.traceUniforms(P, 37.5, QUALITY.medium);
        Object.assign(U, { uRes: [W, H], uJitter: [0, 0], uPixAng: 2 * U.uTanHalf / Math.min(W, H), uBB: 0, uBBInfo: [lut.log10Min, lut.log10Max, lut.N] });
        const setU = (p, extra = {}) => {
          gl.useProgram(p);
          const all = Object.assign({}, U, extra), n = gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS);
          for (let i = 0; i < n; i++) {
            const info = gl.getActiveUniform(p, i), loc = gl.getUniformLocation(p, info.name), v = all[info.name];
            if (v === undefined) continue;
            ({ [gl.FLOAT]: () => gl.uniform1f(loc, v), [gl.FLOAT_VEC2]: () => gl.uniform2fv(loc, v), [gl.FLOAT_VEC3]: () => gl.uniform3fv(loc, v),
               [gl.FLOAT_VEC4]: () => gl.uniform4fv(loc, v) }[info.type] || (() => gl.uniform1i(loc, v)))();
          }
        };
        const read = () => { const px = new Float32Array(W * H * 4); gl.readPixels(0, 0, W, H, gl.RGBA, gl.FLOAT, px); return px; };
        gl.viewport(0, 0, W, H);
        // 1) traçado completo
        const outT = tex(true); const fb1 = gl.createFramebuffer(); gl.bindFramebuffer(gl.FRAMEBUFFER, fb1);
        gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, outT, 0);
        bindLut(); setU(prog(src.trace)); gl.drawArrays(gl.TRIANGLES, 0, 3); const full = read();
        // 2) G-buffer (MRT) + re-sombreamento
        const g = [tex(true), tex(false), tex(false), tex(false)];
        const fb2 = gl.createFramebuffer(); gl.bindFramebuffer(gl.FRAMEBUFFER, fb2);
        g.forEach((t, i) => gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0 + i, gl.TEXTURE_2D, t, 0));
        gl.drawBuffers([gl.COLOR_ATTACHMENT0, gl.COLOR_ATTACHMENT1, gl.COLOR_ATTACHMENT2, gl.COLOR_ATTACHMENT3]);
        if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) return { error: 'MRT incompleto' };
        bindLut(); setU(prog(src.gbuf)); gl.drawArrays(gl.TRIANGLES, 0, 3);
        const outS = tex(true); const fb3 = gl.createFramebuffer(); gl.bindFramebuffer(gl.FRAMEBUFFER, fb3);
        gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, outS, 0);
        const sp = prog(src.shade);
        g.forEach((t, i) => { gl.activeTexture(gl.TEXTURE1 + i); gl.bindTexture(gl.TEXTURE_2D, t); });
        bindLut();
        setU(sp, { uG0: 1, uG1: 2, uG2: 3, uG3: 4 }); gl.drawArrays(gl.TRIANGLES, 0, 3);
        if (gl.getError() !== gl.NO_ERROR) return { error: 'erro de GL no desenho' };
        const cached = read();
        // compara luminância (tolerância relativa; t e g vão em meia precisão no cache)
        let bad = 0, sum = 0, n = 0, lumA = 0, lumB = 0, maxD = 0;
        for (let k = 0; k < W * H; k++) {
          const a = 0.2126 * full[k * 4] + 0.7152 * full[k * 4 + 1] + 0.0722 * full[k * 4 + 2];
          const b = 0.2126 * cached[k * 4] + 0.7152 * cached[k * 4 + 1] + 0.0722 * cached[k * 4 + 2];
          const d = Math.abs(a - b) / (Math.max(a, b) + 0.02);
          sum += d; n++; lumA += a; lumB += b; maxD = Math.max(maxD, d);
          if (d > 0.05) bad++;
        }
        return { mean: sum / n, badFrac: bad / n, lumA: lumA / n, lumB: lumB / n, maxD };
      }, { src, Pset: P });
      assert.ok(!r.error, r.error);
      const msg = `${JSON.stringify(P)}: luminância média ${r.lumA.toFixed(4)} vs ${r.lumB.toFixed(4)}, diferença média ${(r.mean * 100).toFixed(4)}%, máx ${(r.maxD * 100).toFixed(2)}%, pixels > 5%: ${(r.badFrac * 100).toFixed(2)}%`;
      console.log('  ' + msg);
      assert.ok(r.lumA > 0.01 && r.lumB > 0.01, 'imagem vazia — o teste não estaria testando nada: ' + msg);
      assert.ok(r.mean < 0.01, msg);
      assert.ok(r.badFrac < 0.02, msg);
    }
  } finally { await browser.close(); }
});

test('GPU × CPU no disco: raio do cruzamento e fator de redshift g concordam', { skip: !playwright && 'playwright não instalado' }, async () => {
  const browser = await playwright.chromium.launch();
  try {
    const page = await browser.newPage();
    await page.setContent('<canvas id="c" width="4" height="4"></canvas>');
    for (const f of ['src/physics/kerr.js', 'src/physics/color.js', 'src/app/params.js', 'src/app/scene.js']) {
      await page.addScriptTag({ content: rd(f).replace(/^const (\w+) =/m, 'window.$1 =') });
    }
    const frag = readShader('trace.frag.glsl').replace('#version 300 es', '#version 300 es\n#define DEBUG_DISK 1');
    const configs = [
      { name: 'a=0,9 a 25°', P: { spin: 0.9, elev: 25 } },
      { name: 'Schwarzschild de lado', P: { spin: 0, elev: 5 } },
      { name: 'retrógrado a=−0,6', P: { spin: -0.6, elev: 40, dist: 26 } },
      { name: 'câmera a 0,3c', P: { spin: 0.7, elev: 12, camVel: 0.3 } },
    ];
    for (const cfg of configs) {
      const r = await page.evaluate(({ vert, frag, cfg }) => {
        const W = 90, H = 60;
        const gl = document.getElementById('c').getContext('webgl2');
        gl.getExtension('EXT_color_buffer_float');
        const sh = (t, s) => { const o = gl.createShader(t); gl.shaderSource(o, s); gl.compileShader(o); if (!gl.getShaderParameter(o, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(o)); return o; };
        const p = gl.createProgram();
        gl.attachShader(p, sh(gl.VERTEX_SHADER, vert)); gl.attachShader(p, sh(gl.FRAGMENT_SHADER, frag));
        gl.bindAttribLocation(p, 0, 'aPos'); gl.linkProgram(p); gl.useProgram(p);
        gl.bindVertexArray(gl.createVertexArray());
        gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
        gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
        gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
        const lut = BlackbodyColor.buildLUT(1024, 2.7, 7.7);
        gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, gl.createTexture());
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, 1024, 1, 0, gl.RGBA, gl.FLOAT, lut.data);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
        gl.activeTexture(gl.TEXTURE7);
        const tex = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, tex);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, W, H, 0, gl.RGBA, gl.FLOAT, null);
        gl.bindFramebuffer(gl.FRAMEBUFFER, gl.createFramebuffer());
        gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
        gl.activeTexture(gl.TEXTURE0);
        const P = {}; for (const q of PARAMS) if ('def' in q) P[q.id] = q.def;
        // disco opaco e liso até r = 60: todo cruzamento dentro de r < 30 é visível (α ≈ 1)
        Object.assign(P, { animate: false, turb: 0, opacity: 1, rOut: 60, plunge: true, doppler: true, gravz: true }, cfg.P);
        const U = Scene.traceUniforms(P, 0, QUALITY.medium);
        Object.assign(U, { uRes: [W, H], uJitter: [0, 0], uPixAng: 2 * U.uTanHalf / Math.min(W, H), uBB: 0, uBBInfo: [lut.log10Min, lut.log10Max, lut.N] });
        const n = gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS);
        for (let i = 0; i < n; i++) {
          const info = gl.getActiveUniform(p, i), loc = gl.getUniformLocation(p, info.name), v = U[info.name];
          if (v === undefined) continue;
          ({ [gl.FLOAT]: () => gl.uniform1f(loc, v), [gl.FLOAT_VEC2]: () => gl.uniform2fv(loc, v), [gl.FLOAT_VEC3]: () => gl.uniform3fv(loc, v),
             [gl.FLOAT_VEC4]: () => gl.uniform4fv(loc, v) }[info.type] || (() => gl.uniform1i(loc, v)))();
        }
        gl.viewport(0, 0, W, H);
        gl.drawArrays(gl.TRIANGLES, 0, 3);
        const px = new Float32Array(W * H * 4);
        gl.readPixels(0, 0, W, H, gl.RGBA, gl.FLOAT, px);
        const rPlus = Kerr.horizons(U.uSpin).rPlus;
        const gErr = [], rErr = [];
        let compared = 0, orderMismatch = 0, plunge = 0;
        for (let j = 0; j < H; j++) for (let i = 0; i < W; i++) {
          const k = (j * W + i) * 4;
          const gG = px[k], ord = px[k + 1], rG = px[k + 2];
          if (!(gG > 0) || rG > 30 || rG < rPlus + 0.3) continue;   // sem disco ou borda difusa
          const pp = [(i + 0.5 - W / 2) / (Math.min(W, H) / 2), (j + 0.5 - H / 2) / (Math.min(W, H) / 2)];
          const d = [-1, -U.uTanHalf * pp[1], U.uTanHalf * pp[0]], dn = Math.hypot(...d);
          const ref = Kerr.traceRay({ a: U.uSpin, rObs: U.uCamPos[0], thObs: U.uCamPos[1], phObs: U.uCamPos[2],
            nCam: d.map(x => x / dn), vCam: U.uCamVel, eps: U.uEps, rEsc: U.uREsc, maxSteps: U.uMaxSteps });
          const c = ref.crossings[Math.round(ord)];
          if (!c || Math.abs(c.r / rG - 1) > 0.02) { orderMismatch++; continue; }
          const gC = Kerr.diskRedshift(c.r, U.uSpin, ref.b, c.pr, ref.Ecam);
          gErr.push(Math.abs(gG / gC - 1));
          rErr.push(Math.abs(rG / c.r - 1));
          if (c.r < U.uRisco) plunge++;
          compared++;
        }
        const med = a => { a.sort((x, y) => x - y); return a[a.length >> 1]; };
        const p99 = a => a[Math.floor(a.length * 0.99)];
        return { compared, orderMismatch, plunge, gMed: med(gErr), gP99: p99(gErr), rMed: med(rErr), rP99: p99(rErr) };
      }, { vert: rd('src/render/shaders/fullscreen.vert.glsl'), frag, cfg });
      const msg = `${cfg.name}: ${r.compared} pixels (${r.plunge} no mergulho), g: mediana ${r.gMed.toExponential(1)} p99 ${r.gP99.toExponential(1)}; r: mediana ${r.rMed.toExponential(1)} p99 ${r.rP99.toExponential(1)}; cruzamento divergente ${r.orderMismatch}`;
      console.log('  ' + msg);
      assert.ok(r.compared > 600, 'poucos pixels comparados: ' + msg);
      assert.ok(r.gMed < 1e-4 && r.gP99 < 5e-3, msg);
      assert.ok(r.rMed < 1e-4 && r.rP99 < 5e-3, msg);
      assert.ok(r.orderMismatch / (r.compared + r.orderMismatch) < 0.01, msg);
    }
  } finally { await browser.close(); }
});
