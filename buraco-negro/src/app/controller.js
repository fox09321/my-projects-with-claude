/*
 * controller.js — Estado da aplicação, entrada do usuário e laço de renderização.
 * Compartilhado pelas versões desktop e mobile; as interfaces só escutam eventos e chamam
 * app.set(id, valor), app.applyPreset(id), app.capture() etc.
 */
class BlackHoleApp {
  constructor({ canvas, overlay, platform = 'desktop', overrides = {} }) {
    this.canvas = canvas;
    this.overlay = overlay;
    this.platform = platform;
    this.listeners = {};
    this.defaults = {};
    for (const p of PARAMS) if ('def' in p) this.defaults[p.id] = p.def;
    Object.assign(this.defaults, overrides);
    if (window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches) this.defaults.animate = false;
    this.P = Object.assign({}, this.defaults);
    this.animTime = 0;
    this.raf = 0;
    this.prevNow = null;
    this.dragging = false;
    this.vel = { az: 0, el: 0 };
    this.overlayDirty = true;
    this.dataDirty = true;
    this.lastStats = 0;
    this.fpsEma = 0;
    this.hashTimer = 0;
    this.activePreset = null;
    this.center = [0.5, 0.5];        // centro óptico atual (fração da tela, y para cima)
    this.centerTarget = [0.5, 0.5];  // alvo (animado suavemente)
    this._readHash();
  }

  // ---------------------------------------------------------------------------
  // Eventos
  // ---------------------------------------------------------------------------
  on(evt, fn) { (this.listeners[evt] = this.listeners[evt] || []).push(fn); return this; }
  _emit(evt, ...args) { (this.listeners[evt] || []).forEach(fn => fn(...args)); }

  // ---------------------------------------------------------------------------
  // Ciclo de vida
  // ---------------------------------------------------------------------------
  async start() {
    this.renderer = new BlackHoleRenderer(this.canvas, {
      maxDpr: this.platform === 'mobile' ? 2 : 2,
      targetMs: this.platform === 'mobile' ? 34 : 24,
      refineBudgetMs: this.platform === 'mobile' ? 45 : 40,
      cacheMaxPx: this.platform === 'mobile' ? 0.8e6 : 2.2e6,
      maxRefinePx: this.platform === 'mobile' ? 2.5e6 : 8.3e6,
      onStatus: msg => this._emit('status', msg),
      onSlow: () => this._degradeQuality(),
      // o laço dorme sem trabalho: depois de recuperar o contexto, acorda e redesenha
      onRestored: () => { this.renderer.resetClock(); this.overlayDirty = true; this.wake(); },
    });
    this._applyQuality();
    const t0 = performance.now();
    await this.renderer.init();
    this.compileMs = performance.now() - t0;
    this._resize();
    if (typeof ResizeObserver !== 'undefined') {
      new ResizeObserver(() => this._resize()).observe(this.canvas);
    } else {
      window.addEventListener('resize', () => this._resize());
    }
    this._bindInput();
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) { cancelAnimationFrame(this.raf); this.raf = 0; }
      else this.wake();
    });
    this._emit('ready', { gpu: this.renderer.gpuName, direct: this.renderer.direct, compileMs: this.compileMs });
    for (const p of PARAMS) if ('def' in p) this._emit('param', p.id, this.P[p.id]);
    this.wake();
  }

  _resize() {
    const r = this.canvas.getBoundingClientRect();
    this.cssW = Math.max(1, r.width);
    this.cssH = Math.max(1, r.height);
    this.renderer && this.renderer.resize(this.cssW, this.cssH);
    if (this.overlay) {
      const dpr = Math.min(window.devicePixelRatio || 1, 3);
      this.overlay.width = Math.round(this.cssW * dpr);
      this.overlay.height = Math.round(this.cssH * dpr);
    }
    this.overlayDirty = true;
    this.wake();
  }

  /** Aparelho lento mesmo na resolução mínima: desce um nível de qualidade (uma vez por nível). */
  _degradeQuality() {
    const order = ['low', 'medium', 'high', 'ultra'];
    const i = order.indexOf(this.P.quality);
    if (i <= 0 || this.autoDegraded === this.P.quality) return;
    this.autoDegraded = order[i - 1];
    this.set('quality', order[i - 1]);
    this._emit('toast', 'Qualidade reduzida automaticamente para manter a fluidez');
  }

  _applyQuality() {
    const q = QUALITY[this.P.quality] || QUALITY.high;
    const mobile = this.platform === 'mobile';
    this.renderer.setQuality({
      interMax: mobile ? Math.min(q.interMax, 0.7) : q.interMax,
      // no celular o refinamento vai um pouco acima de 1 pixel CSS (telas retina), limitado pelo DPR
      refineScale: Math.min(q.refineScale * (mobile ? 1.15 : 1), Math.max(1, window.devicePixelRatio || 1)),
      targetSamples: q.targetSamples,
      tile: mobile ? Math.min(q.tile, 128) : q.tile,
    });
  }

  // ---------------------------------------------------------------------------
  // Parâmetros
  // ---------------------------------------------------------------------------
  get(id) { return this.P[id]; }

  set(id, value, { silent = false, fromPreset = false } = {}) {
    const p = PARAM_BY_ID[id];
    if (!p) return;
    if (p.type === 'range') {
      value = Number(value);
      if (!isFinite(value)) return;
      if (p.wrap) value = ((value - p.min) % (p.max - p.min) + (p.max - p.min)) % (p.max - p.min) + p.min;
      value = Math.min(Math.max(value, p.min), p.max);
    } else if (p.type === 'check') {
      value = !!value;
    } else if (p.type === 'select') {
      if (!p.options.some(o => o[0] === value)) return;
    }
    if (this.P[id] === value) return;
    this.P[id] = value;
    if (!fromPreset && this.activePreset) { this.activePreset = null; this._emit('preset', null); }
    if (p.affects === 'quality' && this.renderer) this._applyQuality();
    if (p.affects === 'trace' || p.affects === 'overlay') this.overlayDirty = true;
    if (['spin', 'elev', 'massSolar', 'eddington', 'distancePc'].includes(id)) this.dataDirty = true;
    if (!silent) this._emit('param', id, value);
    this._scheduleHash();
    this.wake();
  }

  setMany(obj, opts) { for (const k in obj) this.set(k, obj[k], opts); }

  /**
   * Leva a cena a um conjunto de valores. Parâmetros numéricos que mudam a imagem são
   * interpolados em `ms` (distância e temperatura em escala log, azimute pelo menor arco);
   * o resto muda na hora. Qualquer toque/arrasto cancela a transição.
   */
  tweenTo(values, ms = 900) {
    const from = {}, to = {}, now = {};
    for (const k in values) {
      const p = PARAM_BY_ID[k], v = values[k];
      if (p && p.type === 'range' && (p.affects === 'trace' || p.affects === 'post') && typeof v === 'number' && ms > 0) {
        let a = this.P[k], b = v;
        if (p.wrap) { const span = p.max - p.min; b = a + ((((b - a) % span) + span * 1.5) % span - span / 2); }
        if (a !== b) { from[k] = a; to[k] = b; }
      } else now[k] = v;
    }
    this.setMany(now, { fromPreset: true });
    this.tween = Object.keys(to).length ? { from, to, t0: performance.now(), ms } : null;
    this.wake();
  }

  _stepTween(now) {
    const tw = this.tween;
    if (!tw) return;
    const x = Math.min(1, (now - tw.t0) / tw.ms);
    const f = x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2; // easeInOutCubic
    for (const k in tw.to) {
      const p = PARAM_BY_ID[k], a = tw.from[k], b = tw.to[k];
      const v = p.log ? a * Math.pow(b / a, f) : a + (b - a) * f;
      this.set(k, v, { fromPreset: true });
    }
    if (x >= 1) this.tween = null;
  }

  /** Valores completos de um cenário (padrões + os do cenário), com 'kepler' resolvido. */
  presetValues(values) {
    const keep = new Set(['quality', 'animate', 'animSpeed', 'autoOrbit', 'orbitSpeed']);
    const vals = {};
    for (const k in this.defaults) if (!keep.has(k)) vals[k] = this.defaults[k];
    Object.assign(vals, values);
    if (vals.camVel === 'kepler') {
      const P = Object.assign({}, this.P, vals);
      vals.camVel = Scene.keplerSpeed(P);
    }
    return vals;
  }

  applyPreset(id, { ms = 900 } = {}) {
    const pr = PRESETS.find(p => p.id === id);
    if (!pr) return;
    this.vel = { az: 0, el: 0 };
    this.tweenTo(this.presetValues(pr.values), ms);
    this.activePreset = id;
    this._emit('preset', id);
    this._emit('toast', pr.label);
  }

  resetView() {
    this.vel = { az: 0, el: 0 };
    this.setMany({ dist: this.defaults.dist, elev: this.defaults.elev, azim: this.defaults.azim, fov: this.defaults.fov });
  }

  resetAll() {
    this.vel = { az: 0, el: 0 };
    this.setMany(Object.assign({}, this.defaults, { quality: this.P.quality }));
  }

  action(name) {
    if (name === 'kepler') this.set('camVel', Scene.keplerSpeed(this.P));
  }

  /**
   * Desloca o centro óptico para que o buraco negro fique no meio da área visível quando um
   * painel cobre parte da tela (ex.: folha inferior no celular). Frações da tela, y para cima.
   */
  setViewCenter(cx, cy) {
    this.centerTarget = [cx, cy];
    this.wake();
  }

  /** Movimento incremental da câmera (teclado, giroscópio). */
  nudge(dAz = 0, dEl = 0, zoom = 1) {
    if (dAz) this.set('azim', this.P.azim + dAz);
    if (dEl) this.set('elev', this.P.elev + dEl);
    if (zoom !== 1) this.set('dist', this.P.dist * zoom);
  }

  // ---------------------------------------------------------------------------
  // Estado na URL (#spin=0.9&elev=8…) — permite compartilhar uma vista exata
  // ---------------------------------------------------------------------------
  _serialize() {
    // Compara com o padrão do ESQUEMA (não o da plataforma): um link copiado no celular abre
    // igual no computador, mesmo com padrões diferentes de FOV/distância em cada versão.
    const parts = [];
    for (const p of PARAMS) {
      if (!('def' in p)) continue;
      const v = this.P[p.id];
      if (v === p.def) continue;
      let s;
      if (p.type === 'range') s = p.log ? Number(v.toPrecision(4)) : Number(v.toFixed(Math.max(0, -Math.floor(Math.log10(p.step)))));
      else if (p.type === 'check') s = v ? 1 : 0;
      else s = v;
      parts.push(`${p.id}=${encodeURIComponent(s)}`);
    }
    return parts.join('&');
  }

  _readHash() {
    const h = (location.hash || '').replace(/^#/, '');
    if (!h) return;
    for (const kv of h.split('&')) {
      const [k, raw] = kv.split('=');
      const p = PARAM_BY_ID[k];
      if (!p || raw === undefined) continue;
      const v = decodeURIComponent(raw);
      if (p.type === 'range') { const n = Number(v); if (isFinite(n)) this.P[k] = Math.min(Math.max(n, p.min), p.max); }
      else if (p.type === 'check') this.P[k] = v === '1' || v === 'true';
      else if (p.type === 'select' && p.options.some(o => o[0] === v)) this.P[k] = v;
    }
  }

  _scheduleHash() {
    clearTimeout(this.hashTimer);
    this.hashTimer = setTimeout(() => {
      try {
        const s = this._serialize();
        history.replaceState(null, '', s ? '#' + s : location.pathname + location.search);
      } catch (_) { /* file:// em alguns navegadores */ }
    }, 400);
  }

  shareURL() {
    const s = this._serialize();
    return location.href.split('#')[0] + (s ? '#' + s : '');
  }

  // ---------------------------------------------------------------------------
  // Captura de imagem
  // ---------------------------------------------------------------------------
  async capture() {
    const blob = await this.renderer.capture();
    if (!blob) throw new Error('Falha na captura');
    const name = `buraco-negro-a${this.P.spin.toFixed(2)}-el${Math.round(this.P.elev)}.png`;
    const file = typeof File !== 'undefined' ? new File([blob], name, { type: 'image/png' }) : null;
    if (this.platform === 'mobile' && file && navigator.canShare && navigator.canShare({ files: [file] })) {
      try { await navigator.share({ files: [file], title: 'Buraco negro' }); return 'shared'; }
      catch (e) { if (e && e.name === 'AbortError') return 'cancelled'; }
    }
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = name;
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 4000);
    return 'downloaded';
  }

  /**
   * Foto em alta resolução (fora da tela). O laço normal fica pausado durante a renderização
   * e o centro óptico volta ao meio (na foto não há painéis cobrindo a cena).
   */
  async photo({ longSide = 3840, maxPx = 8.3e6, samples = 16, onProgress, signal } = {}) {
    if (this.exporting) throw new Error('já existe uma foto em andamento');
    const aspect = this.cssW / this.cssH;
    let w = aspect >= 1 ? longSide : longSide * aspect, h = aspect >= 1 ? longSide / aspect : longSide;
    const k = Math.min(1, Math.sqrt(maxPx / (w * h)));
    w = Math.round(w * k); h = Math.round(h * k);
    this.exporting = true;
    cancelAnimationFrame(this.raf);
    this.raf = 0;
    try {
      const q = QUALITY[this.P.quality] || QUALITY.high;
      // a foto usa no mínimo a precisão de integração da qualidade "alta"
      const best = q.eps <= QUALITY.high.eps ? q : QUALITY.high;
      this.renderer.setTrace(Scene.traceUniforms(this.P, this.animTime, best, [0.5, 0.5]));
      this.renderer.setPost(Scene.postUniforms(this.P));
      const blob = await this.renderer.renderPhoto({ width: w, height: h, samples, onProgress, signal });
      const name = `buraco-negro-${w}x${h}-a${this.P.spin.toFixed(2)}.png`;
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url; a.download = name;
      document.body.appendChild(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 10000);
      return { w, h, bytes: blob.size, name };
    } finally {
      this.exporting = false;
      this.renderer.invalidate();
      this.wake();
    }
  }

  // ---------------------------------------------------------------------------
  // Entrada: arrastar (orbitar), pinça e roda (zoom), toque duplo (centralizar)
  // ---------------------------------------------------------------------------
  _bindInput() {
    const c = this.canvas;
    const pointers = new Map();
    let pinch = 0;
    let lastTap = 0, lastTapX = 0, lastTapY = 0;
    let lastMoveT = 0;

    const sens = () => 0.25 * Math.max(0.35, this.P.fov / 50);

    c.addEventListener('pointerdown', e => {
      try { c.setPointerCapture(e.pointerId); } catch (_) {}
      pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      this.vel = { az: 0, el: 0 };
      this.tween = null; // o usuário assumiu o controle
      this.dragging = true;
      lastMoveT = performance.now();
      if (pointers.size === 2) {
        const [a, b] = [...pointers.values()];
        pinch = Math.hypot(a.x - b.x, a.y - b.y);
      }
      if (e.pointerType !== 'mouse' && pointers.size === 1) {
        const now = performance.now();
        if (now - lastTap < 320 && Math.hypot(e.clientX - lastTapX, e.clientY - lastTapY) < 40) this.resetView();
        lastTap = now; lastTapX = e.clientX; lastTapY = e.clientY;
      }
      this._emit('interact');
      this.wake();
    });

    c.addEventListener('pointermove', e => {
      const prev = pointers.get(e.pointerId);
      if (!prev) return;
      const cur = { x: e.clientX, y: e.clientY };
      pointers.set(e.pointerId, cur);
      const now = performance.now();
      const dtm = Math.max(now - lastMoveT, 1);
      lastMoveT = now;
      if (pointers.size === 1) {
        const k = sens();
        const dAz = -(cur.x - prev.x) * k, dEl = (cur.y - prev.y) * k;
        this.set('azim', this.P.azim + dAz);
        this.set('elev', this.P.elev + dEl);
        // velocidade (graus/ms) suavizada, para a inércia ao soltar
        this.vel.az = 0.6 * this.vel.az + 0.4 * dAz / dtm;
        this.vel.el = 0.6 * this.vel.el + 0.4 * dEl / dtm;
      } else if (pointers.size === 2) {
        const [a, b] = [...pointers.values()];
        const d = Math.hypot(a.x - b.x, a.y - b.y);
        if (pinch > 0 && d > 0) this.set('dist', this.P.dist * pinch / d);
        pinch = d;
        this.vel = { az: 0, el: 0 };
      }
    });

    const up = e => {
      if (!pointers.delete(e.pointerId)) return;
      pinch = 0; // com um dedo restante, o arrasto continua normalmente
      if (pointers.size === 0) {
        this.dragging = false;
        if (performance.now() - lastMoveT > 80) this.vel = { az: 0, el: 0 };
        this.wake();
      }
    };
    c.addEventListener('pointerup', up);
    c.addEventListener('pointercancel', up);
    c.addEventListener('lostpointercapture', up);

    c.addEventListener('wheel', e => {
      e.preventDefault();
      const unit = e.deltaMode === 1 ? 40 : e.deltaMode === 2 ? 800 : 1;
      this.set('dist', this.P.dist * Math.exp(e.deltaY * unit * 0.0012));
      this._emit('interact');
    }, { passive: false });

    c.addEventListener('dblclick', () => this.resetView());
    c.addEventListener('contextmenu', e => e.preventDefault());
  }

  // ---------------------------------------------------------------------------
  // Laço principal (dorme quando não há nada a fazer — economiza bateria)
  // ---------------------------------------------------------------------------
  wake() {
    // durante o próprio _tick o agendamento é decidido no final dele (evita 2 rAF por quadro)
    if (this.raf || this.inTick || this.exporting || document.hidden || !this.renderer) return;
    this.raf = requestAnimationFrame(t => this._tick(t));
  }

  _animatingDisk() {
    return this.P.animate && this.P.disk && this.P.view === 'real';
  }

  _tick(now) {
    this.raf = 0;
    this.inTick = true;
    try { this._step(now); } finally { this.inTick = false; }
  }

  _step(now) {
    const P = this.P;
    const dt = this.prevNow === null ? 16 : Math.min(now - this.prevNow, 100);
    this.prevNow = now;

    // Animações
    this._stepTween(now);
    if (this._animatingDisk()) this.animTime += dt / 1000 * P.animSpeed;
    if (P.autoOrbit && !this.dragging) this.set('azim', P.azim + P.orbitSpeed * dt / 1000);
    if (!this.dragging && (Math.abs(this.vel.az) > 1e-3 || Math.abs(this.vel.el) > 1e-3)) {
      this.set('azim', P.azim + this.vel.az * dt);
      this.set('elev', P.elev + this.vel.el * dt);
      const decay = Math.exp(-dt / 320);
      this.vel.az *= decay;
      this.vel.el *= decay;
      if (P.elev <= -89 || P.elev >= 89) this.vel.el = 0;
    }

    // Centro óptico: aproxima-se do alvo exponencialmente (~150 ms)
    const ct = this.centerTarget, cc = this.center;
    if (Math.abs(ct[0] - cc[0]) + Math.abs(ct[1] - cc[1]) > 1e-4) {
      const k = 1 - Math.exp(-dt / 70);
      this.center = [cc[0] + (ct[0] - cc[0]) * k, cc[1] + (ct[1] - cc[1]) * k];
      if (Math.abs(ct[0] - this.center[0]) + Math.abs(ct[1] - this.center[1]) < 2e-3) this.center = ct.slice();
      this.overlayDirty = true;
    }

    const q = QUALITY[P.quality] || QUALITY.high;
    this.renderer.setTrace(Scene.traceUniforms(P, this.animTime, q, this.center));
    this.renderer.setPost(Scene.postUniforms(P));
    const drew = this.renderer.frame(now);
    if (drew) {
      this.fpsEma = this.fpsEma ? 0.9 * this.fpsEma + 0.1 * (1000 / Math.max(dt, 1)) : 1000 / Math.max(dt, 1);
    }

    if (this.overlayDirty) { this._drawOverlay(); this.overlayDirty = false; }
    if (this.dataDirty) { this.dataDirty = false; this._emit('data', Scene.physicalData(P), Scene.derived(P)); }
    if (now - this.lastStats > 250) {
      this.lastStats = now;
      this._emit('stats', Object.assign({ fps: this.fpsEma, gpu: this.renderer.gpuName }, this.renderer.stats));
    }

    const centering = Math.abs(this.centerTarget[0] - this.center[0]) + Math.abs(this.centerTarget[1] - this.center[1]) > 1e-4;
    const moving = this._animatingDisk() || P.autoOrbit || this.dragging || centering || !!this.tween ||
      Math.abs(this.vel.az) > 1e-3 || Math.abs(this.vel.el) > 1e-3;
    if (moving || this.renderer.busy()) {
      this.raf = requestAnimationFrame(t => this._tick(t));
    } else {
      // dormindo: o próximo quadro após acordar não deve contar para a medição de tempo
      this.prevNow = null;
      this.renderer.resetClock();
      this.fpsEma = 0;
      this._emit('stats', Object.assign({ fps: 0, gpu: this.renderer.gpuName }, this.renderer.stats));
    }
  }

  // ---------------------------------------------------------------------------
  // Sobreposição 2D: contorno teórico da sombra
  // ---------------------------------------------------------------------------
  _drawOverlay() {
    const o = this.overlay;
    if (!o) return;
    const ctx = o.getContext('2d');
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, o.width, o.height);
    if (!this.P.overlay) return;
    const sx = o.width / this.cssW;
    ctx.setTransform(sx, 0, 0, sx, 0, 0);
    const pts = Scene.shadowOverlay(this.P, this.cssW, this.cssH, this.center);
    if (pts.length < 3) return;
    ctx.lineWidth = 1.5;
    ctx.setLineDash([6, 5]);
    ctx.strokeStyle = 'rgba(90, 220, 255, 0.95)';
    ctx.shadowColor = 'rgba(0, 0, 0, 0.8)';
    ctx.shadowBlur = 3;
    ctx.beginPath();
    pts.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
    ctx.closePath();
    ctx.stroke();
    // rótulo
    let top = pts[0];
    for (const p of pts) if (p[1] < top[1]) top = p;
    ctx.setLineDash([]);
    ctx.font = '600 12px system-ui, -apple-system, Segoe UI, Roboto, sans-serif';
    ctx.fillStyle = 'rgba(150, 235, 255, 0.95)';
    ctx.textAlign = 'center';
    ctx.fillText('sombra teórica (curva crítica)', top[0], Math.max(top[1] - 10, 14));
  }
}
