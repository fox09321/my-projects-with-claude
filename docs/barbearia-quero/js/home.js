import {
  siteUrl,
  api,
  h,
  applyConfig,
  setupNav,
  formatMoney,
  formatDate,
  formatDuration,
  dayParts,
  addDays,
  maskPhoneInput,
  storage,
  toast,
} from './common.js';

const DAYS_TO_SHOW = 14;

const state = {
  config: null,
  services: [],
  serviceId: null,
  date: null,
  time: null,
  slotsRequest: 0, // evita "corrida" quando o usuário troca de dia rápido
};

const $ = (id) => document.getElementById(id);
const selectedService = () => state.services.find((s) => s.id === state.serviceId);

// ---------- Serviços (cards + opções do formulário) ----------
function renderServices() {
  const grid = $('services-grid');
  grid.replaceChildren(
    ...state.services.map((s) =>
      h(
        'article',
        { class: 'service-card' },
        h('h3', {}, s.nome),
        h('p', {}, s.descricao),
        h(
          'div',
          { class: 'service-card__meta' },
          h('span', { class: 'service-card__price' }, formatMoney(s.precoCentavos)),
          h('span', { class: 'service-card__duration' }, formatDuration(s.duracaoMin)),
        ),
        h('p', { class: 'service-card__deposit' }, `Sinal para agendar: ${formatMoney(s.sinalCentavos)}`),
        h(
          'a',
          {
            class: 'btn btn--ghost btn--sm',
            href: '#agendar',
            onclick: () => selectService(s.id),
          },
          'Agendar',
        ),
      ),
    ),
  );
  grid.removeAttribute('aria-busy');

  const options = $('service-options');
  options.replaceChildren(
    ...state.services.map((s) =>
      h(
        'div',
        { class: 'option' },
        h('input', {
          type: 'radio',
          name: 'servico',
          id: `svc-${s.id}`,
          value: s.id,
          onchange: () => selectService(s.id),
        }),
        h(
          'label',
          { for: `svc-${s.id}` },
          h('span', { class: 'option__name' }, s.nome),
          h(
            'span',
            { class: 'option__meta' },
            h('span', {}, formatDuration(s.duracaoMin)),
            h('strong', {}, formatMoney(s.precoCentavos)),
          ),
        ),
      ),
    ),
  );
}

function selectService(id) {
  state.serviceId = id;
  state.time = null;
  const radio = $(`svc-${id}`);
  if (radio) radio.checked = true;
  updateSummary();
  loadSlots();
}

// ---------- Dias ----------
function renderDays() {
  const { hoje, diasFuncionamento, diasAntecedenciaMax } = state.config;
  const openDays = new Set(diasFuncionamento);
  const days = [];
  for (let i = 0; i <= diasAntecedenciaMax && days.length < DAYS_TO_SHOW; i += 1) {
    const date = addDays(hoje, i);
    if (openDays.has(dayParts(date).weekdayIndex)) days.push(date);
  }

  $('day-strip').replaceChildren(
    ...days.map((date) => {
      const p = dayParts(date);
      return h(
        'button',
        {
          type: 'button',
          class: 'day-chip',
          'aria-pressed': 'false',
          'aria-label': formatDate(date),
          dataset: { date },
          onclick: () => selectDate(date),
        },
        h('span', { class: 'day-chip__weekday' }, date === hoje ? 'Hoje' : p.weekday),
        h('span', { class: 'day-chip__day' }, p.day),
        h('span', { class: 'day-chip__month' }, `/${p.month}`),
      );
    }),
  );
}

function selectDate(date) {
  state.date = date;
  state.time = null;
  document.querySelectorAll('.day-chip').forEach((chip) => {
    chip.setAttribute('aria-pressed', String(chip.dataset.date === date));
  });
  updateSummary();
  loadSlots();
}

// ---------- Horários ----------
async function loadSlots() {
  const area = $('slots-area');
  if (!state.serviceId || !state.date) {
    area.replaceChildren(
      h('p', { class: 'hint hint--box' }, 'Escolha um serviço e um dia para ver os horários livres.'),
    );
    return;
  }

  const request = ++state.slotsRequest;
  area.replaceChildren(h('p', { class: 'hint hint--box' }, 'Buscando horários livres…'));
  try {
    const result = await api(
      `/api/disponibilidade?servicoId=${state.serviceId}&data=${state.date}`,
    );
    if (request !== state.slotsRequest) return; // resposta antiga, ignora

    if (!result.horarios.length) {
      area.replaceChildren(
        h(
          'p',
          { class: 'hint hint--box' },
          result.fechado || 'Todos os horários deste dia já foram reservados. Tente outro dia.',
        ),
      );
      return;
    }
    area.replaceChildren(
      h(
        'div',
        { class: 'slots', role: 'group', 'aria-label': 'Horários livres' },
        result.horarios.map((t) =>
          h(
            'button',
            {
              type: 'button',
              class: 'slot',
              'aria-pressed': String(t === state.time),
              dataset: { time: t },
              onclick: () => selectTime(t),
            },
            t,
          ),
        ),
      ),
    );
  } catch (error) {
    if (request !== state.slotsRequest) return;
    area.replaceChildren(h('p', { class: 'hint hint--box' }, error.message));
  }
}

function selectTime(time) {
  state.time = time;
  document.querySelectorAll('.slot').forEach((slot) => {
    slot.setAttribute('aria-pressed', String(slot.dataset.time === time));
  });
  updateSummary();
}

// ---------- Resumo ----------
function updateSummary() {
  const service = selectedService();
  $('sum-service').textContent = service ? service.nome : '—';
  $('sum-date').textContent = state.date ? formatDate(state.date) : '—';
  $('sum-time').textContent = state.time
    ? `${state.time}${service ? ` (${formatDuration(service.duracaoMin)})` : ''}`
    : '—';
  $('sum-total').textContent = service ? formatMoney(service.precoCentavos) : '—';
  $('sum-deposit').textContent = formatMoney(service ? service.sinalCentavos : 0);
  $('sum-rest').textContent = service
    ? formatMoney(service.precoCentavos - service.sinalCentavos)
    : '—';
  $('submit-btn').textContent = service
    ? `Pagar sinal de ${formatMoney(service.sinalCentavos)}`
    : 'Pagar sinal e agendar';
}

// ---------- Envio ----------
function validate(form) {
  if (!state.serviceId) return 'Escolha um serviço.';
  if (!state.date) return 'Escolha um dia.';
  if (!state.time) return 'Escolha um horário.';
  for (const id of ['nome', 'telefone', 'email']) {
    const input = form.elements[id];
    if (!input.checkValidity()) {
      input.focus();
      return {
        nome: 'Informe seu nome completo.',
        telefone: 'Informe seu telefone com DDD.',
        email: 'Informe um e-mail válido.',
      }[id];
    }
  }
  if (form.elements.telefone.value.replace(/\D/g, '').length < 10) {
    form.elements.telefone.focus();
    return 'Informe seu telefone com DDD.';
  }
  if (!$('aceite').checked) return 'Confirme que está ciente sobre o sinal.';
  return null;
}

async function onSubmit(event) {
  event.preventDefault();
  const form = event.currentTarget;
  const errorBox = $('form-error');
  const button = $('submit-btn');

  const problem = validate(form);
  if (problem) {
    errorBox.textContent = problem;
    return;
  }
  errorBox.textContent = '';
  button.disabled = true;
  button.textContent = 'Reservando horário…';

  const payload = {
    servicoId: state.serviceId,
    data: state.date,
    horario: state.time,
    nome: form.elements.nome.value,
    telefone: form.elements.telefone.value,
    email: form.elements.email.value,
  };

  try {
    const result = await api('/api/agendamentos', { method: 'POST', body: payload });
    // Lembra os dados para a Área do Cliente (só neste navegador).
    storage.set('bq-cliente', { email: payload.email, telefone: payload.telefone });
    button.textContent = 'Redirecionando para o pagamento…';
    window.location.href = siteUrl(result.checkoutUrl);
  } catch (error) {
    errorBox.textContent = error.message;
    button.disabled = false;
    updateSummary();
    if (error.status === 409) {
      state.time = null;
      loadSlots();
    }
  }
}

// ---------- Mapa ----------
function setupMap(config) {
  const query = encodeURIComponent(config.endereco);
  $('map-frame').src = `https://www.google.com/maps?q=${query}&output=embed`;
  $('maps-link').href = `https://www.google.com/maps/search/?api=1&query=${query}`;
}

// ---------- Inicialização ----------
async function init() {
  setupNav();
  maskPhoneInput($('telefone'));

  const saved = storage.get('bq-cliente');
  if (saved) {
    $('email').value = saved.email ?? '';
    $('telefone').value = saved.telefone ?? '';
  }

  $('booking-form').addEventListener('submit', onSubmit);

  try {
    const [config, services] = await Promise.all([applyConfig(), api('/api/servicos')]);
    state.config = config;
    state.services = services;
    setupMap(config);
    renderServices();
    renderDays();
    updateSummary();

    // Permite links diretos: /?servico=3#agendar
    const preselect = Number(new URLSearchParams(window.location.search).get('servico'));
    if (services.some((s) => s.id === preselect)) selectService(preselect);
  } catch (error) {
    toast(`Não foi possível carregar os dados: ${error.message}`, 'error');
  }
}

init();
