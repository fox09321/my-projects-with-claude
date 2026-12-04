import {
  siteUrl,
  api,
  h,
  applyConfig,
  setupNav,
  formatMoney,
  formatDate,
  dayParts,
  maskPhoneInput,
  whatsappLink,
  storage,
  STATUS_CLASS,
} from './common.js';

const $ = (id) => document.getElementById(id);

const state = {
  config: null,
  bookings: null, // null = ainda não consultou
  tab: 'proximos',
};

const isUpcoming = (b, today) =>
  b.data >= today && ['aguardando_pagamento', 'confirmado'].includes(b.status);

function bookingCard(b) {
  const p = dayParts(b.data);
  const actions = [];

  if (b.status === 'aguardando_pagamento') {
    actions.push(
      h(
        'a',
        { class: 'btn btn--primary btn--sm', href: siteUrl(`pagamento.html?codigo=${encodeURIComponent(b.codigo)}`) },
        `Pagar sinal de ${formatMoney(b.sinalCentavos)}`,
      ),
    );
  }
  if (['aguardando_pagamento', 'confirmado'].includes(b.status)) {
    const text = `Olá! Sou ${b.cliente} e quero falar sobre meu agendamento ${b.codigo}: ${b.servico} em ${formatDate(b.data, { weekday: false })} às ${b.horario}.`;
    actions.push(
      h(
        'a',
        {
          class: 'btn btn--whatsapp btn--sm',
          href: whatsappLink(state.config.whatsapp, text),
          target: '_blank',
          rel: 'noopener',
        },
        'Remarcar / cancelar',
      ),
    );
  }
  if (['expirado', 'cancelado', 'concluido', 'nao_compareceu'].includes(b.status)) {
    actions.push(h('a', { class: 'btn btn--ghost btn--sm', href: siteUrl('#agendar') }, 'Agendar novamente'));
  }

  return h(
    'article',
    { class: 'booking-card' },
    h(
      'div',
      { class: 'booking-card__date' },
      h('span', {}, p.weekday),
      h('strong', {}, p.day),
      h('span', {}, `/${p.month}`),
    ),
    h(
      'div',
      {},
      h(
        'div',
        { class: 'booking-card__head' },
        h('h3', {}, b.servico),
        h('span', { class: `badge ${STATUS_CLASS[b.status] ?? 'badge--neutral'}` }, b.statusTexto),
      ),
      h(
        'p',
        { class: 'booking-card__info' },
        h('span', {}, 'Horário: ', h('b', {}, `${b.horario} – ${b.horarioFim}`)),
        h('span', {}, 'Total: ', h('b', {}, formatMoney(b.precoCentavos))),
        h(
          'span',
          {},
          b.sinalPago ? 'Sinal pago: ' : 'Sinal: ',
          h('b', {}, formatMoney(b.sinalCentavos)),
        ),
        b.sinalPago && ['confirmado'].includes(b.status)
          ? h('span', {}, 'Pagar na barbearia: ', h('b', {}, formatMoney(b.restanteCentavos)))
          : null,
        h('span', {}, 'Código: ', h('b', { class: 'code-tag' }, b.codigo)),
      ),
      actions.length ? h('div', { class: 'booking-card__actions' }, actions) : null,
    ),
  );
}

function render() {
  const list = $('booking-list');
  document.querySelectorAll('.tab').forEach((tab) => {
    tab.setAttribute('aria-selected', String(tab.dataset.tab === state.tab));
  });
  if (state.bookings === null) return;

  const today = state.config.hoje;
  const upcoming = state.bookings
    .filter((b) => isUpcoming(b, today))
    .sort((a, b) => (a.data + a.horario).localeCompare(b.data + b.horario));
  const history = state.bookings.filter((b) => !isUpcoming(b, today));
  const items = state.tab === 'proximos' ? upcoming : history;

  $('tab-proximos').textContent = `Próximos (${upcoming.length})`;
  $('tab-historico').textContent = `Histórico (${history.length})`;

  if (!items.length) {
    list.replaceChildren(
      h(
        'div',
        { class: 'empty' },
        h('h3', {}, state.tab === 'proximos' ? 'Nenhum horário marcado' : 'Sem histórico ainda'),
        h(
          'p',
          {},
          state.bookings.length
            ? 'Nada por aqui nesta aba.'
            : 'Não encontramos agendamentos com esse e-mail e telefone.',
        ),
        h('a', { class: 'btn btn--primary btn--sm', href: siteUrl('#agendar') }, 'Agendar agora'),
      ),
    );
    return;
  }
  list.replaceChildren(h('div', { class: 'booking-cards' }, items.map(bookingCard)));
}

async function lookup(email, telefone) {
  const button = $('lookup-btn');
  const errorBox = $('lookup-error');
  errorBox.textContent = '';
  button.disabled = true;
  button.textContent = 'Buscando…';
  try {
    state.bookings = await api('/api/cliente/agendamentos', {
      method: 'POST',
      body: { email, telefone },
    });
    storage.set('bq-cliente', { email, telefone });
    render();
  } catch (error) {
    errorBox.textContent = error.message;
  } finally {
    button.disabled = false;
    button.textContent = 'Ver meus agendamentos';
  }
}

async function init() {
  setupNav();
  maskPhoneInput($('telefone'));
  state.config = await applyConfig();

  document.querySelectorAll('.tab').forEach((tab) => {
    tab.addEventListener('click', () => {
      state.tab = tab.dataset.tab;
      render();
    });
  });

  $('lookup-form').addEventListener('submit', (event) => {
    event.preventDefault();
    const form = event.currentTarget;
    const email = form.elements.email.value.trim();
    const telefone = form.elements.telefone.value;
    if (!form.elements.email.checkValidity() || !email) {
      $('lookup-error').textContent = 'Informe um e-mail válido.';
      return;
    }
    if (telefone.replace(/\D/g, '').length < 10) {
      $('lookup-error').textContent = 'Informe o telefone com DDD.';
      return;
    }
    lookup(email, telefone);
  });

  // Quem acabou de agendar neste navegador já vê a lista.
  const saved = storage.get('bq-cliente');
  if (saved?.email && saved?.telefone) {
    $('email').value = saved.email;
    $('telefone').value = saved.telefone;
    lookup(saved.email, saved.telefone);
  }
}

init();
