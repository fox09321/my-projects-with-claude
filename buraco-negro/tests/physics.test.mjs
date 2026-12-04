// Testes da física (rode com: node --test tests/  ou  npm test)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const Kerr = require('../src/physics/kerr.js');
const Color = require('../src/physics/color.js');

const close = (actual, expected, tol, msg) =>
  assert.ok(Math.abs(actual - expected) <= tol, `${msg ?? ''} esperado ${expected} ± ${tol}, obtido ${actual}`);
const rel = (actual, expected, tol, msg) =>
  assert.ok(Math.abs(actual / expected - 1) <= tol, `${msg ?? ''} esperado ${expected} (±${tol * 100}%), obtido ${actual}`);
const norm = v => { const n = Math.hypot(...v); return v.map(x => x / n); };
const deg = x => x * Math.PI / 180;

// Câmera de teste: frente = −r̂, direita = +φ̂, cima = −θ̂ (mesma convenção do app)
const toScreen = d => [d[2] / -d[0], -d[1] / -d[0]];
const fromScreen = s => norm([-1, -s[1], s[0]]);

test('raios característicos conhecidos (Bardeen, Press & Teukolsky 1972)', () => {
  close(Kerr.iscoRadius(0), 6, 1e-12, 'ISCO Schwarzschild');
  close(Kerr.iscoRadius(0.998), 1.2370, 1e-3, 'ISCO prógrado a=0,998 (limite de Thorne)');
  // perto de a = 1 o ISCO tende a M como r ≈ M[1 + (4δ)^{1/3}], δ = 1 − a
  close(Kerr.iscoRadius(1 - 1e-6), 1 + Math.cbrt(4e-6), 2e-3, 'ISCO quase extremo');
  close(Kerr.iscoRadius(-0.9999), 9.0, 1e-3, 'ISCO retrógrado a→−1');
  close(Kerr.iscoRadius(0.5), 4.233, 1e-3, 'ISCO a=0.5');
  close(Kerr.photonOrbitRadius(0), 3, 1e-12, 'órbita de fótons a=0');
  close(Kerr.photonOrbitRadius(1), 1, 1e-12, 'órbita de fótons prógrada a=1');
  close(Kerr.photonOrbitRadius(-1), 4, 1e-12, 'órbita de fótons retrógrada a=1');
  close(Kerr.marginallyBoundRadius(0), 4, 1e-12, 'r_mb a=0');
  const { rPlus, rMinus } = Kerr.horizons(0.6);
  close(rPlus, 1.8, 1e-12); close(rMinus, 0.2, 1e-12);
  close(Kerr.ergosphereRadius(0.9, Math.PI / 2), 2, 1e-12, 'ergosfera no equador');
});

test('eficiência radiativa η = 1 − E_ISCO', () => {
  close(Kerr.radiativeEfficiency(0), 1 - Math.sqrt(8 / 9), 1e-12, 'Schwarzschild 5,72%');
  close(Kerr.radiativeEfficiency(0.998), 0.321, 1e-3, 'limite de Thorne 32,1%');
  close(Kerr.radiativeEfficiency(-0.9999), 0.0378, 5e-4, 'retrógrado extremo 3,8%');
});

test('órbita circular: E, L e velocidade local no ISCO de Schwarzschild', () => {
  const o = Kerr.circularOrbit(6, 0);
  close(o.E, Math.sqrt(8 / 9), 1e-12);
  close(o.L, 2 * Math.sqrt(3), 1e-12);
  close(o.v, 0.5, 1e-12, 'v_ISCO = c/2');
  assert.equal(Kerr.circularOrbit(2.9, 0), null, 'sem órbita circular dentro de r = 3M');
});

test('órbitas circulares de Kerr: u·u = −1 e Ω = u^φ/u^t para vários spins', () => {
  for (const a of [-0.95, -0.3, 0, 0.5, 0.9, 0.998]) {
    for (const k of [1.0, 1.3, 2, 5]) {
      const r = k * Kerr.iscoRadius(a);
      const o = Kerr.circularOrbit(r, a);
      // métrica de Kerr no equador (Boyer–Lindquist, M = 1)
      const gtt = -(1 - 2 / r), gtp = -2 * a / r, gpp = r * r + a * a + 2 * a * a / r;
      close((gtt + 2 * gtp * o.Omega + gpp * o.Omega ** 2) * o.ut ** 2, -1, 1e-12, `a=${a}, r=${r.toFixed(3)}`);
      // E = −u_t e L = u_φ coerentes com u^t e Ω
      close(-(gtt + gtp * o.Omega) * o.ut, o.E, 1e-12, 'E');
      close((gtp + gpp * o.Omega) * o.ut, o.L, 1e-12, 'L');
    }
  }
});

test('redshift do disco: fóton radial no infinito vê g = 1/u^t (efeito transversal + gravitacional)', () => {
  // b = 0 (sem momento angular): só a dilatação temporal do gás contribui
  for (const a of [0, 0.7]) {
    const r = 10;
    close(Kerr.diskRedshift(r, a, 0, 0), 1 / Kerr.circularOrbit(r, a).ut, 1e-12);
  }
  // Schwarzschild: 1/u^t = √(1 − 3M/r)
  close(Kerr.diskRedshift(6, 0, 0, 0), Math.sqrt(1 - 3 / 6), 1e-12);
});

test('gás em queda: quadrivelocidade normalizada e contínua no ISCO', () => {
  for (const a of [0, 0.7, -0.5]) {
    const rI = Kerr.iscoRadius(a);
    const o = Kerr.circularOrbit(rI, a);
    const pv = Kerr.plungingVelocity(rI * 0.999999, a, o.E, o.L);
    rel(pv.ut, o.ut, 1e-4, `u^t contínuo (a=${a})`);
    // normalização u·u = −1 em r < r_ISCO
    const r = 0.5 * (rI + Kerr.horizons(a).rPlus);
    const u = Kerr.plungingVelocity(r, a, o.E, o.L);
    const D = r * r - 2 * r + a * a;
    const gtt = -(1 - 2 / r), gtp = -2 * a / r, gpp = r * r + a * a + 2 * a * a / r, grr = r * r / D;
    const n = gtt * u.ut ** 2 + 2 * gtp * u.ut * u.uphi + gpp * u.uphi ** 2 + grr * u.ur ** 2;
    close(n, -1, 1e-9, `u·u (a=${a})`);
    assert.ok(u.ur < 0, 'cai para dentro');
  }
});

test('Novikov–Thorne: forma fechada = integral de Page–Thorne, zero no ISCO', () => {
  for (const a of [0, 0.5, 0.9, 0.998, -0.5, -0.998]) {
    const nt = Kerr.novikovThorne(a);
    assert.equal(nt.f(nt.rIn), 0);
    for (const k of [1.05, 1.5, 3, 10]) {
      const r = k * nt.rIn;
      assert.ok(nt.f(r) > 0);
      rel(nt.f(r), Kerr.pageThorneIntegral(r, a), 2e-6, `a=${a}, r=${r.toFixed(2)}`);
    }
    assert.ok(nt.rPeak > nt.rIn && nt.rPeak < 2 * nt.rIn, 'pico entre ISCO e 2·ISCO');
  }
  // Pico do fluxo em Schwarzschild: r ≈ 9,55 M
  close(Kerr.novikovThorne(0).rPeak, 9.55, 0.01);
});

test('conversões ZAMO ↔ momentos e boosts de Lorentz são inversas', () => {
  const m = Kerr.metric(12, deg(70), 0.8);
  const n = norm([-0.3, 0.4, 0.86]);
  const p = Kerr.photonFromZamo(n, m);
  const z = Kerr.zamoFromPhoton(p.pr, p.pth, p.b, m);
  n.forEach((x, i) => close(z.n[i], x, 1e-12));
  close(z.EF, p.EF, 1e-12);
  const v = [0.1, -0.2, 0.55];
  const b1 = Kerr.boostCamToZamo(n, v);
  const b2 = Kerr.boostZamoToCam(b1.n, v);
  n.forEach((x, i) => close(b2.nc[i], x, 1e-12));
  close(b1.D * (1 / b2.D), 1, 1e-12);
});

test('integrador conserva os vínculos e a constante de Carter', () => {
  for (const [a, th] of [[0.9, 80], [0.998, 30], [-0.6, 5]]) {
    for (const s of [[0.05, 0.11], [0.2, -0.1], [-0.4, 0.3]]) {
      const r = Kerr.traceRay({ a, rObs: 30, thObs: deg(th), nCam: fromScreen(s), eps: 0.05 });
      if (r.status !== 'escaped') continue;
      assert.ok(Math.abs(r.c1.radial) < 1e-5, `vínculo radial ${r.c1.radial}`);
      assert.ok(Math.abs(r.c1.polar) < 1e-5, `vínculo polar ${r.c1.polar}`);
    }
  }
});

test('Schwarzschild: deflexão concorda com a equação de Binet integrada de forma independente', () => {
  // u'' = −u + 3u² (u = 1/r como função de φ), RK4 com passo bem fino.
  const binet = (r0, psi) => {
    // raio no plano equatorial saindo da câmera com ângulo psi em relação a −r̂ (visão)
    // dr/dφ inicial: tan(ψ) = r dφ/dr ⇒ du/dφ = −u cot... usamos ângulo físico local
    let u = 1 / r0;
    // direção física local (ZAMO = estático): n_r = −cos ψ (indo para dentro), n_φ = sen ψ
    // du/dφ = −(1/r²) dr/dφ = −(1/r²) · r n_r/(n_φ · ... ) → para Schwarzschild: dr/dφ = r √(1−2/r) n_r/n_φ
    let du = -(1 / r0) * Math.sqrt(1 - 2 / r0) * (-Math.cos(psi)) / Math.sin(psi);
    let phi = 0;
    const h = 1e-4;
    const f = (uu) => -uu + 3 * uu * uu;
    while (true) {
      const k1u = du, k1d = f(u);
      const k2u = du + 0.5 * h * k1d, k2d = f(u + 0.5 * h * k1u);
      const k3u = du + 0.5 * h * k2d, k3d = f(u + 0.5 * h * k2u);
      const k4u = du + h * k3d, k4d = f(u + h * k3u);
      const un = u + h / 6 * (k1u + 2 * k2u + 2 * k3u + k4u);
      const dn = du + h / 6 * (k1d + 2 * k2d + 2 * k3d + k4d);
      if (un <= 0) { phi += h * u / (u - un); return phi; }
      u = un; du = dn; phi += h;
      if (phi > 20) return NaN;
    }
  };
  const r0 = 50;
  for (const psiDeg of [3, 6, 10, 20, 40]) {
    const psi = deg(psiDeg);
    // nosso integrador: visão com ângulo psi para o lado +φ̂ no plano equatorial
    const d = [-Math.cos(psi), 0, Math.sin(psi)];
    const res = Kerr.traceRay({ a: 0, rObs: r0, thObs: Math.PI / 2, nCam: d, eps: 0.01, rEsc: 4000 });
    if (res.status !== 'escaped') continue;
    // Binet com o raio traçado no sentido de −φ (visão para +φ̂ ⇒ fóton chega vindo de +φ;
    // o raio traçado gira no sentido +φ). Direção assintótica = (cos φ∞, sen φ∞).
    const phiInf = binet(r0, psi);
    const ang = Math.atan2(res.dir[1], res.dir[0]);
    let diff = Math.abs(((ang - phiInf + Math.PI) % (2 * Math.PI) + 2 * Math.PI) % (2 * Math.PI) - Math.PI);
    assert.ok(diff < 2e-3, `ψ=${psiDeg}°: φ∞ Binet=${phiInf.toFixed(5)}, integrador=${ang.toFixed(5)}`);
  }
});

test('sombra: raios 1% dentro do contorno analítico são capturados e 1% fora escapam', () => {
  const configs = [
    [0, 80, 40, 0], [0.9, 60, 25, 0], [0.998, 88, 30, 0], [-0.7, 45, 20, 0],
    [0.9, 85, 15, 0.4], [0.95, 2, 40, 0],
  ];
  for (const [a, thDeg, rO, v] of configs) {
    const th = deg(thDeg), vCam = [0, 0, v];
    const sc = Kerr.shadowCurve(a, rO, th, vCam, 60).map(toScreen);
    const cx = sc.reduce((s, p) => s + p[0], 0) / sc.length;
    const cy = sc.reduce((s, p) => s + p[1], 0) / sc.length;
    for (let i = 0; i < sc.length; i += 5) {
      for (const [f, expected] of [[0.99, 'captured'], [1.01, 'escaped']]) {
        const s = [cx + (sc[i][0] - cx) * f, cy + (sc[i][1] - cy) * f];
        const r = Kerr.traceRay({ a, rObs: rO, thObs: th, nCam: fromScreen(s), vCam, eps: 0.06 });
        assert.equal(r.status, expected, `a=${a}, θ=${thDeg}°, v=${v}, ponto ${i}, fator ${f}`);
      }
    }
  }
});

test('sombra de Schwarzschild a distância finita: sen α = 3√3 M √(1 − 2M/r)/r', () => {
  for (const rO of [6, 10, 40]) {
    const pts = Kerr.shadowCurve(0, rO, Math.PI / 2, [0, 0, 0], 32);
    const alpha = Math.acos(-pts[0][0]); // ângulo entre a borda e o centro (−r̂)
    close(Math.sin(alpha), 3 * Math.sqrt(3) * Math.sqrt(1 - 2 / rO) / rO, 1e-9, `r=${rO}`);
  }
});

test('grandezas físicas em SI', () => {
  const sun = Kerr.physical({ a: 0, massSolar: 1, eddington: 1, distancePc: 10 });
  rel(sun.TH, 6.17e-8, 0.01, 'temperatura de Hawking de 1 M☉');
  rel(sun.rg * 2, 2953, 1e-3, 'raio de Schwarzschild de 1 M☉ (m)');
  rel(sun.LEdd, 1.257e31, 0.01, 'luminosidade de Eddington (W)');
  close(sun.Erot, 0, 1e-12, 'sem energia rotacional em a=0');
  const ext = Kerr.physical({ a: 0.9999, massSolar: 1 });
  close(ext.Erot, 1 - 1 / Math.sqrt(2), 0.01, 'energia extraível ≈ 29% para a→1');
  // M87*: M = 6,5e9 M☉, D = 16,8 Mpc → diâmetro da sombra (a=0) ≈ 39,7 μas
  const m87 = Kerr.physical({ a: 0, massSolar: 6.5e9, distancePc: 16.8e6, inclination: deg(17) });
  rel(m87.shadowMicroArcsec, 39.7, 0.01, 'sombra de M87*');
  // Disco de 10 M☉ a 10% de Eddington: T_max ~ 10⁷ K (raios X moles)
  const xrb = Kerr.physical({ a: 0, massSolar: 10, eddington: 0.1 });
  assert.ok(xrb.Tmax > 3e6 && xrb.Tmax < 3e7, `T_max = ${xrb.Tmax}`);
});

test('cor de corpo negro: cromaticidade e luminância', () => {
  const w = Color.chroma(6504);
  assert.ok(Math.max(...w) / Math.min(...w) < 1.12, `6504 K deve ser quase branco: ${w}`);
  const red = Color.chroma(1800);
  assert.ok(red[0] > red[1] && red[1] > red[2], 'baixa temperatura é avermelhada');
  const blue = Color.chroma(25000);
  assert.ok(blue[2] > blue[0], 'alta temperatura é azulada');
  const lut = Color.buildLUT(256);
  for (let i = 1; i < lut.N; i++) assert.ok(lut.data[i * 4 + 3] > lut.data[(i - 1) * 4 + 3], 'luminância cresce com T');
  // Regime de Rayleigh–Jeans: luminância visível ∝ T
  rel(Color.relativeLuminance(4e7) / Color.relativeLuminance(2e7), 2, 0.01, 'Y ∝ T para T muito alto');
});

test('passagem pelo polo (b ≈ 0): a = 0 mantém o grande círculo e a deflexão correta', () => {
  // Regressão: com u = cos θ, sin θ ≥ 0 e o giro de π em φ no eixo precisa ser analítico.
  const dot = (p, q) => p[0] * q[0] + p[1] * q[1] + p[2] * q[2];
  const th0 = deg(60);
  const pos = Kerr.sphericalToCartesian(th0, 0, [1, 0, 0]);
  for (const x of [0, 1e-7, -1e-5, 1e-3, 0.01, 0.1]) {
    const nCam = norm([-1, -0.35, x]);
    const r = Kerr.traceRay({ a: 0, rObs: 30, thObs: th0, nCam, eps: 0.06 });
    assert.equal(r.status, 'escaped');
    const dir = Kerr.sphericalToCartesian(th0, 0, nCam);
    const N = norm([pos[1] * dir[2] - pos[2] * dir[1], pos[2] * dir[0] - pos[0] * dir[2], pos[0] * dir[1] - pos[1] * dir[0]]);
    assert.ok(Math.abs(dot(N, r.dir)) < 1e-3, `fora do plano orbital (x=${x}): ${dot(N, r.dir)}`);
    const off = Math.hypot(nCam[1], nCam[2]) / -nCam[0];
    const ref = Kerr.traceRay({ a: 0, rObs: 30, thObs: Math.PI / 2, nCam: norm([-1, 0, off]), eps: 0.01 });
    const refDir = Kerr.sphericalToCartesian(Math.PI / 2, 0, norm([-1, 0, off]));
    close(Math.acos(dot(r.dir, dir)), Math.acos(dot(ref.dir, refDir)), 1e-4, `deflexão (x=${x})`);
  }
});

test('passagem pelo polo em Kerr: direção final contínua através de b = 0', () => {
  const dot = (p, q) => p[0] * q[0] + p[1] * q[1] + p[2] * q[2];
  let prev = null;
  for (let i = -20; i <= 20; i++) {
    const x = i * 2e-4; // varre a coluna central de pixels
    const r = Kerr.traceRay({ a: 0.9, rObs: 25, thObs: deg(50), nCam: norm([-1, -0.4, x]), eps: 0.06 });
    assert.equal(r.status, 'escaped');
    if (prev) assert.ok(Math.acos(Math.min(1, dot(prev, r.dir))) < 0.01, `salto na direção em x=${x}`);
    prev = r.dir;
  }
});
