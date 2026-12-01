/*
 * presets.js — Cenários prontos. Cada preset altera só os parâmetros listados; os demais
 * voltam ao padrão (para que o resultado seja sempre o mesmo, independente do estado anterior).
 */
const PRESETS = [
  {
    id: 'padrao', label: 'Kerr a = 0,9', desc: 'Buraco negro com spin alto visto quase de lado: sombra achatada, anel de fótons e imagem do disco por cima e por baixo.',
    values: {},
  },
  {
    id: 'cinema', label: 'Cinematográfico', desc: 'Estética de cinema: sem Doppler nem redshift (como em muitas produções), disco quente e espesso visualmente, bloom forte.',
    values: { spin: 0.95, elev: 4, dist: 30, fov: 58, doppler: false, gravz: false, profile: 'art', tPeak: 5600, rOut: 22, turb: 0.8, bloom: 0.45, exposure: -0.3, saturation: 1.0 },
  },
  {
    id: 'eht', label: 'M87* (visão do EHT)', desc: 'Inclinação de 17° como a de M87*, fotografado pelo Event Horizon Telescope em 2019. Massa e distância reais no painel de dados.',
    values: { spin: 0.94, elev: 73, dist: 40, fov: 32, massSolar: 6.5e9, distancePc: 16.8e6, eddington: 1e-5, tPeak: 9000, rOut: 18 },
  },
  {
    id: 'sgra', label: 'Sagitário A*', desc: 'O buraco negro no centro da Via Láctea: 4,3 milhões de massas solares a 8,2 kpc, sombra com ~52 μas vista da Terra. Com um ponto quente orbitando, como os flares observados pelo GRAVITY.',
    values: { spin: 0.5, elev: 40, dist: 36, fov: 36, massSolar: 4.3e6, distancePc: 8180, eddington: 1e-7, tPeak: 7500, rOut: 16, hotspot: true, spotRadius: 1.8 },
  },
  {
    id: 'schw', label: 'Schwarzschild (a = 0)', desc: 'Buraco negro sem rotação: sombra perfeitamente circular de raio √27 M e ISCO em 6 M.',
    values: { spin: 0, elev: 10 },
  },
  {
    id: 'extremo', label: 'Kerr extremo de perfil', desc: 'a = 0,998 com a câmera no plano do disco: a sombra fica em forma de "D", achatada do lado prógrado.',
    values: { spin: 0.998, elev: 0.5, dist: 30, fov: 34, disk: false, sky: 'grid', overlay: true },
  },
  {
    id: 'retro', label: 'Disco retrógrado', desc: 'O buraco gira ao contrário do disco (a = −0,9): o ISCO se afasta para ~8,7 M e a eficiência cai para ~4%.',
    values: { spin: -0.9, elev: 12, dist: 40, rOut: 34 },
  },
  {
    id: 'lente', label: 'Lente gravitacional', desc: 'Sem disco, sobre uma grade celeste: anel de Einstein, imagens múltiplas e a distorção do espaço-tempo.',
    values: { spin: 0.7, elev: 18, dist: 22, fov: 70, disk: false, sky: 'grid', skyBright: 1.4 },
  },
  {
    id: 'mergulho', label: 'Órbita rasante', desc: 'Câmera a 7 M em órbita circular (≈ 0,45c): aberração relativística extrema, o céu se comprime para frente.',
    values: { spin: 0.9, elev: 6, dist: 7, fov: 95, camVel: 'kepler', rOut: 30, exposure: -0.5 },
  },
  {
    id: 'redshift', label: 'Mapa de redshift', desc: 'Cores falsas do fator g = ν_obs/ν_em: azul é blueshift (gás se aproximando), vermelho é redshift.',
    values: { view: 'g', elev: 20, overlay: true },
  },
];
