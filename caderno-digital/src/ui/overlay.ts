import { h, icon, isNarrow, type Child } from './dom';
import type { IconName } from './icons';

/* ================================================================== */
/* Toasts                                                              */
/* ================================================================== */

let toastHost: HTMLElement | null = null;

export function toast(msg: string, opts: { action?: { label: string; run: () => void }; ms?: number; error?: boolean } = {}): void {
  if (!toastHost) {
    toastHost = h('div', { class: 'toasts', role: 'status', 'aria-live': 'polite' });
  }
  // com um diálogo modal aberto, só o que está dentro dele fica visível por cima do fundo escurecido
  const host = document.querySelector<HTMLElement>('dialog[open]:not(.closing)') ?? document.body;
  if (toastHost.parentElement !== host) host.append(toastHost);
  const t = h('div', { class: 'toast' + (opts.error ? ' error' : '') + (opts.action ? ' has-action' : '') }, h('span', null, msg));
  const remove = () => {
    t.classList.add('out');
    setTimeout(() => t.remove(), 220);
  };
  if (opts.action) {
    const a = opts.action;
    t.append(
      h('button', {
        type: 'button',
        class: 'toast-action',
        onclick: () => {
          a.run();
          remove();
        },
      }, a.label),
    );
  }
  toastHost.append(t);
  while (toastHost.children.length > 3) toastHost.firstElementChild!.remove();
  setTimeout(remove, opts.ms ?? (opts.action ? 5200 : 2600));
}

/** Remove os toasts com ação (ex.: "Desfazer"): a ação pertence à tela que está saindo. */
export function dismissActionToasts(): void {
  toastHost?.querySelectorAll('.toast.has-action').forEach((t) => t.remove());
}

/* ================================================================== */
/* Diálogos modais (<dialog>: foco preso, Esc fecha, acessível)        */
/* ================================================================== */

export interface DialogAction {
  label: string;
  kind?: 'primary' | 'danger' | 'ghost';
  /** retorne false para manter o diálogo aberto */
  run?: () => unknown;
  value?: unknown;
}

export interface DialogHandle {
  el: HTMLDialogElement;
  body: HTMLElement;
  foot: HTMLElement;
  close(value?: unknown): void;
  closed: Promise<unknown>;
}

export function openDialog(opts: { title: string; body?: Child; actions?: DialogAction[]; className?: string; wide?: boolean; onClose?: () => void }): DialogHandle {
  const body = h('div', { class: 'dlg-body' }, opts.body);
  const foot = h('div', { class: 'dlg-foot' });
  let resolve!: (v: unknown) => void;
  const closed = new Promise<unknown>((r) => (resolve = r));
  let done = false;
  const el = h(
    'dialog',
    { class: 'dlg' + (opts.wide ? ' wide' : '') + (opts.className ? ' ' + opts.className : ''), 'data-keep-text': '' },
    h('div', { class: 'dlg-head' }, h('h2', null, opts.title), h('button', { type: 'button', class: 'icon-btn', 'aria-label': 'Fechar', onclick: () => close(undefined) }, icon('close'))),
    body,
  );
  const close = (value?: unknown) => {
    if (done) return;
    done = true;
    el.classList.add('closing');
    if (toastHost && el.contains(toastHost)) document.body.append(toastHost);
    const finish = () => {
      try {
        el.close();
      } catch {
        /* já fechado */
      }
      el.remove();
    };
    setTimeout(finish, 160);
    opts.onClose?.();
    resolve(value);
  };
  if (opts.actions?.length) {
    for (const a of opts.actions) {
      foot.append(
        h('button', {
          type: 'button',
          class: 'btn' + (a.kind ? ' ' + a.kind : ''),
          onclick: async () => {
            const r = a.run ? await a.run() : undefined;
            if (r !== false) close(a.value ?? a.label);
          },
        }, a.label),
      );
    }
    el.append(foot);
  }
  el.addEventListener('cancel', (e) => {
    e.preventDefault();
    close(undefined);
  });
  el.addEventListener('pointerdown', (e) => {
    // toque no fundo escurecido fecha
    if (e.target === el) {
      const r = el.getBoundingClientRect();
      const inside = e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom;
      if (!inside) close(undefined);
    }
  });
  document.body.append(el);
  closeAllPopovers();
  el.showModal();
  return { el, body, foot, close, closed };
}

export async function confirmDialog(title: string, message: string, ok = 'Confirmar', danger = false): Promise<boolean> {
  const d = openDialog({
    title,
    body: h('p', { class: 'dlg-text' }, message),
    className: 'small',
    actions: [
      { label: 'Cancelar', kind: 'ghost', value: false },
      { label: ok, kind: danger ? 'danger' : 'primary', value: true },
    ],
  });
  return (await d.closed) === true;
}

export async function promptDialog(title: string, opts: { label?: string; value?: string; placeholder?: string; ok?: string; maxLength?: number } = {}): Promise<string | null> {
  const input = h('input', { type: 'text', class: 'input', value: opts.value ?? '', placeholder: opts.placeholder ?? '', maxLength: opts.maxLength ?? 120, 'aria-label': opts.label ?? title });
  const d = openDialog({
    title,
    className: 'small',
    body: h('label', { class: 'field' }, opts.label ? h('span', null, opts.label) : null, input),
    actions: [
      { label: 'Cancelar', kind: 'ghost', value: null },
      { label: opts.ok ?? 'OK', kind: 'primary', run: () => d.close(input.value.trim()) },
    ],
  });
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      d.close(input.value.trim());
    }
  });
  setTimeout(() => {
    input.focus();
    input.select();
  }, 30);
  const v = await d.closed;
  return typeof v === 'string' ? v : null;
}

/* ================================================================== */
/* Popovers (desktop) / folhas inferiores (celular)                    */
/* ================================================================== */

export interface PopoverHandle {
  el: HTMLElement;
  anchor: HTMLElement | null;
  close(): void;
  reposition(): void;
}

let current: PopoverHandle | null = null;

export function closeAllPopovers(): void {
  current?.close();
}

export function popoverOpenFor(anchor: HTMLElement): boolean {
  return !!current && current.anchor === anchor;
}

export function popover(
  anchor: HTMLElement | DOMRect,
  content: Child,
  opts: { className?: string; sheet?: boolean; placement?: 'below' | 'above'; onClose?: () => void; title?: string } = {},
): PopoverHandle {
  current?.close();
  const anchorEl = anchor instanceof HTMLElement ? anchor : null;
  const sheet = opts.sheet ?? isNarrow();
  const el = h(
    'div',
    { class: 'popover' + (sheet ? ' sheet' : '') + (opts.className ? ' ' + opts.className : ''), role: 'dialog', 'data-keep-text': '', tabindex: '-1' },
    sheet ? h('div', { class: 'sheet-grip', 'aria-hidden': 'true' }) : null,
    opts.title ? h('div', { class: 'popover-title' }, opts.title) : null,
    content,
  );
  const backdrop = sheet ? h('div', { class: 'sheet-backdrop', 'data-keep-text': '' }) : null;
  // Dentro de um <dialog> modal o resto da página fica inerte (e abaixo da "top layer"):
  // o popover precisa morar dentro do próprio diálogo para ser clicável e aparecer por cima.
  const host: HTMLElement = anchorEl?.closest<HTMLElement>('dialog[open]') ?? document.querySelector<HTMLElement>('dialog[open]') ?? document.body;
  if (backdrop) host.append(backdrop);
  host.append(el);
  anchorEl?.setAttribute('aria-expanded', 'true');

  const reposition = () => {
    if (sheet) return;
    const r = anchorEl ? anchorEl.getBoundingClientRect() : (anchor as DOMRect);
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const pw = el.offsetWidth;
    const ph = el.offsetHeight;
    const below = vh - r.bottom;
    const above = r.top;
    const placeAbove = opts.placement === 'above' ? above > ph + 12 || above > below : opts.placement !== 'below' && below < ph + 12 && above > below;
    let top = placeAbove ? r.top - ph - 8 : r.bottom + 8;
    top = Math.max(8, Math.min(top, vh - ph - 8));
    let left = r.left + r.width / 2 - pw / 2;
    left = Math.max(8, Math.min(left, vw - pw - 8));
    el.style.left = left + 'px';
    el.style.top = top + 'px';
  };

  const onDown = (e: PointerEvent) => {
    const t = e.target as Node;
    if (el.contains(t) || (anchorEl && anchorEl.contains(t))) return;
    if (backdrop && t === backdrop) {
      e.preventDefault();
      close();
      return;
    }
    // tocar no caderno só fecha o popover (não desenha sem querer)
    if ((t as HTMLElement).closest?.('.stage')) {
      e.stopPropagation();
      e.preventDefault();
    }
    close();
  };
  const onKey = (e: KeyboardEvent) => {
    if (e.key === 'Escape') {
      e.stopPropagation();
      close();
    }
  };
  const onResize = () => reposition();
  let closed = false;
  const close = () => {
    if (closed) return;
    closed = true;
    document.removeEventListener('pointerdown', onDown, true);
    document.removeEventListener('keydown', onKey, true);
    window.removeEventListener('resize', onResize);
    anchorEl?.removeAttribute('aria-expanded');
    el.classList.add('out');
    backdrop?.classList.add('out');
    setTimeout(() => {
      el.remove();
      backdrop?.remove();
    }, 160);
    if (current === handle) current = null;
    opts.onClose?.();
  };
  const handle: PopoverHandle = { el, anchor: anchorEl, close, reposition };
  current = handle;
  reposition();
  requestAnimationFrame(reposition);
  setTimeout(() => {
    document.addEventListener('pointerdown', onDown, true);
    document.addEventListener('keydown', onKey, true);
    window.addEventListener('resize', onResize);
  }, 0);
  return handle;
}

/** Abre ou fecha (se já aberto para o mesmo botão). */
export function togglePopover(anchor: HTMLElement, build: () => Child, opts: Parameters<typeof popover>[2] = {}): PopoverHandle | null {
  if (popoverOpenFor(anchor)) {
    current!.close();
    return null;
  }
  return popover(anchor, build(), opts);
}

/* ================================================================== */
/* Menus                                                               */
/* ================================================================== */

export interface MenuItem {
  label: string;
  icon?: IconName;
  run: () => void;
  danger?: boolean;
  disabled?: boolean;
  checked?: boolean;
  hint?: string;
}

export function menu(anchor: HTMLElement | DOMRect, items: (MenuItem | 'sep' | null | false)[], opts: { title?: string } = {}): PopoverHandle | null {
  if (anchor instanceof HTMLElement && popoverOpenFor(anchor)) {
    closeAllPopovers();
    return null;
  }
  let handle: PopoverHandle | null = null;
  const list = h('div', { class: 'menu', role: 'menu' });
  for (const it of items) {
    if (!it) continue;
    if (it === 'sep') {
      list.append(h('div', { class: 'menu-sep', role: 'separator' }));
      continue;
    }
    list.append(
      h(
        'button',
        {
          type: 'button',
          role: 'menuitem',
          class: 'menu-item' + (it.danger ? ' danger' : '') + (it.checked ? ' checked' : ''),
          disabled: it.disabled,
          onclick: () => {
            handle?.close();
            it.run();
          },
        },
        it.icon ? icon(it.icon) : h('span', { class: 'icon' }),
        h('span', { class: 'menu-label' }, it.label),
        it.hint ? h('span', { class: 'menu-hint' }, it.hint) : null,
        it.checked ? icon('check', 'icon menu-check') : null,
      ),
    );
  }
  handle = popover(anchor, list, { className: 'menu-pop', title: opts.title });
  (list.querySelector('button:not([disabled])') as HTMLButtonElement | null)?.focus({ preventScroll: true });
  return handle;
}
