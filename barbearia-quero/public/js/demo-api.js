/**
 * Backend SIMULADO, para o GitHub Pages (que só hospeda arquivos estáticos).
 *
 * Implementa as mesmas rotas e os mesmos formatos de resposta da API Node
 * (src/routes/*.js), mas guarda os dados no localStorage do navegador:
 *   - cada visitante vê só os próprios dados;
 *   - nenhum pagamento é cobrado (o sinal é sempre "simulado");
 *   - a senha do painel não protege nada (fica visível na tela de login).
 *
 * Só é carregado quando js/env.js tem DEMO = true. As regras de verdade,
 * cobertas por testes, ficam em src/lib/bookings.js — mantenha as duas em sincronia.
 */

const STORE_KEY = 'bq-demo-v1';
const TIME_ZONE = 'America/Sao_Paulo';
const DEPOSIT_PERCENT = 50;
const HOLD_MINUTES = 20;
const MAX_DAYS_AHEAD = 30;
const SLOT_STEP = 30;
const MIN_LEAD_MINUTES = 30;

const DEFAULT_SETTINGS = {
  nome: 'Barbearia Quero',
  slogan: 'Estilo de quem sabe o que quer.',
  whatsapp: '5562900000000',
  endereco: 'Goiânia - GO',
  abertura: '09:00',
  fechamento: '19:00',
  dias_funcionamento: '1,2,3,4,5,6',
  capacidade: '2',
};

const DEFAULT_SERVICES = [
  ['Corte de cabelo', 'Corte na tesoura ou máquina, lavagem e finalização.', 4500, 40],
  ['Barba', 'Barba modelada com toalha quente e navalha.', 3500, 30],
  ['Corte + Barba', 'O combo completo para sair renovado.', 7000, 60],
  ['Pezinho / Acabamento', 'Contorno e acabamento entre um corte e outro.', 1500, 15],
  ['Sobrancelha', 'Design e limpeza na navalha.', 1500, 15],
  ['Pigmentação', 'Disfarça falhas na barba ou no cabelo.', 4000, 30],
  ['Corte infantil', 'Para a garotada até 12 anos.', 3500, 30],
];

const STATUS_LABELS = {
  aguardando_pagamento: 'Aguardando pagamento do sinal',
  confirmado: 'Confirmado',
  concluido: 'Concluído',
  cancelado: 'Cancelado',
  expirado: 'Expirado (sinal não pago)',
  nao_compareceu: 'Não compareceu',
};

const TRANSITIONS = {
  aguardando_pagamento: ['cancelado'],
  confirmado: ['concluido', 'nao_compareceu', 'cancelado'],
  concluido: ['confirmado'],
  nao_compareceu: ['confirmado'],
  cancelado: [],
  expirado: [],
};
const BLOCKING = new Set(['confirmado', 'concluido']);

class ApiError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}
const fail = (status, message) => {
  throw new ApiError(status, message);
};

// ---------------------------------------------------------------------------
// Tempo (mesma lógica de src/lib/time.js)
// ---------------------------------------------------------------------------
function nowInZone(now = new Date()) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: TIME_ZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(now);
  const get = (type) => parts.find((p) => p.type === type).value;
  return {
    date: `${get('year')}-${get('month')}-${get('day')}`,
    minutes: Number(get('hour')) * 60 + Number(get('minute')),
  };
}
const isValidDate = (v) => {
  if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return false;
  const d = new Date(`${v}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v;
};
const isValidTime = (v) => typeof v === 'string' && /^([01]\d|2[0-3]):([0-5]\d)$/.test(v);
const toMinutes = (v) => Number(v.slice(0, 2)) * 60 + Number(v.slice(3, 5));
const toTime = (m) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
const addDays = (date, days) => {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
};
const weekday = (date) => new Date(`${date}T00:00:00Z`).getUTCDay();
const daysBetween = (a, b) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000);

// ---------------------------------------------------------------------------
// Validação (mesma lógica de src/lib/validation.js)
// ---------------------------------------------------------------------------
function normalizeName(value) {
  const name = String(value ?? '').trim().replace(/\s+/g, ' ');
  if (name.length < 3 || name.length > 80) fail(400, 'Informe seu nome completo (3 a 80 caracteres).');
  return name;
}
function normalizePhone(value) {
  let digits = String(value ?? '').replace(/\D/g, '');
  if (digits.length > 11 && digits.startsWith('55')) digits = digits.slice(2);
  const ok =
    /^[1-9][1-9]/.test(digits) &&
    (digits.length === 10 || digits.length === 11) &&
    (digits.length !== 11 || digits[2] === '9');
  if (!ok) fail(400, 'Informe um telefone válido com DDD. Ex.: (62) 99999-8888.');
  return digits;
}
function normalizeEmail(value) {
  const email = String(value ?? '').trim().toLowerCase();
  if (email.length > 120 || !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) fail(400, 'Informe um e-mail válido.');
  return email;
}
function positiveInt(value, message) {
  const n = Number(value);
  if (!Number.isInteger(n) || n <= 0) fail(400, message);
  return n;
}

// ---------------------------------------------------------------------------
// Armazenamento no navegador
// ---------------------------------------------------------------------------
let memory = null;

function randomCode() {
  const alphabet = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
  const bytes = crypto.getRandomValues(new Uint8Array(8));
  return [...bytes].map((b) => alphabet[b % alphabet.length]).join('');
}

const calcDeposit = (price) => Math.ceil((price * DEPOSIT_PERCENT) / 100);

/** Dados iniciais: configurações, serviços, usuário demo e alguns agendamentos de exemplo. */
function seed() {
  const now = new Date();
  const db = {
    version: 1,
    settings: { ...DEFAULT_SETTINGS },
    services: DEFAULT_SERVICES.map(([name, description, price, duration], i) => ({
      id: i + 1,
      name,
      description,
      priceCents: price,
      durationMin: duration,
      active: true,
      sortOrder: i,
    })),
    users: [{ id: 1, username: 'admin', name: 'Administrador (demo)', password: 'demo1234', createdAt: now.toISOString() }],
    bookings: [],
    session: null,
    seq: { booking: 0, service: DEFAULT_SERVICES.length, user: 1 },
  };

  // Agendamentos fictícios para o painel não começar vazio.
  const samples = [
    ['Rafael Costa', 3, '09:00'],
    ['Bruno Almeida', 1, '10:30'],
    ['Lucas Ferreira', 2, '14:00'],
    ['Diego Martins', 3, '16:00'],
  ];
  const openDays = new Set(db.settings.dias_funcionamento.split(',').map(Number));
  const today = nowInZone(now).date;
  const dates = [];
  for (let i = 1; dates.length < 2 && i < 10; i += 1) {
    const d = addDays(today, i);
    if (openDays.has(weekday(d))) dates.push(d);
  }
  samples.forEach(([name, serviceId, time], i) => {
    const s = db.services.find((x) => x.id === serviceId);
    const start = toMinutes(time);
    db.seq.booking += 1;
    db.bookings.push({
      id: db.seq.booking,
      code: randomCode(),
      serviceId: s.id,
      serviceName: s.name,
      priceCents: s.priceCents,
      depositCents: calcDeposit(s.priceCents),
      durationMin: s.durationMin,
      date: dates[i < 2 ? 0 : 1],
      startMin: start,
      endMin: start + s.durationMin,
      name,
      phone: `6299990000${i + 1}`,
      email: `${name.split(' ')[0].toLowerCase()}@example.com`,
      status: 'confirmado',
      expiresAt: null,
      paidAt: now.toISOString(),
      notes: '',
      createdAt: now.toISOString(),
    });
  });
  return db;
}

function load() {
  if (memory) return memory;
  try {
    const raw = localStorage.getItem(STORE_KEY);
    if (raw) memory = JSON.parse(raw);
  } catch {
    memory = null; // navegação privada ou armazenamento bloqueado: fica só em memória
  }
  if (!memory || memory.version !== 1) memory = seed();
  return memory;
}

function save() {
  try {
    localStorage.setItem(STORE_KEY, JSON.stringify(memory));
  } catch {
    /* sem persistência: os dados duram até recarregar a página */
  }
}

/** Apaga os dados da demonstração (botão "Reiniciar demo"). */
export function resetDemo() {
  memory = null;
  try {
    localStorage.removeItem(STORE_KEY);
  } catch {
    /* nada a fazer */
  }
}

// ---------------------------------------------------------------------------
// Regras de agendamento (espelho de src/lib/bookings.js)
// ---------------------------------------------------------------------------
function schedule(db) {
  const s = db.settings;
  return {
    open: toMinutes(s.abertura),
    close: toMinutes(s.fechamento),
    days: new Set(s.dias_funcionamento.split(',').filter(Boolean).map(Number)),
    capacity: Math.max(1, Number.parseInt(s.capacidade, 10) || 1),
  };
}

function expireStale(db, now = new Date()) {
  const iso = now.toISOString();
  for (const b of db.bookings) {
    if (b.status === 'aguardando_pagamento' && b.expiresAt <= iso) b.status = 'expirado';
  }
}

function isBlocking(b, nowIso) {
  return BLOCKING.has(b.status) || (b.status === 'aguardando_pagamento' && b.expiresAt > nowIso);
}

function peakConcurrency(intervals, start, end) {
  const events = [];
  for (const it of intervals) {
    const s = Math.max(it.startMin, start);
    const e = Math.min(it.endMin, end);
    if (s < e) events.push([s, 1], [e, -1]);
  }
  events.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  let current = 0;
  let peak = 0;
  for (const [, delta] of events) {
    current += delta;
    peak = Math.max(peak, current);
  }
  return peak;
}

function busyOn(db, date, now, excludeId = 0) {
  const iso = now.toISOString();
  return db.bookings.filter((b) => b.date === date && b.id !== excludeId && isBlocking(b, iso));
}

function hasRoomFor(db, booking, now = new Date()) {
  return peakConcurrency(busyOn(db, booking.date, now, booking.id), booking.startMin, booking.endMin) < schedule(db).capacity;
}

function dateClosedReason(db, date, now = new Date()) {
  if (!isValidDate(date)) return 'Data inválida.';
  const diff = daysBetween(nowInZone(now).date, date);
  if (diff < 0) return 'Não é possível agendar em uma data que já passou.';
  if (diff > MAX_DAYS_AHEAD) return `Os agendamentos abrem com até ${MAX_DAYS_AHEAD} dias de antecedência.`;
  if (!schedule(db).days.has(weekday(date))) return 'A barbearia não abre neste dia.';
  return null;
}

function availableSlots(db, date, durationMin, now = new Date()) {
  if (dateClosedReason(db, date, now)) return [];
  const { open, close, capacity } = schedule(db);
  const current = nowInZone(now);
  const earliest = date === current.date ? current.minutes + MIN_LEAD_MINUTES : -1;
  const busy = busyOn(db, date, now);
  const slots = [];
  for (let start = open; start + durationMin <= close; start += SLOT_STEP) {
    if (start >= earliest && peakConcurrency(busy, start, start + durationMin) < capacity) {
      slots.push(toTime(start));
    }
  }
  return slots;
}

function confirmDeposit(db, booking, now = new Date()) {
  if (booking.paidAt) return booking;
  if (booking.status === 'aguardando_pagamento') {
    booking.status = 'confirmado';
  } else if (booking.status === 'expirado') {
    if (hasRoomFor(db, booking, now)) booking.status = 'confirmado';
    else booking.notes = `${booking.notes}\nSinal pago após o prazo e o horário já foi ocupado: remarcar ou reembolsar.`.trim();
  }
  booking.paidAt = now.toISOString();
  booking.expiresAt = null;
  return booking;
}

// ---------------------------------------------------------------------------
// Formatos de resposta (iguais aos da API Node)
// ---------------------------------------------------------------------------
function toPublic(b) {
  return {
    codigo: b.code,
    servico: b.serviceName,
    data: b.date,
    horario: toTime(b.startMin),
    horarioFim: toTime(b.endMin),
    duracaoMin: b.durationMin,
    status: b.status,
    statusTexto: STATUS_LABELS[b.status],
    precoCentavos: b.priceCents,
    sinalCentavos: b.depositCents,
    restanteCentavos: b.priceCents - b.depositCents,
    sinalPago: Boolean(b.paidAt),
    expiraEm: b.status === 'aguardando_pagamento' ? b.expiresAt : null,
    cliente: b.name.split(' ')[0],
  };
}

function toAdmin(b) {
  return {
    id: b.id,
    ...toPublic(b),
    cliente: b.name,
    telefone: b.phone,
    email: b.email,
    notas: b.notes,
    pagoEm: b.paidAt,
    criadoEm: b.createdAt,
    proximosStatus: TRANSITIONS[b.status] ?? [],
  };
}

const toAdminService = (s) => ({
  id: s.id,
  nome: s.name,
  descricao: s.description,
  precoCentavos: s.priceCents,
  sinalCentavos: calcDeposit(s.priceCents),
  duracaoMin: s.durationMin,
  ativo: s.active,
  ordem: s.sortOrder,
});

function settingsResponse(db) {
  const s = db.settings;
  return {
    nome: s.nome,
    slogan: s.slogan,
    whatsapp: s.whatsapp,
    endereco: s.endereco,
    abertura: s.abertura,
    fechamento: s.fechamento,
    diasFuncionamento: s.dias_funcionamento.split(',').filter(Boolean).map(Number),
    capacidade: Number(s.capacidade),
  };
}

const byDateDesc = (a, b) => b.date.localeCompare(a.date) || b.startMin - a.startMin;

// ---------------------------------------------------------------------------
// Rotas públicas
// ---------------------------------------------------------------------------
function findByCode(db, code) {
  const b = db.bookings.find((x) => x.code === String(code).toUpperCase());
  if (!b) fail(404, 'Agendamento não encontrado.');
  return b;
}

const publicRoutes = [
  ['GET', /^\/config$/, (db) => ({
    ...settingsResponse(db),
    percentualSinal: DEPOSIT_PERCENT,
    minutosParaPagar: HOLD_MINUTES,
    diasAntecedenciaMax: MAX_DAYS_AHEAD,
    hoje: nowInZone().date,
    gatewayPagamento: 'simulado',
  })],

  ['GET', /^\/servicos$/, (db) =>
    db.services
      .filter((s) => s.active)
      .sort((a, b) => a.sortOrder - b.sortOrder || a.name.localeCompare(b.name))
      .map((s) => ({
        id: s.id,
        nome: s.name,
        descricao: s.description,
        precoCentavos: s.priceCents,
        sinalCentavos: calcDeposit(s.priceCents),
        duracaoMin: s.durationMin,
      }))],

  ['GET', /^\/disponibilidade$/, (db, { query }) => {
    const id = positiveInt(query.servicoId, 'Serviço inválido.');
    const service = db.services.find((s) => s.id === id && s.active) ?? fail(404, 'Serviço não encontrado.');
    const date = String(query.data ?? '');
    return {
      data: date,
      fechado: dateClosedReason(db, date),
      horarios: availableSlots(db, date, service.durationMin),
    };
  }],

  ['POST', /^\/agendamentos$/, (db, { body }) => {
    const serviceId = positiveInt(body.servicoId, 'Escolha um serviço.');
    const date = String(body.data ?? '');
    const time = String(body.horario ?? '');
    const name = normalizeName(body.nome);
    const phone = normalizePhone(body.telefone);
    const email = normalizeEmail(body.email);

    const service = db.services.find((s) => s.id === serviceId && s.active) ?? fail(404, 'Serviço não encontrado.');
    const closed = dateClosedReason(db, date);
    if (closed) fail(400, closed);
    if (!isValidTime(time)) fail(400, 'Horário inválido.');
    if (!availableSlots(db, date, service.durationMin).includes(time)) {
      fail(409, 'Este horário acabou de ser reservado ou não está disponível. Escolha outro.');
    }

    const now = new Date();
    const start = toMinutes(time);
    db.seq.booking += 1;
    const booking = {
      id: db.seq.booking,
      code: randomCode(),
      serviceId: service.id,
      serviceName: service.name,
      priceCents: service.priceCents,
      depositCents: calcDeposit(service.priceCents),
      durationMin: service.durationMin,
      date,
      startMin: start,
      endMin: start + service.durationMin,
      name,
      phone,
      email,
      status: 'aguardando_pagamento',
      expiresAt: new Date(now.getTime() + HOLD_MINUTES * 60_000).toISOString(),
      paidAt: null,
      notes: '',
      createdAt: now.toISOString(),
    };
    db.bookings.push(booking);
    return { agendamento: toPublic(booking), checkoutUrl: `pagamento.html?codigo=${booking.code}` };
  }],

  ['GET', /^\/agendamentos\/([A-Za-z0-9]+)$/, (db, { params }) => toPublic(findByCode(db, params[0]))],

  ['POST', /^\/cliente\/agendamentos$/, (db, { body }) => {
    const email = normalizeEmail(body.email);
    const phone = normalizePhone(body.telefone);
    return db.bookings
      .filter((b) => b.email === email && b.phone === phone)
      .sort(byDateDesc)
      .slice(0, 50)
      .map(toPublic);
  }],

  ['POST', /^\/pagamentos\/([A-Za-z0-9]+)\/checkout$/, (db, { params }) => {
    const b = findByCode(db, params[0]);
    if (b.status !== 'aguardando_pagamento') fail(409, 'Este agendamento não está aguardando pagamento.');
    return { checkoutUrl: `pagamento.html?codigo=${b.code}` };
  }],

  ['POST', /^\/pagamentos\/([A-Za-z0-9]+)\/simular$/, (db, { params }) => {
    const b = findByCode(db, params[0]);
    if (b.status !== 'aguardando_pagamento') fail(409, 'O prazo para pagar este sinal terminou ou ele já foi pago.');
    return toPublic(confirmDeposit(db, b));
  }],
];

// ---------------------------------------------------------------------------
// Rotas do painel
// ---------------------------------------------------------------------------
function currentUser(db) {
  const user = db.users.find((u) => u.id === db.session);
  if (!user) {
    db.session = null;
    fail(401, 'Faça login para continuar.');
  }
  return user;
}

function findBooking(db, id) {
  return db.bookings.find((b) => b.id === positiveInt(id, 'Agendamento inválido.')) ?? fail(404, 'Agendamento não encontrado.');
}

function validateService(body) {
  const name = String(body.nome ?? '').trim();
  if (name.length < 2 || name.length > 60) fail(400, 'Nome do serviço: 2 a 60 caracteres.');
  const price = Number(body.precoCentavos);
  if (!Number.isInteger(price) || price < 100 || price > 1_000_000) fail(400, 'Preço inválido (mínimo R$ 1,00).');
  const duration = Number(body.duracaoMin);
  if (!Number.isInteger(duration) || duration < 5 || duration > 480) fail(400, 'Duração inválida (5 a 480 minutos).');
  return {
    name,
    description: String(body.descricao ?? '').trim().slice(0, 200),
    priceCents: price,
    durationMin: duration,
    active: body.ativo !== false,
    sortOrder: Number.isInteger(Number(body.ordem)) ? Number(body.ordem) : 0,
  };
}

function validatePassword(value) {
  const password = String(value ?? '');
  if (password.length < 8 || password.length > 72) fail(400, 'A senha deve ter de 8 a 72 caracteres.');
  return password;
}

function validateSettings(body, current) {
  const next = { ...current };
  const text = (key, min, max, label) => {
    if (body[key] === undefined) return;
    const value = String(body[key]).trim();
    if (value.length < min || value.length > max) fail(400, `${label}: ${min} a ${max} caracteres.`);
    next[key] = value;
  };
  text('nome', 2, 60, 'Nome da barbearia');
  text('slogan', 0, 120, 'Slogan');
  text('endereco', 3, 200, 'Endereço');
  if (body.whatsapp !== undefined) {
    let digits = String(body.whatsapp).replace(/\D/g, '');
    if (digits.length === 10 || digits.length === 11) digits = `55${digits}`;
    if (!/^55[1-9][1-9]\d{8,9}$/.test(digits)) fail(400, 'WhatsApp inválido. Use DDD + número, ex.: (62) 99999-8888.');
    next.whatsapp = digits;
  }
  for (const key of ['abertura', 'fechamento']) {
    if (body[key] === undefined) continue;
    if (!isValidTime(String(body[key]))) fail(400, 'Horário inválido (use HH:MM).');
    next[key] = String(body[key]);
  }
  if (toMinutes(next.abertura) >= toMinutes(next.fechamento)) fail(400, 'O horário de abertura deve ser antes do fechamento.');
  if (body.diasFuncionamento !== undefined) {
    const days = [...new Set([].concat(body.diasFuncionamento).map(Number))]
      .filter((d) => Number.isInteger(d) && d >= 0 && d <= 6)
      .sort();
    if (!days.length) fail(400, 'Selecione pelo menos um dia de funcionamento.');
    next.dias_funcionamento = days.join(',');
  }
  if (body.capacidade !== undefined) {
    const c = Number(body.capacidade);
    if (!Number.isInteger(c) || c < 1 || c > 20) fail(400, 'Atendimentos simultâneos: de 1 a 20.');
    next.capacidade = String(c);
  }
  return next;
}

const adminRoutes = [
  ['POST', /^\/login$/, (db, { body }) => {
    const user = db.users.find((u) => u.username === String(body.usuario ?? '').trim().toLowerCase());
    if (!user || user.password !== String(body.senha ?? '')) fail(401, 'Usuário ou senha incorretos.');
    db.session = user.id;
    return { id: user.id, usuario: user.username, nome: user.name };
  }, { public: true }],

  ['POST', /^\/logout$/, (db) => {
    db.session = null;
    return { ok: true };
  }, { public: true }],

  ['GET', /^\/me$/, (db, { user }) => ({ id: user.id, usuario: user.username, nome: user.name })],

  ['GET', /^\/resumo$/, (db) => {
    const today = nowInZone().date;
    const monthStart = `${today.slice(0, 8)}01T03:00:00.000Z`;
    const isToday = (b) => b.date === today;
    const attended = (b) => BLOCKING.has(b.status);
    return {
      hoje: today,
      atendimentosHoje: db.bookings.filter((b) => isToday(b) && attended(b)).length,
      proximosConfirmados: db.bookings.filter((b) => b.date >= today && b.status === 'confirmado').length,
      aguardandoPagamento: db.bookings.filter((b) => b.status === 'aguardando_pagamento').length,
      sinaisRecebidosMesCentavos: db.bookings
        .filter((b) => b.paidAt && b.paidAt >= monthStart)
        .reduce((sum, b) => sum + b.depositCents, 0),
      previstoHojeCentavos: db.bookings.filter((b) => isToday(b) && attended(b)).reduce((sum, b) => sum + b.priceCents, 0),
      agendaHoje: db.bookings
        .filter((b) => isToday(b) && ['confirmado', 'concluido', 'aguardando_pagamento', 'nao_compareceu'].includes(b.status))
        .sort((a, b) => a.startMin - b.startMin)
        .map(toAdmin),
      pendencias: db.bookings
        .filter((b) => b.notes && b.date >= addDays(today, -30))
        .sort((a, b) => a.date.localeCompare(b.date) || a.startMin - b.startMin)
        .slice(0, 20)
        .map(toAdmin),
    };
  }],

  ['GET', /^\/agendamentos$/, (db, { query }) => {
    if (query.de && !isValidDate(query.de)) fail(400, 'Data inicial inválida.');
    if (query.ate && !isValidDate(query.ate)) fail(400, 'Data final inválida.');
    if (query.status && !STATUS_LABELS[query.status]) fail(400, 'Status inválido.');
    const term = String(query.busca ?? '').trim().toLowerCase();
    return db.bookings
      .filter((b) => !query.de || b.date >= query.de)
      .filter((b) => !query.ate || b.date <= query.ate)
      .filter((b) => !query.status || b.status === query.status)
      .filter((b) => !term || [b.name, b.email, b.phone, b.code].some((v) => v.toLowerCase().includes(term)))
      .sort(byDateDesc)
      .slice(0, 500)
      .map(toAdmin);
  }],

  ['PATCH', /^\/agendamentos\/(\d+)$/, (db, { params, body }) => {
    const b = findBooking(db, params[0]);
    const next = String(body.status ?? '');
    if (!(TRANSITIONS[b.status] ?? []).includes(next)) {
      fail(409, `Não é possível mudar de "${STATUS_LABELS[b.status]}" para "${STATUS_LABELS[next] ?? next}".`);
    }
    if (BLOCKING.has(next) && !BLOCKING.has(b.status) && !hasRoomFor(db, b)) {
      fail(409, 'Esse horário já foi ocupado por outro cliente.');
    }
    b.status = next;
    b.expiresAt = null;
    return toAdmin(b);
  }],

  ['POST', /^\/agendamentos\/(\d+)\/confirmar-sinal$/, (db, { params }) => {
    const b = findBooking(db, params[0]);
    if (b.paidAt) fail(409, 'O sinal deste agendamento já está pago.');
    if (!['aguardando_pagamento', 'expirado'].includes(b.status)) {
      fail(409, 'Só é possível confirmar o sinal de agendamentos pendentes ou expirados.');
    }
    return toAdmin(confirmDeposit(db, b));
  }],

  ['PATCH', /^\/agendamentos\/(\d+)\/notas$/, (db, { params, body }) => {
    const b = findBooking(db, params[0]);
    b.notes = String(body.notas ?? '').trim().slice(0, 500);
    return toAdmin(b);
  }],

  ['GET', /^\/servicos$/, (db) =>
    [...db.services].sort((a, b) => a.sortOrder - b.sortOrder || a.name.localeCompare(b.name)).map(toAdminService)],

  ['POST', /^\/servicos$/, (db, { body }) => {
    db.seq.service += 1;
    const service = { id: db.seq.service, ...validateService(body) };
    db.services.push(service);
    return toAdminService(service);
  }],

  ['PUT', /^\/servicos\/(\d+)$/, (db, { params, body }) => {
    const service = db.services.find((s) => s.id === Number(params[0])) ?? fail(404, 'Serviço não encontrado.');
    Object.assign(service, validateService(body));
    return toAdminService(service);
  }],

  ['GET', /^\/usuarios$/, (db) =>
    [...db.users]
      .sort((a, b) => a.name.localeCompare(b.name))
      .map((u) => ({ id: u.id, usuario: u.username, nome: u.name, criadoEm: u.createdAt }))],

  ['POST', /^\/usuarios$/, (db, { body }) => {
    const username = String(body.usuario ?? '').trim().toLowerCase();
    if (!/^[a-z0-9._-]{3,30}$/.test(username)) {
      fail(400, 'Usuário: 3 a 30 caracteres (letras minúsculas, números, ponto, hífen ou _).');
    }
    const name = normalizeName(body.nome);
    const password = validatePassword(body.senha);
    if (db.users.some((u) => u.username === username)) fail(409, 'Esse usuário já existe.');
    db.seq.user += 1;
    db.users.push({ id: db.seq.user, username, name, password, createdAt: new Date().toISOString() });
    return { id: db.seq.user, usuario: username, nome: name };
  }],

  ['DELETE', /^\/usuarios\/(\d+)$/, (db, { params, user }) => {
    const id = Number(params[0]);
    if (id === user.id) fail(400, 'Você não pode excluir o próprio usuário.');
    const index = db.users.findIndex((u) => u.id === id);
    if (index < 0) fail(404, 'Usuário não encontrado.');
    db.users.splice(index, 1);
    return { ok: true };
  }],

  ['PUT', /^\/senha$/, (db, { body, user }) => {
    if (user.password !== String(body.senhaAtual ?? '')) fail(400, 'A senha atual está incorreta.');
    user.password = validatePassword(body.novaSenha);
    return { ok: true };
  }],

  ['GET', /^\/configuracoes$/, (db) => settingsResponse(db)],

  ['PUT', /^\/configuracoes$/, (db, { body }) => {
    db.settings = validateSettings(body, db.settings);
    return settingsResponse(db);
  }],
];

// ---------------------------------------------------------------------------
// Ponto de entrada: mesmo contrato do fetch em common.js (dados ou erro com .status)
// ---------------------------------------------------------------------------
export async function demoRequest(method, path, body) {
  const url = new URL(path, 'https://demo.invalid/');
  const query = Object.fromEntries(url.searchParams);
  const pathname = url.pathname.replace(/^\/api/, '');
  const db = load();
  expireStale(db);

  const isAdmin = pathname.startsWith('/admin/');
  const routes = isAdmin ? adminRoutes : publicRoutes;
  const routePath = isAdmin ? pathname.slice('/admin'.length) : pathname;

  try {
    for (const [routeMethod, pattern, handler, options = {}] of routes) {
      const match = routeMethod === method && pattern.exec(routePath);
      if (!match) continue;
      const user = isAdmin && !options.public ? currentUser(db) : null;
      const result = handler(db, { params: match.slice(1), query, body: body ?? {}, user });
      return structuredClone(result);
    }
    return fail(404, 'Rota não encontrada.');
  } finally {
    save(); // grava inclusive mudanças feitas antes de um erro (ex.: sessão expirada, agendamento expirado)
  }
}
