/*
 * kerr.js — Física do espaço-tempo de Kerr (buraco negro em rotação).
 *
 * Unidades geométricas: G = c = M = 1. Distâncias em M (= GM/c²) e tempos em M (= GM/c³).
 * Coordenadas de Boyer–Lindquist (t, r, θ, φ); θ é medido a partir do eixo de rotação.
 *
 * Convenção de spin: `a` é a/M COM SINAL. O disco de acreção sempre gira no sentido +φ.
 *   a > 0 → buraco negro gira no mesmo sentido do disco (disco prógrado);
 *   a < 0 → buraco negro gira no sentido oposto (disco retrógrado).
 * Com essa convenção as fórmulas de Bardeen–Press–Teukolsky (1972) para órbitas prógradas
 * valem para os dois casos, bastando usar `a` com sinal.
 *
 * Este arquivo não depende do navegador: é usado pela interface (dados físicos e contorno
 * teórico da sombra) e pelos testes automatizados em Node. O integrador `traceRay` é a
 * implementação de referência, linha a linha equivalente ao shader GLSL do traçador de raios.
 */
const Kerr = (() => {
  'use strict';

  // ---------------------------------------------------------------------------
  // Constantes físicas (SI) — CODATA 2018 e constantes nominais da IAU 2015
  // ---------------------------------------------------------------------------
  const SI = {
    G: 6.67430e-11,              // m³ kg⁻¹ s⁻²
    c: 299792458,                // m/s
    hbar: 1.054571817e-34,       // J s
    kB: 1.380649e-23,            // J/K
    sigmaSB: 5.670374419e-8,     // W m⁻² K⁻⁴
    mp: 1.67262192369e-27,       // kg
    sigmaT: 6.6524587321e-29,    // m² (seção de choque de Thomson)
    GMsun: 1.3271244e20,         // m³/s² (parâmetro gravitacional solar nominal)
    Msun: 1.98847e30,            // kg
    pc: 3.0856775814913673e16,   // m
    year: 3.15576e7,             // s (ano juliano)
  };

  const MAX_SPIN = 0.9999;
  const clampSpin = a => Math.max(-MAX_SPIN, Math.min(MAX_SPIN, a));

  // ---------------------------------------------------------------------------
  // Raios característicos
  // ---------------------------------------------------------------------------

  /** Horizontes de eventos externo (r₊) e interno (r₋): r± = M ± √(M² − a²). */
  function horizons(a) {
    const s = Math.sqrt(Math.max(1 - a * a, 0));
    return { rPlus: 1 + s, rMinus: 1 - s };
  }

  /** Superfície limite estática (borda da ergosfera): r_E(θ) = M + √(M² − a² cos²θ). */
  function ergosphereRadius(a, theta) {
    const c = Math.cos(theta);
    return 1 + Math.sqrt(Math.max(1 - a * a * c * c, 0));
  }

  /** ISCO (órbita circular estável mais interna), Bardeen, Press & Teukolsky (1972). */
  function iscoRadius(a) {
    const s = Math.abs(a);
    const z1 = 1 + Math.cbrt(1 - s * s) * (Math.cbrt(1 + s) + Math.cbrt(1 - s));
    const z2 = Math.sqrt(3 * s * s + z1 * z1);
    const root = Math.sqrt(Math.max((3 - z1) * (3 + z1 + 2 * z2), 0));
    return a >= 0 ? 3 + z2 - root : 3 + z2 + root;
  }

  /** Órbita circular de fótons no equador (sentido +φ): r = 2M{1 + cos[⅔ arccos(−a/M)]}. */
  function photonOrbitRadius(a) {
    return 2 * (1 + Math.cos((2 / 3) * Math.acos(Math.max(-1, Math.min(1, -a)))));
  }

  /** Órbita circular marginalmente ligada (E = 1): r_mb = 2M − a + 2√(M(M − a)). */
  function marginallyBoundRadius(a) {
    return 2 - a + 2 * Math.sqrt(1 - a);
  }

  /** Extremos da região de fótons (órbitas esféricas): [r prógrado, r retrógrado]. */
  function photonRegion(a) {
    const s = Math.abs(a);
    return [photonOrbitRadius(s), photonOrbitRadius(-s)];
  }

  // ---------------------------------------------------------------------------
  // Órbitas circulares equatoriais (gás do disco)
  // ---------------------------------------------------------------------------

  /**
   * Órbita circular equatorial no sentido +φ (BPT 1972):
   *   Ω = 1/(r^{3/2} + a),  u^t = (r^{3/2} + a)/D,  E = (r^{3/2} − 2r^{1/2} + a)/D,
   *   L = (r² − 2a r^{1/2} + a²)/D,  D = r^{3/4} √(r^{3/2} − 3r^{1/2} + 2a).
   * Também devolve a velocidade medida pelo observador ZAMO local: v = (Ω − ω) ϖ / α.
   */
  function circularOrbit(r, a) {
    const sr = Math.sqrt(r);
    const r15 = r * sr;
    const q = r15 - 3 * sr + 2 * a;
    if (q <= 0) return null; // dentro da órbita de fótons: não existe órbita circular
    const D = Math.sqrt(r15) * Math.sqrt(q);
    const Omega = 1 / (r15 + a);
    const m = metric(r, Math.PI / 2, a);
    const v = (Omega - m.omega) * m.varpi / m.alpha;
    return {
      Omega,
      ut: (r15 + a) / D,
      E: (r15 - 2 * sr + a) / D,
      L: (r * r - 2 * a * sr + a * a) / D,
      v,
      gamma: 1 / Math.sqrt(1 - v * v),
    };
  }

  /**
   * Fator de deslocamento espectral g = E_obs/E_em de um fóton (E∞ = 1, p_φ = b, p_r) emitido
   * pelo gás do disco no raio r do plano equatorial: −p·u com p_μ = (−1, p_r, 0, b).
   * Fora do ISCO o gás orbita em círculo (u^μ = u^t(1, 0, 0, Ω)); dentro, mergulha com E e L
   * do ISCO. `Eobs` é a energia medida pela câmera (1 para um observador estático no infinito).
   */
  function diskRedshift(r, a, b, pr, Eobs = 1) {
    const rI = iscoRadius(a);
    let Eem;
    if (r >= rI) {
      const o = circularOrbit(r, a);
      Eem = o.ut * (1 - o.Omega * b);
    } else {
      const isco = circularOrbit(rI, a);
      const u = plungingVelocity(r, a, isco.E, isco.L);
      Eem = u.ut - pr * u.ur - b * u.uphi;
    }
    return Eobs / Eem;
  }

  /** Eficiência radiativa do disco fino: η = 1 − E_ISCO. */
  function radiativeEfficiency(a) {
    return 1 - circularOrbit(iscoRadius(a), a).E;
  }

  /**
   * Quadrivelocidade do gás que mergulha a partir do ISCO (geodésica equatorial com
   * E e L do ISCO). Devolve componentes contravariantes u^t, u^r (< 0) e u^φ.
   */
  function plungingVelocity(r, a, E, L) {
    const D = r * r - 2 * r + a * a;
    const ut = ((r * r + a * a + 2 * a * a / r) * E - (2 * a / r) * L) / D;
    const uphi = ((1 - 2 / r) * L + (2 * a / r) * E) / D;
    const X = E * (r * r + a * a) - a * L;
    const R = X * X - D * (r * r + (L - a * E) * (L - a * E));
    const ur = -Math.sqrt(Math.max(R, 0)) / (r * r);
    return { ut, ur, uphi };
  }

  // ---------------------------------------------------------------------------
  // Métrica e referencial ZAMO (observador de momento angular nulo)
  // ---------------------------------------------------------------------------

  /**
   * Grandezas da métrica de Kerr em (r, θ):
   *   Σ = r² + a²cos²θ,  Δ = r² − 2r + a²,  A = (r² + a²)² − a²Δ sin²θ,
   *   α = √(ΣΔ/A) (lapso),  ω = 2ar/A (arrasto de referenciais),  ϖ = √(A/Σ) sinθ.
   */
  function metric(r, theta, a) {
    const s = Math.sin(theta), c = Math.cos(theta);
    const Sigma = r * r + a * a * c * c;
    const Delta = r * r - 2 * r + a * a;
    const A = (r * r + a * a) ** 2 - a * a * Delta * s * s;
    return {
      Sigma, Delta, A,
      alpha: Math.sqrt(Sigma * Delta / A),
      omega: 2 * a * r / A,
      varpi: Math.sqrt(A / Sigma) * s,
      rho: Math.sqrt(Sigma),
      sqrtDelta: Math.sqrt(Delta),
    };
  }

  /**
   * Converte a direção de propagação de um fóton no referencial ZAMO, n = (n_r̂, n_θ̂, n_φ̂),
   * em momentos covariantes de Boyer–Lindquist normalizados por E∞ = −p_t = 1
   * (James et al. 2015, "Gravitational lensing by spinning black holes", ap. A):
   *   E_F = 1/(α + ωϖ n_φ),  p_r = E_F ρ n_r/√Δ,  p_θ = E_F ρ n_θ,  b = p_φ = E_F ϖ n_φ.
   * E_F é a energia medida pelo ZAMO para um fóton com energia no infinito igual a 1.
   */
  function photonFromZamo(n, m) {
    const EF = 1 / (m.alpha + m.omega * m.varpi * n[2]);
    return {
      EF,
      pr: EF * m.rho * n[0] / m.sqrtDelta,
      pth: EF * m.rho * n[1],
      b: EF * m.varpi * n[2],
    };
  }

  /** Operação inversa de photonFromZamo: momentos → direção no referencial ZAMO. */
  function zamoFromPhoton(pr, pth, b, m) {
    const EF = (1 - m.omega * b) / m.alpha;
    return {
      EF,
      n: [m.sqrtDelta * pr / (m.rho * EF), pth / (m.rho * EF), b / (m.varpi * EF)],
    };
  }

  // ---------------------------------------------------------------------------
  // Aberração relativística (câmera em movimento em relação ao ZAMO)
  // ---------------------------------------------------------------------------

  /**
   * Fóton com direção nc no referencial da câmera, que se move com velocidade v (vetor 3D,
   * |v| < 1) em relação ao ZAMO. Devolve a direção n no ZAMO e D = E_ZAMO/E_câmera.
   */
  function boostCamToZamo(nc, v) {
    const vv = Math.hypot(v[0], v[1], v[2]);
    if (vv < 1e-9) return { n: nc.slice(), D: 1 };
    const vh = v.map(x => x / vv);
    const gam = 1 / Math.sqrt(1 - vv * vv);
    const nv = nc[0] * vh[0] + nc[1] * vh[1] + nc[2] * vh[2];
    const D = gam * (1 + vv * nv);
    const k = (gam - 1) * nv + gam * vv;
    return { n: nc.map((x, i) => (x + k * vh[i]) / D), D };
  }

  /** Inverso de boostCamToZamo. Devolve a direção na câmera e D = E_ZAMO/E_câmera. */
  function boostZamoToCam(n, v) {
    const vv = Math.hypot(v[0], v[1], v[2]);
    if (vv < 1e-9) return { nc: n.slice(), D: 1 };
    const vh = v.map(x => x / vv);
    const gam = 1 / Math.sqrt(1 - vv * vv);
    const nv = n[0] * vh[0] + n[1] * vh[1] + n[2] * vh[2];
    const Dinv = gam * (1 - vv * nv); // E_câmera/E_ZAMO
    const k = (gam - 1) * nv - gam * vv;
    return { nc: n.map((x, i) => (x + k * vh[i]) / Dinv), D: 1 / Dinv };
  }

  // ---------------------------------------------------------------------------
  // Geodésicas nulas — formulação Hamiltoniana no tempo de Mino
  // ---------------------------------------------------------------------------
  //
  // Com E = −p_t = 1, b = p_φ (parâmetro de impacto axial), P = r² + a² − ab e a constante
  // de Carter Q = p_θ² + cos²θ (b²/sin²θ − a²), o vínculo nulo separa em
  //   (Δ p_r)² = R(r) = P² − Δ[Q + (b − a)²]      e      (dθ/dσ)² = Θ(θ).
  // No tempo de Mino σ (dλ = Σ dσ) as equações de r e θ DESACOPLAM (nenhuma depende de Σ).
  //
  // Para θ usamos u = cos θ: (du/dσ)² = Q − (Q + b² − a²)u² − a²u⁴, cuja forma de 2ª ordem
  //   d²u/dσ² = −(Q + b² − a²) u − 2a² u³
  // é um oscilador anarmônico SEM singularidade nos polos (a forma em θ tem o termo
  // b²/sin³θ, que fica rígido perto do eixo e faz o RK4 divergir). Sistema integrado:
  //   dr/dσ   = Δ p_r
  //   dp_r/dσ = −(r − 1)(p_r² + P²/Δ²) + 2rP/Δ
  //   du/dσ   = w
  //   dw/dσ   = −(Q + b² − a²) u − 2a² u³
  //   dφ/dσ   = b/(1 − u²) − a + aP/Δ
  //   dt/dσ   = a(b − a(1 − u²)) + (r² + a²)P/Δ
  // Integramos para TRÁS no tempo (σ decrescente): o raio sai da câmera e volta até a fonte.
  //
  // Passagem pelo polo: o termo b/(1 − u²) de dφ/dσ gira φ de ~π numa escala angular
  // d = |b|/ω (ω = √(Q + b² + a²)) quando o raio passa perto do eixo — rápido demais para
  // qualquer passo razoável se b ≈ 0. Por isso φ é separado em parte suave (RK4) e parte
  // "polar" φ_b. Dentro do capuz polar (sin θ < S0) o incremento de φ_b em cada passo é
  // calculado analiticamente: perto do polo a trajetória é quase reta no plano tangente, e
  // o ângulo varrido a partir do ponto de maior aproximação é χ(s) = arccos(d/s), s = sin θ.

  /** Derivadas no tempo de Mino. y = [r, u, p_r, w]; devolve [ṙ, u̇, ṗ_r, ẇ, φ̇_suave, ṫ, φ̇_polar]. */
  function derivs(y, b, a, Q) {
    const r = y[0], u = y[1], pr = y[2], w = y[3];
    const s2 = Math.max(1 - u * u, 1e-12);
    const Delta = r * r - 2 * r + a * a;
    const P = r * r + a * a - a * b;
    const PD = P / Delta;
    return [
      Delta * pr,
      w,
      -(r - 1) * (pr * pr + PD * PD) + 2 * r * PD,
      -(Q + b * b - a * a) * u - 2 * a * a * u * u * u,
      -a + a * PD,
      a * (b - a * s2) + (r * r + a * a) * PD,
      b / s2,
    ];
  }

  /** Raio do capuz polar onde o giro de φ é tratado analiticamente (s = sin θ). */
  const POLAR_CAP = 0.03;

  /**
   * Incremento analítico de φ_b num passo que toca o capuz polar.
   * s1, s2: sin θ no início e no fim; crossed: passou pelo ponto de maior aproximação
   * (w = du/dσ trocou de sinal); d = |b|/ω; sgn = sinal de b·h.
   */
  function polarSwing(s1, s2, crossed, d, sgn) {
    const chi = s => Math.acos(Math.min(d / Math.max(s, 1e-30), 1));
    return sgn * (crossed ? chi(s1) + chi(s2) : Math.abs(chi(s1) - chi(s2)));
  }

  /** Um passo de RK4 clássico. Estado: y (4 componentes) + q = [φ_suave, t, φ_polar]. */
  function rk4(y, q, h, b, a, Q, k1) {
    k1 = k1 || derivs(y, b, a, Q);
    const y2 = y.map((v, i) => v + 0.5 * h * k1[i]);
    const k2 = derivs(y2, b, a, Q);
    const y3 = y.map((v, i) => v + 0.5 * h * k2[i]);
    const k3 = derivs(y3, b, a, Q);
    const y4 = y.map((v, i) => v + h * k3[i]);
    const k4 = derivs(y4, b, a, Q);
    const f = i => (k1[i] + 2 * k2[i] + 2 * k3[i] + k4[i]) * h / 6;
    return {
      y: [y[0] + f(0), y[1] + f(1), y[2] + f(2), y[3] + f(3)],
      q: [q[0] + f(4), q[1] + f(5), q[2] + f(6)],
    };
  }

  /**
   * Passo adaptativo |h| (tempo de Mino). Taxas características:
   *   ṙ/r              — variação de ln r (passos geométricos longe do buraco);
   *   ω/max(s, 0,25)   — oscilação em u (ω = √(Q + b² + a²)), mais fina perto dos polos;
   *   |b|/max(s², S0²) — giro em φ fora do capuz polar (dentro dele o giro é analítico).
   * Cada grandeza muda no máximo ~eps por passo. Além disso nunca andamos mais que
   * metade da distância restante até o horizonte.
   */
  function stepSize(y, k, b, eps, rPlus, omegaU) {
    const s2 = Math.max(1 - y[1] * y[1], 0);
    const s = Math.sqrt(s2);
    const rate = Math.hypot(k[0] / y[0], omegaU / Math.max(s, 0.25), b / Math.max(s2, POLAR_CAP * POLAR_CAP));
    let h = eps / Math.max(rate, 1e-6);
    h = Math.min(h, 0.5 * (y[0] - rPlus) / Math.max(Math.abs(k[0]), 1e-9));
    return h;
  }

  /** Raio abaixo do qual um raio que segue para dentro certamente é capturado. */
  function captureRadius(a) {
    const rp = horizons(a).rPlus;
    const rph = photonRegion(a)[0];
    return rp + Math.max(1e-3, Math.min(0.03, 0.3 * (rph - rp)));
  }

  /** Constante de Carter (E = 1) a partir de θ e p_θ: Q = p_θ² + cos²θ (b²/sin²θ − a²). */
  function carterQ(theta, pth, b, a) {
    const s = Math.sin(theta), c = Math.cos(theta);
    return pth * pth + c * c * (b * b / (s * s) - a * a);
  }

  /** Resíduos dos vínculos radial e polar (ambos devem ficar ≈ 0 na integração). */
  function constraints(y, b, a, Q) {
    const r = y[0], u = y[1];
    const Delta = r * r - 2 * r + a * a;
    const P = r * r + a * a - a * b;
    const R = P * P - Delta * (Q + (b - a) * (b - a));
    const U = Q - (Q + b * b - a * a) * u * u - a * a * u ** 4;
    const scale = Math.max(P * P, 1);
    return { radial: ((Delta * y[2]) ** 2 - R) / scale, polar: (y[3] * y[3] - U) / Math.max(Q + b * b + a * a, 1e-9) };
  }

  /** Direção cartesiana (z = eixo de spin) de um vetor dado em componentes (r̂, θ̂, φ̂). */
  function sphericalToCartesian(theta, phi, v) {
    const st = Math.sin(theta), ct = Math.cos(theta), sp = Math.sin(phi), cp = Math.cos(phi);
    return [
      v[0] * st * cp + v[1] * ct * cp - v[2] * sp,
      v[0] * st * sp + v[1] * ct * sp + v[2] * cp,
      v[0] * ct - v[1] * st,
    ];
  }

  /**
   * Direção (cartesiana, z = eixo) do movimento do raio traçado, a partir do estado e das
   * derivadas: x = r sinθ cosφ, y = r sinθ sinφ, z = r u. Como integramos com h < 0, o
   * sentido do raio traçado é −(derivadas): é de lá que a luz veio no céu.
   */
  function travelDirection(y, phi, k) {
    const r = y[0], u = y[1];
    const s = Math.sqrt(Math.max(1 - u * u, 1e-14));
    const ds = -u * k[1] / s;
    const cp = Math.cos(phi), sp = Math.sin(phi);
    const dphi = k[4] + k[6];
    const dx = k[0] * s * cp + r * ds * cp - r * s * sp * dphi;
    const dy = k[0] * s * sp + r * ds * sp + r * s * cp * dphi;
    const dz = k[0] * u + r * k[1];
    const n = Math.hypot(dx, dy, dz);
    return [-dx / n, -dy / n, -dz / n];
  }

  /**
   * Raio de escape. Em Boyer–Lindquist a direção da velocidade coordenada já incorpora quase
   * toda a curvatura: o desvio que falta até o infinito é O(M b³/r⁴) (e não O(M b/r²), que
   * valeria em coordenadas euclidianas). Medido: parar em max(2 r_câmera, 80 M) em vez de 150 M
   * poupa ~10% dos passos com erro de direção mediano 0,007° (p99 0,02°), bem abaixo de 1 pixel.
   */
  function escapeRadius(rObs) {
    return Math.max(2 * rObs, 80);
  }

  /**
   * Integrador de referência (equivalente ao shader). Parâmetros:
   *   a, rObs, thObs, phObs, nCam (direção de VISÃO na câmera, componentes r̂ θ̂ φ̂),
   *   vCam (velocidade da câmera em relação ao ZAMO), eps, maxSteps, rEsc.
   * Registra todos os cruzamentos do plano equatorial (para o disco).
   */
  function traceRay(opts) {
    const a = opts.a;
    const eps = opts.eps ?? 0.05;
    const maxSteps = opts.maxSteps ?? 20000;
    const rEsc = opts.rEsc ?? escapeRadius(opts.rObs);
    const rPlus = horizons(a).rPlus;
    const rCap = captureRadius(a);
    const m = metric(opts.rObs, opts.thObs, a);
    const d = opts.nCam;
    const boost = boostCamToZamo([-d[0], -d[1], -d[2]], opts.vCam || [0, 0, 0]);
    const ph = photonFromZamo(boost.n, m);
    const b = ph.b;
    const Q = carterQ(opts.thObs, ph.pth, b, a);
    const omegaU = Math.sqrt(Math.max(Q + b * b + a * a, 1e-6));
    let y = [opts.rObs, Math.cos(opts.thObs), ph.pr, -Math.sin(opts.thObs) * ph.pth];
    let q = [opts.phObs ?? 0, 0, 0];
    const dPolar = Math.abs(b) / omegaU;
    const out = { b, Q, EF: ph.EF, Ecam: ph.EF / boost.D, crossings: [], steps: 0, c0: constraints(y, b, a, Q) };
    let status = 'maxsteps';
    for (let i = 0; i < maxSteps; i++) {
      const k = derivs(y, b, a, Q);
      const h = -stepSize(y, k, b, eps, rPlus, omegaU);
      const prev = { y, q };
      ({ y, q } = rk4(y, q, h, b, a, Q, k));
      out.steps++;
      const s1 = Math.sqrt(Math.max(1 - prev.y[1] ** 2, 0)), s2 = Math.sqrt(Math.max(1 - y[1] ** 2, 0));
      if (Math.min(s1, s2) < POLAR_CAP) {
        q[2] = prev.q[2] + polarSwing(s1, s2, prev.y[3] * y[3] < 0, dPolar, (b >= 0 ? 1 : -1) * Math.sign(h));
      }
      const u0 = prev.y[1], u1 = y[1];
      if (u0 * u1 < 0) {
        // Cruzou o plano equatorial: sub-passo RK4 interpolado + uma iteração de Newton (u = 0).
        let st = rk4(prev.y, prev.q, h * u0 / (u0 - u1), b, a, Q);
        if (Math.abs(st.y[3]) > 1e-9) {
          const dl = -st.y[1] / st.y[3];
          if (Math.abs(dl) < Math.abs(h)) st = rk4(st.y, st.q, dl, b, a, Q);
        }
        out.crossings.push({ r: st.y[0], u: st.y[1], phi: st.q[0] + st.q[2], t: st.q[1], pr: st.y[2], w: st.y[3] });
      }
      if (y[0] < rCap) { status = 'captured'; break; }
      if (y[0] > rEsc) { status = 'escaped'; break; }
    }
    out.status = status;
    out.y = y;
    out.phi = q[0] + q[2];
    out.phiPolar = q[2];
    out.t = q[1];
    out.c1 = constraints(y, b, a, Q);
    if (status === 'escaped') out.dir = travelDirection(y, q[0] + q[2], derivs(y, b, a, Q));
    return out;
  }

  // ---------------------------------------------------------------------------
  // Disco de Novikov–Thorne (fluxo de Page & Thorne 1974)
  // ---------------------------------------------------------------------------

  /**
   * Fluxo emitido pela face do disco (por unidade de área própria, no referencial do gás):
   *   F(r) = (3Ṁ / 8πM²) · B(x) / [x⁴ (x³ − 3x + 2a)],  x = √(r/M),
   *   B(x) = x − x₀ − (3/2) a ln(x/x₀) − Σᵢ Cᵢ ln[(x − xᵢ)/(x₀ − xᵢ)],
   *   Cᵢ = 3(xᵢ − a)² / [xᵢ (xᵢ − xⱼ)(xᵢ − xₖ)],
   * com x₀ = √r_ISCO e xᵢ as raízes de x³ − 3x + 2a = 0. F = 0 no ISCO (torque nulo).
   * Aqui devolvemos o fator adimensional f(r) = B/[x⁴(x³ − 3x + 2a)] (F = 3Ṁf/8π).
   */
  function novikovThorne(a) {
    const rIn = iscoRadius(a);
    const x0 = Math.sqrt(rIn);
    const ac = Math.acos(Math.max(-1, Math.min(1, a)));
    const xs = [
      2 * Math.cos(ac / 3 - Math.PI / 3),
      2 * Math.cos(ac / 3 + Math.PI / 3),
      -2 * Math.cos(ac / 3),
    ];
    const C = xs.map((xi, i) => {
      const [xj, xk] = xs.filter((_, j) => j !== i);
      if (Math.abs(xi) < 1e-9) return 0; // limite a → 0: termo se anula
      return 3 * (xi - a) ** 2 / (xi * (xi - xj) * (xi - xk));
    });
    const f = r => {
      if (r <= rIn) return 0;
      const x = Math.sqrt(r);
      let B = x - x0 - 1.5 * a * Math.log(x / x0);
      for (let i = 0; i < 3; i++) {
        if (C[i] !== 0) B -= C[i] * Math.log((x - xs[i]) / (x0 - xs[i]));
      }
      return B / (x ** 4 * (x ** 3 - 3 * x + 2 * a));
    };
    // Máximo do fluxo: busca pela seção áurea em ln r (a função é unimodal)
    let lo = Math.log(rIn), hi = Math.log(rIn * 40);
    const gr = (Math.sqrt(5) - 1) / 2;
    for (let it = 0; it < 80; it++) {
      const m1 = hi - gr * (hi - lo), m2 = lo + gr * (hi - lo);
      if (f(Math.exp(m1)) < f(Math.exp(m2))) lo = m1; else hi = m2;
    }
    const rPeak = Math.exp(0.5 * (lo + hi));
    return { rIn, x0, roots: xs, C, f, rPeak, fPeak: f(rPeak) };
  }

  /**
   * Mesma grandeza f(r) calculada pela forma integral de Page & Thorne (1974):
   *   F = Ṁ/(4π r) · (−dΩ/dr)/(E − ΩL)² · ∫_{r_in}^{r} (E − ΩL) (dL/dr) dr
   * (usada nos testes para validar a forma fechada acima de modo independente).
   */
  function pageThorneIntegral(r, a, n = 4000) {
    const rIn = iscoRadius(a);
    if (r <= rIn) return 0;
    const h = 1e-6;
    const dL = rr => (circularOrbit(rr + h, a).L - circularOrbit(rr - h, a).L) / (2 * h);
    const g = rr => { const o = circularOrbit(rr, a); return (o.E - o.Omega * o.L) * dL(rr); };
    // Simpson composto em r
    let sum = 0;
    const N = n % 2 ? n + 1 : n;
    const dr = (r - rIn) / N;
    for (let i = 0; i <= N; i++) {
      const w = i === 0 || i === N ? 1 : (i % 2 ? 4 : 2);
      sum += w * g(rIn + i * dr + (i === 0 ? 1e-9 : 0));
    }
    sum *= dr / 3;
    const o = circularOrbit(r, a);
    const dOm = (circularOrbit(r + h, a).Omega - circularOrbit(r - h, a).Omega) / (2 * h);
    const F = (1 / (4 * Math.PI * r)) * (-dOm) / (o.E - o.Omega * o.L) ** 2 * sum;
    return F / (3 / (8 * Math.PI)); // mesma normalização de novikovThorne().f
  }

  // ---------------------------------------------------------------------------
  // Sombra: curva crítica (órbitas esféricas de fótons)
  // ---------------------------------------------------------------------------

  /**
   * Constantes de movimento das órbitas esféricas de fótons de raio r (Bardeen 1973):
   *   ξ = L/E = [M(r² − a²) − rΔ] / [a(r − M)],
   *   η = Q/E² = r³[4MΔ − r(r − M)²] / [a²(r − M)²].
   */
  function sphericalPhotonOrbit(r, a) {
    const D = r * r - 2 * r + a * a;
    return {
      xi: ((r * r - a * a) - r * D) / (a * (r - 1)),
      eta: r ** 3 * (4 * D - r * (r - 1) ** 2) / (a * a * (r - 1) ** 2),
    };
  }

  /**
   * Contorno da sombra visto por uma câmera em (rObs, thObs), com velocidade vCam em relação
   * ao ZAMO. Devolve uma lista fechada de direções de visão (componentes r̂, θ̂, φ̂ no
   * referencial da câmera). É exato para distância finita: cada ponto é a direção de chegada
   * de um fóton que escapa assintoticamente de uma órbita esférica instável.
   */
  function shadowCurve(a, rObs, thObs, vCam = [0, 0, 0], N = 360) {
    const m = metric(rObs, thObs, a);
    const toView = n => {
      const { nc } = boostZamoToCam(n, vCam);
      return [-nc[0], -nc[1], -nc[2]];
    };
    if (Math.abs(a) < 1e-4) {
      // Schwarzschild: fótons críticos têm b_crit = 3√3 M em todas as direções.
      const bc = 3 * Math.sqrt(3);
      const pts = [];
      for (let i = 0; i <= N; i++) {
        const psi = (2 * Math.PI * i) / N;
        const bphi = bc * Math.cos(psi), bth = bc * Math.sin(psi); // componentes do momento angular
        const R = (rObs * rObs) ** 2 - m.Delta * bc * bc;
        const pr = Math.sqrt(Math.max(R, 0)) / m.Delta;
        const z = zamoFromPhoton(pr, bth, bphi * Math.sin(thObs), m);
        pts.push(toView(z.n));
      }
      return pts;
    }
    const [r1, r2] = photonRegion(a);
    const cot = Math.cos(thObs) / Math.sin(thObs);
    const cos2 = Math.cos(thObs) ** 2;
    const theta = rp => {
      const { xi, eta } = sphericalPhotonOrbit(rp, a);
      return eta + a * a * cos2 - xi * xi * cot * cot;
    };
    // Intervalo de r_p em que o fóton crítico alcança o observador (Θ(θ_obs) ≥ 0)
    const M = 4000;
    let lo = null, hi = null;
    for (let i = 0; i <= M; i++) {
      const rp = r1 + (r2 - r1) * i / M;
      if (theta(rp) >= 0) { if (lo === null) lo = i; hi = i; }
    }
    if (lo === null) return [];
    const bisect = (ra, rb) => { // ra: Θ<0, rb: Θ≥0
      for (let k = 0; k < 60; k++) {
        const mid = 0.5 * (ra + rb);
        if (theta(mid) >= 0) rb = mid; else ra = mid;
      }
      return rb;
    };
    const rA = lo > 0 ? bisect(r1 + (r2 - r1) * (lo - 1) / M, r1 + (r2 - r1) * lo / M) : r1;
    const rB = hi < M ? bisect(r1 + (r2 - r1) * (hi + 1) / M, r1 + (r2 - r1) * hi / M) : r2;
    const upper = [], lower = [];
    for (let i = 0; i <= N; i++) {
      // espaçamento em cosseno concentra pontos perto das pontas (onde a curva vira)
      const u = 0.5 - 0.5 * Math.cos(Math.PI * i / N);
      const rp = rA + (rB - rA) * u;
      const { xi, eta } = sphericalPhotonOrbit(rp, a);
      const Th = Math.max(theta(rp), 0);
      const R = (rObs * rObs + a * a - a * xi) ** 2 - m.Delta * (eta + (xi - a) ** 2);
      const pr = Math.sqrt(Math.max(R, 0)) / m.Delta;
      const zu = zamoFromPhoton(pr, Math.sqrt(Th), xi, m);
      const zl = zamoFromPhoton(pr, -Math.sqrt(Th), xi, m);
      upper.push(toView(zu.n));
      lower.push(toView(zl.n));
    }
    return upper.concat(lower.reverse());
  }

  /**
   * Sombra para um observador no infinito com inclinação i (coordenadas celestes de
   * Bardeen, em unidades de M): α = −ξ/sin i, β = ±√(η + a²cos²i − ξ²cot²i).
   * Devolve diâmetros horizontal e vertical e o diâmetro equivalente por área.
   */
  function shadowAtInfinity(a, incl, N = 2000) {
    if (Math.abs(a) < 1e-4) {
      const d = 2 * Math.sqrt(27);
      return { width: d, height: d, areaDiameter: d, xMin: -d / 2, xMax: d / 2 };
    }
    const si = Math.max(Math.sin(incl), 1e-4), ci = Math.cos(incl);
    const [r1, r2] = photonRegion(a);
    const pts = [];
    for (let i = 0; i <= N; i++) {
      const rp = r1 + (r2 - r1) * i / N;
      const { xi, eta } = sphericalPhotonOrbit(rp, a);
      const b2 = eta + a * a * ci * ci - xi * xi * (ci / si) ** 2;
      if (b2 >= 0) pts.push([-xi / si, Math.sqrt(b2)]);
    }
    if (pts.length < 2) return null;
    let xMin = Infinity, xMax = -Infinity, yMax = 0, area = 0;
    for (const [x, y] of pts) { xMin = Math.min(xMin, x); xMax = Math.max(xMax, x); yMax = Math.max(yMax, y); }
    for (let i = 1; i < pts.length; i++) {
      area += 2 * 0.5 * (pts[i][1] + pts[i - 1][1]) * Math.abs(pts[i][0] - pts[i - 1][0]);
    }
    return { width: xMax - xMin, height: 2 * yMax, areaDiameter: 2 * Math.sqrt(area / Math.PI), xMin, xMax };
  }

  // ---------------------------------------------------------------------------
  // Grandezas físicas em unidades do SI para uma massa e taxa de acreção dadas
  // ---------------------------------------------------------------------------

  /**
   * @param {object} o  { a, massSolar, eddington (L/L_Edd), distancePc, inclination (rad) }
   */
  function physical(o) {
    const a = clampSpin(o.a);
    const M = o.massSolar * SI.Msun;
    const GM = o.massSolar * SI.GMsun;
    const rg = GM / (SI.c * SI.c);     // 1 M em metros
    const tg = GM / SI.c ** 3;         // 1 M em segundos
    const { rPlus, rMinus } = horizons(a);
    const rIsco = iscoRadius(a);
    const rIscoRetro = iscoRadius(-Math.abs(a) || -0);
    const rIscoPro = iscoRadius(Math.abs(a));
    const [rPhPro, rPhRetro] = photonRegion(a);
    const isco = circularOrbit(rIsco, a);
    const eta = 1 - isco.E;
    const LEdd = 4 * Math.PI * GM * SI.mp * SI.c / SI.sigmaT;          // W
    const L = (o.eddington ?? 0.1) * LEdd;
    const Mdot = L / (eta * SI.c * SI.c);                                // kg/s
    const nt = novikovThorne(a);
    // F = 3Ṁ c⁶ f / (8π G² M²)  →  T = (F/σ)^{1/4}
    const Fmax = 3 * Mdot * SI.c ** 6 * nt.fPeak / (8 * Math.PI * GM * GM);
    const Tmax = Math.pow(Fmax / SI.sigmaSB, 0.25);
    const area = 4 * Math.PI * (rPlus * rPlus + a * a) * rg * rg;       // m²
    const S = SI.kB * area * SI.c ** 3 / (4 * SI.G * SI.hbar);           // J/K
    const TH = SI.hbar * SI.c ** 3 / (SI.G * M * SI.kB) * (rPlus - rMinus) / (4 * Math.PI * (rPlus * rPlus + a * a));
    const OmegaH = a / (rPlus * rPlus + a * a) / tg;                    // rad/s
    const Mirr = Math.sqrt((rPlus * rPlus + a * a) / 4);                // em unidades de M
    // Tempo de evaporação de Hawking (Schwarzschild, só fótons): t = 5120 π G² M³ / (ħ c⁴)
    const tEvap = 5120 * Math.PI * SI.G ** 2 * M ** 3 / (SI.hbar * SI.c ** 4);
    const sh = shadowAtInfinity(a, o.inclination ?? Math.PI / 2);
    const D = (o.distancePc ?? 1e4) * SI.pc;
    const toMicroArcsec = len => len * rg / D * (180 / Math.PI) * 3600e6;
    return {
      a, rg, tg, rPlus, rMinus, rIsco, rIscoPro, rIscoRetro, rPhPro, rPhRetro,
      rErgoEq: ergosphereRadius(a, Math.PI / 2),
      rMb: marginallyBoundRadius(a),
      eta, EIsco: isco.E, LIsco: isco.L, vIsco: isco.v,
      periodIsco: 2 * Math.PI / isco.Omega * tg,
      LEdd, L, Mdot, MdotSolarPerYear: Mdot * SI.year / SI.Msun,
      Tmax, rTmax: nt.rPeak,
      TH, area, S, SoverKB: S / SI.kB, OmegaH, fH: OmegaH / (2 * Math.PI),
      Mirr, Erot: 1 - Mirr, tEvapYears: tEvap / SI.year,
      shadow: sh, shadowMicroArcsec: sh ? toMicroArcsec(sh.areaDiameter) : NaN,
      density: M / (4 / 3 * Math.PI * (2 * rg) ** 3), // densidade "média" dentro de r_s
      tidalAtHorizon: 2 * GM / (rPlus * rg) ** 3,    // aceleração de maré por metro (s⁻²)
    };
  }

  return {
    SI, MAX_SPIN, clampSpin,
    horizons, ergosphereRadius, iscoRadius, photonOrbitRadius, photonRegion, marginallyBoundRadius,
    circularOrbit, radiativeEfficiency, plungingVelocity, diskRedshift,
    metric, photonFromZamo, zamoFromPhoton, boostCamToZamo, boostZamoToCam,
    derivs, rk4, stepSize, polarSwing, POLAR_CAP, captureRadius, escapeRadius, carterQ, constraints, sphericalToCartesian, travelDirection, traceRay,
    novikovThorne, pageThorneIntegral,
    sphericalPhotonOrbit, shadowCurve, shadowAtInfinity,
    physical,
  };
})();

if (typeof module !== 'undefined' && module.exports) module.exports = Kerr;
