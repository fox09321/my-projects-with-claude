/* mobile.js — interface de toque: folha deslizante, giroscópio, tela cheia e compartilhamento. */
(async function mobileMain() {
  const $ = s => document.querySelector(s);
  const store = {
    get(k, d) { try { const v = localStorage.getItem('bnm.' + k); return v === null ? d : JSON.parse(v); } catch (_) { return d; } },
    set(k, v) { try { localStorage.setItem('bnm.' + k, JSON.stringify(v)); } catch (_) { /* modo privado */ } },
  };
  const haptic = ms => { try { navigator.vibrate && navigator.vibrate(ms); } catch (_) {} };

  // Qualidade inicial pelo hardware (núcleos / memória informados pelo navegador)
  const cores = navigator.hardwareConcurrency || 4;
  const mem = navigator.deviceMemory || 4;
  const weak = cores <= 4 || mem <= 3;
  const app = new BlackHoleApp({
    canvas: $('#gl'), overlay: $('#overlay'), platform: 'mobile',
    overrides: { quality: weak ? 'low' : 'medium', fov: 62, dist: 34, bloom: 0.32 },
  });
  const controls = new ControlPanel(app);
  let tour = null; // ver updateCenter(): declarado antes de qualquer uso (TDZ)

  // ícones
  document.querySelectorAll('[data-icon]').forEach(el => { el.outerHTML = ICONS(el.dataset.icon); });
  $('#btn-shot').innerHTML = ICONS('camera');
  $('#btn-full').innerHTML = ICONS('expand');
  $('#btn-help').innerHTML = ICONS('help');
  $('#sheet-close').innerHTML = ICONS('close');

  // ---------------- toast e dica ----------------
  let toastTimer = 0;
  const toast = msg => {
    const t = $('#toast');
    t.textContent = msg;
    t.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => t.classList.remove('show'), 1900);
  };
  app.on('toast', toast);
  app.on('status', m => m && toast(m));
  const hideHint = () => $('#hint').classList.add('gone');
  app.on('interact', hideHint);
  setTimeout(hideHint, 7000);

  // ---------------- folha deslizante ----------------
  const sheet = $('#sheet'), body = $('#sheet-body'), tabs = $('#tabs');
  let mode = null;
  const landscape = () => matchMedia('(orientation: landscape) and (max-height: 560px)').matches;

  // Conteúdo: cenários (o primeiro cartão inicia o tour guiado)
  const presetList = document.createElement('div');
  presetList.className = 'preset-list';
  const tourBtn = document.createElement('button');
  tourBtn.type = 'button';
  tourBtn.className = 'preset-card tour-start';
  tourBtn.innerHTML = `<span class="thumb" aria-hidden="true">${ICONS('tour')}</span><span><b>Tour guiado</b><small>8 passos pela física: sombra, lente, rotação, Doppler, M87* e aberração.</small></span>`;
  presetList.appendChild(tourBtn);
  for (const pr of PRESETS) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'preset-card';
    b.dataset.preset = pr.id;
    b.setAttribute('aria-pressed', 'false');
    b.innerHTML = `<span class="thumb" aria-hidden="true"></span><span><b>${pr.label}</b><small>${pr.desc}</small></span>`;
    b.addEventListener('click', () => { haptic(8); app.applyPreset(pr.id); closeSheet(); });
    presetList.appendChild(b);
  }
  app.on('preset', id => presetList.querySelectorAll('.preset-card').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.preset === id))));

  // Conteúdo: ajustes (todas as seções construídas uma vez; as abas só mostram/ocultam)
  const groupEls = {};
  const controlsWrap = document.createElement('div');
  for (const g of GROUPS) {
    const sec = document.createElement('div');
    sec.className = 'group-pane';
    sec.dataset.group = g.id;
    sec.appendChild(controls.buildGroup(g.id));
    controlsWrap.appendChild(sec);
    groupEls[g.id] = sec;
    const t = document.createElement('button');
    t.type = 'button';
    t.className = 'tab';
    t.setAttribute('role', 'tab');
    t.dataset.group = g.id;
    t.innerHTML = `${ICONS(g.icon)}<span>${g.label}</span>`;
    t.addEventListener('click', () => selectTab(g.id));
    tabs.appendChild(t);
  }
  const reset = document.createElement('button');
  reset.type = 'button';
  reset.className = 'btn btn-ghost';
  reset.textContent = 'Restaurar todos os padrões';
  reset.style.marginTop = '14px';
  reset.addEventListener('click', () => { app.resetAll(); toast('Padrões restaurados'); });
  controlsWrap.appendChild(reset);

  function selectTab(id) {
    for (const [gid, el] of Object.entries(groupEls)) el.hidden = gid !== id;
    tabs.querySelectorAll('.tab').forEach(t => t.setAttribute('aria-selected', String(t.dataset.group === id)));
    const active = tabs.querySelector(`[data-group="${id}"]`);
    active && active.scrollIntoView({ block: 'nearest', inline: 'center', behavior: 'smooth' });
    body.scrollTop = 0;
    store.set('tab', id);
  }

  // Conteúdo: dados físicos
  const dataWrap = document.createElement('div');
  let lastData = null;
  app.on('data', d => { lastData = d; if (mode === 'data') DataPanel.render(dataWrap, d, app); });

  const TITLES = { presets: 'Cenários', controls: 'Ajustes', data: 'Dados físicos' };
  function openSheet(m) {
    if (mode === m) { closeSheet(); return; }
    mode = m;
    $('#sheet-title').textContent = TITLES[m];
    body.replaceChildren(m === 'presets' ? presetList : m === 'controls' ? controlsWrap : dataWrap);
    tabs.hidden = m !== 'controls';
    if (m === 'controls') selectTab(store.get('tab', 'camera'));
    if (m === 'data' && lastData) DataPanel.render(dataWrap, lastData, app);
    sheet.classList.add('open');
    sheet.setAttribute('aria-hidden', 'false');
    document.body.classList.add('sheet-open');
    document.querySelectorAll('.dock [data-sheet]').forEach(b => b.classList.toggle('active', b.dataset.sheet === m));
    hideHint();
    requestAnimationFrame(updateCenter);
  }
  function closeSheet() {
    mode = null;
    sheet.classList.remove('open');
    sheet.setAttribute('aria-hidden', 'true');
    document.body.classList.remove('sheet-open');
    document.querySelectorAll('.dock [data-sheet]').forEach(b => b.classList.remove('active'));
    updateCenter();
  }
  // Mantém o buraco negro no centro da área visível (desloca o centro óptico da câmera)
  function updateCenter() {
    const W = innerWidth, H = innerHeight;
    const clamp = v => Math.min(Math.max(v, 0.25), 0.75);
    if (!mode) {
      if (tour && tour.active) {
        // durante o tour: centraliza na área livre entre o cartão e o dock
        const c = tour.el.getBoundingClientRect(), d = $('#dock').getBoundingClientRect();
        if (landscape()) app.setViewCenter(clamp((c.right + d.left) / 2 / W), 0.5);
        else app.setViewCenter(0.5, clamp(1 - (c.bottom + d.top) / 2 / H));
        return;
      }
      app.setViewCenter(0.5, 0.5);
      return;
    }
    if (landscape()) {
      const w = sheet.getBoundingClientRect().width;
      app.setViewCenter(0.5 - w / (2 * W), 0.5);
    } else {
      const h = Math.min(sheet.scrollHeight, sheet.getBoundingClientRect().height || H * 0.62);
      app.setViewCenter(0.5, 0.5 + Math.min(h, H * 0.62) / (2 * H));
    }
  }
  window.addEventListener('resize', () => requestAnimationFrame(updateCenter));
  document.querySelectorAll('.dock [data-sheet]').forEach(b => b.addEventListener('click', () => { haptic(5); openSheet(b.dataset.sheet); }));
  $('#sheet-close').addEventListener('click', closeSheet);

  // Arrastar a alça para baixo fecha a folha
  (function dragToClose() {
    let y0 = null, dy = 0;
    const start = e => {
      // não captura toques que começam num botão (senão o clique do ✕ seria roubado)
      if (landscape() || e.target.closest('button')) return;
      y0 = e.clientY; dy = 0;
      sheet.classList.add('dragging');
      e.currentTarget.setPointerCapture(e.pointerId);
    };
    const move = e => { if (y0 === null) return; dy = Math.max(0, e.clientY - y0); sheet.style.transform = `translateY(${dy}px)`; };
    const end = () => {
      if (y0 === null) return;
      y0 = null;
      sheet.classList.remove('dragging');
      sheet.style.transform = '';
      if (dy > 70) closeSheet();
    };
    for (const el of [$('#sheet-grab'), sheet.querySelector('.sheet-head')]) {
      el.addEventListener('pointerdown', start);
      el.addEventListener('pointermove', move);
      el.addEventListener('pointerup', end);
      el.addEventListener('pointercancel', end);
    }
  })();

  // ---------------- tour guiado ----------------
  tour = new Tour(app, {
    mount: document.body,
    onAction: a => { if (a === 'data') openSheet('data'); },
    onStep: () => requestAnimationFrame(updateCenter),
    onEnd: () => updateCenter(),
  });
  tourBtn.addEventListener('click', () => { haptic(8); closeSheet(); tour.start(); });

  // ---------------- animação ----------------
  const animBtn = $('#btn-anim');
  const refreshAnim = () => {
    const on = app.get('animate');
    animBtn.setAttribute('aria-pressed', String(on));
    animBtn.querySelector('.ico').outerHTML = ICONS(on ? 'pause' : 'play');
  };
  animBtn.addEventListener('click', () => { haptic(5); app.set('animate', !app.get('animate')); toast(app.get('animate') ? 'Disco animado' : 'Animação pausada'); });
  app.on('param', id => { if (id === 'animate') refreshAnim(); });

  // ---------------- giroscópio: incline o aparelho para orbitar ----------------
  const gyroBtn = $('#btn-gyro');
  let gyro = null; // { x0, y0, az0, el0, got }
  const tilt = e => {
    const ang = (screen.orientation && screen.orientation.angle) || window.orientation || 0;
    const b = e.beta || 0, g = e.gamma || 0;
    if (ang === 90) return [b, -g];
    if (ang === -90 || ang === 270) return [-b, g];
    if (ang === 180) return [-g, -b];
    return [g, b];
  };
  function onOrient(e) {
    if (!gyro || e.beta === null) return;
    const [x, y] = tilt(e);
    if (!gyro.got) { gyro = { x0: x, y0: y, az0: app.get('azim'), el0: app.get('elev'), got: true, sx: x, sy: y }; return; }
    gyro.sx += (x - gyro.sx) * 0.35; // filtro passa-baixa contra tremor
    gyro.sy += (y - gyro.sy) * 0.35;
    app.set('azim', gyro.az0 - (gyro.sx - gyro.x0) * 2.0);
    app.set('elev', gyro.el0 + (gyro.sy - gyro.y0) * 1.2);
  }
  async function toggleGyro() {
    if (gyro) {
      gyro = null;
      window.removeEventListener('deviceorientation', onOrient);
      gyroBtn.setAttribute('aria-pressed', 'false');
      toast('Giroscópio desligado');
      return;
    }
    try {
      const D = window.DeviceOrientationEvent;
      if (!D) throw new Error('sem sensor');
      if (typeof D.requestPermission === 'function') {
        const r = await D.requestPermission(); // iOS 13+: precisa de gesto do usuário
        if (r !== 'granted') throw new Error('permissão negada');
      }
      gyro = { got: false };
      window.addEventListener('deviceorientation', onOrient);
      gyroBtn.setAttribute('aria-pressed', 'true');
      toast('Incline o aparelho para orbitar');
      setTimeout(() => {
        if (gyro && !gyro.got) {
          toast('Sensor indisponível (requer HTTPS e um aparelho com giroscópio)');
          gyro = null;
          window.removeEventListener('deviceorientation', onOrient);
          gyroBtn.setAttribute('aria-pressed', 'false');
        }
      }, 1800);
    } catch (err) {
      toast('Giroscópio indisponível: ' + err.message);
    }
  }
  gyroBtn.addEventListener('click', () => { haptic(5); toggleGyro(); });
  // ao arrastar com o dedo, o giroscópio recalibra a partir da nova posição
  app.on('interact', () => { if (gyro) gyro.got = false; });

  // ---------------- topo: captura, tela cheia, ajuda ----------------
  $('#btn-shot').addEventListener('click', async () => {
    haptic(10);
    try {
      const r = await app.capture();
      if (r === 'downloaded') toast('Imagem salva');
    } catch (_) { toast('Não foi possível salvar a imagem'); }
  });
  const de = document.documentElement;
  if (document.fullscreenEnabled || document.webkitFullscreenEnabled) {
    $('#btn-full').hidden = false;
    $('#btn-full').addEventListener('click', () => {
      const d = document;
      if (d.fullscreenElement || d.webkitFullscreenElement) (d.exitFullscreen || d.webkitExitFullscreen).call(d);
      else (de.requestFullscreen || de.webkitRequestFullscreen).call(de, { navigationUI: 'hide' });
    });
  }
  const help = $('#help');
  help.querySelector('[data-close]').innerHTML = ICONS('close');
  help.querySelector('[data-close]').addEventListener('click', () => help.close());
  $('#btn-help').addEventListener('click', () => (help.showModal ? help.showModal() : help.setAttribute('open', '')));

  // ---------------- estado ----------------
  const modeLabel = { interativo: 'interativo', refinando: 'refinando', pronto: 'pronto', aguardando: 'pronto', iniciando: 'iniciando' };
  app.on('stats', s => {
    const parts = [`a ${Fmt.fixed(app.get('spin'), 2)}`, modeLabel[s.mode] || s.mode];
    if (s.mode === 'refinando') parts.push(`${s.samples}/${s.target}`);
    if (s.fps > 0 && s.mode === 'interativo') parts.push(`${Math.round(s.fps)} fps`);
    $('#chip').textContent = parts.join(' · ');
    const p = $('#progress');
    const v = s.mode === 'interativo' ? 0 : Math.min(1, s.progress || s.samples / Math.max(s.target, 1));
    p.style.width = (v * 100).toFixed(1) + '%';
    p.style.opacity = v >= 1 ? '0' : '1';
  });

  // gancho de depuração/testes automatizados
  window.blackHoleApp = app;

  // ---------------- início ----------------
  try {
    await app.start();
    $('#loading').classList.add('done');
    setTimeout(() => $('#loading').remove(), 700);
    refreshAnim();
    if (app.renderer.direct) toast('Modo de compatibilidade: sem HDR nem refinamento');
  } catch (err) {
    console.error(err);
    $('#loading-text').outerHTML = `<div class="error-box">Não foi possível iniciar o WebGL2.\n\n${String(err.message || err)}\n\nAtualize o navegador (Chrome, Safari 15+, Firefox ou Samsung Internet).</div>`;
    document.querySelector('.loader-ring').remove();
  }
})();
