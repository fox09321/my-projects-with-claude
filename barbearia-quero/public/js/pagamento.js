import {
  siteUrl,
  api,
  h,
  applyConfig,
  formatMoney,
  formatDate,
  formatDuration,
  whatsappLink,
  toast,
} from './common.js';

const root = document.getElementById('pay-root');
const params = new URLSearchParams(window.location.search);
const code = (params.get('codigo') || '').toUpperCase();

let config;
let booking;
let pollTimer;
let countdownTimer;

const svg = (paths) => {
  const el = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  el.setAttribute('viewBox', '0 0 24 24');
  el.setAttribute('fill', 'none');
  el.setAttribute('stroke', 'currentColor');
  el.setAttribute('stroke-width', '2');
  el.setAttribute('stroke-linecap', 'round');
  el.setAttribute('stroke-linejoin', 'round');
  el.setAttribute('aria-hidden', 'true');
  for (const d of paths) {
    const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    path.setAttribute('d', d);
    el.append(path);
  }
  return el;
};
const ICONS = {
  card: () => svg(['M3 8a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z', 'M3 10h18', 'M7 15h3']),
  check: () => svg(['M20 6 9 17l-5-5']),
  x: () => svg(['M18 6 6 18', 'm6 6 12 12']),
};

function summary() {
  const rows = [
    ['Serviço', `${booking.servico} (${formatDuration(booking.duracaoMin)})`],
    ['Data', formatDate(booking.data)],
    ['Horário', `${booking.horario} – ${booking.horarioFim}`],
    ['Endereço', config.endereco],
    ['Valor total', formatMoney(booking.precoCentavos)],
    [booking.sinalPago ? 'Sinal pago' : `Sinal (${config.percentualSinal}%)`, formatMoney(booking.sinalCentavos)],
    ['Restante na barbearia', formatMoney(booking.restanteCentavos)],
  ];
  return h(
    'dl',
    { class: 'summary__list' },
    rows.map(([dt, dd]) => h('div', { class: 'summary__row' }, h('dt', {}, dt), h('dd', {}, dd))),
  );
}

function statusHeader(kind, icon, title, text) {
  return h(
    'div',
    { class: `pay-status ${kind ? `pay-status--${kind}` : ''}` },
    h('div', { class: 'pay-status__icon' }, icon()),
    h('h2', {}, title),
    h('p', {}, text),
  );
}

function startCountdown(el) {
  clearInterval(countdownTimer);
  const tick = () => {
    const ms = new Date(booking.expiraEm).getTime() - Date.now();
    if (ms <= 0) {
      clearInterval(countdownTimer);
      refresh();
      return;
    }
    const min = Math.floor(ms / 60_000);
    const sec = Math.floor((ms % 60_000) / 1000);
    el.textContent = `Horário reservado por ${min}:${String(sec).padStart(2, '0')}`;
  };
  tick();
  countdownTimer = setInterval(tick, 1000);
}

async function pay(button) {
  button.disabled = true;
  try {
    if (config.gatewayPagamento === 'simulado') {
      button.textContent = 'Processando…';
      booking = await api(`/api/pagamentos/${code}/simular`, { method: 'POST' });
      toast('Pagamento aprovado!', 'success');
      render();
    } else {
      button.textContent = 'Abrindo o Mercado Pago…';
      const { checkoutUrl } = await api(`/api/pagamentos/${code}/checkout`, { method: 'POST' });
      window.location.href = siteUrl(checkoutUrl);
    }
  } catch (error) {
    toast(error.message, 'error');
    button.disabled = false;
    await refresh();
  }
}

function renderPending() {
  const countdown = h('span', { class: 'countdown' }, '');
  const isDemo = config.gatewayPagamento === 'simulado';
  const button = h(
    'button',
    { type: 'button', class: 'btn btn--primary btn--block', onclick: (e) => pay(e.currentTarget) },
    isDemo
      ? `Pagar ${formatMoney(booking.sinalCentavos)} (simulação)`
      : `Pagar ${formatMoney(booking.sinalCentavos)} com Pix ou cartão`,
  );

  root.replaceChildren(
    h(
      'div',
      { class: 'pay-status' },
      h('div', { class: 'pay-status__icon' }, ICONS.card()),
      h('h2', {}, 'Pague o sinal'),
      h('p', {}, `${booking.cliente}, falta só o sinal para confirmar seu horário.`),
      countdown,
    ),
    summary(),
    isDemo
      ? h(
          'p',
          { class: 'demo-note' },
          'Ambiente de demonstração: nenhum valor real é cobrado. Configure o Mercado Pago no servidor para receber pagamentos de verdade.',
        )
      : h('p', { class: 'hint' }, 'Você será levado ao checkout seguro do Mercado Pago.'),
    button,
    h('p', { class: 'summary__note' }, 'Código do agendamento: ', h('span', { class: 'code-tag' }, booking.codigo)),
  );
  startCountdown(countdown);

  // Se o pagamento for confirmado por webhook (em outra aba/celular), a tela atualiza sozinha.
  clearInterval(pollTimer);
  pollTimer = setInterval(refresh, 8000);
}

function renderConfirmed() {
  clearInterval(pollTimer);
  clearInterval(countdownTimer);
  const text = `Olá! Acabei de agendar pelo site: ${booking.servico} em ${formatDate(booking.data, { weekday: false })} às ${booking.horario}. Código ${booking.codigo}.`;
  root.replaceChildren(
    statusHeader(
      'success',
      ICONS.check,
      booking.status === 'concluido' ? 'Atendimento concluído' : 'Horário confirmado!',
      `Tudo certo, ${booking.cliente}. Te esperamos na ${config.nome}.`,
    ),
    summary(),
    h(
      'div',
      { class: 'stack' },
      h(
        'a',
        { class: 'btn btn--whatsapp btn--block', href: whatsappLink(config.whatsapp, text), target: '_blank', rel: 'noopener' },
        'Avisar a barbearia no WhatsApp',
      ),
      h('a', { class: 'btn btn--ghost btn--block', href: siteUrl('cliente.html') }, 'Ver meus agendamentos'),
    ),
    h('p', { class: 'summary__note' }, 'Código do agendamento: ', h('span', { class: 'code-tag' }, booking.codigo)),
  );
}

function renderClosed() {
  clearInterval(pollTimer);
  clearInterval(countdownTimer);
  const expired = booking.status === 'expirado';
  root.replaceChildren(
    statusHeader(
      'danger',
      ICONS.x,
      expired ? 'Prazo encerrado' : booking.statusTexto,
      expired
        ? 'O sinal não foi pago a tempo e o horário foi liberado. Você pode agendar novamente.'
        : 'Este agendamento não está mais ativo.',
    ),
    summary(),
    h(
      'div',
      { class: 'stack' },
      h('a', { class: 'btn btn--primary btn--block', href: siteUrl('#agendar') }, 'Agendar novamente'),
      h('a', { class: 'btn btn--ghost btn--block', href: '#', 'data-whatsapp': `Olá! Tenho uma dúvida sobre o agendamento ${booking.codigo}.` }, 'Falar no WhatsApp'),
    ),
  );
  applyConfig();
}

function render() {
  if (booking.sinalPago && ['confirmado', 'concluido'].includes(booking.status)) return renderConfirmed();
  if (booking.status === 'aguardando_pagamento') return renderPending();
  return renderClosed();
}

async function refresh() {
  const before = booking ? `${booking.status}|${booking.sinalPago}` : null;
  try {
    booking = await api(`/api/agendamentos/${encodeURIComponent(code)}`);
    // Só redesenha se algo mudou (evita perder o foco a cada consulta).
    if (`${booking.status}|${booking.sinalPago}` !== before) render();
  } catch (error) {
    clearInterval(pollTimer);
    root.replaceChildren(
      statusHeader('danger', ICONS.x, 'Agendamento não encontrado', error.message),
      h('a', { class: 'btn btn--primary btn--block', href: siteUrl('#agendar') }, 'Fazer um agendamento'),
    );
  }
}

async function init() {
  config = await applyConfig();
  if (!code) {
    root.replaceChildren(
      statusHeader('danger', ICONS.x, 'Link inválido', 'Não encontramos o código do agendamento.'),
      h('a', { class: 'btn btn--primary btn--block', href: siteUrl('#agendar') }, 'Fazer um agendamento'),
    );
    return;
  }

  // Voltando do Mercado Pago: confirma o pagamento consultando a API.
  const paymentId = params.get('payment_id') || params.get('collection_id');
  if (paymentId && config.gatewayPagamento === 'mercadopago') {
    try {
      const result = await api(`/api/pagamentos/${code}/verificar`, {
        method: 'POST',
        body: { paymentId },
      });
      if (['pending', 'in_process'].includes(result.statusPagamento)) {
        toast('Pagamento em processamento. Esta página atualiza sozinha.', 'info');
      } else if (result.statusPagamento === 'rejected') {
        toast('Pagamento recusado. Tente outro meio de pagamento.', 'error');
      }
    } catch (error) {
      toast(error.message, 'error');
    }
    // Limpa os parâmetros do Mercado Pago da URL.
    window.history.replaceState({}, '', siteUrl(`pagamento.html?codigo=${code}`));
  }

  await refresh();
}

init();
