/*
 * scene.js — Converte os parâmetros da interface em uniformes do shader e em grandezas
 * derivadas (ISCO, horizonte, constantes do fluxo de Novikov–Thorne, referencial ZAMO da
 * câmera…). Toda a física "por quadro" fica aqui, em JS, e o shader recebe só números.
 */
const Scene = (() => {
  'use strict';

  const FLAGS = { disk: 1, doppler: 2, gravz: 4, plunge: 8, skyShift: 16 };
  const SKY = { none: 0, stars: 1, grid: 2 };
  const VIEW = { real: 0, g: 1, order: 2, steps: 3, skydir: 4 };
  const TONEMAP = { agx: 0, aces: 1, reinhard: 2, linear: 3 };
  // Exposição embutida: com 0 EV o disco a T_pico (g = 1) fica bem exposto após o AgX
  const BASE_EXPOSURE = 1.0;

  // Base da câmera no referencial ZAMO (componentes r̂, θ̂, φ̂): olha para o centro (−r̂),
  // "cima" aponta para o norte (−θ̂) e "direita" é +φ̂ (sentido de rotação do disco).
  const CAM_F = [-1, 0, 0], CAM_R = [0, 0, 1], CAM_U = [0, -1, 0];

  let ntCache = { a: NaN, nt: null };
  let lumCache = { T: NaN, v: 0 };

  function derived(P) {
    const a = Kerr.clampSpin(P.spin);
    const th = (90 - P.elev) * DEG;
    const { rPlus } = Kerr.horizons(a);
    const rIsco = Kerr.iscoRadius(a);
    const isco = Kerr.circularOrbit(rIsco, a);
    if (ntCache.a !== a) ntCache = { a, nt: Kerr.novikovThorne(a) };
    return { a, th, rPlus, rIsco, isco, nt: ntCache.nt };
  }

  /** Uniformes do traçado. `time` é o tempo coordenado (M) e `q` a configuração de qualidade. */
  function traceUniforms(P, time, q, center = [0.5, 0.5]) {
    const D = derived(P);
    const { a, th, nt } = D;
    const rObs = Math.max(P.dist, D.rPlus + 1.5);
    const m = Kerr.metric(rObs, th, a);
    if (lumCache.T !== P.tPeak) lumCache = { T: P.tPeak, v: Math.log2(BlackbodyColor.relativeLuminance(P.tPeak)) };
    let flags = 0;
    for (const k in FLAGS) if (P[k]) flags |= FLAGS[k];
    return {
      uTanHalf: Math.tan(P.fov * DEG / 2),
      uCenter: center,
      uCamF: CAM_F, uCamR: CAM_R, uCamU: CAM_U,
      uCamPos: [rObs, th, P.azim * DEG],
      uCamTrig: [Math.cos(th), Math.sin(th)],
      uZamo: [m.alpha, m.omega, m.varpi, m.rho],
      uSqrtDelta: m.sqrtDelta,
      uCamVel: [0, 0, P.camVel],
      uSpin: a,
      uRh: D.rPlus,
      uRcap: Kerr.captureRadius(a),
      uREsc: Kerr.escapeRadius(rObs),
      uEps: q.eps,
      uMaxSteps: q.maxSteps,
      uRisco: D.rIsco,
      uIscoEL: [D.isco.E, D.isco.L],
      uRout: Math.max(P.rOut, D.rIsco + 0.5),
      uProfile: P.profile === 'art' ? 1 : 0,
      uNT0: [nt.x0, nt.C[0], nt.C[1], nt.C[2]],
      uNT1: [nt.roots[0], nt.roots[1], nt.roots[2], nt.fPeak],
      uTPeak: P.tPeak,
      uLogYNorm: lumCache.v,
      uTurb: P.turb,
      uOpacity: P.opacity,
      uOctaves: q.octaves,
      uTime: time,
      uFlowPeriod: Math.PI * (Math.pow(D.rIsco, 1.5) + a),
      // ponto quente: raio em múltiplos do ISCO, Ω kepleriana exata de Kerr nesse raio
      uSpot: P.hotspot ? (() => {
        const rs = Math.min(P.spotRadius * D.rIsco, Math.max(P.rOut, D.rIsco + 0.5) * 0.9);
        return [1, rs, 1 / (Math.pow(rs, 1.5) + a), 0];
      })() : [0, 0, 0, 0],
      uSky: SKY[P.sky] ?? 1,
      uSkyBright: P.skyBright,
      uFlags: flags,
      uView: VIEW[P.view] ?? 0,
    };
  }

  function postUniforms(P) {
    return {
      exposure: P.exposure + BASE_EXPOSURE,
      bloom: P.bloom * 0.5,
      vignette: P.vignette,
      saturation: P.saturation,
      tonemap: TONEMAP[P.tonemap] ?? 0,
      diag: P.view !== 'real' ? 1 : 0,
    };
  }

  /** Velocidade (medida pelo ZAMO) de uma órbita circular equatorial no raio da câmera. */
  function keplerSpeed(P) {
    const a = Kerr.clampSpin(P.spin);
    const o = Kerr.circularOrbit(P.dist, a);
    return o ? Math.min(o.v, 0.95) : 0.95;
  }

  /**
   * Contorno teórico da sombra projetado na tela (pixels CSS). Usa a mesma projeção de
   * perspectiva do shader: p = (x, y)/(tan(FOV/2)), escala = metade da menor dimensão.
   */
  function shadowOverlay(P, w, h, center = [0.5, 0.5]) {
    const a = Kerr.clampSpin(P.spin);
    const th = (90 - P.elev) * DEG;
    const D = derived(P);
    const rObs = Math.max(P.dist, D.rPlus + 1.5);
    const pts = Kerr.shadowCurve(a, rObs, th, [0, 0, P.camVel], 240);
    const tanHalf = Math.tan(P.fov * DEG / 2);
    const s = 0.5 * Math.min(w, h);
    const out = [];
    for (const d of pts) {
      const z = -d[0]; // componente ao longo da frente (−r̂)
      if (z <= 1e-6) continue;
      const x = d[2] / z / tanHalf, y = -d[1] / z / tanHalf;
      out.push([center[0] * w + x * s, (1 - center[1]) * h - y * s]);
    }
    return out;
  }

  /** Dados físicos para o painel, combinando a geometria (em M) com a escala escolhida. */
  function physicalData(P) {
    return Kerr.physical({
      a: P.spin, massSolar: P.massSolar, eddington: P.eddington,
      distancePc: P.distancePc, inclination: Math.abs(90 - P.elev) * DEG,
    });
  }

  return { traceUniforms, postUniforms, keplerSpeed, shadowOverlay, physicalData, derived };
})();
