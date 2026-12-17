import type { ID, TextEl, TextStyle } from '../core/types';
import { LINE_HEIGHT, fontString, textPadding } from '../core/text-layout';
import { measureTextLayout } from '../render/renderer';
import type { Editor } from './editor';

/**
 * Edição de texto com um <textarea> real posicionado sobre o canvas:
 * teclado virtual, corretor ortográfico, IME (acentos), colar e acessibilidade funcionam
 * nativamente. Ao terminar, o texto volta a ser desenhado no canvas.
 */
export class TextEditor {
  active = false;
  private readonly ta: HTMLTextAreaElement;
  private pageId: ID = '';
  private el: TextEl | null = null;
  private isNew = false;
  private committing = false;

  constructor(
    private readonly ed: Editor,
    layer: HTMLElement,
  ) {
    const ta = document.createElement('textarea');
    ta.className = 'text-editor';
    ta.spellcheck = true;
    ta.setAttribute('aria-label', 'Texto da nota');
    ta.setAttribute('autocapitalize', 'sentences');
    ta.hidden = true;
    ta.addEventListener('input', this.onInput);
    ta.addEventListener('blur', this.onBlur);
    ta.addEventListener('keydown', this.onKey);
    layer.append(ta);
    this.ta = ta;
    window.visualViewport?.addEventListener('resize', this.onViewport);
  }

  get element(): TextEl | null {
    return this.el;
  }

  get page(): ID {
    return this.pageId;
  }

  open(pageId: ID, el: TextEl, isNew: boolean): void {
    if (this.active) this.commit();
    this.active = true;
    this.pageId = pageId;
    this.el = el;
    this.isNew = isNew;
    this.ed.hidden.add(el.id);
    this.ed.requestRender();
    this.ta.value = el.text;
    this.ta.hidden = false;
    this.position();
    this.ta.focus({ preventScroll: true });
    const end = el.text.length;
    this.ta.setSelectionRange(end, end);
    this.ed.cb.onTextEdit(true);
    window.setTimeout(() => this.ensureVisible(), 350);
  }

  /** Mudanças de estilo vindas da barra (fonte, cor, tamanho…) aplicadas ao texto em edição. */
  updateStyle(patch: Partial<TextStyle>): void {
    if (!this.el) return;
    this.el = { ...this.el, ...patch };
    this.fitHeight();
    this.position();
    this.ta.focus({ preventScroll: true });
  }

  focus(): void {
    if (this.active) this.ta.focus({ preventScroll: true });
  }

  /** Reposiciona após zoom/rolagem. */
  position(): void {
    const el = this.el;
    if (!this.active || !el) return;
    const z = this.ed.camera.zoom;
    const st = this.ta.style;
    st.font = fontString(el, el.fontSize * z);
    st.lineHeight = String(LINE_HEIGHT);
    st.color = el.color;
    st.caretColor = el.color;
    st.textAlign = el.align;
    st.background = el.background ?? 'transparent';
    st.padding = textPadding(el) * z + 'px';
    st.borderRadius = (el.background ? Math.min(10, el.fontSize * 0.35) : 3) * z + 'px';
    st.textDecoration = [el.underline ? 'underline' : '', el.strike ? 'line-through' : ''].join(' ').trim() || 'none';
    const c = this.ed.pageToScreen(this.pageId, { x: el.x + el.w / 2, y: el.y + el.h / 2 });
    const w = el.w * z;
    const h = el.h * z;
    st.width = w + 'px';
    st.height = h + 'px';
    st.transform = `translate(${c.x - w / 2}px, ${c.y - h / 2}px) rotate(${el.rotation}rad)`;
  }

  private onInput = (): void => {
    if (!this.el) return;
    this.el = { ...this.el, text: this.ta.value };
    this.fitHeight();
    this.position();
  };

  /** Altura automática mantendo fixa a borda de cima (mesmo com a caixa girada). */
  private fitHeight(): void {
    const el = this.el;
    if (!el) return;
    const h = measureTextLayout(el).height;
    if (Math.abs(h - el.h) < 0.5) return;
    const dh = h - el.h;
    const r = el.rotation;
    const cx = el.x + el.w / 2 - Math.sin(r) * (dh / 2);
    const cy = el.y + el.h / 2 + Math.cos(r) * (dh / 2);
    this.el = { ...el, h, x: cx - el.w / 2, y: cy - h / 2 };
  }

  commit(): void {
    if (!this.active || !this.el || this.committing) return;
    this.committing = true;
    const text = this.ta.value.replace(/\s+$/, '');
    let el: TextEl = { ...this.el, text };
    const pageId = this.pageId;
    const isNew = this.isNew;
    this.el = el;
    this.fitHeight();
    el = this.el;
    this.close();
    const page = this.ed.getPage(pageId);
    if (page) {
      if (!text.trim()) {
        if (!isNew) this.ed.removeElements(pageId, new Set([el.id]), 'Apagar texto');
      } else if (isNew) {
        this.ed.addElements(pageId, [el], 'Texto');
      } else {
        const orig = page.elements.find((x) => x.id === el.id);
        if (orig && JSON.stringify(orig) !== JSON.stringify(el)) this.ed.updateElements(pageId, new Map([[el.id, el]]), 'Editar texto');
      }
    }
    this.committing = false;
  }

  private close(): void {
    this.active = false;
    if (this.el) this.ed.hidden.delete(this.el.id);
    this.el = null;
    this.ta.hidden = true;
    if (document.activeElement === this.ta) this.ta.blur();
    this.ed.requestRender();
    this.ed.cb.onTextEdit(false);
  }

  private onBlur = (e: FocusEvent): void => {
    if (!this.active) return;
    const to = e.relatedTarget as HTMLElement | null;
    if (to?.closest?.('[data-keep-text]')) return;
    window.setTimeout(() => {
      const now = document.activeElement as HTMLElement | null;
      if (this.active && now !== this.ta && !now?.closest?.('[data-keep-text]')) this.commit();
    }, 0);
  };

  private onKey = (e: KeyboardEvent): void => {
    e.stopPropagation();
    if (e.key === 'Escape' || (e.key === 'Enter' && (e.ctrlKey || e.metaKey))) {
      e.preventDefault();
      this.commit();
    }
  };

  private onViewport = (): void => {
    if (this.active) {
      this.ed.input.updateRect();
      this.ensureVisible();
    }
  };

  /** Teclado virtual aberto: rola o caderno para o texto não ficar escondido. */
  private ensureVisible(): void {
    if (!this.active || !this.el) return;
    const r = this.ta.getBoundingClientRect();
    const vv = window.visualViewport;
    const top = vv ? vv.offsetTop : 0;
    const bottom = vv ? vv.offsetTop + vv.height : window.innerHeight;
    const lineH = this.el.fontSize * LINE_HEIGHT * this.ed.camera.zoom;
    const caretBottom = Math.min(r.bottom, r.top + lineH * 3);
    if (caretBottom > bottom - 12) this.ed.panBy(0, -(caretBottom - bottom + 48));
    else if (r.top < top + 64) this.ed.panBy(0, top + 80 - r.top);
  }
}
