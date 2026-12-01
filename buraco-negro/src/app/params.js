/*
 * params.js — Esquema declarativo de TODOS os parâmetros do simulador.
 *
 * Cada parâmetro é descrito uma única vez (rótulo, faixa, formatação, ajuda e o que ele
 * afeta). As interfaces desktop e mobile constroem seus controles a partir deste esquema,
 * o estado é serializado na URL a partir dele e o controlador sabe se uma mudança exige
 * refazer o traçado ('trace') ou só recompor a imagem ('post').
 */
const Fmt = (() => {
  const SUP = { '-': '⁻', 0: '⁰', 1: '¹', 2: '²', 3: '³', 4: '⁴', 5: '⁵', 6: '⁶', 7: '⁷', 8: '⁸', 9: '⁹' };
  const nf = new Map();
  const num = (v, d = 2) => {
    const key = d;
    if (!nf.has(key)) nf.set(key, new Intl.NumberFormat('pt-BR', { maximumFractionDigits: d, minimumFractionDigits: 0 }));
    return nf.get(key).format(v);
  };
  const fixed = (v, d) => v.toFixed(d).replace('.', ',').replace('-', '−');
  const sci = (v, d = 2) => {
    if (!isFinite(v)) return '—';
    if (v === 0) return '0';
    const e = Math.floor(Math.log10(Math.abs(v)));
    const m = v / Math.pow(10, e);
    const mant = fixed(m, d);
    return (mant === '1' || mant === fixed(1, d) ? '' : mant + ' × ') + '10' + String(e).split('').map(c => SUP[c]).join('');
  };
  const auto = (v, d = 3) => {
    const a = Math.abs(v);
    if (a !== 0 && (a >= 1e6 || a < 1e-3)) return sci(v, d - 1);
    return num(v, a >= 100 ? 0 : a >= 10 ? 1 : d - 1);
  };
  const length = m => {
    const a = Math.abs(m);
    if (a < 1) return auto(m * 100) + ' cm';
    if (a < 1e3) return auto(m) + ' m';
    if (a < 1e9) return auto(m / 1e3) + ' km';
    if (a < 1.496e14) return auto(m / 1.495978707e11) + ' UA';
    return auto(m / 9.4607e15) + ' anos-luz';
  };
  const time = s => {
    const a = Math.abs(s);
    if (a < 1e-6) return auto(s * 1e9) + ' ns';
    if (a < 1e-3) return auto(s * 1e6) + ' μs';
    if (a < 1) return auto(s * 1e3) + ' ms';
    if (a < 120) return auto(s) + ' s';
    if (a < 7200) return auto(s / 60) + ' min';
    if (a < 172800) return auto(s / 3600) + ' h';
    if (a < 3.15576e7 * 2) return auto(s / 86400) + ' dias';
    return auto(s / 3.15576e7) + ' anos';
  };
  return { num, fixed, sci, auto, length, time };
})();

const DEG = Math.PI / 180;

const GROUPS = [
  { id: 'camera', label: 'Câmera', icon: 'camera' },
  { id: 'bh', label: 'Buraco negro', icon: 'bh' },
  { id: 'disk', label: 'Disco de acreção', icon: 'disk' },
  { id: 'rel', label: 'Relatividade', icon: 'rel' },
  { id: 'sky', label: 'Céu', icon: 'sky' },
  { id: 'image', label: 'Imagem', icon: 'image' },
  { id: 'units', label: 'Escala física', icon: 'units' },
];

const PARAMS = [
  // ---- Câmera ----
  { id: 'dist', group: 'camera', label: 'Distância', type: 'range', min: 4, max: 150, step: 0.1, def: 32, log: true, affects: 'trace',
    fmt: v => Fmt.fixed(v, 1) + ' M', help: 'Distância da câmera ao centro, em unidades de M = GM/c² (metade do raio de Schwarzschild).' },
  { id: 'elev', group: 'camera', label: 'Elevação sobre o disco', type: 'range', min: -89, max: 89, step: 0.1, def: 8, affects: 'trace',
    fmt: v => Fmt.fixed(v, 1) + '°', help: 'Ângulo da câmera acima do plano do disco. 90° = olhando de cima, ao longo do eixo de rotação. A inclinação astronômica é 90° − elevação.' },
  { id: 'azim', group: 'camera', label: 'Azimute', type: 'range', min: -180, max: 180, step: 0.1, def: 0, affects: 'trace', wrap: true,
    fmt: v => Fmt.fixed(v, 1) + '°', help: 'Posição da câmera ao redor do eixo de rotação. Como Kerr é axissimétrico, só muda o céu de fundo e a textura do disco.' },
  { id: 'fov', group: 'camera', label: 'Campo de visão', type: 'range', min: 10, max: 120, step: 0.5, def: 48, affects: 'trace',
    fmt: v => Fmt.fixed(v, 0) + '°', help: 'Abertura da lente na menor dimensão da tela.' },
  { id: 'camVel', group: 'camera', label: 'Velocidade da câmera (v/c)', type: 'range', min: -0.95, max: 0.95, step: 0.005, def: 0, affects: 'trace',
    fmt: v => Fmt.fixed(v, 3) + ' c', help: 'Velocidade tangencial (sentido +φ, o mesmo do disco) medida pelo observador local ZAMO. Produz aberração relativística: o céu se concentra para frente e muda de cor.' },
  { id: 'kepler', group: 'camera', label: 'Usar velocidade orbital de Kepler', type: 'button', action: 'kepler',
    help: 'Coloca a câmera em órbita circular (fórmula equatorial de Kerr) na distância atual.' },
  { id: 'autoOrbit', group: 'camera', label: 'Órbita automática', type: 'check', def: false, affects: 'app',
    help: 'Gira a câmera continuamente ao redor do buraco negro.' },
  { id: 'orbitSpeed', group: 'camera', label: 'Velocidade da órbita automática', type: 'range', min: -40, max: 40, step: 0.5, def: 6, affects: 'app',
    fmt: v => Fmt.fixed(v, 1) + '°/s' },

  // ---- Buraco negro ----
  { id: 'spin', group: 'bh', label: 'Spin a/M', type: 'range', min: -0.998, max: 0.998, step: 0.001, def: 0.9, affects: 'trace',
    fmt: v => Fmt.fixed(v, 3), help: 'Momento angular adimensional a = J/(Mc). Positivo: o buraco gira no mesmo sentido do disco (prógrado). Negativo: disco retrógrado. 0,998 é o limite de Thorne para buracos que crescem por acreção.' },

  // ---- Disco ----
  { id: 'disk', group: 'disk', label: 'Mostrar disco de acreção', type: 'check', def: true, affects: 'trace' },
  { id: 'profile', group: 'disk', label: 'Perfil de temperatura', type: 'select', def: 'nt', affects: 'trace',
    options: [['nt', 'Novikov–Thorne (físico)'], ['art', 'Artístico (cinema)']],
    help: 'Novikov–Thorne: fluxo exato de um disco fino em Kerr (Page & Thorne 1974), zero no ISCO; o brilho visível segue o espectro de Planck, então cai muito rápido nas regiões frias. Artístico: mantém as cores de corpo negro, mas com brilho caindo suavemente (∝ r^−1,5), como em filmes.' },
  { id: 'tPeak', group: 'disk', label: 'Temperatura de pico', type: 'range', min: 1800, max: 60000, step: 1, def: 7000, log: true, affects: 'trace',
    fmt: v => Fmt.num(Math.round(v / 10) * 10, 0) + ' K', help: 'Temperatura máxima do gás no próprio referencial. A cor vista é a de um corpo negro a g·T, onde g é o fator de deslocamento espectral (Doppler + gravitacional).' },
  { id: 'rOut', group: 'disk', label: 'Raio externo', type: 'range', min: 10, max: 60, step: 0.5, def: 24, affects: 'trace',
    fmt: v => Fmt.fixed(v, 1) + ' M' },
  { id: 'turb', group: 'disk', label: 'Turbulência', type: 'range', min: 0, max: 1, step: 0.01, def: 0.7, affects: 'trace',
    fmt: v => Fmt.fixed(v * 100, 0) + '%', help: 'Estrutura filamentar do gás, esticada pela rotação diferencial (Ω varia com r).' },
  { id: 'opacity', group: 'disk', label: 'Opacidade', type: 'range', min: 0.05, max: 1, step: 0.01, def: 0.85, affects: 'trace',
    fmt: v => Fmt.fixed(v * 100, 0) + '%' },
  { id: 'plunge', group: 'disk', label: 'Gás em queda dentro do ISCO', type: 'check', def: true, affects: 'trace',
    help: 'Gás que mergulha do ISCO até o horizonte seguindo uma geodésica com E e L do ISCO (redshift exato; emissão artística).' },
  { id: 'hotspot', group: 'disk', label: 'Ponto quente em órbita (flare)', type: 'check', def: false, affects: 'trace',
    help: 'Mancha quente orbitando com a velocidade de Kepler, como os flares de Sagitário A* observados pelo GRAVITY (2018). Como a luz de cada imagem sai em instantes diferentes, a imagem secundária mostra outra fase da órbita; o Doppler faz o ponto brilhar quando vem em nossa direção.' },
  { id: 'spotRadius', group: 'disk', label: 'Raio da órbita do ponto quente', type: 'range', min: 1.05, max: 6, step: 0.01, def: 1.6, affects: 'trace',
    fmt: v => Fmt.fixed(v, 2) + ' × ISCO' },
  { id: 'animate', group: 'disk', label: 'Animar rotação do disco', type: 'check', def: true, affects: 'app' },
  { id: 'animSpeed', group: 'disk', label: 'Velocidade da animação', type: 'range', min: 0.5, max: 60, step: 0.5, def: 8, log: true, affects: 'app',
    fmt: v => Fmt.fixed(v, 1) + ' M/s', help: 'Tempo coordenado simulado por segundo real. Para M87* (M = 6,5×10⁹ M☉), 1 M ≈ 9 horas.' },

  // ---- Relatividade ----
  { id: 'doppler', group: 'rel', label: 'Efeito Doppler e beaming', type: 'check', def: true, affects: 'trace',
    help: 'Desvio de cor e brilho devido ao movimento do gás (≈ 0,5c no ISCO). O lado que se aproxima fica mais azul e muito mais brilhante.' },
  { id: 'gravz', group: 'rel', label: 'Redshift gravitacional', type: 'check', def: true, affects: 'trace',
    help: 'A luz perde energia ao subir no poço gravitacional (inclui o arrasto de referenciais medido pelo ZAMO).' },
  { id: 'skyShift', group: 'rel', label: 'Céu com aberração de cor', type: 'check', def: true, affects: 'trace',
    help: 'Aplica à luz das estrelas o blueshift gravitacional e o Doppler da câmera.' },

  // ---- Céu ----
  { id: 'sky', group: 'sky', label: 'Fundo', type: 'select', def: 'stars', affects: 'trace',
    options: [['stars', 'Estrelas e Via Láctea'], ['grid', 'Grade de coordenadas'], ['none', 'Nenhum']],
    help: 'A grade de latitude/longitude evidencia a distorção da lente gravitacional e o anel de Einstein.' },
  { id: 'skyBright', group: 'sky', label: 'Brilho do céu', type: 'range', min: 0, max: 4, step: 0.05, def: 1, affects: 'trace',
    fmt: v => Fmt.fixed(v, 2) + '×' },

  // ---- Imagem ----
  { id: 'exposure', group: 'image', label: 'Exposição', type: 'range', min: -5, max: 5, step: 0.05, def: 0, affects: 'post',
    fmt: v => (v >= 0 ? '+' : '') + Fmt.fixed(v, 2) + ' EV' },
  { id: 'bloom', group: 'image', label: 'Bloom (brilho difuso)', type: 'range', min: 0, max: 1, step: 0.01, def: 0.3, affects: 'post',
    fmt: v => Fmt.fixed(v * 100, 0) + '%' },
  { id: 'tonemap', group: 'image', label: 'Mapeamento tonal', type: 'select', def: 'agx', affects: 'post',
    options: [['agx', 'AgX (fílmico)'], ['aces', 'ACES'], ['reinhard', 'Reinhard'], ['linear', 'Linear (corta)']] },
  { id: 'saturation', group: 'image', label: 'Saturação', type: 'range', min: 0, max: 2, step: 0.01, def: 1.1, affects: 'post',
    fmt: v => Fmt.fixed(v * 100, 0) + '%' },
  { id: 'vignette', group: 'image', label: 'Vinheta', type: 'range', min: 0, max: 1, step: 0.01, def: 0.35, affects: 'post',
    fmt: v => Fmt.fixed(v * 100, 0) + '%' },
  { id: 'view', group: 'image', label: 'Modo de visualização', type: 'select', def: 'real', affects: 'trace',
    options: [['real', 'Realista'], ['g', 'Fator de redshift g'], ['order', 'Ordem da imagem (lente)'], ['steps', 'Custo (passos de integração)'], ['skydir', 'Direção de origem da luz (RGB)']],
    help: 'Diagnósticos: g > 1 (azul) é blueshift; a ordem mostra a imagem direta, a primeira imagem lenteada e o anel de fótons.' },
  { id: 'overlay', group: 'image', label: 'Contorno teórico da sombra', type: 'check', def: false, affects: 'overlay',
    help: 'Curva crítica calculada analiticamente a partir das órbitas esféricas de fótons (Bardeen 1973), exata para a câmera a distância finita. Deve coincidir com a borda da sombra traçada.' },
  { id: 'quality', group: 'image', label: 'Qualidade', type: 'select', def: 'high', affects: 'quality',
    options: [['low', 'Baixa (economia)'], ['medium', 'Média'], ['high', 'Alta'], ['ultra', 'Ultra']] },

  // ---- Escala física (só afeta o painel de dados) ----
  { id: 'massSolar', group: 'units', label: 'Massa', type: 'range', min: 3, max: 1e11, step: 0.01, def: 6.5e9, log: true, affects: 'data',
    fmt: v => Fmt.sci(v, 2) + ' M☉' },
  { id: 'eddington', group: 'units', label: 'Luminosidade (fração de Eddington)', type: 'range', min: 1e-8, max: 1, step: 0.0001, def: 0.1, log: true, affects: 'data',
    fmt: v => (v >= 0.01 ? Fmt.num(v * 100, 1) + '%' : Fmt.sci(v, 1)) },
  { id: 'distancePc', group: 'units', label: 'Distância da Terra', type: 'range', min: 10, max: 1e10, step: 1, def: 16.8e6, log: true, affects: 'data',
    fmt: v => v >= 1e6 ? Fmt.num(v / 1e6, 1) + ' Mpc' : v >= 1e3 ? Fmt.num(v / 1e3, 2) + ' kpc' : Fmt.num(v, 0) + ' pc' },
];

const PARAM_BY_ID = Object.fromEntries(PARAMS.map(p => [p.id, p]));

/**
 * Configurações de qualidade: integração, oitavas de ruído e resoluções.
 * `eps` (variação máxima por passo) foi escolhido por medição: com 0,10 a imagem final difere
 * da de 0,07 em ~1e-5 de luminância média (nenhum pixel > 5%) e o traçado fica ~26% mais
 * rápido; o erro de direção no céu continua bem abaixo de um pixel, inclusive perto dos polos.
 */
const QUALITY = {
  low:    { eps: 0.12,  maxSteps: 300, octaves: 3, interMax: 0.6, refineScale: 0.75, targetSamples: 8,  tile: 128 },
  medium: { eps: 0.095, maxSteps: 420, octaves: 4, interMax: 0.8, refineScale: 1.0,  targetSamples: 16, tile: 160 },
  high:   { eps: 0.07,  maxSteps: 600, octaves: 5, interMax: 1.0, refineScale: 1.25, targetSamples: 32, tile: 192 },
  ultra:  { eps: 0.045, maxSteps: 900, octaves: 6, interMax: 1.0, refineScale: 2.0, targetSamples: 64, tile: 192 },
};

/** Conversão slider ↔ valor (escala logarítmica quando `log`). */
const ParamScale = {
  steps: 1000,
  toSlider(p, v) {
    if (!p.log) return v;
    return Math.round(this.steps * Math.log(v / p.min) / Math.log(p.max / p.min));
  },
  fromSlider(p, s) {
    if (!p.log) return Number(s);
    return p.min * Math.pow(p.max / p.min, Number(s) / this.steps);
  },
  sliderAttrs(p) {
    return p.log ? { min: 0, max: this.steps, step: 1 } : { min: p.min, max: p.max, step: p.step };
  },
};
