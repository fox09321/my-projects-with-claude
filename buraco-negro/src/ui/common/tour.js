/*
 * tour.js — Tour guiado pela física, compartilhado pelas duas interfaces.
 * Cada passo leva a cena a uma configuração (com transição suave) e explica o que se vê.
 * `onAction(nome)` deixa a interface reagir (ex.: abrir o painel de dados).
 */
const TOUR_STEPS = [
  {
    title: 'A sombra',
    text: 'Sem rotação (Schwarzschild), a região escura tem raio angular √27 M ≈ 5,2 M: 2,6 vezes o horizonte. Ela não é o horizonte, e sim as direções cujos raios de luz, seguidos para trás, caem no buraco. A linha tracejada é a previsão analítica, e ela coincide com a borda traçada.',
    values: { spin: 0, elev: 12, dist: 30, fov: 46, overlay: true, disk: false, sky: 'stars' },
  },
  {
    title: 'Lente gravitacional',
    text: 'Sobre uma grade celeste dá para ver como o espaço-tempo curva a luz: as linhas se dobram, o céu atrás do buraco aparece duplicado em volta da sombra e forma o anel de Einstein. Perto da borda a luz chega a dar voltas completas.',
    values: { spin: 0, elev: 18, dist: 22, fov: 70, disk: false, sky: 'grid', overlay: true },
  },
  {
    title: 'O disco por cima e por baixo',
    text: 'Com o disco ligado, a parte de trás aparece curvada por cima da sombra, e a luz que passou por baixo do buraco forma uma segunda imagem embaixo. No modo "Ordem da imagem", a cor laranja é a imagem direta e o ciano é a primeira imagem lenteada.',
    values: { spin: 0, elev: 9, dist: 30, fov: 50, disk: true, sky: 'stars', view: 'order', overlay: false },
  },
  {
    title: 'Rotação: Kerr',
    text: 'Com spin a = 0,95 o espaço é arrastado junto com o buraco. O lado que gira a favor da luz (esquerda) permite órbitas mais próximas, e a sombra fica achatada e deslocada, em forma de "D". O ISCO, borda interna do disco, cai de 6 M para cerca de 1,9 M.',
    values: { spin: 0.95, elev: 1.5, dist: 30, fov: 36, disk: false, sky: 'grid', view: 'real', overlay: true },
  },
  {
    title: 'Doppler e beaming',
    text: 'O gás no ISCO orbita a mais de 0,6c. O lado que se aproxima (azul no mapa de g) tem a luz deslocada para o azul e fica muito mais brilhante; o que se afasta fica vermelho e apagado. O redshift gravitacional escurece ainda mais a região perto da sombra.',
    values: { spin: 0.9, elev: 16, dist: 30, fov: 50, disk: true, sky: 'stars', view: 'g', overlay: false },
  },
  {
    title: 'Visto quase de frente: M87*',
    text: 'Esta é a inclinação de M87* (17°), o primeiro buraco negro fotografado (EHT, 2019). Visto de cima, o disco vira um anel em volta da sombra. No painel de dados, a massa real (6,5 bilhões de sóis) dá uma sombra de ~40 microssegundos de arco vista da Terra.',
    values: { spin: 0.94, elev: 73, dist: 40, fov: 32, disk: true, view: 'real', tPeak: 9000, rOut: 18, massSolar: 6.5e9, distancePc: 16.8e6 },
  },
  {
    title: 'Aberração relativística',
    text: 'Agora a câmera orbita a 7 M na velocidade de Kepler, quase metade da velocidade da luz. A aberração comprime o céu para a frente e o efeito Doppler da própria câmera muda as cores das estrelas.',
    values: { spin: 0.9, elev: 6, dist: 7, fov: 95, camVel: 'kepler', rOut: 30, view: 'real', exposure: -0.5 },
  },
  {
    title: 'Física em números',
    text: 'O painel de dados converte a geometria para unidades reais: horizonte, ISCO, eficiência radiativa (até 32% da massa vira luz, contra 0,7% na fusão nuclear), temperatura de Hawking e o diagrama de trajetórias da luz no plano do disco. Experimente mudar o spin e a massa.',
    values: { spin: 0.9, elev: 8, dist: 32, view: 'real' },
    action: 'data',
  },
];

class Tour {
  constructor(app, { mount, onAction = () => {}, onEnd = () => {}, onStep = () => {} }) {
    this.app = app;
    this.onAction = onAction;
    this.onEnd = onEnd;
    this.onStep = onStep;
    this.i = -1;
    this.el = document.createElement('section');
    this.el.className = 'tour-card glass';
    this.el.hidden = true;
    this.el.setAttribute('role', 'dialog');
    this.el.setAttribute('aria-live', 'polite');
    this.el.innerHTML = `
      <header><span class="tour-step"></span><button type="button" class="icon-btn tour-close" aria-label="Encerrar tour">${ICONS('close')}</button></header>
      <h3 class="tour-title"></h3>
      <p class="tour-text"></p>
      <div class="tour-dots" aria-hidden="true">${TOUR_STEPS.map(() => '<span></span>').join('')}</div>
      <footer>
        <button type="button" class="btn tour-prev">Anterior</button>
        <button type="button" class="btn btn-accent tour-next">Próximo</button>
      </footer>`;
    mount.appendChild(this.el);
    this.el.querySelector('.tour-close').addEventListener('click', () => this.stop());
    this.el.querySelector('.tour-prev').addEventListener('click', () => this.go(this.i - 1));
    this.el.querySelector('.tour-next').addEventListener('click', () => (this.i >= TOUR_STEPS.length - 1 ? this.stop() : this.go(this.i + 1)));
    this.el.addEventListener('pointerdown', e => e.stopPropagation());
  }

  get active() { return this.i >= 0; }

  start() { this.go(0); }

  go(i) {
    if (i < 0 || i >= TOUR_STEPS.length) return;
    this.i = i;
    const st = TOUR_STEPS[i];
    this.el.hidden = false;
    this.el.querySelector('.tour-step').textContent = `Tour guiado · ${i + 1} de ${TOUR_STEPS.length}`;
    this.el.querySelector('.tour-title').textContent = st.title;
    this.el.querySelector('.tour-text').textContent = st.text;
    this.el.querySelectorAll('.tour-dots span').forEach((d, k) => d.classList.toggle('on', k <= i));
    this.el.querySelector('.tour-prev').disabled = i === 0;
    this.el.querySelector('.tour-next').textContent = i === TOUR_STEPS.length - 1 ? 'Concluir' : 'Próximo';
    this.app.tweenTo(this.app.presetValues(st.values), 1400);
    if (st.action) this.onAction(st.action);
    document.body.classList.add('touring');
    this.onStep(i);
  }

  stop() {
    this.i = -1;
    this.el.hidden = true;
    document.body.classList.remove('touring');
    this.onEnd();
  }
}
