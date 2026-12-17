import { h, icon, type Child } from './dom';
import type { IconName } from './icons';

/** Controle segmentado (botões mutuamente exclusivos). */
export function seg<T extends string | number>(
  options: readonly { value: T; label: string; icon?: IconName }[],
  current: T,
  onChange: (v: T) => void,
  opts: { iconsOnly?: boolean; label?: string } = {},
): HTMLElement {
  const wrap = h('div', { class: 'seg', role: 'radiogroup', 'aria-label': opts.label });
  const buttons = options.map((o) => {
    const b = h(
      'button',
      {
        type: 'button',
        role: 'radio',
        'aria-checked': String(o.value === current),
        title: o.label,
        'aria-label': o.label,
        onclick: () => {
          for (const x of buttons) x.setAttribute('aria-checked', 'false');
          b.setAttribute('aria-checked', 'true');
          onChange(o.value);
        },
      },
      o.icon ? icon(o.icon) : null,
      opts.iconsOnly && o.icon ? null : h('span', null, o.label),
    );
    return b;
  });
  wrap.append(...buttons);
  return wrap;
}

/** Slider com rótulo e valor formatado. `onInput` dispara ao arrastar; `onCommit` ao soltar. */
export function slider(
  label: string,
  o: { min: number; max: number; step?: number; value: number; format?: (v: number) => string; onInput: (v: number) => void; onCommit?: (v: number) => void },
): HTMLElement {
  const out = h('output', null, (o.format ?? String)(o.value));
  const input = h('input', {
    type: 'range',
    min: String(o.min),
    max: String(o.max),
    step: String(o.step ?? 1),
    value: String(o.value),
    'aria-label': label,
    oninput: () => {
      const v = Number(input.value);
      out.textContent = (o.format ?? String)(v);
      o.onInput(v);
    },
    onchange: () => o.onCommit?.(Number(input.value)),
  });
  return h('label', { class: 'slider' }, h('span', { class: 'slider-head' }, h('span', null, label), out), input);
}

/** Interruptor liga/desliga. */
export function toggle(label: string, checked: boolean, onChange: (v: boolean) => void, hint?: string): HTMLElement {
  const input = h('input', { type: 'checkbox', role: 'switch', checked, onchange: () => onChange(input.checked) });
  return h('label', { class: 'toggle' }, h('span', { class: 'toggle-text' }, h('span', null, label), hint ? h('small', null, hint) : null), input, h('span', { class: 'toggle-ui', 'aria-hidden': 'true' }));
}

/** Bolinhas de cor. */
export function swatches(colors: readonly string[], current: string | null, onPick: (c: string) => void, opts: { label?: string; size?: 'sm' | 'md' } = {}): HTMLElement {
  const wrap = h('div', { class: 'swatches' + (opts.size === 'sm' ? ' sm' : ''), role: 'listbox', 'aria-label': opts.label ?? 'Cores' });
  for (const c of colors) {
    const b = h('button', {
      type: 'button',
      class: 'swatch',
      role: 'option',
      title: c.toUpperCase(),
      'aria-label': 'Cor ' + c.toUpperCase(),
      'aria-selected': String(!!current && c.toLowerCase() === current.toLowerCase()),
      style: { background: c },
      onclick: () => {
        for (const x of wrap.querySelectorAll('.swatch')) x.setAttribute('aria-selected', 'false');
        b.setAttribute('aria-selected', 'true');
        onPick(c);
      },
    });
    wrap.append(b);
  }
  return wrap;
}

export function section(title: string | null, ...children: Child[]): HTMLElement {
  return h('section', { class: 'opt-section' }, title ? h('h3', null, title) : null, ...children);
}

export function row(...children: Child[]): HTMLElement {
  return h('div', { class: 'opt-row' }, ...children);
}

export function selectInput<T extends string | number>(label: string, options: readonly { value: T; label: string }[], current: T, onChange: (v: T) => void): HTMLSelectElement {
  const sel = h('select', { class: 'input', 'aria-label': label, onchange: () => onChange(options[sel.selectedIndex].value) });
  for (const o of options) sel.append(h('option', { value: String(o.value), selected: o.value === current }, o.label));
  return sel;
}
