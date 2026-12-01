/*
 * renderer.js — Pipeline WebGL2 do buraco negro.
 *
 *   traçado (HDR, RGBA16F) ──► bloom (cadeia de mips) ──► composição (tone mapping) ──► tela
 *
 * Estratégia de desempenho (essencial no celular):
 *  • Modo INTERATIVO: enquanto algo muda (arrasto, animação), traça um quadro inteiro numa
 *    resolução reduzida que se ajusta sozinha ao tempo de quadro medido (resolução dinâmica).
 *  • Modo REFINAMENTO: parado, traça na resolução final com subpixel jitter (sequência de
 *    Halton) e acumula N amostras por média móvel feita pelo próprio blending do hardware
 *    (CONSTANT_ALPHA = 1/(n+1)), em blocos (tiles) para nunca travar a GPU por muito tempo —
 *    longas chamadas de desenho podem acionar o watchdog e derrubar o contexto no celular.
 *  • Ao terminar as N amostras, não faz mais nada (economia de bateria).
 *  • Mudanças só de pós-processamento (exposição, bloom, tone mapping) apenas recompõem a
 *    imagem já acumulada, sem refazer o traçado.
 *  • CACHE DE GEODÉSICAS: com a câmera parada as geodésicas não mudam com o tempo. Um traçado
 *    (variante GBUFFER, 4 alvos MRT) grava por pixel os dois primeiros cruzamentos do disco
 *    (r, φ, atraso da luz, g, cos i) e a cor do céu; a cada quadro da animação — ou ao mexer
 *    só em parâmetros de emissão (temperatura, turbulência…) — um passe leve (shade.frag)
 *    recalcula apenas a emissão do disco, em resolução cheia.
 *
 * Depende de SHADERS (gerado pelo build a partir de src/render/shaders/*.glsl) e de
 * BlackbodyColor (src/physics/color.js).
 */
// Uniformes que só afetam a emissão do disco: mudá-los não invalida o cache de geodésicas
const SHADE_ONLY_UNIFORMS = new Set(['uTime', 'uTPeak', 'uLogYNorm', 'uTurb', 'uOpacity', 'uProfile', 'uOctaves', 'uSpot']);

class BlackHoleRenderer {
  constructor(canvas, options = {}) {
    this.canvas = canvas;
    this.cfg = Object.assign({
      maxDpr: 2,
      interMin: 0.2,          // escala mínima (relativa ao pixel CSS) no modo interativo
      interMax: 1.0,          // escala máxima no modo interativo
      refineScale: 1.0,       // escala do refinamento
      targetSamples: 24,      // amostras acumuladas no refinamento
      targetMs: 24,           // tempo de quadro desejado no modo interativo
      refineBudgetMs: 40,     // tempo de quadro tolerado durante o refinamento
      tile: 192,              // tamanho do bloco de refinamento (px)
      idleDelay: 140,         // ms sem mudanças antes de começar a refinar
      bloomLevels: 7,
      maxRefinePx: 8.3e6,     // teto de pixels do refinamento (memória em monitores 4K)
      cacheMaxPx: 2.2e6,      // teto de pixels do cache de geodésicas (40 bytes/pixel)
    }, options);
    this.onStatus = options.onStatus || (() => {});
    this.onSlow = options.onSlow || (() => {});
    this.onRestored = options.onRestored || (() => {});
    this.slowFrames = 0;
    this.trace = {};           // uniformes do traçado
    this.post = { exposure: 0, bloom: 0.12, vignette: 0.35, saturation: 1, tonemap: 0, diag: 0 };
    this.interScale = Math.min(0.6, this.cfg.interMax);
    this.dirty = true;          // geometria mudou: refaz o traçado
    this.shadeDirty = false;    // só a emissão do disco mudou: o cache serve
    this.needComposite = true;
    this.lastChange = 0;
    this.lastGeom = 0;
    this.cacheTilesPerFrame = 1;
    this.frameNo = 0;
    this.lastKind = null;
    this.lastTime = null;
    this.emaInter = this.cfg.targetMs;
    this.tilesPerFrame = 1;
    this.stats = { mode: 'iniciando', w: 0, h: 0, samples: 0, target: 0, ms: 0 };
    this.lost = false;
    this.ready = false;

    const gl = canvas.getContext('webgl2', {
      alpha: false, antialias: false, depth: false, stencil: false,
      premultipliedAlpha: false, preserveDrawingBuffer: false, powerPreference: 'high-performance',
    });
    if (!gl) throw new Error('Este navegador não oferece WebGL2.');
    this.gl = gl;

    canvas.addEventListener('webglcontextlost', e => {
      e.preventDefault();
      this.lost = true;
      this.ready = false;
      this.onStatus('Contexto gráfico perdido — tentando restaurar…');
    });
    canvas.addEventListener('webglcontextrestored', () => {
      this.lost = false;
      // recria tudo (programas, tabela, alvos) e avisa o app para voltar a desenhar
      this.init().then(() => { this.onStatus('Gráficos restaurados'); this.onRestored(); })
        .catch(err => this.onStatus(String(err)));
    });
  }

  // ---------------------------------------------------------------------------
  // Inicialização
  // ---------------------------------------------------------------------------
  async init() {
    const gl = this.gl;
    this.extFloat32 = gl.getExtension('EXT_color_buffer_float');
    this.extFloat = this.extFloat32 || gl.getExtension('EXT_color_buffer_half_float');
    this.direct = !this.extFloat; // sem alvos HDR: traça direto na tela (modo de compatibilidade)
    this.canCache = !!this.extFloat32 && this.cfg.cache !== false; // o cache precisa de RGBA32F
    this.extPar = gl.getExtension('KHR_parallel_shader_compile');

    const gpu = gl.getExtension('WEBGL_debug_renderer_info');
    this.gpuName = gpu ? gl.getParameter(gpu.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER);

    // Triângulo de tela cheia
    this.vao = gl.createVertexArray();
    gl.bindVertexArray(this.vao);
    const buf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);

    const traceSrc = this.direct ? SHADERS.trace.replace('#version 300 es', '#version 300 es\n#define DIRECT 1') : SHADERS.trace;
    const progs = { trace: this._program(SHADERS.vert, traceSrc) };
    if (!this.direct) {
      progs.down = this._program(SHADERS.vert, SHADERS.bloomDown);
      progs.up = this._program(SHADERS.vert, SHADERS.bloomUp);
      progs.comp = this._program(SHADERS.vert, SHADERS.composite);
    }
    await this._waitLinked(Object.values(progs));
    this.progs = {};
    for (const [k, v] of Object.entries(progs)) this.progs[k] = this._introspect(v.p);

    this._createLUT();
    // Os programas do cache de geodésicas só são necessários depois: compilam após a primeira
    // imagem, fora do caminho crítico da abertura.
    this.pendingCache = null;
    if (this.canCache) setTimeout(() => this._startCacheCompile(), 60);
    this.targets = { inter: null, refine: null, shade: null };
    this.cache = { fbo: null, tex: [], w: 0, h: 0, tile: 0, complete: false };
    this.lastSrc = null;
    this.bloomChain = [];
    this.refine = { samples: 0, tile: 0, tilesX: 0, tilesY: 0 };
    this.ready = true;
    this.dirty = true;
    this.needComposite = true;
    this.resize(this._cssW || this.canvas.clientWidth || 1, this._cssH || this.canvas.clientHeight || 1);
  }

  _program(vsSrc, fsSrc) {
    const gl = this.gl;
    const mk = (type, src) => { const s = gl.createShader(type); gl.shaderSource(s, src); gl.compileShader(s); return s; };
    const vs = mk(gl.VERTEX_SHADER, vsSrc), fs = mk(gl.FRAGMENT_SHADER, fsSrc);
    const p = gl.createProgram();
    gl.attachShader(p, vs);
    gl.attachShader(p, fs);
    gl.bindAttribLocation(p, 0, 'aPos');
    gl.linkProgram(p);
    return { p, vs, fs };
  }

  async _waitLinked(list) {
    const gl = this.gl;
    if (this.extPar) {
      // Compilação assíncrona: não bloqueia a página enquanto o driver compila
      const done = () => list.every(o => gl.getProgramParameter(o.p, this.extPar.COMPLETION_STATUS_KHR));
      while (!done()) await new Promise(r => setTimeout(r, 30));
    }
    for (const o of list) {
      if (!gl.getProgramParameter(o.p, gl.LINK_STATUS)) {
        const log = [gl.getShaderInfoLog(o.vs), gl.getShaderInfoLog(o.fs), gl.getProgramInfoLog(o.p)].filter(Boolean).join('\n');
        throw new Error('Falha ao compilar shader:\n' + log);
      }
    }
  }

  _startCacheCompile() {
    if (this.lost || this.pendingCache || (this.progs && this.progs.gbuf)) return;
    this.pendingCache = [
      this._program(SHADERS.vert, SHADERS.trace.replace('#version 300 es', '#version 300 es\n#define GBUFFER 1')),
      this._program(SHADERS.vert, SHADERS.shade),
    ];
  }

  /** Os programas do cache estão prontos? (sem a extensão de compilação paralela, pode bloquear uma vez) */
  _cacheProgramsReady() {
    if (this.progs.gbuf) return true;
    const pend = this.pendingCache;
    if (!pend) return false;
    const gl = this.gl;
    if (this.extPar && !pend.every(o => gl.getProgramParameter(o.p, this.extPar.COMPLETION_STATUS_KHR))) return false;
    if (!pend.every(o => gl.getProgramParameter(o.p, gl.LINK_STATUS))) {
      console.warn('Cache de geodésicas indisponível:', pend.map(o => gl.getShaderInfoLog(o.fs)).join('\n'));
      this.canCache = false;
      this.pendingCache = null;
      return false;
    }
    this.progs.gbuf = this._introspect(pend[0].p);
    this.progs.shade = this._introspect(pend[1].p);
    this.pendingCache = null;
    return true;
  }

  _introspect(p) {
    const gl = this.gl;
    const u = {};
    const n = gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS);
    for (let i = 0; i < n; i++) {
      const info = gl.getActiveUniform(p, i);
      const name = info.name.replace(/\[0\]$/, '');
      u[name] = { loc: gl.getUniformLocation(p, info.name), type: info.type };
    }
    return { p, u };
  }

  _set(prog, name, v) {
    const e = prog.u[name];
    if (!e) return; // uniforme eliminado pelo compilador
    const gl = this.gl;
    switch (e.type) {
      case gl.FLOAT: gl.uniform1f(e.loc, v); break;
      case gl.FLOAT_VEC2: gl.uniform2fv(e.loc, v); break;
      case gl.FLOAT_VEC3: gl.uniform3fv(e.loc, v); break;
      case gl.FLOAT_VEC4: gl.uniform4fv(e.loc, v); break;
      case gl.INT: case gl.BOOL: case gl.SAMPLER_2D: gl.uniform1i(e.loc, v | 0); break;
      default: break;
    }
  }

  _createLUT() {
    const gl = this.gl;
    let lut;
    if (typeof BB_LUT !== 'undefined') {
      // tabela embutida pelo build (base64 de um Float32Array little-endian)
      const bin = atob(BB_LUT.b64), bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      lut = { data: new Float32Array(bytes.buffer), N: BB_LUT.N, log10Min: BB_LUT.log10Min, log10Max: BB_LUT.log10Max };
    } else {
      lut = BlackbodyColor.buildLUT(1024, 2.7, 7.7);
    }
    this.lutInfo = [lut.log10Min, lut.log10Max, lut.N];
    this.lut = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, this.lut);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, lut.N, 1, 0, gl.RGBA, gl.FLOAT, lut.data);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  }

  _texture(w, h, f32 = false) {
    const gl = this.gl;
    const tex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, tex);
    if (f32) gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, w, h, 0, gl.RGBA, gl.FLOAT, null);
    else gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA16F, w, h, 0, gl.RGBA, gl.HALF_FLOAT, null);
    const filt = f32 ? gl.NEAREST : gl.LINEAR;
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, filt);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, filt);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    return tex;
  }

  /** Cache de geodésicas: 1 alvo RGBA32F (r, φ) + 3 RGBA16F, desenhados juntos via MRT. */
  _ensureCache(w, h) {
    const gl = this.gl, c = this.cache;
    if (c.fbo && c.w === w && c.h === h) return c;
    c.tex.forEach(t => gl.deleteTexture(t));
    if (c.fbo) gl.deleteFramebuffer(c.fbo);
    c.tex = [this._texture(w, h, true), this._texture(w, h), this._texture(w, h), this._texture(w, h)];
    c.fbo = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, c.fbo);
    c.tex.forEach((t, i) => gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0 + i, gl.TEXTURE_2D, t, 0));
    gl.drawBuffers([gl.COLOR_ATTACHMENT0, gl.COLOR_ATTACHMENT1, gl.COLOR_ATTACHMENT2, gl.COLOR_ATTACHMENT3]);
    if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) {
      this.canCache = false; // driver sem MRT com esses formatos: segue sem cache
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      return null;
    }
    Object.assign(c, { w, h, tile: 0, complete: false });
    return c;
  }

  _target(w, h) {
    const gl = this.gl;
    const tex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA16F, w, h, 0, gl.RGBA, gl.HALF_FLOAT, null);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    const fbo = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
    if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) throw new Error('Framebuffer HDR incompleto');
    gl.clearColor(0, 0, 0, 1);
    gl.clear(gl.COLOR_BUFFER_BIT); // evita NaN de memória não inicializada no blending
    return { tex, fbo, w, h };
  }

  _freeTarget(t) {
    if (!t) return;
    this.gl.deleteTexture(t.tex);
    this.gl.deleteFramebuffer(t.fbo);
  }

  _ensureTarget(key, w, h) {
    const t = this.targets[key];
    if (t && t.w === w && t.h === h) return t;
    this._freeTarget(t);
    return (this.targets[key] = this._target(w, h));
  }

  // ---------------------------------------------------------------------------
  // API pública
  // ---------------------------------------------------------------------------

  /** Ajusta o tamanho em pixels CSS do canvas (chamar em resize). */
  resize(cssW, cssH) {
    this._cssW = Math.max(1, cssW);
    this._cssH = Math.max(1, cssH);
    if (!this.ready) return;
    const dpr = Math.min(window.devicePixelRatio || 1, this.cfg.maxDpr);
    if (this.direct) {
      this.dirty = true;
      return; // no modo direto o canvas tem o tamanho do traçado
    }
    const W = Math.max(1, Math.round(this._cssW * dpr));
    const H = Math.max(1, Math.round(this._cssH * dpr));
    if (this.canvas.width !== W || this.canvas.height !== H || !this.bloomChain.length) {
      this.canvas.width = W;
      this.canvas.height = H;
      this._buildBloom(Math.ceil(W / 2), Math.ceil(H / 2));
    }
    this.dirty = true;
  }

  setQuality(q) {
    Object.assign(this.cfg, q);
    this.interScale = Math.min(this.interScale, this.cfg.interMax);
    this.refine && (this.refine.samples = 0, this.refine.tile = 0);
    this.dirty = true;
  }

  /** Atualiza uniformes do traçado; só invalida a acumulação se algo de fato mudou. */
  setTrace(u) {
    let geom = false, shade = false;
    for (const k in u) {
      const a = u[k], b = this.trace[k];
      let ch = false;
      if (Array.isArray(a)) {
        if (!Array.isArray(b) || a.length !== b.length || a.some((x, i) => x !== b[i])) { ch = true; this.trace[k] = a.slice(); }
      } else if (a !== b) { ch = true; this.trace[k] = a; }
      if (ch) { if (SHADE_ONLY_UNIFORMS.has(k)) shade = true; else geom = true; }
    }
    if (geom) { this.dirty = true; if (this.cache) this.cache.complete = false, this.cache.tile = 0; }
    else if (shade) this.shadeDirty = true;
    return geom || shade;
  }

  setPost(p) {
    for (const k in p) {
      if (this.post[k] === p[k]) continue;
      this.post[k] = p[k];
      if (this.direct) this.dirty = true; else this.needComposite = true;
    }
  }

  invalidate() { this.dirty = true; }

  /** Há trabalho pendente (para o laço de animação decidir se continua). */
  busy() {
    if (!this.ready || this.lost) return false;
    if (this.dirty || this.shadeDirty) return true;
    if (this.direct) return false;
    return this.needComposite || this.refine.samples < this.cfg.targetSamples;
  }

  /**
   * Executa o trabalho de um quadro, na ordem de prioridade: geometria mudou → traçado
   * interativo; só a emissão mudou → cache (ou interativo enquanto o cache é construído);
   * parado → refinamento progressivo; só pós-processamento → recompõe. Devolve true se
   * algo foi desenhado.
   */
  frame(now) {
    if (!this.ready || this.lost) return false;
    const dt = this.lastTime === null ? null : now - this.lastTime;
    this.lastTime = now;
    if (dt !== null && dt < 1000) this._learn(dt);
    this.frameNo++;

    if (this.dirty) {
      // Geometria mudou (câmera, spin…): traçado completo em resolução interativa
      this.lastChange = this.lastGeom = now;
      this.dirty = this.shadeDirty = false;
      this.refine.samples = this.refine.tile = 0;
      this._renderInteractive();
      this.lastKind = 'inter';
      return true;
    }

    if (this.shadeDirty) {
      // Só a emissão do disco mudou (animação, temperatura…): usa o cache se estiver pronto
      this.shadeDirty = false;
      this.lastChange = now;
      this.refine.samples = this.refine.tile = 0;
      const useCache = this.canCache && !this.direct && (this.trace.uView | 0) === 0 && this._cacheProgramsReady();
      if (useCache && this.cache.complete) {
        this._renderShade();
        this.lastKind = 'shade';
        return true;
      }
      // Enquanto o cache não fica pronto, continua no modo interativo e o constrói aos poucos
      let mixed = false;
      if (useCache && now - this.lastGeom > this.cfg.idleDelay) { this._buildCacheTiles(); mixed = true; }
      if (useCache && this.cache.complete) this._renderShade(); else this._renderInteractive();
      this.lastKind = mixed ? 'cache' : 'inter';
      return true;
    }

    if (!this.direct && now - this.lastChange > this.cfg.idleDelay && this.refine.samples < this.cfg.targetSamples) {
      this._renderRefineTiles();
      this.lastKind = 'refine';
      return true;
    }

    if (this.needComposite && !this.direct) {
      this._composite(this.lastSrc || this._displaySource());
      this.lastKind = 'comp';
      return true;
    }
    this.lastKind = null;
    this.stats.mode = this.direct ? 'pronto' : (this.refine.samples >= this.cfg.targetSamples ? 'pronto' : 'aguardando');
    return false;
  }

  /**
   * Foto em alta resolução, fora da tela: traça w×h com `samples` amostras (jitter de Halton)
   * em tiles, cedendo a vez ao navegador entre lotes (a página não trava e o watchdog da GPU
   * não dispara). `overrides` permite trocar uniformes só para a foto (ex.: centro óptico).
   * Devolve um Blob PNG. Aceita AbortSignal para cancelar.
   */
  async renderPhoto({ width, height, samples = 16, overrides = {}, onProgress = () => {}, signal } = {}) {
    if (!this.ready || this.lost) throw new Error('renderizador indisponível');
    if (this.direct) throw new Error('indisponível no modo de compatibilidade');
    const gl = this.gl;
    const maxTex = gl.getParameter(gl.MAX_TEXTURE_SIZE);
    const w = Math.max(16, Math.min(Math.round(width), maxTex)), h = Math.max(16, Math.min(Math.round(height), maxTex));
    const saved = {};
    for (const k in overrides) { saved[k] = this.trace[k]; this.trace[k] = overrides[k]; }
    const acc = this._target(w, h);
    const out = { tex: gl.createTexture(), fbo: gl.createFramebuffer(), w, h };
    try {
      gl.bindTexture(gl.TEXTURE_2D, out.tex);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
      gl.bindFramebuffer(gl.FRAMEBUFFER, out.fbo);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, out.tex, 0);
      const T = 256, tx = Math.ceil(w / T), total = tx * Math.ceil(h / T);
      let batch = 1;
      for (let n = 0; n < samples; n++) {
        const jitter = n === 0 ? [0, 0] : [this._halton(n + 1, 2) - 0.5, this._halton(n + 1, 3) - 0.5];
        for (let tile = 0; tile < total;) {
          if (signal && signal.aborted) throw new DOMException('cancelado', 'AbortError');
          if (this.lost) throw new Error('contexto gráfico perdido durante a foto');
          gl.bindVertexArray(this.vao);
          gl.bindFramebuffer(gl.FRAMEBUFFER, acc.fbo);
          gl.viewport(0, 0, w, h);
          this._traceUniforms(w, h, jitter);
          gl.enable(gl.SCISSOR_TEST);
          gl.enable(gl.BLEND);
          gl.blendFunc(gl.CONSTANT_ALPHA, gl.ONE_MINUS_CONSTANT_ALPHA);
          gl.blendColor(0, 0, 0, 1 / (n + 1));
          const t0 = performance.now();
          for (let k = 0; k < batch && tile < total; k++, tile++) {
            gl.scissor((tile % tx) * T, Math.floor(tile / tx) * T, T, T);
            gl.drawArrays(gl.TRIANGLES, 0, 3);
          }
          gl.disable(gl.BLEND);
          gl.disable(gl.SCISSOR_TEST);
          // espera o navegador apresentar um quadro: o intervalo reflete o custo na GPU
          await new Promise(r => requestAnimationFrame(r));
          const dt = performance.now() - t0;
          batch = dt > 70 ? Math.max(1, Math.floor(batch * 0.6)) : dt < 35 ? Math.min(batch + 1, 64) : batch;
          onProgress((n + tile / total) / samples);
        }
      }
      this._composite(acc, out);
      const px = new Uint8Array(w * h * 4);
      gl.bindFramebuffer(gl.FRAMEBUFFER, out.fbo);
      gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, px);
      // WebGL lê de baixo para cima: inverte as linhas para a imagem
      const c2 = document.createElement('canvas');
      c2.width = w; c2.height = h;
      const ctx = c2.getContext('2d');
      const img = ctx.createImageData(w, h);
      const row = w * 4;
      for (let y = 0; y < h; y++) img.data.set(px.subarray((h - 1 - y) * row, (h - y) * row), y * row);
      ctx.putImageData(img, 0, 0);
      onProgress(1);
      return await new Promise((res, rej) => c2.toBlob(b => (b ? res(b) : rej(new Error('falha ao codificar PNG'))), 'image/png'));
    } finally {
      Object.assign(this.trace, saved);
      this._freeTarget(acc);
      gl.deleteTexture(out.tex);
      gl.deleteFramebuffer(out.fbo);
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      this.needComposite = true;
      this.resetClock();
    }
  }

  /** O laço parou e vai recomeçar: o próximo intervalo de tempo não é representativo. */
  resetClock() { this.lastTime = null; this.lastKind = null; }

  /** Captura a imagem atual (PNG). */
  capture() {
    if (!this.direct) this._composite(this.lastSrc || this._displaySource());
    return new Promise(res => this.canvas.toBlob(res, 'image/png'));
  }

  // ---------------------------------------------------------------------------
  // Controle adaptativo
  // ---------------------------------------------------------------------------
  _learn(dt) {
    if (this.lastKind === 'inter') {
      this.emaInter = 0.7 * this.emaInter + 0.3 * dt;
      this.stats.ms = this.emaInter;
      const t = this.cfg.targetMs;
      let s = this.interScale;
      if (this.emaInter > t * 1.25) s *= Math.max(0.7, Math.sqrt(t / this.emaInter));
      else if (this.emaInter < t * 0.75) s *= 1.08;
      s = Math.min(Math.max(s, this.cfg.interMin), this.cfg.interMax);
      if (Math.abs(s / this.interScale - 1) > 0.04) this.interScale = s;
      // Já na resolução mínima e ainda lento: avisa o app para baixar a qualidade
      if (this.interScale <= this.cfg.interMin * 1.05 && this.emaInter > t * 1.8) {
        if (++this.slowFrames > 24) { this.slowFrames = -90; this.onSlow(this.emaInter); }
      } else if (this.slowFrames > 0) this.slowFrames = 0;
    } else if (this.lastKind === 'cache') {
      if (dt > this.cfg.targetMs * 1.6) this.cacheTilesPerFrame = Math.max(1, Math.floor(this.cacheTilesPerFrame * 0.6));
      else if (dt < this.cfg.targetMs) this.cacheTilesPerFrame = Math.min(this.cacheTilesPerFrame + 1, 64);
    } else if (this.lastKind === 'refine') {
      if (dt > this.cfg.refineBudgetMs * 1.3) this.tilesPerFrame = Math.max(1, Math.floor(this.tilesPerFrame * 0.6));
      else if (dt < this.cfg.refineBudgetMs * 0.6) this.tilesPerFrame = Math.min(this.tilesPerFrame + 1, 64);
    }
  }

  // ---------------------------------------------------------------------------
  // Passes
  // ---------------------------------------------------------------------------
  _traceUniforms(w, h, jitter, pr = this.progs.trace) {
    const gl = this.gl;
    gl.useProgram(pr.p);
    for (const k in this.trace) this._set(pr, k, this.trace[k]);
    this._set(pr, 'uRes', [w, h]);
    this._set(pr, 'uJitter', jitter);
    this._set(pr, 'uPixAng', 2 * (this.trace.uTanHalf || 0.5) / Math.min(w, h));
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.lut);
    this._set(pr, 'uBB', 0);
    this._set(pr, 'uBBInfo', this.lutInfo);
  }

  _interSize() {
    const s = this.interScale;
    return [Math.max(8, Math.round(this._cssW * s)), Math.max(8, Math.round(this._cssH * s))];
  }

  _renderInteractive() {
    const gl = this.gl;
    const [w, h] = this._interSize();
    gl.bindVertexArray(this.vao);
    gl.disable(gl.BLEND);
    gl.disable(gl.SCISSOR_TEST);
    if (this.direct) {
      if (this.canvas.width !== w || this.canvas.height !== h) { this.canvas.width = w; this.canvas.height = h; }
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      gl.viewport(0, 0, w, h);
      this._traceUniforms(w, h, [0, 0]);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      Object.assign(this.stats, { mode: 'interativo', w, h, samples: 1, target: 1 });
      return;
    }
    const t = this._ensureTarget('inter', w, h);
    gl.bindFramebuffer(gl.FRAMEBUFFER, t.fbo);
    gl.viewport(0, 0, w, h);
    this._traceUniforms(w, h, [0, 0]);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    this._composite(t);
    Object.assign(this.stats, { mode: 'interativo', w, h, samples: 1, target: this.cfg.targetSamples });
  }

  /** Escala limitada para que a área (pixels CSS × escala²) não passe de maxPx. */
  _capScale(s, maxPx) {
    return Math.min(s, Math.sqrt(maxPx / Math.max(this._cssW * this._cssH, 1)));
  }

  /** Tamanho do cache: resolução de refinamento, ≤ 1 pixel por pixel CSS e ≤ cacheMaxPx. */
  _cacheSize() {
    const s = this._capScale(Math.min(this.cfg.refineScale, 1.0), this.cfg.cacheMaxPx);
    return [Math.max(8, Math.round(this._cssW * s)), Math.max(8, Math.round(this._cssH * s))];
  }

  _buildCacheTiles() {
    const gl = this.gl;
    const [w, h] = this._cacheSize();
    const c = this._ensureCache(w, h);
    if (!c || c.complete) return;
    const T = this.cfg.tile;
    const tx = Math.ceil(w / T), total = tx * Math.ceil(h / T);
    gl.bindVertexArray(this.vao);
    gl.bindFramebuffer(gl.FRAMEBUFFER, c.fbo);
    gl.viewport(0, 0, w, h);
    gl.disable(gl.BLEND);
    this._traceUniforms(w, h, [0, 0], this.progs.gbuf);
    gl.enable(gl.SCISSOR_TEST);
    for (let k = 0; k < this.cacheTilesPerFrame && c.tile < total; k++, c.tile++) {
      gl.scissor((c.tile % tx) * T, Math.floor(c.tile / tx) * T, T, T);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    }
    gl.disable(gl.SCISSOR_TEST);
    if (c.tile >= total) c.complete = true;
    this.stats.cacheProgress = c.tile / total;
  }

  _renderShade() {
    const gl = this.gl, c = this.cache;
    const t = this._ensureTarget('shade', c.w, c.h);
    gl.bindVertexArray(this.vao);
    gl.bindFramebuffer(gl.FRAMEBUFFER, t.fbo);
    gl.viewport(0, 0, c.w, c.h);
    gl.disable(gl.BLEND);
    const pr = this.progs.shade;
    gl.useProgram(pr.p);
    for (const k in this.trace) this._set(pr, k, this.trace[k]);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.lut);
    this._set(pr, 'uBB', 0);
    this._set(pr, 'uBBInfo', this.lutInfo);
    c.tex.forEach((tex, i) => {
      gl.activeTexture(gl.TEXTURE1 + i);
      gl.bindTexture(gl.TEXTURE_2D, tex);
      this._set(pr, 'uG' + i, 1 + i);
    });
    gl.activeTexture(gl.TEXTURE0);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    this._composite(t);
    Object.assign(this.stats, { mode: 'animação', w: c.w, h: c.h, samples: 1, target: this.cfg.targetSamples });
  }

  _halton(i, b) {
    let f = 1, r = 0;
    while (i > 0) { f /= b; r += f * (i % b); i = Math.floor(i / b); }
    return r;
  }

  _renderRefineTiles() {
    const gl = this.gl;
    const s = this._capScale(this.cfg.refineScale, this.cfg.maxRefinePx);
    const w = Math.max(8, Math.round(this._cssW * s)), h = Math.max(8, Math.round(this._cssH * s));
    const R = this.refine;
    const t = this._ensureTarget('refine', w, h);
    const T = this.cfg.tile;
    R.tilesX = Math.ceil(w / T);
    R.tilesY = Math.ceil(h / T);
    const total = R.tilesX * R.tilesY;
    const n = R.samples;
    const jitter = n === 0 ? [0, 0] : [this._halton(n + 1, 2) - 0.5, this._halton(n + 1, 3) - 0.5];

    gl.bindVertexArray(this.vao);
    gl.bindFramebuffer(gl.FRAMEBUFFER, t.fbo);
    gl.viewport(0, 0, w, h);
    this._traceUniforms(w, h, jitter);
    gl.enable(gl.SCISSOR_TEST);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.CONSTANT_ALPHA, gl.ONE_MINUS_CONSTANT_ALPHA);
    gl.blendColor(0, 0, 0, 1 / (n + 1)); // média móvel: acc ← acc·(1 − 1/(n+1)) + novo/(n+1)
    let k = 0;
    while (k < this.tilesPerFrame && R.tile < total) {
      const tx = R.tile % R.tilesX, ty = Math.floor(R.tile / R.tilesX);
      gl.scissor(tx * T, ty * T, T, T);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      R.tile++;
      k++;
    }
    gl.disable(gl.BLEND);
    gl.disable(gl.SCISSOR_TEST);
    if (R.tile >= total) {
      R.tile = 0;
      R.samples++;
      this._composite(t); // só exibe amostras completas
    }
    Object.assign(this.stats, {
      mode: R.samples >= this.cfg.targetSamples ? 'pronto' : 'refinando',
      w, h, samples: R.samples, target: this.cfg.targetSamples,
      progress: (R.samples + R.tile / total) / this.cfg.targetSamples,
    });
  }

  _displaySource() {
    const r = this.targets.refine;
    if (r && this.refine.samples >= 1) return r;
    return this.targets.inter;
  }

  _buildBloom(w, h) {
    const gl = this.gl;
    for (const l of this.bloomChain) this._freeTarget(l);
    this.bloomChain = [];
    for (let i = 0; i < this.cfg.bloomLevels; i++) {
      if (w < 4 || h < 4) break;
      this.bloomChain.push(this._target(w, h));
      w = Math.ceil(w / 2);
      h = Math.ceil(h / 2);
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  }

  _bloom(src) {
    const gl = this.gl;
    const chain = this.bloomChain;
    if (!chain.length || this.post.bloom <= 0) return null;
    gl.disable(gl.BLEND);
    const down = this.progs.down;
    gl.useProgram(down.p);
    gl.activeTexture(gl.TEXTURE0);
    let s = src;
    for (let i = 0; i < chain.length; i++) {
      const l = chain[i];
      gl.bindFramebuffer(gl.FRAMEBUFFER, l.fbo);
      gl.viewport(0, 0, l.w, l.h);
      gl.bindTexture(gl.TEXTURE_2D, s.tex);
      this._set(down, 'uSrc', 0);
      this._set(down, 'uTexel', [1 / s.w, 1 / s.h]);
      this._set(down, 'uKaris', i === 0 ? 1 : 0);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      s = l;
    }
    const up = this.progs.up;
    gl.useProgram(up.p);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE);
    for (let i = chain.length - 2; i >= 0; i--) {
      const l = chain[i], sm = chain[i + 1];
      gl.bindFramebuffer(gl.FRAMEBUFFER, l.fbo);
      gl.viewport(0, 0, l.w, l.h);
      gl.bindTexture(gl.TEXTURE_2D, sm.tex);
      this._set(up, 'uSrc', 0);
      this._set(up, 'uTexel', [1 / sm.w, 1 / sm.h]);
      this._set(up, 'uRadius', 1.0);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    }
    gl.disable(gl.BLEND);
    return chain[0];
  }

  /** Composição final; `dst` (opcional) = { fbo, w, h } para renderizar fora da tela. */
  _composite(src, dst = null) {
    if (!src || this.direct) return;
    if (!dst) this.lastSrc = src;
    const gl = this.gl;
    gl.bindVertexArray(this.vao);
    const bloom = this.post.diag ? null : this._bloom(src);
    const outW = dst ? dst.w : this.canvas.width, outH = dst ? dst.h : this.canvas.height;
    gl.bindFramebuffer(gl.FRAMEBUFFER, dst ? dst.fbo : null);
    gl.viewport(0, 0, outW, outH);
    const c = this.progs.comp;
    gl.useProgram(c.p);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, src.tex);
    this._set(c, 'uScene', 0);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, bloom ? bloom.tex : src.tex);
    this._set(c, 'uBloom', 1);
    gl.activeTexture(gl.TEXTURE0);
    const p = this.post;
    this._set(c, 'uHasBloom', bloom ? 1 : 0);
    this._set(c, 'uBloomStr', p.bloom);
    this._set(c, 'uBloomNorm', 1 / Math.max(this.bloomChain.length, 1));
    this._set(c, 'uExposure', p.exposure);
    this._set(c, 'uVignette', p.vignette);
    this._set(c, 'uSaturation', p.saturation);
    this._set(c, 'uTonemap', p.tonemap);
    this._set(c, 'uDiag', p.diag ? 1 : 0);
    this._set(c, 'uFrame', this.frameNo);
    this._set(c, 'uSrcSize', [src.w, src.h]);
    this._set(c, 'uBicubic', src.w < outW * 0.9 ? 1 : 0);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    this.needComposite = false;
  }
}
