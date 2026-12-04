/**
 * Funções compartilhadas por todas as páginas (ES Modules nativos do navegador).
 */

import { DEMO } from './env.js';

export const IS_DEMO = DEMO;

/**
 * Raiz do site (onde ficam index.html, css/, js/...). É "/" no servidor Node e
 * "/my-projects-with-claude/barbearia-quero/" no GitHub Pages. Calculada a
 * partir do endereço deste arquivo (js/common.js), então funciona em qualquer
 * subcaminho sem configuração.
 */
export const SITE_ROOT = new URL('../', import.meta.url);

/** Resolve um caminho do site ('/api/x', 'cliente.html', '#agendar'); URLs completas passam direto. */
export function siteUrl(path = '') {
  if (/^[a-z][a-z0-9+.-]*:/i.test(path)) return path;
  return new URL(String(path).replace(/^\/(?!\/)/, ''), SITE_ROOT).href;
}

/** Chamada à API com JSON. Lança Error com a mensagem do backend. */
export async function api(path, { method = 'GET', body } = {}) {
  if (DEMO) {
    // GitHub Pages: sem servidor, a API roda simulada no próprio navegador.
    const { demoRequest } = await import('./demo-api.js');
    return demoRequest(method, path, body);
  }
  const response = await fetch(siteUrl(path), {
    method,
    headers: body ? { 'Content-Type': 'application/json' } : {},
    body: body ? JSON.stringify(body) : undefined,
    credentials: 'same-origin',
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    const error = new Error(data.erro || 'Algo deu errado. Tente novamente.');
    error.status = response.status;
    throw error;
  }
  return data;
}

/**
 * Cria elementos sem innerHTML: textos entram como texto, nunca como HTML.
 * Isso impede XSS com dados digitados por clientes (nome, e-mail...).
 *   h('a', { href: '/x', class: 'btn' }, 'Clique')
 */
export function h(tag, attrs = {}, ...children) {
  const el = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs ?? {})) {
    if (value === false || value === null || value === undefined) continue;
    if (key.startsWith('on') && typeof value === 'function') {
      el.addEventListener(key.slice(2).toLowerCase(), value);
    } else if (key === 'dataset') {
      Object.assign(el.dataset, value);
    } else if (value === true) {
      el.setAttribute(key, '');
    } else {
      el.setAttribute(key, String(value));
    }
  }
  for (const child of children.flat(Infinity)) {
    if (child === null || child === undefined || child === false) continue;
    el.append(child instanceof Node ? child : document.createTextNode(String(child)));
  }
  return el;
}

const money = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' });
export const formatMoney = (cents) => money.format(cents / 100);

const WEEKDAYS = ['Domingo', 'Segunda', 'Terça', 'Quarta', 'Quinta', 'Sexta', 'Sábado'];
const WEEKDAYS_SHORT = ['Dom', 'Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sáb'];

/** 'YYYY-MM-DD' -> Date em UTC (evita o fuso do navegador mudar o dia). */
const parseDate = (iso) => new Date(`${iso}T12:00:00Z`);

export function formatDate(iso, { weekday = true } = {}) {
  const d = parseDate(iso);
  const day = String(d.getUTCDate()).padStart(2, '0');
  const month = String(d.getUTCMonth() + 1).padStart(2, '0');
  const text = `${day}/${month}/${d.getUTCFullYear()}`;
  return weekday ? `${WEEKDAYS[d.getUTCDay()]}, ${text}` : text;
}

export function dayParts(iso) {
  const d = parseDate(iso);
  return {
    weekday: WEEKDAYS_SHORT[d.getUTCDay()],
    weekdayIndex: d.getUTCDay(),
    day: String(d.getUTCDate()).padStart(2, '0'),
    month: String(d.getUTCMonth() + 1).padStart(2, '0'),
  };
}

export function addDays(iso, days) {
  const d = parseDate(iso);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

export function formatDuration(min) {
  if (min < 60) return `${min} min`;
  const hours = Math.floor(min / 60);
  const rest = min % 60;
  return rest ? `${hours}h${String(rest).padStart(2, '0')}` : `${hours}h`;
}

/** '62999998888' -> '(62) 99999-8888' */
export function formatPhone(value) {
  const d = String(value ?? '').replace(/\D/g, '').slice(0, 11);
  if (d.length <= 2) return d.length ? `(${d}` : '';
  if (d.length <= 6) return `(${d.slice(0, 2)}) ${d.slice(2)}`;
  if (d.length <= 10) return `(${d.slice(0, 2)}) ${d.slice(2, 6)}-${d.slice(6)}`;
  return `(${d.slice(0, 2)}) ${d.slice(2, 7)}-${d.slice(7)}`;
}

/** Máscara de telefone enquanto o usuário digita. */
export function maskPhoneInput(input) {
  input.addEventListener('input', () => {
    input.value = formatPhone(input.value);
  });
}

export function whatsappLink(number, text) {
  const digits = String(number ?? '').replace(/\D/g, '');
  return `https://wa.me/${digits}${text ? `?text=${encodeURIComponent(text)}` : ''}`;
}

export const DAY_NAMES = WEEKDAYS;

/** Resume os dias de funcionamento: [1..6] -> "Segunda a Sábado". */
export function describeDays(days) {
  const sorted = [...days].sort((a, b) => a - b);
  if (!sorted.length) return '';
  const contiguous = sorted.every((d, i) => i === 0 || d === sorted[i - 1] + 1);
  if (contiguous && sorted.length > 2) {
    return `${WEEKDAYS[sorted[0]]} a ${WEEKDAYS[sorted.at(-1)]}`;
  }
  return sorted.map((d) => WEEKDAYS_SHORT[d]).join(', ');
}

let configPromise;
/** Configurações públicas da barbearia (cacheadas por página). */
export function loadConfig() {
  configPromise ??= api('/api/config');
  return configPromise;
}

/**
 * Preenche elementos marcados no HTML com dados da configuração:
 *   data-config="nome" | "endereco" | "horario" | "slogan"
 *   data-whatsapp="texto opcional da mensagem"  -> vira link do WhatsApp
 */
export async function applyConfig() {
  const cfg = await loadConfig();
  const values = {
    nome: cfg.nome,
    slogan: cfg.slogan,
    endereco: cfg.endereco,
    horario: `${describeDays(cfg.diasFuncionamento)} · ${cfg.abertura} às ${cfg.fechamento}`,
    dias: describeDays(cfg.diasFuncionamento),
    horas: `${cfg.abertura} às ${cfg.fechamento}`,
    percentual: `${cfg.percentualSinal}%`,
    minutos: String(cfg.minutosParaPagar),
    ano: String(new Date().getFullYear()),
  };
  document.querySelectorAll('[data-config]').forEach((el) => {
    const value = values[el.dataset.config];
    if (value !== undefined) el.textContent = value;
  });
  document.querySelectorAll('[data-whatsapp]').forEach((el) => {
    el.href = whatsappLink(cfg.whatsapp, el.dataset.whatsapp || `Olá! Vim pelo site da ${cfg.nome}.`);
    el.target = '_blank';
    el.rel = 'noopener';
  });
  return cfg;
}

/** Menu do celular (botão hambúrguer). */
export function setupNav() {
  const toggle = document.querySelector('.nav-toggle');
  const nav = document.getElementById('site-nav');
  if (!toggle || !nav) return;
  toggle.addEventListener('click', () => {
    const open = toggle.getAttribute('aria-expanded') !== 'true';
    toggle.setAttribute('aria-expanded', String(open));
    nav.classList.toggle('is-open', open);
  });
  nav.addEventListener('click', (event) => {
    if (event.target.closest('a')) {
      toggle.setAttribute('aria-expanded', 'false');
      nav.classList.remove('is-open');
    }
  });
}

/** Notificação temporária no canto da tela. */
export function toast(message, type = 'info') {
  let region = document.getElementById('toasts');
  if (!region) {
    region = h('div', { id: 'toasts', class: 'toasts', role: 'status', 'aria-live': 'polite' });
    document.body.append(region);
  }
  const item = h('div', { class: `toast toast--${type}` }, message);
  region.append(item);
  setTimeout(() => item.classList.add('is-leaving'), 3800);
  setTimeout(() => item.remove(), 4200);
}

// Armazenamento local só para conveniência (pré-preencher a Área do Cliente).
export const storage = {
  get(key) {
    try {
      return JSON.parse(localStorage.getItem(key));
    } catch {
      return null;
    }
  },
  set(key, value) {
    try {
      localStorage.setItem(key, JSON.stringify(value));
    } catch {
      /* navegação privada ou armazenamento bloqueado */
    }
  },
};

/** Faixa de aviso no topo de todas as páginas quando o site roda no modo demonstração. */
function renderDemoBanner() {
  if (document.querySelector('.demo-banner')) return;
  const reset = h(
    'button',
    {
      type: 'button',
      class: 'demo-banner__reset',
      onclick: async () => {
        if (!window.confirm('Apagar os agendamentos e alterações feitos nesta demonstração?')) return;
        const { resetDemo } = await import('./demo-api.js');
        resetDemo();
        window.location.reload();
      },
    },
    'Reiniciar demo',
  );
  document.body.prepend(
    h(
      'div',
      { class: 'demo-banner', role: 'note' },
      h('strong', {}, 'Modo demonstração. '),
      'Site hospedado no GitHub Pages, sem servidor: agendamentos e pagamentos são simulados e ficam salvos só neste navegador. ',
      reset,
    ),
  );
}
if (DEMO) {
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', renderDemoBanner);
  else renderDemoBanner();
}

export const STATUS_CLASS = {
  aguardando_pagamento: 'badge--warning',
  confirmado: 'badge--success',
  concluido: 'badge--neutral',
  cancelado: 'badge--danger',
  expirado: 'badge--danger',
  nao_compareceu: 'badge--danger',
};
