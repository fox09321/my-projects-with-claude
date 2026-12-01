/*
 * orbitplot.js — Diagrama 2D de trajetórias de fótons no plano equatorial de Kerr.
 *
 * Raios paralelos chegam da esquerda (movendo-se em +x) com parâmetros de impacto b.
 * Integração para a FRENTE com o mesmo integrador do traçador (Kerr.derivs/rk4 no tempo de
 * Mino) com Q = 0 e u = 0: o raio fica no plano. A rotação (spin > 0, anti-horário) faz os
 * raios prógrados (que passam por baixo, girando no mesmo sentido) chegarem mais perto do
 * buraco antes de serem capturados — efeito do arrasto de referenciais.
 */
const OrbitPlot = (() => {
  const cache = new Map();

  function trajectories(a) {
    const key = a.toFixed(3);
    if (cache.has(key)) return cache.get(key);
    const { rPlus } = Kerr.horizons(a);
    const rCap = Kerr.captureRadius(a);
    const r0 = 32;
    const rays = [];
    const bs = [];
    for (let b = -9; b <= 9.001; b += 0.6) bs.push(+b.toFixed(2));
    for (const b of bs) {
      // reta y = −b a grande distância (L_z = −y·p_x = b), entrando pela esquerda
      const y0 = -b, x0 = -Math.sqrt(r0 * r0 - y0 * y0);
      const D = r0 * r0 - 2 * r0 + a * a;
      const R = (r0 * r0 + a * a - a * b) ** 2 - D * (b - a) ** 2;
      let y = [r0, 0, -Math.sqrt(Math.max(R, 0)) / D, 0];
      let q = [Math.atan2(y0, x0), 0, 0];
      const pts = [[x0, y0]];
      let status = 'livre';
      for (let i = 0; i < 6000; i++) {
        const k = Kerr.derivs(y, b, a, 0);
        const h = Kerr.stepSize(y, k, b, 0.03, rPlus, Math.sqrt(b * b + a * a));
        ({ y, q } = Kerr.rk4(y, q, h, b, a, 0, k));
        const ph = q[0] + q[2];
        pts.push([y[0] * Math.cos(ph), y[0] * Math.sin(ph)]);
        if (y[0] < rCap) { status = 'capturado'; break; }
        if (y[0] > r0 + 2 && i > 5) break;
      }
      rays.push({ b, pts, status });
    }
    if (cache.size > 40) cache.clear();
    cache.set(key, rays);
    return rays;
  }

  function draw(canvas, a) {
    const css = canvas.getBoundingClientRect();
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const W = Math.max(1, Math.round(css.width)), H = Math.max(1, Math.round(css.height));
    canvas.width = W * dpr;
    canvas.height = H * dpr;
    const ctx = canvas.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, W, H);
    const span = 11;                          // meia largura visível, em M
    const s = Math.min(W, H) / (2 * span);
    const X = x => W / 2 + x * s, Y = y => H / 2 - y * s;

    // grade leve
    ctx.strokeStyle = 'rgba(255,255,255,0.05)';
    ctx.lineWidth = 1;
    for (let g = -10; g <= 10; g += 2) {
      ctx.beginPath(); ctx.moveTo(X(g), 0); ctx.lineTo(X(g), H); ctx.stroke();
      ctx.beginPath(); ctx.moveTo(0, Y(g)); ctx.lineTo(W, Y(g)); ctx.stroke();
    }

    // raios
    for (const ray of trajectories(a)) {
      ctx.beginPath();
      ray.pts.forEach(([x, y], i) => (i ? ctx.lineTo(X(x), Y(y)) : ctx.moveTo(X(x), Y(y))));
      ctx.strokeStyle = ray.status === 'capturado' ? 'rgba(255, 140, 60, 0.6)' : 'rgba(150, 215, 255, 0.5)';
      ctx.lineWidth = 1;
      ctx.stroke();
    }

    // círculos característicos
    const circle = (r, style, dash, width = 1) => {
      ctx.beginPath(); ctx.arc(X(0), Y(0), r * s, 0, 2 * Math.PI);
      ctx.setLineDash(dash); ctx.strokeStyle = style; ctx.lineWidth = width; ctx.stroke(); ctx.setLineDash([]);
    };
    const { rPlus } = Kerr.horizons(a);
    const [rpPro, rpRetro] = Kerr.photonRegion(a);
    circle(Kerr.iscoRadius(a), 'rgba(255, 176, 84, 0.9)', [5, 4], 1.4);
    circle(rpPro, 'rgba(255,255,255,0.45)', [2, 3]);
    circle(rpRetro, 'rgba(255,255,255,0.45)', [2, 3]);
    circle(Kerr.ergosphereRadius(a, Math.PI / 2), 'rgba(160, 120, 255, 0.8)', [4, 3]);
    ctx.beginPath(); ctx.arc(X(0), Y(0), rPlus * s, 0, 2 * Math.PI);
    ctx.fillStyle = '#000'; ctx.fill();
    ctx.strokeStyle = 'rgba(255, 120, 40, 0.9)'; ctx.lineWidth = 1.2; ctx.stroke();

    // seta de rotação do buraco negro
    if (Math.abs(a) > 0.02) {
      const rr = Math.max(rPlus * s + 8, 14), dir = Math.sign(a);
      ctx.beginPath();
      ctx.arc(X(0), Y(0), rr, -0.4 * Math.PI, 0.25 * Math.PI, dir < 0);
      ctx.strokeStyle = 'rgba(255,255,255,0.7)'; ctx.lineWidth = 1.2; ctx.stroke();
    }

    // legenda
    ctx.font = '600 10.5px system-ui, -apple-system, Segoe UI, Roboto, sans-serif';
    const items = [
      ['rgba(255, 176, 84, 0.95)', 'ISCO'], ['rgba(255,255,255,0.7)', 'órbitas de fótons'],
      ['rgba(160, 120, 255, 0.95)', 'ergosfera'], ['rgba(255, 140, 60, 0.95)', 'capturado'], ['rgba(150, 215, 255, 0.9)', 'escapa'],
    ];
    // legenda com quebra de linha automática (de baixo para cima)
    const rows = [[]];
    let lx = 8;
    for (const it of items) {
      const w = 18 + ctx.measureText(it[1]).width;
      if (lx + w > W - 4 && rows[rows.length - 1].length) { rows.push([]); lx = 8; }
      rows[rows.length - 1].push([...it, lx]);
      lx += w;
    }
    rows.forEach((row, ri) => {
      const yy = H - 9 - (rows.length - 1 - ri) * 14;
      ctx.fillStyle = 'rgba(5,6,12,0.75)';
      ctx.fillRect(0, yy - 10, W, 14);
      for (const [c, t, x] of row) {
        ctx.fillStyle = c; ctx.fillRect(x, yy - 4, 9, 3);
        ctx.fillStyle = 'rgba(220,225,235,0.85)'; ctx.fillText(t, x + 12, yy);
      }
    });
    ctx.fillStyle = 'rgba(200,205,220,0.6)';
    ctx.fillText(`a = ${a.toFixed(3).replace('.', ',')} · escala: ±${span} M`, 8, 14);
  }

  return { draw, trajectories };
})();
