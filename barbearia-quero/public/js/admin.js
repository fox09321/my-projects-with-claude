import {
  IS_DEMO,
  api,
  h,
  formatMoney,
  formatDate,
  formatDuration,
  formatPhone,
  maskPhoneInput,
  whatsappLink,
  addDays,
  toast,
  DAY_NAMES,
  STATUS_CLASS,
} from './common.js';

const $ = (id) => document.getElementById(id);
const VIEWS = ['resumo', 'agendamentos', 'servicos', 'usuarios', 'configuracoes'];

const ACTION_LABELS = {
  concluido: 'Concluir',
  nao_compareceu: 'Não veio',
  cancelado: 'Cancelar',
  confirmado: 'Reabrir',
};

const state = {
  user: null,
  today: null,
  services: [],
};

// ---------- Utilidades ----------
function badge(b) {
  return h('span', { class: `badge ${STATUS_CLASS[b.status] ?? 'badge--neutral'}` }, b.statusTexto);
}

function table(headers, rows, emptyText) {
  if (!rows.length) return h('p', { class: 'hint hint--box' }, emptyText);
  return h(
    'table',
    { class: 'table' },
    h('thead', {}, h('tr', {}, headers.map(([label, cls]) => h('th', { class: cls }, label)))),
    h('tbody', {}, rows),
  );
}

/** '45,00' | '45' | '1.234,56' | '45.5' -> centavos */
function parseMoney(text) {
  let value = String(text).trim().replace(/[R$\s]/g, '');
  if (value.includes(',')) value = value.replace(/\./g, '').replace(',', '.');
  const number = Number(value);
  return Number.isFinite(number) ? Math.round(number * 100) : NaN;
}

/** Trata 401 (sessão expirada) em qualquer chamada do painel. */
async function adminApi(path, options) {
  try {
    return await api(`/api/admin${path}`, options);
  } catch (error) {
    if (error.status === 401 && path !== '/login') showLogin();
    throw error;
  }
}

// ---------- Login / sessão ----------
function showLogin() {
  state.user = null;
  $('app-view').hidden = true;
  $('login-view').hidden = false;
  $('login-user').focus();
}

function showApp() {
  $('login-view').hidden = true;
  $('app-view').hidden = false;
  $('current-user').textContent = state.user.nome;
  route();
}

$('login-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  const form = event.currentTarget;
  const button = form.querySelector('button[type="submit"]');
  $('login-error').textContent = '';
  button.disabled = true;
  try {
    state.user = await adminApi('/login', {
      method: 'POST',
      body: { usuario: form.elements.usuario.value, senha: form.elements.senha.value },
    });
    form.reset();
    showApp();
  } catch (error) {
    $('login-error').textContent = error.message;
  } finally {
    button.disabled = false;
  }
});

$('logout-btn').addEventListener('click', async () => {
  await api('/api/admin/logout', { method: 'POST' }).catch(() => {});
  showLogin();
});

// ---------- Roteamento por hash (#resumo, #agendamentos...) ----------
const loaders = {
  resumo: loadSummary,
  agendamentos: loadBookings,
  servicos: loadServices,
  usuarios: loadUsers,
  configuracoes: loadSettings,
};

function route() {
  if (!state.user) return;
  const view = VIEWS.includes(location.hash.slice(1)) ? location.hash.slice(1) : 'resumo';
  document.querySelectorAll('[data-view]').forEach((el) => {
    el.hidden = el.dataset.view !== view;
  });
  document.querySelectorAll('[data-nav]').forEach((el) => {
    if (el.dataset.nav === view) el.setAttribute('aria-current', 'page');
    else el.removeAttribute('aria-current');
  });
  loaders[view]().catch((error) => toast(error.message, 'error'));
}
window.addEventListener('hashchange', route);

// ---------- Ações em agendamentos ----------
async function changeStatus(booking, status, reload) {
  if (status === 'cancelado') {
    const paidNote = booking.sinalPago ? '\n\nO sinal já foi pago: combine o reembolso ou crédito com o cliente.' : '';
    if (!window.confirm(`Cancelar o agendamento de ${booking.cliente} (${formatDate(booking.data, { weekday: false })} às ${booking.horario})?${paidNote}`)) return;
  }
  try {
    await adminApi(`/agendamentos/${booking.id}`, { method: 'PATCH', body: { status } });
    toast('Agendamento atualizado.', 'success');
    reload();
  } catch (error) {
    toast(error.message, 'error');
  }
}

async function confirmDeposit(booking, reload) {
  if (!window.confirm(`Confirmar que o sinal de ${formatMoney(booking.sinalCentavos)} de ${booking.cliente} foi recebido (Pix direto, dinheiro...)?`)) return;
  try {
    const updated = await adminApi(`/agendamentos/${booking.id}/confirmar-sinal`, { method: 'POST' });
    toast(
      updated.status === 'confirmado' ? 'Sinal confirmado e horário garantido.' : 'Sinal registrado — veja a observação do agendamento.',
      'success',
    );
    reload();
  } catch (error) {
    toast(error.message, 'error');
  }
}

function bookingActions(b, reload) {
  const buttons = b.proximosStatus.map((status) =>
    h(
      'button',
      {
        type: 'button',
        class: `btn btn--sm ${status === 'cancelado' ? 'btn--danger' : status === 'concluido' ? 'btn--success' : 'btn--ghost'}`,
        onclick: () => changeStatus(b, status, reload),
      },
      ACTION_LABELS[status] ?? status,
    ),
  );
  if (!b.sinalPago && ['aguardando_pagamento', 'expirado'].includes(b.status)) {
    buttons.unshift(
      h(
        'button',
        { type: 'button', class: 'btn btn--sm btn--primary', onclick: () => confirmDeposit(b, reload) },
        'Confirmar sinal',
      ),
    );
  }
  const text = `Olá, ${b.cliente.split(' ')[0]}! Aqui é da Barbearia Quero, sobre seu agendamento de ${b.servico} em ${formatDate(b.data, { weekday: false })} às ${b.horario}.`;
  buttons.push(
    h(
      'a',
      { class: 'btn btn--sm btn--ghost', href: whatsappLink(`55${b.telefone}`, text), target: '_blank', rel: 'noopener' },
      'WhatsApp',
    ),
  );
  return h('div', { class: 'row-actions' }, buttons);
}

function bookingRow(b, reload, { showDate = true } = {}) {
  return h(
    'tr',
    {},
    h(
      'td',
      {},
      showDate ? h('span', { class: 'strong' }, formatDate(b.data, { weekday: false })) : null,
      h('span', { class: showDate ? 'muted' : 'strong' }, `${b.horario} – ${b.horarioFim}`),
    ),
    h(
      'td',
      {},
      h('span', { class: 'strong' }, b.cliente),
      h('span', { class: 'muted' }, formatPhone(b.telefone)),
      h('span', { class: 'muted' }, b.email),
    ),
    h('td', {}, b.servico, h('span', { class: 'muted code-tag' }, b.codigo)),
    h(
      'td',
      { class: 'num' },
      formatMoney(b.precoCentavos),
      h('span', { class: 'muted' }, `${b.sinalPago ? 'Sinal pago' : 'Sinal'}: ${formatMoney(b.sinalCentavos)}`),
    ),
    h('td', {}, badge(b), b.notas ? h('span', { class: 'note' }, b.notas) : null),
    h('td', {}, bookingActions(b, reload)),
  );
}

const BOOKING_HEADERS = [['Data'], ['Cliente'], ['Serviço'], ['Valor', 'num'], ['Status'], ['Ações']];

// ---------- Resumo ----------
async function loadSummary() {
  const data = await adminApi('/resumo');
  state.today = data.hoje;
  $('today-label').textContent = formatDate(data.hoje);

  const stat = (label, value, cls = '') =>
    h('div', { class: `stat ${cls}` }, h('p', { class: 'stat__label' }, label), h('p', { class: 'stat__value' }, value));
  $('stats').replaceChildren(
    stat('Atendimentos hoje', data.atendimentosHoje),
    stat('Previsto hoje', formatMoney(data.previstoHojeCentavos), 'stat--accent'),
    stat('Próximos confirmados', data.proximosConfirmados),
    stat('Aguardando sinal', data.aguardandoPagamento, data.aguardandoPagamento ? 'stat--warning' : ''),
    stat('Sinais recebidos no mês', formatMoney(data.sinaisRecebidosMesCentavos), 'stat--accent'),
  );

  $('today-table').replaceChildren(
    table(
      [['Horário'], ['Cliente'], ['Serviço'], ['Valor', 'num'], ['Status'], ['Ações']],
      data.agendaHoje.map((b) => bookingRow(b, loadSummary, { showDate: false })),
      'Nenhum agendamento para hoje.',
    ),
  );

  $('pendencias-panel').hidden = !data.pendencias.length;
  $('pendencias-table').replaceChildren(
    table(BOOKING_HEADERS, data.pendencias.map((b) => bookingRow(b, loadSummary)), ''),
  );
}
document.querySelector('[data-refresh]').addEventListener('click', () => {
  loadSummary().then(() => toast('Atualizado.')).catch((e) => toast(e.message, 'error'));
});

// ---------- Agendamentos ----------
async function loadBookings() {
  if (!state.today) state.today = (await api('/api/config')).hoje;
  const form = $('filters-form');
  if (!form.dataset.ready) {
    form.elements.de.value = state.today; // padrão: de hoje em diante
    form.dataset.ready = '1';
  }
  const query = new URLSearchParams();
  for (const name of ['de', 'ate', 'status', 'busca']) {
    const value = form.elements[name].value.trim();
    if (value) query.set(name, value);
  }
  const rows = await adminApi(`/agendamentos?${query}`);
  $('bookings-table').replaceChildren(
    table(BOOKING_HEADERS, rows.map((b) => bookingRow(b, loadBookings)), 'Nenhum agendamento encontrado com esses filtros.'),
  );
}

$('filters-form').addEventListener('submit', (event) => {
  event.preventDefault();
  loadBookings().catch((e) => toast(e.message, 'error'));
});
document.querySelectorAll('[data-range]').forEach((button) => {
  button.addEventListener('click', () => {
    const form = $('filters-form');
    const range = button.dataset.range;
    form.elements.de.value = range === 'todos' ? '' : state.today;
    form.elements.ate.value = range === 'hoje' ? state.today : range === 'semana' ? addDays(state.today, 6) : '';
    loadBookings().catch((e) => toast(e.message, 'error'));
  });
});

// ---------- Serviços ----------
async function loadServices() {
  state.services = await adminApi('/servicos');
  $('services-table').replaceChildren(
    table(
      [['Serviço'], ['Duração'], ['Preço', 'num'], ['Sinal (50%)', 'num'], ['Situação'], ['']],
      state.services.map((s) =>
        h(
          'tr',
          {},
          h('td', {}, h('span', { class: 'strong' }, s.nome), h('span', { class: 'muted' }, s.descricao)),
          h('td', {}, formatDuration(s.duracaoMin)),
          h('td', { class: 'num' }, formatMoney(s.precoCentavos)),
          h('td', { class: 'num' }, formatMoney(s.sinalCentavos)),
          h(
            'td',
            {},
            h('span', { class: `badge ${s.ativo ? 'badge--success' : 'badge--neutral'}` }, s.ativo ? 'Ativo' : 'Inativo'),
          ),
          h(
            'td',
            {},
            h('button', { type: 'button', class: 'btn btn--ghost btn--sm', onclick: () => openServiceDialog(s) }, 'Editar'),
          ),
        ),
      ),
      'Nenhum serviço cadastrado.',
    ),
  );
}

function openServiceDialog(service = null) {
  const form = $('service-form');
  form.reset();
  $('service-error').textContent = '';
  $('service-dialog-title').textContent = service ? 'Editar serviço' : 'Novo serviço';
  form.elements.id.value = service?.id ?? '';
  form.elements.nome.value = service?.nome ?? '';
  form.elements.descricao.value = service?.descricao ?? '';
  form.elements.preco.value = service ? (service.precoCentavos / 100).toFixed(2).replace('.', ',') : '';
  form.elements.duracaoMin.value = service?.duracaoMin ?? 30;
  form.elements.ordem.value = service?.ordem ?? state.services.length;
  form.elements.ativo.checked = service ? service.ativo : true;
  $('service-dialog').showModal();
}

$('new-service-btn').addEventListener('click', () => openServiceDialog());
$('service-cancel').addEventListener('click', () => $('service-dialog').close());

$('service-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  const form = event.currentTarget;
  const id = form.elements.id.value;
  const body = {
    nome: form.elements.nome.value,
    descricao: form.elements.descricao.value,
    precoCentavos: parseMoney(form.elements.preco.value),
    duracaoMin: Number(form.elements.duracaoMin.value),
    ordem: Number(form.elements.ordem.value) || 0,
    ativo: form.elements.ativo.checked,
  };
  if (!Number.isFinite(body.precoCentavos)) {
    $('service-error').textContent = 'Preço inválido. Ex.: 45,00';
    return;
  }
  try {
    await adminApi(id ? `/servicos/${id}` : '/servicos', { method: id ? 'PUT' : 'POST', body });
    $('service-dialog').close();
    toast('Serviço salvo.', 'success');
    loadServices();
  } catch (error) {
    $('service-error').textContent = error.message;
  }
});

// ---------- Usuários ----------
async function loadUsers() {
  const users = await adminApi('/usuarios');
  $('users-table').replaceChildren(
    table(
      [['Nome'], ['Usuário'], ['Criado em'], ['']],
      users.map((u) =>
        h(
          'tr',
          {},
          h('td', {}, h('span', { class: 'strong' }, u.nome), u.id === state.user.id ? h('span', { class: 'muted' }, 'você') : null),
          h('td', {}, u.usuario),
          h('td', {}, new Date(u.criadoEm).toLocaleDateString('pt-BR')),
          h(
            'td',
            {},
            u.id === state.user.id
              ? null
              : h(
                  'button',
                  {
                    type: 'button',
                    class: 'btn btn--danger btn--sm',
                    onclick: async () => {
                      if (!window.confirm(`Excluir o usuário "${u.usuario}"? Ele perde o acesso ao painel na hora.`)) return;
                      try {
                        await adminApi(`/usuarios/${u.id}`, { method: 'DELETE' });
                        toast('Usuário excluído.', 'success');
                        loadUsers();
                      } catch (error) {
                        toast(error.message, 'error');
                      }
                    },
                  },
                  'Excluir',
                ),
          ),
        ),
      ),
      'Nenhum usuário.',
    ),
  );
}

$('new-user-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  const form = event.currentTarget;
  try {
    await adminApi('/usuarios', {
      method: 'POST',
      body: { nome: form.elements.nome.value, usuario: form.elements.usuario.value, senha: form.elements.senha.value },
    });
    form.reset();
    toast('Usuário adicionado.', 'success');
    loadUsers();
  } catch (error) {
    toast(error.message, 'error');
  }
});

$('password-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  const form = event.currentTarget;
  if (form.elements.novaSenha.value !== form.elements.confirma.value) {
    toast('A confirmação não confere com a nova senha.', 'error');
    return;
  }
  try {
    await adminApi('/senha', {
      method: 'PUT',
      body: { senhaAtual: form.elements.senhaAtual.value, novaSenha: form.elements.novaSenha.value },
    });
    form.reset();
    toast('Senha alterada.', 'success');
  } catch (error) {
    toast(error.message, 'error');
  }
});

// ---------- Configurações ----------
function renderDaysCheckboxes(selected) {
  $('s-dias').replaceChildren(
    ...DAY_NAMES.map((name, index) =>
      h(
        'label',
        {},
        h('input', { type: 'checkbox', name: 'dias', value: index, checked: selected.includes(index) }),
        name,
      ),
    ),
  );
}

async function loadSettings() {
  const s = await adminApi('/configuracoes');
  const form = $('settings-form');
  form.elements.nome.value = s.nome;
  form.elements.slogan.value = s.slogan;
  form.elements.whatsapp.value = formatPhone(s.whatsapp.replace(/^55/, ''));
  form.elements.endereco.value = s.endereco;
  form.elements.abertura.value = s.abertura;
  form.elements.fechamento.value = s.fechamento;
  form.elements.capacidade.value = s.capacidade;
  renderDaysCheckboxes(s.diasFuncionamento);
}

maskPhoneInput($('s-whatsapp'));

$('settings-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  const form = event.currentTarget;
  try {
    await adminApi('/configuracoes', {
      method: 'PUT',
      body: {
        nome: form.elements.nome.value,
        slogan: form.elements.slogan.value,
        whatsapp: form.elements.whatsapp.value,
        endereco: form.elements.endereco.value,
        abertura: form.elements.abertura.value,
        fechamento: form.elements.fechamento.value,
        capacidade: Number(form.elements.capacidade.value),
        diasFuncionamento: [...form.querySelectorAll('input[name="dias"]:checked')].map((i) => Number(i.value)),
      },
    });
    toast('Configurações salvas. O site já foi atualizado.', 'success');
    loadSettings();
  } catch (error) {
    toast(error.message, 'error');
  }
});

// ---------- Início ----------
(async function init() {
  if (IS_DEMO) {
    // Credenciais públicas de propósito: no GitHub Pages o painel é só uma demonstração.
    const hint = $('demo-login-hint');
    hint.textContent = 'Demonstração: entre com o usuário "admin" e a senha "demo1234".';
    hint.hidden = false;
  }
  try {
    state.user = await adminApi('/me');
    showApp();
  } catch {
    showLogin();
  }
})();
