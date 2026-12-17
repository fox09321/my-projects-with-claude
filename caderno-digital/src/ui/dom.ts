import { ICONS, type IconName } from './icons';

export type Child = Node | string | number | null | undefined | false | Child[];
type Handler = (e: never) => void;
export type Props = { [key: string]: unknown } & {
  class?: string;
  style?: string | Partial<CSSStyleDeclaration>;
  dataset?: Record<string, string>;
};

/**
 * Hiperscript mínimo para montar DOM sem framework:
 *   h('button', { class: 'btn', onclick: fn, 'aria-label': 'Salvar' }, icon('check'), 'Salvar')
 * Texto vira nó de texto (nunca HTML): conteúdo do usuário é sempre seguro.
 */
export function h<K extends keyof HTMLElementTagNameMap>(tag: K, props?: Props | null, ...children: Child[]): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  if (props) setProps(el, props);
  append(el, children);
  return el;
}

export function setProps(el: HTMLElement, props: Props): void {
  for (const [k, v] of Object.entries(props)) {
    if (v === undefined || v === null || v === false) continue;
    if (k === 'class') el.className = String(v);
    else if (k === 'style') {
      if (typeof v === 'string') el.setAttribute('style', v);
      else Object.assign(el.style, v);
    } else if (k === 'dataset') Object.assign(el.dataset, v);
    else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), v as EventListener);
    else if (k.includes('-') || k === 'role' || k === 'for') el.setAttribute(k, v === true ? '' : String(v));
    else if (k in el) (el as unknown as Record<string, unknown>)[k] = v;
    else el.setAttribute(k, v === true ? '' : String(v));
  }
}

export function append(el: Node, children: Child[]): void {
  for (const c of children) {
    if (c === null || c === undefined || c === false) continue;
    if (Array.isArray(c)) append(el, c);
    else el.appendChild(c instanceof Node ? c : document.createTextNode(String(c)));
  }
}

/** Achata filhos (ignorando null/false) em nós — para append/replaceChildren nativos. */
export function nodes(...children: Child[]): Node[] {
  const frag = document.createDocumentFragment();
  append(frag, children);
  return [...frag.childNodes];
}

export function clear(el: Element): void {
  while (el.firstChild) el.firstChild.remove();
}

const SVG_NS = 'http://www.w3.org/2000/svg';

export function icon(name: IconName, cls = 'icon'): SVGSVGElement {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('class', cls);
  svg.setAttribute('aria-hidden', 'true');
  svg.innerHTML = ICONS[name];
  return svg;
}

/** Botão só com ícone, com rótulo acessível e dica (tooltip). */
export function iconButton(name: IconName, label: string, onclick?: (e: MouseEvent) => void, extra: Props = {}): HTMLButtonElement {
  return h('button', { type: 'button', class: 'icon-btn', 'aria-label': label, title: label, onclick, ...extra }, icon(name));
}

export function debounce<A extends unknown[]>(fn: (...a: A) => void, ms: number): ((...a: A) => void) & { flush(): void } {
  let t = 0;
  let last: A | null = null;
  const d = (...a: A) => {
    last = a;
    clearTimeout(t);
    t = window.setTimeout(() => {
      last = null;
      fn(...a);
    }, ms);
  };
  d.flush = () => {
    if (last) {
      clearTimeout(t);
      const a = last;
      last = null;
      fn(...a);
    }
  };
  return d;
}

/** "agora", "há 5 min", "ontem", "12 de mar." */
export function relativeTime(ts: number, now = Date.now()): string {
  const s = Math.round((now - ts) / 1000);
  if (s < 45) return 'agora';
  const m = Math.round(s / 60);
  if (m < 60) return `há ${m} min`;
  const hh = Math.round(m / 60);
  if (hh < 24) return `há ${hh} h`;
  const d = Math.round(hh / 24);
  if (d === 1) return 'ontem';
  if (d < 7) return `há ${d} dias`;
  return new Date(ts).toLocaleDateString('pt-BR', { day: 'numeric', month: 'short', year: d > 300 ? 'numeric' : undefined });
}

export const plural = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`;

export const isNarrow = (): boolean => window.matchMedia('(max-width: 640px)').matches;
export const isCoarse = (): boolean => window.matchMedia('(pointer: coarse)').matches;

/** Seletor de arquivo (galeria/câmera no celular). */
export function pickFiles(accept: string, multiple = false, capture?: 'environment' | 'user'): Promise<File[]> {
  return new Promise((resolve) => {
    const input = h('input', { type: 'file', accept, multiple, style: 'position:fixed;left:-9999px;opacity:0' });
    if (capture) input.setAttribute('capture', capture);
    let done = false;
    const finish = (files: File[]) => {
      if (done) return;
      done = true;
      input.remove();
      resolve(files);
    };
    input.addEventListener('change', () => finish([...(input.files ?? [])]));
    input.addEventListener('cancel', () => finish([]));
    document.body.append(input);
    input.click();
  });
}

export type { Handler };
