/* desktop.js — interface para computador: painel lateral, atalhos de teclado e ferramentas. */
(async function desktopMain() {
  const $ = s => document.querySelector(s);
  const store = {
    get(k, d) { try { const v = localStorage.getItem('bn.' + k); return v === null ? d : JSON.parse(v); } catch (_) { return d; } },
    set(k, v) { try { localStorage.setItem('bn.' + k, JSON.stringify(v)); } catch (_) { /* modo privado */ } },
  };

  const app = new BlackHoleApp({ canvas: $('#gl'), overlay: $('#overlay'), platform: 'desktop' });
  const controls = new ControlPanel(app);
  // declarado antes de qualquer uso: updateCenter() roda na inicialização e consulta o tour
  // (typeof NÃO protege const/let na "temporal dead zone")
  let tour = null;

  // ---------------- toast ----------------
  let toastTimer = 0;
  const toast = msg => {
    const t = $('#toast');
    t.textContent = msg;
    t.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => t.classList.remove('show'), 1800);
  };
  app.on('toast', toast);

  // ---------------- cenários ----------------
  const presetsEl = $('#presets');
  PRESETS.forEach((pr, i) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'preset';
    b.dataset.preset = pr.id;
    b.setAttribute('aria-pressed', 'false');
    b.title = pr.desc;
    b.innerHTML = `<span class="num">${(i + 1) % 10}</span><span>${pr.label}</span>`;
    b.addEventListener('click', () => app.applyPreset(pr.id));
    presetsEl.appendChild(b);
  });
  app.on('preset', id => {
    presetsEl.querySelectorAll('.preset').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.preset === id)));
    const pr = PRESETS.find(p => p.id === id);
    $('#preset-desc').textContent = pr ? pr.desc : '';
  });

  // ---------------- grupos de controles ----------------
  const openGroups = store.get('open', ['camera', 'bh', 'disk']);
  for (const g of GROUPS) {
    const d = document.createElement('details');
    d.className = 'group';
    d.open = openGroups.includes(g.id);
    d.innerHTML = `<summary>${ICONS(g.icon)}<span>${g.label}</span>${ICONS('chevron', 'chev')}</summary><div class="group-body"></div>`;
    d.querySelector('.group-body').appendChild(controls.buildGroup(g.id));
    d.addEventListener('toggle', () => {
      const open = [...document.querySelectorAll('details.group')].filter(x => x.open).map(x => x.dataset.group);
      store.set('open', open);
    });
    d.dataset.group = g.id;
    $('#groups').appendChild(d);
  }
  $('#reset-all').addEventListener('click', () => { app.resetAll(); toast('Padrões restaurados'); });

  // ---------------- painel recolhível ----------------
  $('#collapse').innerHTML = ICONS('chevron');
  $('#expand').innerHTML = ICONS('chevron');
  // Em telas largas, o centro óptico vai para o meio da área livre entre os painéis
  const uiHidden = () => document.body.classList.contains('ui-hidden');
  const clamp = v => Math.min(Math.max(v, 0.25), 0.75);
  const updateCenter = () => {
    const W = innerWidth, H = innerHeight;
    if (uiHidden()) { app.setViewCenter(0.5, 0.5); return; }
    const panelOpen = !document.body.classList.contains('panel-hidden');
    const pr = $('#panel').getBoundingClientRect();
    if (W <= 620) {
      // painel no topo e barra embaixo: centraliza na faixa vertical livre (y para cima no GL)
      const top = panelOpen ? pr.bottom : 0, bottom = H - 70;
      app.setViewCenter(0.5, clamp(1 - (top + bottom) / 2 / H));
      return;
    }
    const left = panelOpen ? pr.right : 0;
    const data = $('#data');
    // até 900 px o painel de dados vira folha inferior: não limita a largura livre
    const right = data.hidden || W <= 900 ? W : data.getBoundingClientRect().left;
    // durante o tour o cartão ocupa a parte de baixo: sobe o centro
    const touring = !!(tour && tour.active);
    const bottom = touring ? tour.el.getBoundingClientRect().top - 8 : H;
    app.setViewCenter(clamp((left + right) / 2 / W), clamp(1 - bottom / 2 / H));
  };
  window.addEventListener('resize', updateCenter);
  const setPanel = open => {
    document.body.classList.toggle('panel-hidden', !open);
    $('#expand').hidden = open;
    store.set('panel', open);
    updateCenter();
  };
  $('#collapse').addEventListener('click', () => setPanel(false));
  $('#expand').addEventListener('click', () => setPanel(true));
  setPanel(store.get('panel', true));

  // ---------------- barra de ferramentas ----------------
  const tools = [
    { id: 'anim', icon: 'pause', label: 'Animar o disco (Espaço)', toggle: () => app.set('animate', !app.get('animate')), pressed: () => app.get('animate') },
    { id: 'orbit', icon: 'orbit', label: 'Órbita automática', toggle: () => app.set('autoOrbit', !app.get('autoOrbit')), pressed: () => app.get('autoOrbit') },
    { id: 'shadow', icon: 'eye', label: 'Contorno teórico da sombra (O)', toggle: () => app.set('overlay', !app.get('overlay')), pressed: () => app.get('overlay') },
    { id: 'data', icon: 'data', label: 'Dados físicos (I)', toggle: () => toggleData(), pressed: () => !$('#data').hidden },
    'sep',
    { id: 'shot', icon: 'camera', label: 'Salvar imagem PNG (P)', toggle: () => capture() },
    { id: 'photo', icon: 'image', label: 'Foto em alta resolução 4K (Shift+P)', toggle: () => photo() },
    { id: 'link', icon: 'link', label: 'Copiar link desta vista', toggle: () => copyLink() },
    { id: 'full', icon: 'expand', label: 'Tela cheia (F)', toggle: () => toggleFullscreen() },
    { id: 'tour', icon: 'tour', label: 'Tour guiado pela física (T)', toggle: () => (tour.active ? tour.stop() : tour.start()), pressed: () => !!(tour && tour.active) },
    { id: 'help', icon: 'help', label: 'Física e atalhos (?)', toggle: () => openHelp() },
  ];
  tour = new Tour(app, {
    mount: document.body,
    onAction: a => { if (a === 'data') toggleData(true); },
    onStep: () => requestAnimationFrame(updateCenter),
    onEnd: () => { refreshTools(); updateCenter(); },
  });
  const tb = $('#toolbar');
  const toolBtns = {};
  for (const t of tools) {
    if (t === 'sep') { const s = document.createElement('span'); s.className = 'sep'; tb.appendChild(s); continue; }
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'icon-btn';
    b.title = t.label;
    b.setAttribute('aria-label', t.label);
    b.innerHTML = ICONS(t.icon);
    b.addEventListener('click', () => { t.toggle(); refreshTools(); });
    tb.appendChild(b);
    toolBtns[t.id] = { b, t };
  }
  function refreshTools() {
    for (const { b, t } of Object.values(toolBtns)) if (t.pressed) b.setAttribute('aria-pressed', String(!!t.pressed()));
    toolBtns.anim.b.innerHTML = ICONS(app.get('animate') ? 'pause' : 'play');
  }
  app.on('param', id => { if (['animate', 'autoOrbit', 'overlay'].includes(id)) refreshTools(); });

  // ---------------- dados físicos ----------------
  let lastData = null;
  function toggleData(force) {
    const el = $('#data');
    el.hidden = force === undefined ? !el.hidden : !force;
    store.set('data', !el.hidden);
    if (!el.hidden && lastData) DataPanel.render($('#data-body'), lastData, app);
    refreshTools();
    updateCenter();
  }
  $('#data-close').innerHTML = ICONS('close');
  $('#data-close').addEventListener('click', () => toggleData(false));
  app.on('data', d => {
    lastData = d;
    $('#data-sub').textContent = `M = ${Fmt.sci(app.get('massSolar'), 2)} M☉ · a = ${Fmt.fixed(d.a, 3)} · distância ${PARAM_BY_ID.distancePc.fmt(app.get('distancePc'))}`;
    if (!$('#data').hidden) DataPanel.render($('#data-body'), d, app);
  });

  // ---------------- ações ----------------
  async function capture() {
    try { await app.capture(); toast('Imagem salva'); } catch (e) { toast('Não foi possível salvar a imagem'); }
  }
  let photoCtl = null;
  async function photo() {
    if (photoCtl) return;
    const modal = $('#photo');
    photoCtl = new AbortController();
    modal.hidden = false;
    $('#photo-progress').style.width = '0%';
    $('#photo-pct').textContent = '0%';
    const t0 = performance.now();
    try {
      const info = await app.photo({
        signal: photoCtl.signal,
        onProgress: f => {
          $('#photo-progress').style.width = (f * 100).toFixed(1) + '%';
          const el = (performance.now() - t0) / 1000;
          const eta = f > 0.03 ? Math.max(0, el / f - el) : NaN;
          $('#photo-pct').textContent = `${Math.round(f * 100)}%` + (isFinite(eta) ? ` · faltam ~${Math.ceil(eta)} s` : '');
        },
      });
      toast(`Foto ${info.w}×${info.h} salva (${(info.bytes / 1048576).toFixed(1)} MB)`);
    } catch (e) {
      toast(e && e.name === 'AbortError' ? 'Foto cancelada' : 'Falha na foto: ' + (e.message || e));
    } finally {
      modal.hidden = true;
      photoCtl = null;
    }
  }
  $('#photo-cancel').addEventListener('click', () => photoCtl && photoCtl.abort());
  $('#photo').addEventListener('pointerdown', e => e.stopPropagation());
  const photoInfo = () => {
    const a = innerWidth / innerHeight;
    $('#photo-info').textContent = `${a >= 1 ? 3840 : Math.round(3840 * a)}×${a >= 1 ? Math.round(3840 / a) : 3840} pixels · 16 amostras por pixel`;
  };
  photoInfo();
  window.addEventListener('resize', photoInfo);

  async function copyLink() {
    const url = app.shareURL();
    try { await navigator.clipboard.writeText(url); toast('Link copiado'); }
    catch (_) { window.prompt('Copie o link desta vista:', url); }
  }
  function toggleFullscreen() {
    const d = document;
    if (d.fullscreenElement || d.webkitFullscreenElement) (d.exitFullscreen || d.webkitExitFullscreen).call(d);
    else { const el = d.documentElement; (el.requestFullscreen || el.webkitRequestFullscreen).call(el); }
  }
  const help = $('#help');
  help.querySelector('[data-close]').innerHTML = ICONS('close');
  help.querySelector('[data-close]').addEventListener('click', () => help.close());
  help.addEventListener('click', e => { if (e.target === help) help.close(); });
  function openHelp() { if (help.showModal) help.showModal(); else help.setAttribute('open', ''); }

  // ---------------- HUD ----------------
  const modeLabel = { interativo: 'Interativo', refinando: 'Refinando', pronto: 'Pronto', aguardando: 'Aguardando', iniciando: 'Iniciando' };
  app.on('stats', s => {
    const parts = [modeLabel[s.mode] || s.mode];
    if (s.mode === 'refinando' || s.mode === 'pronto') parts.push(`${s.samples}/${s.target} amostras`);
    parts.push(`${s.w}×${s.h}`);
    if (s.fps > 0) parts.push(`${Math.round(s.fps)} fps`);
    $('#hud-text').textContent = parts.join(' · ');
    $('#hud-progress').style.width = s.mode === 'interativo' ? '0%' : Math.min(100, (s.progress || (s.samples / Math.max(s.target, 1))) * 100).toFixed(1) + '%';
  });
  app.on('interact', () => $('#hint').classList.add('gone'));
  setTimeout(() => $('#hint').classList.add('gone'), 9000);
  app.on('status', msg => msg && toast(msg));

  // ---------------- teclado ----------------
  window.addEventListener('keydown', e => {
    const tag = (e.target && e.target.tagName) || '';
    if (/INPUT|SELECT|TEXTAREA/.test(tag) || e.ctrlKey || e.metaKey || e.altKey) return;
    if (help.open && e.key !== 'Escape') return;
    const k = e.key;
    const step = e.shiftKey ? 10 : 3;
    let handled = true;
    switch (k) {
      case 'ArrowLeft': case 'a': case 'A': app.nudge(step, 0); break;
      case 'ArrowRight': case 'd': case 'D': app.nudge(-step, 0); break;
      case 'ArrowUp': case 'w': case 'W': app.nudge(0, step * 0.7); break;
      case 'ArrowDown': case 's': case 'S': app.nudge(0, -step * 0.7); break;
      case '+': case '=': case 'e': case 'E': app.nudge(0, 0, 1 / 1.1); break;
      case '-': case '_': case 'q': case 'Q': app.nudge(0, 0, 1.1); break;
      case ' ': app.set('animate', !app.get('animate')); toast(app.get('animate') ? 'Animação retomada' : 'Animação pausada'); break;
      case 'r': case 'R': app.resetView(); break;
      case 'g': case 'G': app.set('sky', app.get('sky') === 'grid' ? 'stars' : 'grid'); break;
      case 'o': case 'O': app.set('overlay', !app.get('overlay')); break;
      case 'i': case 'I': toggleData(); break;
      case 'p': case 'P': if (e.shiftKey) photo(); else capture(); break;
      case 'f': case 'F': toggleFullscreen(); break;
      case 'h': case 'H': document.body.classList.toggle('ui-hidden'); updateCenter(); break;
      case '?': openHelp(); break;
      case 't': case 'T': tour.active ? tour.stop() : tour.start(); refreshTools(); break;
      case 'Escape': if (tour.active) tour.stop(); else handled = false; break;
      default:
        if (/^[0-9]$/.test(k)) { const i = (Number(k) + 9) % 10; if (PRESETS[i]) app.applyPreset(PRESETS[i].id); }
        else handled = false;
    }
    if (handled) { e.preventDefault(); $('#hint').classList.add('gone'); }
  });

  // Em aparelho de toque, sugere a versão mobile
  if (matchMedia('(pointer: coarse)').matches && Math.min(screen.width, screen.height) < 820) $('#mobile-banner').hidden = false;

  // gancho de depuração/testes automatizados
  window.blackHoleApp = app;

  // ---------------- início ----------------
  try {
    await app.start();
    $('#loading').classList.add('done');
    setTimeout(() => $('#loading').remove(), 700);
    refreshTools();
    if (store.get('data', false)) toggleData(true);
    if (app.renderer.direct) toast('Modo de compatibilidade: sem HDR nem refinamento');
  } catch (err) {
    console.error(err);
    $('#loading-text').outerHTML = `<div class="error-box">Não foi possível iniciar o WebGL2.\n\n${String(err.message || err)}\n\nUse um navegador atualizado (Chrome, Edge, Firefox ou Safari 15+) com aceleração por hardware ativada.</div>`;
    document.querySelector('.loader-ring').remove();
  }
})();
