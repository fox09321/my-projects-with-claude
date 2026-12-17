import { contrastText, isDark, mix } from '../core/color';
import { settings, type Settings } from '../storage/settings';

/**
 * Tema: claro/escuro/sistema + cor de destaque + cor da "mesa".
 * O atributo data-theme na raiz pode ser definido pelo ambiente que hospeda a página;
 * por isso o app usa o próprio data-app-theme e só LÊ data-theme quando está em "sistema".
 */
export function resolvedTheme(s: Settings = settings.get()): 'light' | 'dark' {
  if (s.theme !== 'system') return s.theme;
  const host = document.documentElement.getAttribute('data-theme');
  if (host === 'dark' || host === 'light') return host;
  return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
}

export function applyTheme(s: Settings = settings.get()): void {
  const root = document.documentElement;
  const theme = resolvedTheme(s);
  root.setAttribute('data-app-theme', theme);
  root.style.colorScheme = theme;
  const accent = s.accent;
  root.style.setProperty('--accent', accent);
  root.style.setProperty('--accent-contrast', contrastText(accent));
  root.style.setProperty('--accent-soft', theme === 'dark' ? mix(accent, '#1e2129', 0.72) : mix(accent, '#ffffff', 0.86));
  root.style.setProperty('--accent-text', theme === 'dark' ? mix(accent, '#ffffff', 0.45) : accent);
  root.style.setProperty('--desk', deskColor(s, theme));
  const meta = document.querySelector('meta[name="theme-color"]');
  meta?.setAttribute('content', theme === 'dark' ? '#16181d' : '#ffffff');
}

export function deskColor(s: Settings = settings.get(), theme = resolvedTheme(s)): string {
  if (s.desk) return s.desk;
  return theme === 'dark' ? '#0f1115' : '#e7e4dc';
}

export const deskIsDark = (s: Settings = settings.get()): boolean => isDark(deskColor(s));

/** Reaplica o tema quando o sistema ou o ambiente mudarem. */
export function watchTheme(onChange: () => void): void {
  const mq = window.matchMedia('(prefers-color-scheme: dark)');
  const update = () => {
    applyTheme();
    onChange();
  };
  mq.addEventListener?.('change', update);
  new MutationObserver(() => {
    if (settings.get().theme === 'system') update();
  }).observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
  settings.subscribe((s, prev) => {
    if (s.theme !== prev.theme || s.accent !== prev.accent || s.desk !== prev.desk) update();
  });
}
