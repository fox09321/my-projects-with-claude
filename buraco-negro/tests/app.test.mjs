// Testes da camada de aplicação (esquema de parâmetros, cenários, formatação e uniformes).
// Os arquivos são scripts de navegador; aqui rodam num contexto vm isolado do Node.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const ctx = vm.createContext({ Intl, Math, console });
for (const f of ['src/physics/kerr.js', 'src/physics/color.js', 'src/app/params.js', 'src/app/presets.js', 'src/app/scene.js']) {
  // scripts no mesmo contexto compartilham o escopo global (como tags <script>); ao final
  // de cada um exportamos as declarações de topo (const/class) para lê-las aqui
  const src = readFileSync(path.join(root, f), 'utf8');
  vm.runInContext(src + `\n;globalThis.__exports = Object.assign(globalThis.__exports || {}, {${
    [...src.matchAll(/^(?:const|class) (\w+)/gm)].map(m => m[1]).join(', ')}});`, ctx, { filename: f });
}
const { PARAMS, PARAM_BY_ID, GROUPS, PRESETS, QUALITY, ParamScale, Fmt, Scene } = ctx.__exports;

const defaults = () => Object.fromEntries(PARAMS.filter(p => 'def' in p).map(p => [p.id, p.def]));

test('esquema de parâmetros é consistente', () => {
  const ids = new Set();
  const groups = new Set(GROUPS.map(g => g.id));
  for (const p of PARAMS) {
    assert.ok(!ids.has(p.id), `id duplicado: ${p.id}`);
    ids.add(p.id);
    assert.ok(groups.has(p.group), `${p.id}: grupo inexistente ${p.group}`);
    assert.ok(p.label && p.label.length > 2, `${p.id}: sem rótulo`);
    if (p.type === 'range') {
      assert.ok(p.min < p.max, `${p.id}: faixa inválida`);
      assert.ok(p.def >= p.min && p.def <= p.max, `${p.id}: padrão fora da faixa`);
      assert.equal(typeof p.fmt, 'function', `${p.id}: sem formatação`);
      if (p.log) assert.ok(p.min > 0, `${p.id}: escala log exige mínimo positivo`);
      if (!['trace', 'post', 'app', 'data', 'overlay', 'quality'].includes(p.affects)) assert.fail(`${p.id}: affects inválido`);
    } else if (p.type === 'select') {
      assert.ok(p.options.some(o => o[0] === p.def), `${p.id}: padrão não está nas opções`);
    } else if (p.type === 'check') {
      assert.equal(typeof p.def, 'boolean', `${p.id}: padrão não booleano`);
    }
  }
  assert.ok(QUALITY[PARAM_BY_ID.quality.def], 'qualidade padrão inexistente');
  for (const [v] of PARAM_BY_ID.quality.options) assert.ok(QUALITY[v], `QUALITY.${v} ausente`);
});

test('todos os cenários usam parâmetros e valores válidos', () => {
  const ids = new Set();
  for (const pr of PRESETS) {
    assert.ok(!ids.has(pr.id), `cenário duplicado: ${pr.id}`);
    ids.add(pr.id);
    assert.ok(pr.label && pr.desc, `${pr.id}: sem rótulo/descrição`);
    for (const [k, v] of Object.entries(pr.values)) {
      const p = PARAM_BY_ID[k];
      assert.ok(p, `${pr.id}: parâmetro inexistente ${k}`);
      if (k === 'camVel' && v === 'kepler') continue;
      if (p.type === 'range') assert.ok(v >= p.min && v <= p.max, `${pr.id}.${k} = ${v} fora de [${p.min}, ${p.max}]`);
      if (p.type === 'select') assert.ok(p.options.some(o => o[0] === v), `${pr.id}.${k} = ${v} não é opção`);
      if (p.type === 'check') assert.equal(typeof v, 'boolean', `${pr.id}.${k} deveria ser booleano`);
    }
  }
});

test('escala logarítmica dos sliders é inversível', () => {
  for (const p of PARAMS.filter(q => q.log)) {
    for (const v of [p.min, p.def, p.max, Math.sqrt(p.min * p.max)]) {
      const back = ParamScale.fromSlider(p, ParamScale.toSlider(p, v));
      assert.ok(Math.abs(Math.log(back / v)) < Math.log(p.max / p.min) / ParamScale.steps + 1e-12, `${p.id}: ${v} → ${back}`);
    }
  }
});

test('formatação numérica em pt-BR', () => {
  assert.equal(Fmt.sci(6.17e-8, 2), '6,17 × 10⁻⁸');
  assert.equal(Fmt.sci(1e9, 2), '10⁹');
  assert.equal(Fmt.fixed(-0.5, 2), '−0,50');
  assert.match(Fmt.length(2953), /^2,95 km$/);
  assert.match(Fmt.length(1.495978707e11 * 92), /UA$/);
  assert.match(Fmt.time(3600 * 5), /^5 h$/);
  assert.match(Fmt.time(3.15576e7 * 1e60), /anos$/);
});

test('uniformes do traçado são finitos em todos os cenários e qualidades', () => {
  for (const pr of [{ id: 'padrão', values: {} }, ...PRESETS]) {
    for (const qk of Object.keys(QUALITY)) {
      const P = Object.assign(defaults(), pr.values);
      if (P.camVel === 'kepler') P.camVel = Scene.keplerSpeed(P);
      const U = Scene.traceUniforms(P, 123.4, QUALITY[qk]);
      for (const [k, v] of Object.entries(U)) {
        const arr = Array.isArray(v) ? v : [v];
        assert.ok(arr.every(Number.isFinite), `${pr.id}/${qk}: ${k} = ${v}`);
      }
      assert.ok(U.uRout > U.uRisco, `${pr.id}: disco sem área (rOut ≤ ISCO)`);
      assert.ok(U.uCamPos[0] > U.uRh + 1, `${pr.id}: câmera perto demais do horizonte`);
      const post = Scene.postUniforms(P);
      for (const v of Object.values(post)) assert.ok(Number.isFinite(v));
    }
  }
});

test('contorno teórico projetado cabe na tela no cenário padrão', () => {
  const P = defaults();
  const pts = Scene.shadowOverlay(P, 1280, 720);
  assert.ok(pts.length > 100);
  for (const [x, y] of pts) assert.ok(x > 0 && x < 1280 && y > 0 && y < 720, `ponto fora da tela: ${x}, ${y}`);
});
