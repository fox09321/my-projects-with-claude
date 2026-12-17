import type { ImageFit, PageBackground, Rect } from '../core/types';
import { isDark, mix } from '../core/color';

/**
 * Desenho procedural dos papéis (pautado, quadriculado, pontilhado, planners…).
 * Tudo é vetorial e desenhado em unidades de página, então o papel fica nítido em qualquer zoom.
 * `view` limita o desenho à área visível (culling) e `scale` (px de tela por unidade)
 * permite "nível de detalhe": linhas finíssimas do milimetrado somem quando o zoom é pequeno.
 */

export interface PaperOptions {
  view?: Rect;
  scale: number;
  image?: { source: CanvasImageSource; w: number; h: number } | null;
}

export function drawPaper(ctx: CanvasRenderingContext2D, bg: PageBackground, w: number, h: number, opts: PaperOptions): void {
  ctx.fillStyle = bg.paperColor;
  ctx.fillRect(0, 0, w, h);
  if (bg.image && opts.image) drawBackgroundImage(ctx, opts.image.source, opts.image.w, opts.image.h, bg.image.fit, w, h, bg.image.opacity);
  drawPattern(ctx, bg, w, h, opts.view ?? { x: 0, y: 0, w, h }, opts.scale);
}

export function drawBackgroundImage(
  ctx: CanvasRenderingContext2D,
  img: CanvasImageSource,
  iw: number,
  ih: number,
  fit: ImageFit,
  w: number,
  h: number,
  opacity: number,
): void {
  if (!iw || !ih) return;
  ctx.save();
  ctx.globalAlpha = opacity;
  if (fit === 'stretch') ctx.drawImage(img, 0, 0, w, h);
  else if (fit === 'contain' || fit === 'cover') {
    const s = fit === 'contain' ? Math.min(w / iw, h / ih) : Math.max(w / iw, h / ih);
    const dw = iw * s;
    const dh = ih * s;
    ctx.beginPath();
    ctx.rect(0, 0, w, h);
    ctx.clip();
    ctx.drawImage(img, (w - dw) / 2, (h - dh) / 2, dw, dh);
  } else {
    const tile = w / 3;
    const s = tile / iw;
    for (let y = 0; y < h; y += ih * s) for (let x = 0; x < w; x += tile) ctx.drawImage(img, x, y, tile, ih * s);
  }
  ctx.restore();
}

function strokeLines(ctx: CanvasRenderingContext2D, color: string, width: number, build: () => void, alpha = 1, dash?: number[]): void {
  ctx.save();
  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  ctx.globalAlpha *= alpha;
  if (dash) ctx.setLineDash(dash);
  ctx.beginPath();
  build();
  ctx.stroke();
  ctx.restore();
}

const range = (from: number, to: number, step: number, min: number, max: number): number[] => {
  const out: number[] = [];
  if (step <= 0.5) return out;
  const start = from + Math.max(0, Math.ceil((min - from) / step)) * step;
  for (let v = start; v <= Math.min(to, max) + 0.001; v += step) out.push(v);
  return out;
};

function labelColor(bg: PageBackground): string {
  return mix(bg.lineColor, isDark(bg.paperColor) ? '#ffffff' : '#1b1f2a', 0.45);
}

function drawMargin(ctx: CanvasRenderingContext2D, bg: PageBackground, w: number, h: number): void {
  if (!bg.margin) return;
  const x = Math.round(w * 0.1);
  strokeLines(ctx, bg.marginColor, bg.lineWidth * 1.3, () => {
    ctx.moveTo(x, 0);
    ctx.lineTo(x, h);
  });
}

export function drawPattern(ctx: CanvasRenderingContext2D, bg: PageBackground, w: number, h: number, view: Rect, scale: number): void {
  const s = Math.max(4, bg.spacing);
  const lw = bg.lineWidth;
  const vx0 = Math.max(0, view.x);
  const vy0 = Math.max(0, view.y);
  const vx1 = Math.min(w, view.x + view.w);
  const vy1 = Math.min(h, view.y + view.h);
  const color = bg.lineColor;

  switch (bg.pattern) {
    case 'blank':
      drawMargin(ctx, bg, w, h);
      return;

    case 'lined': {
      const top = Math.max(s * 2.2, 56);
      strokeLines(ctx, color, lw, () => {
        for (const y of range(top, h - s * 0.6, s, vy0 - 2, vy1 + 2)) {
          ctx.moveTo(vx0, y);
          ctx.lineTo(vx1, y);
        }
      });
      drawMargin(ctx, bg, w, h);
      return;
    }

    case 'grid':
    case 'dots': {
      const ox = (w % s) / 2;
      const oy = (h % s) / 2;
      const xs = range(ox, w, s, vx0 - 2, vx1 + 2);
      const ys = range(oy, h, s, vy0 - 2, vy1 + 2);
      if (bg.pattern === 'grid') {
        strokeLines(ctx, color, lw, () => {
          for (const x of xs) {
            ctx.moveTo(x, vy0);
            ctx.lineTo(x, vy1);
          }
          for (const y of ys) {
            ctx.moveTo(vx0, y);
            ctx.lineTo(vx1, y);
          }
        });
      } else {
        const r = Math.max(0.7, lw * 1.15);
        ctx.save();
        ctx.fillStyle = color;
        ctx.beginPath();
        for (const y of ys)
          for (const x of xs) {
            ctx.moveTo(x + r, y);
            ctx.arc(x, y, r, 0, Math.PI * 2);
          }
        ctx.fill();
        ctx.restore();
      }
      drawMargin(ctx, bg, w, h);
      return;
    }

    case 'millimeter': {
      const major = s;
      const ox = (w % major) / 2;
      const oy = (h % major) / 2;
      const levels: [number, number, number][] = [
        [major / 10, 0.3, lw * 0.5],
        [major / 2, 0.55, lw * 0.75],
        [major, 1, lw * 1.1],
      ];
      for (const [step, alpha, width] of levels) {
        if (step * scale < 3.2) continue; // nível de detalhe
        strokeLines(
          ctx,
          color,
          width,
          () => {
            for (const x of range(ox - Math.floor(ox / step) * step, w, step, vx0 - 1, vx1 + 1)) {
              ctx.moveTo(x, vy0);
              ctx.lineTo(x, vy1);
            }
            for (const y of range(oy - Math.floor(oy / step) * step, h, step, vy0 - 1, vy1 + 1)) {
              ctx.moveTo(vx0, y);
              ctx.lineTo(vx1, y);
            }
          },
          alpha,
        );
      }
      return;
    }

    case 'isometric': {
      const m = Math.tan(Math.PI / 6);
      const dx = (s * Math.sqrt(3)) / 2;
      strokeLines(ctx, color, lw * 0.9, () => {
        for (const x of range(0, w, dx, vx0 - 1, vx1 + 1)) {
          ctx.moveTo(x, vy0);
          ctx.lineTo(x, vy1);
        }
        const kMin = Math.floor((vy0 - m * w) / s) - 1;
        const kMax = Math.ceil((vy1 + m * w) / s) + 1;
        for (let k = kMin; k <= kMax; k++) {
          ctx.moveTo(0, k * s);
          ctx.lineTo(w, k * s + m * w);
          ctx.moveTo(0, k * s);
          ctx.lineTo(w, k * s - m * w);
        }
      });
      return;
    }

    case 'hex': {
      const a = s * 0.62;
      const hh = Math.sqrt(3) * a;
      strokeLines(ctx, color, lw * 0.9, () => {
        for (let i = 0, x = 0; x <= w + a; i++, x = i * 1.5 * a) {
          if (x < vx0 - a * 2 || x > vx1 + a * 2) continue;
          const off = i % 2 ? hh / 2 : 0;
          for (let y = off; y <= h + hh; y += hh) {
            if (y < vy0 - hh || y > vy1 + hh) continue;
            for (let k = 0; k <= 6; k++) {
              const ang = (Math.PI / 3) * k;
              const px = x + a * Math.cos(ang);
              const py = y + a * Math.sin(ang);
              if (k === 0) ctx.moveTo(px, py);
              else ctx.lineTo(px, py);
            }
          }
        }
      });
      return;
    }

    case 'music': {
      const g = Math.max(5, s * 0.28);
      const gap = Math.max(s * 1.5, g * 3.5);
      const left = 48;
      const right = w - 48;
      strokeLines(ctx, color, lw, () => {
        for (let y0 = 72; y0 + 4 * g <= h - 40; y0 += 4 * g + gap) {
          if (y0 + 4 * g < vy0 || y0 > vy1) continue;
          for (let i = 0; i < 5; i++) {
            ctx.moveTo(left, y0 + i * g);
            ctx.lineTo(right, y0 + i * g);
          }
          ctx.moveTo(left, y0);
          ctx.lineTo(left, y0 + 4 * g);
          ctx.moveTo(right, y0);
          ctx.lineTo(right, y0 + 4 * g);
        }
      });
      return;
    }

    case 'cornell': {
      const head = Math.max(s * 3, 80);
      const cue = Math.round(w * 0.3);
      const summary = h - Math.round(h * 0.2);
      strokeLines(ctx, color, lw * 0.9, () => {
        for (const y of range(head + s, summary - s * 0.3, s, vy0 - 2, vy1 + 2)) {
          ctx.moveTo(cue + 8, y);
          ctx.lineTo(w - 24, y);
        }
        for (const y of range(summary + s, h - s * 0.5, s, vy0 - 2, vy1 + 2)) {
          ctx.moveTo(24, y);
          ctx.lineTo(w - 24, y);
        }
      });
      strokeLines(ctx, labelColor(bg), lw * 1.6, () => {
        ctx.moveTo(0, head);
        ctx.lineTo(w, head);
        ctx.moveTo(cue, head);
        ctx.lineTo(cue, summary);
        ctx.moveTo(0, summary);
        ctx.lineTo(w, summary);
      });
      drawLabels(ctx, bg, [
        ['Tópicos / perguntas', 24, head + 22],
        ['Anotações', cue + 16, head + 22],
        ['Resumo', 24, summary + 22],
      ]);
      return;
    }

    case 'calligraphy': {
      const u = s * 0.5;
      const row = u * 3 + u * 1.1;
      for (let y = 60; y + 3 * u <= h - 30; y += row) {
        if (y + 3 * u < vy0 || y > vy1) continue;
        strokeLines(ctx, color, lw * 0.8, () => {
          ctx.moveTo(vx0, y);
          ctx.lineTo(vx1, y);
          ctx.moveTo(vx0, y + 3 * u);
          ctx.lineTo(vx1, y + 3 * u);
        }, 0.55);
        strokeLines(ctx, color, lw * 0.9, () => {
          ctx.moveTo(vx0, y + u);
          ctx.lineTo(vx1, y + u);
        }, 0.8, [5, 4]);
        strokeLines(ctx, color, lw * 1.4, () => {
          ctx.moveTo(vx0, y + 2 * u);
          ctx.lineTo(vx1, y + 2 * u);
        });
      }
      drawMargin(ctx, bg, w, h);
      return;
    }

    case 'todo': {
      const rowH = s * 1.3;
      const box = Math.min(s * 0.6, rowH * 0.55);
      const left = 44;
      ctx.save();
      ctx.lineJoin = 'round';
      strokeLines(ctx, color, lw, () => {
        for (let y = 90; y + rowH <= h - 30; y += rowH) {
          if (y + rowH < vy0 || y > vy1) continue;
          const by = y + rowH - box - 6;
          ctx.rect(left, by, box, box);
          ctx.moveTo(left + box + 14, y + rowH - 4);
          ctx.lineTo(w - 40, y + rowH - 4);
        }
      });
      ctx.restore();
      drawLabels(ctx, bg, [['Lista de tarefas', left, 52]], 20);
      return;
    }

    case 'weekly': {
      const days = ['Segunda', 'Terça', 'Quarta', 'Quinta', 'Sexta', 'Sábado', 'Domingo', 'Notas'];
      const landscape = w > h;
      const cols = landscape ? 4 : 2;
      const rows = landscape ? 2 : 4;
      const mx = 32;
      const top = 84;
      const gap = 14;
      const cw = (w - mx * 2 - gap * (cols - 1)) / cols;
      const ch = (h - top - 32 - gap * (rows - 1)) / rows;
      const lc = labelColor(bg);
      days.forEach((day, i) => {
        const cx = mx + (i % cols) * (cw + gap);
        const cy = top + Math.floor(i / cols) * (ch + gap);
        if (cy > vy1 || cy + ch < vy0) return;
        strokeLines(ctx, lc, lw * 1.2, () => roundedRect(ctx, cx, cy, cw, ch, 10), 0.8);
        strokeLines(ctx, color, lw * 0.8, () => {
          for (let y = cy + 34 + s; y < cy + ch - 8; y += s) {
            ctx.moveTo(cx + 12, y);
            ctx.lineTo(cx + cw - 12, y);
          }
        });
        drawLabels(ctx, bg, [[day, cx + 14, cy + 24]], 14, true);
      });
      drawLabels(ctx, bg, [['Semana de', mx, 54]], 20);
      strokeLines(ctx, lc, lw, () => {
        ctx.moveTo(mx + 112, 56);
        ctx.lineTo(Math.min(w - mx, mx + 420), 56);
      }, 0.7);
      return;
    }

    case 'monthly': {
      const names = ['DOM', 'SEG', 'TER', 'QUA', 'QUI', 'SEX', 'SÁB'];
      const mx = 28;
      const top = 110;
      const cw = (w - mx * 2) / 7;
      const ch = (h - top - 28) / 6;
      const lc = labelColor(bg);
      drawLabels(ctx, bg, [['Mês:', mx, 56]], 22);
      strokeLines(ctx, lc, lw, () => {
        ctx.moveTo(mx + 60, 58);
        ctx.lineTo(Math.min(w - mx, mx + 360), 58);
      }, 0.7);
      names.forEach((n, i) => drawLabels(ctx, bg, [[n, mx + i * cw + cw / 2, top - 12]], 13, true, 'center'));
      strokeLines(ctx, lc, lw * 1.1, () => {
        for (let i = 0; i <= 7; i++) {
          ctx.moveTo(mx + i * cw, top);
          ctx.lineTo(mx + i * cw, top + ch * 6);
        }
        for (let j = 0; j <= 6; j++) {
          ctx.moveTo(mx, top + j * ch);
          ctx.lineTo(w - mx, top + j * ch);
        }
      }, 0.75);
      return;
    }
  }
}

function roundedRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number): void {
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

function drawLabels(
  ctx: CanvasRenderingContext2D,
  bg: PageBackground,
  labels: [string, number, number][],
  size = 15,
  bold = false,
  align: CanvasTextAlign = 'left',
): void {
  ctx.save();
  ctx.fillStyle = labelColor(bg);
  ctx.font = `${bold ? '600' : '500'} ${size}px system-ui, -apple-system, "Segoe UI", Roboto, sans-serif`;
  ctx.textAlign = align;
  ctx.textBaseline = 'alphabetic';
  for (const [text, x, y] of labels) ctx.fillText(text, x, y);
  ctx.restore();
}
