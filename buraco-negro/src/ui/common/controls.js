/*
 * controls.js — Constrói os controles a partir do esquema PARAMS e mantém os elementos
 * sincronizados com o estado do app (sliders se movem quando você arrasta a câmera, etc.).
 * Usado pelas duas interfaces; a diferença entre elas é só CSS e layout.
 */
class ControlPanel {
  constructor(app) {
    this.app = app;
    this.els = {};  // id → { input, out, param }
    app.on('param', (id, v) => this.update(id, v));
  }

  /** Cria a lista de controles de um grupo (seção). */
  buildGroup(groupId) {
    const frag = document.createDocumentFragment();
    for (const p of PARAMS) if (p.group === groupId) frag.appendChild(this.build(p));
    return frag;
  }

  build(p) {
    const app = this.app;
    const row = document.createElement('div');
    row.className = 'ctl ctl-' + p.type;
    row.dataset.param = p.id;
    const uid = 'c-' + p.id;
    const helpBtn = p.help ? `<button class="help-btn" type="button" aria-label="Explicação: ${p.label}" aria-expanded="false">${ICONS('info')}</button>` : '';
    const help = p.help ? `<p class="help" hidden>${p.help}</p>` : '';

    if (p.type === 'range') {
      const at = ParamScale.sliderAttrs(p);
      row.innerHTML = `
        <div class="ctl-head"><label for="${uid}">${p.label}</label>${helpBtn}<output for="${uid}"></output></div>
        <input type="range" id="${uid}" min="${at.min}" max="${at.max}" step="${at.step}">
        ${help}`;
      const input = row.querySelector('input'), out = row.querySelector('output');
      input.addEventListener('input', () => app.set(p.id, ParamScale.fromSlider(p, input.value)));
      // duplo clique no rótulo restaura o padrão do parâmetro
      row.querySelector('label').addEventListener('dblclick', () => app.set(p.id, app.defaults[p.id]));
      this.els[p.id] = { input, out, param: p };
    } else if (p.type === 'check') {
      row.innerHTML = `
        <label class="switch" for="${uid}">
          <input type="checkbox" id="${uid}"><span class="track"><span class="thumb"></span></span>
          <span class="switch-label">${p.label}</span>
        </label>${helpBtn}${help}`;
      const input = row.querySelector('input');
      input.addEventListener('change', () => app.set(p.id, input.checked));
      this.els[p.id] = { input, param: p };
    } else if (p.type === 'select') {
      row.innerHTML = `
        <div class="ctl-head"><label for="${uid}">${p.label}</label>${helpBtn}</div>
        <div class="select-wrap"><select id="${uid}">${p.options.map(([v, l]) => `<option value="${v}">${l}</option>`).join('')}</select></div>
        ${help}`;
      const input = row.querySelector('select');
      input.addEventListener('change', () => app.set(p.id, input.value));
      this.els[p.id] = { input, param: p };
    } else if (p.type === 'button') {
      row.innerHTML = `<button type="button" class="btn btn-ghost" id="${uid}">${p.label}</button>${helpBtn}${help}`;
      row.querySelector('button.btn').addEventListener('click', () => app.action(p.action));
    }

    const hb = row.querySelector('.help-btn');
    if (hb) hb.addEventListener('click', () => {
      const h = row.querySelector('.help');
      h.hidden = !h.hidden;
      hb.setAttribute('aria-expanded', String(!h.hidden));
    });
    if ('def' in p) this.update(p.id, app.get(p.id));
    return row;
  }

  update(id, v) {
    const e = this.els[id];
    if (!e) return;
    const p = e.param;
    if (p.type === 'range') {
      const s = ParamScale.toSlider(p, v);
      if (Number(e.input.value) !== s) e.input.value = s;
      const at = ParamScale.sliderAttrs(p);
      e.input.style.setProperty('--pct', ((s - at.min) / (at.max - at.min) * 100).toFixed(2) + '%');
      e.out.textContent = p.fmt ? p.fmt(v) : String(v);
      e.input.setAttribute('aria-valuetext', e.out.textContent);
    } else if (p.type === 'check') {
      e.input.checked = !!v;
    } else if (p.type === 'select') {
      e.input.value = v;
    }
  }
}

/** Painel de dados físicos: geometria, dinâmica, termodinâmica e observação. */
const DataPanel = {
  render(container, d, app) {
    const L = m => Fmt.length(m * d.rg);
    const M = x => Fmt.num(x, 3) + ' M';
    const row = (k, v, hint) => `<tr><th scope="row">${k}${hint ? `<small>${hint}</small>` : ''}</th><td>${v}</td></tr>`;
    const sec = (t, rows) => `<tbody><tr class="sec"><th colspan="2">${t}</th></tr>${rows.join('')}</tbody>`;
    const wienNm = 2.897771955e-3 / d.Tmax * 1e9;
    const band = wienNm < 10 ? 'raios X' : wienNm < 120 ? 'ultravioleta extremo' : wienNm < 380 ? 'ultravioleta' : wienNm < 750 ? 'visível' : 'infravermelho';
    const tPhys = Math.min(Math.max(d.Tmax, 1800), 60000);
    // O diagrama fica num canvas persistente e é redesenhado com debounce: integrar os raios
    // custa ~10–20 ms (mais no celular) e não deve travar o arrasto do slider de spin.
    let fig = container.querySelector('.orbit-fig');
    if (!fig) {
      container.innerHTML = `
        <figure class="orbit-fig">
          <canvas class="orbit-plot" aria-label="Trajetórias de fótons no plano equatorial"></canvas>
          <figcaption>Luz no plano equatorial, chegando da esquerda. Com rotação, os raios prógrados (por baixo) chegam mais perto antes de serem capturados: é o arrasto de referenciais.</figcaption>
        </figure>
        <div class="data-tables"></div>`;
      fig = container.querySelector('.orbit-fig');
    }
    const plot = fig.querySelector('.orbit-plot');
    if (plot.dataset.spin !== String(d.a)) {
      clearTimeout(DataPanel.timer);
      DataPanel.timer = setTimeout(() => {
        if (!plot.isConnected) return;
        OrbitPlot.draw(plot, d.a);
        plot.dataset.spin = String(d.a);
      }, plot.dataset.spin ? 160 : 0);
    }
    container.querySelector('.data-tables').innerHTML = `
      <table class="data-table">
        ${sec('Geometria', [
          row('Horizonte de eventos r₊', `${M(d.rPlus)} = ${L(d.rPlus)}`, 'M + √(M² − a²)'),
          row('Horizonte interno r₋', `${M(d.rMinus)}`),
          row('Ergosfera (equador)', `${M(d.rErgoEq)} = ${L(d.rErgoEq)}`),
          row('Órbita de fótons', `${M(d.rPhPro)} / ${M(d.rPhRetro)}`, 'prógrada / retrógrada'),
          row('ISCO do disco', `${M(d.rIsco)} = ${L(d.rIsco)}`, 'órbita circular estável mais interna'),
          row('ISCO prógrado / retrógrado', `${M(d.rIscoPro)} / ${M(d.rIscoRetro)}`),
          row('Pico de emissão (Novikov–Thorne)', M(d.rTmax)),
        ])}
        ${sec('Dinâmica', [
          row('Velocidade do gás no ISCO', `${Fmt.num(d.vIsco, 3)} c`, 'medida pelo observador local (ZAMO)'),
          row('Período orbital no ISCO', Fmt.time(d.periodIsco), 'tempo de um observador distante'),
          row('Eficiência radiativa η', Fmt.num(d.eta * 100, 2) + '%', '1 − E_ISCO (fusão nuclear: 0,7%)'),
          row('Energia rotacional extraível', Fmt.num(d.Erot * 100, 2) + '% de Mc²', '1 − M_irr/M (processo de Penrose)'),
          row('Rotação do horizonte Ω_H', `${Fmt.auto(d.OmegaH)} rad/s (${Fmt.auto(d.fH)} Hz)`),
        ])}
        ${sec('Acreção', [
          row('Luminosidade de Eddington', Fmt.sci(d.LEdd, 2) + ' W'),
          row('Luminosidade do disco', Fmt.sci(d.L, 2) + ' W', Fmt.sci(d.L / 3.828e26, 2) + ' L☉'),
          row('Taxa de acreção Ṁ', Fmt.sci(d.MdotSolarPerYear, 2) + ' M☉/ano'),
          row('Temperatura máxima (física)', Fmt.sci(d.Tmax, 2) + ' K', `pico de Wien ≈ ${Fmt.auto(wienNm)} nm (${band})`),
        ])}
        ${sec('Termodinâmica do horizonte', [
          row('Temperatura de Hawking', Fmt.sci(d.TH, 2) + ' K'),
          row('Entropia de Bekenstein–Hawking', Fmt.sci(d.SoverKB, 2) + ' k_B'),
          row('Área do horizonte', Fmt.sci(d.area, 2) + ' m²'),
          row('Evaporação (Hawking, a = 0)', Fmt.sci(d.tEvapYears, 2) + ' anos'),
        ])}
        ${sec('Observação', [
          row('Diâmetro da sombra', d.shadow ? M(d.shadow.areaDiameter) : '—', 'observador distante, inclinação atual'),
          row('Tamanho angular visto da Terra', Fmt.num(d.shadowMicroArcsec, 1) + ' μas', 'microssegundos de arco'),
          row('Escala: 1 M de distância', L(1)),
          row('Escala: 1 M de tempo', Fmt.time(d.tg)),
        ])}
      </table>
      <div class="data-actions">
        <button type="button" class="btn btn-ghost" data-act="tphys">Usar T física no disco (${Fmt.num(Math.round(tPhys), 0)} K)</button>
      </div>`;
    container.querySelector('[data-act="tphys"]').addEventListener('click', () => app.set('tPeak', tPhys));
  },
};
