'use strict';

/**
 * Regras de negócio dos agendamentos.
 *
 * Fluxo:
 *  1. Cliente escolhe serviço + data + horário e informa nome, telefone e e-mail.
 *  2. Criamos o agendamento como "aguardando_pagamento" e o horário fica
 *     reservado por N minutos (config.booking.paymentHoldMinutes).
 *  3. Quando o gateway confirma o pagamento do sinal (50%), o agendamento
 *     vira "confirmado". Se o prazo passar sem pagamento, vira "expirado"
 *     e o horário volta a ficar livre.
 */

const crypto = require('node:crypto');
const config = require('../config');
const { transaction, getSettings } = require('../db');
const { HttpError } = require('./validation');
const time = require('./time');

// Antecedência mínima para agendar no mesmo dia.
const MIN_LEAD_MINUTES = 30;

// Um agendamento ocupa o horário se estiver confirmado/concluído, ou se ainda
// estiver dentro do prazo para pagar o sinal.
const BLOCKING_CONDITION = `
  (status IN ('confirmado', 'concluido')
   OR (status = 'aguardando_pagamento' AND expires_at > :now))
`;

const STATUS_LABELS = {
  aguardando_pagamento: 'Aguardando pagamento do sinal',
  confirmado: 'Confirmado',
  concluido: 'Concluído',
  cancelado: 'Cancelado',
  expirado: 'Expirado (sinal não pago)',
  nao_compareceu: 'Não compareceu',
};

function parseSchedule(settings) {
  return {
    open: time.timeToMinutes(settings.abertura),
    close: time.timeToMinutes(settings.fechamento),
    days: new Set(settings.dias_funcionamento.split(',').filter(Boolean).map(Number)),
    capacity: Math.max(1, Number.parseInt(settings.capacidade, 10) || 1),
  };
}

function calcDeposit(priceCents, percent = config.booking.depositPercent) {
  // Arredonda para cima: em R$ 15,99 o sinal é R$ 8,00 (nunca menos da metade).
  return Math.ceil((priceCents * percent) / 100);
}

/** Código curto e difícil de adivinhar, sem caracteres ambíguos (0/O, 1/I/L). */
function generateCode() {
  const alphabet = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
  let code = '';
  for (let i = 0; i < 8; i += 1) code += alphabet[crypto.randomInt(alphabet.length)];
  return code;
}

/** Marca como expirados os agendamentos cujo prazo de pagamento já passou. */
function expireStaleBookings(db, now = new Date()) {
  return db
    .prepare(
      `UPDATE bookings SET status = 'expirado'
       WHERE status = 'aguardando_pagamento' AND expires_at <= ?`,
    )
    .run(now.toISOString()).changes;
}

/**
 * Maior número de atendimentos simultâneos dentro de [start, end).
 * Algoritmo de "linha de varredura": cada agendamento gera um evento +1 no
 * início e -1 no fim; percorremos em ordem e guardamos o pico.
 * Contar só "quantos se sobrepõem" estaria errado com mais de uma cadeira:
 * 09:00–09:30 e 09:30–10:00 se sobrepõem a 09:00–10:00, mas nunca ao mesmo tempo.
 */
function peakConcurrency(intervals, start, end) {
  const events = [];
  for (const it of intervals) {
    const s = Math.max(it.start_min, start);
    const e = Math.min(it.end_min, end);
    if (s < e) events.push([s, 1], [e, -1]);
  }
  events.sort((a, b) => a[0] - b[0] || a[1] - b[1]); // fins antes de inícios no mesmo minuto
  let current = 0;
  let peak = 0;
  for (const [, delta] of events) {
    current += delta;
    peak = Math.max(peak, current);
  }
  return peak;
}

function blockingIntervals(db, date, now, excludeId = 0) {
  return db
    .prepare(
      `SELECT start_min, end_min FROM bookings
       WHERE date = :date AND id != :excludeId AND ${BLOCKING_CONDITION}`,
    )
    .all({ date, excludeId, now: now.toISOString() });
}

/** O horário deste agendamento ainda cabe na agenda (desconsiderando ele mesmo)? */
function hasRoomFor(db, booking, now = new Date()) {
  const { capacity } = parseSchedule(getSettings(db));
  const busy = blockingIntervals(db, booking.date, now, booking.id);
  return peakConcurrency(busy, booking.start_min, booking.end_min) < capacity;
}

/** Motivo pelo qual a data não aceita agendamento (ou null se aceita). */
function dateClosedReason(settings, date, now = new Date()) {
  if (!time.isValidDate(date)) return 'Data inválida.';
  const today = time.nowInZone(config.timeZone, now).date;
  const diff = time.daysBetween(today, date);
  if (diff < 0) return 'Não é possível agendar em uma data que já passou.';
  if (diff > config.booking.maxDaysAhead) {
    return `Os agendamentos abrem com até ${config.booking.maxDaysAhead} dias de antecedência.`;
  }
  if (!parseSchedule(settings).days.has(time.weekday(date))) {
    return 'A barbearia não abre neste dia.';
  }
  return null;
}

/** Lista de horários ('HH:MM') livres para um serviço com a duração informada. */
function getAvailableSlots(db, settings, { date, durationMin, now = new Date(), excludeId = 0 }) {
  if (dateClosedReason(settings, date, now)) return [];

  const { open, close, capacity } = parseSchedule(settings);
  const current = time.nowInZone(config.timeZone, now);
  const earliest = date === current.date ? current.minutes + MIN_LEAD_MINUTES : -1;
  const busy = blockingIntervals(db, date, now, excludeId);
  const step = config.booking.slotStepMinutes;

  const slots = [];
  for (let start = open; start + durationMin <= close; start += step) {
    if (start < earliest) continue;
    if (peakConcurrency(busy, start, start + durationMin) < capacity) {
      slots.push(time.minutesToTime(start));
    }
  }
  return slots;
}

/**
 * Cria o agendamento reservando o horário. Tudo acontece numa transação:
 * a checagem de disponibilidade e o INSERT são atômicos, então dois clientes
 * não conseguem pegar a última vaga do mesmo horário.
 */
function createBooking(db, settings, input, now = new Date()) {
  return transaction(db, () => {
    expireStaleBookings(db, now);

    const service = db
      .prepare('SELECT * FROM services WHERE id = ? AND active = 1')
      .get(input.serviceId);
    if (!service) throw new HttpError(404, 'Serviço não encontrado.');

    const closed = dateClosedReason(settings, input.date, now);
    if (closed) throw new HttpError(400, closed);
    if (!time.isValidTime(input.time)) throw new HttpError(400, 'Horário inválido.');

    const slots = getAvailableSlots(db, settings, {
      date: input.date,
      durationMin: service.duration_min,
      now,
    });
    if (!slots.includes(input.time)) {
      throw new HttpError(409, 'Este horário acabou de ser reservado ou não está disponível. Escolha outro.');
    }

    const startMin = time.timeToMinutes(input.time);
    const expiresAt = new Date(now.getTime() + config.booking.paymentHoldMinutes * 60_000);

    const { lastInsertRowid } = db
      .prepare(
        `INSERT INTO bookings (
           code, service_id, service_name, price_cents, deposit_cents, duration_min,
           date, start_min, end_min, customer_name, customer_phone, customer_email,
           status, expires_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'aguardando_pagamento', ?)`,
      )
      .run(
        generateCode(),
        service.id,
        service.name,
        service.price_cents,
        calcDeposit(service.price_cents),
        service.duration_min,
        input.date,
        startMin,
        startMin + service.duration_min,
        input.name,
        input.phone,
        input.email,
        expiresAt.toISOString(),
      );

    return db.prepare('SELECT * FROM bookings WHERE id = ?').get(lastInsertRowid);
  });
}

/**
 * Registra o pagamento aprovado do sinal e confirma o agendamento.
 * É idempotente: gateways reenviam webhooks, então receber a mesma
 * confirmação duas vezes não pode gerar efeito duplicado.
 */
function confirmDeposit(db, bookingId, { provider, providerRef = null, amountCents }, now = new Date()) {
  return transaction(db, () => {
    const booking = db.prepare('SELECT * FROM bookings WHERE id = ?').get(bookingId);
    if (!booking) throw new HttpError(404, 'Agendamento não encontrado.');

    if (amountCents < booking.deposit_cents) {
      throw new HttpError(400, 'Valor pago é menor que o sinal do agendamento.');
    }

    if (providerRef) {
      const already = db
        .prepare(`SELECT id FROM payments WHERE provider = ? AND provider_ref = ? AND status = 'aprovado'`)
        .get(provider, providerRef);
      if (already) return db.prepare('SELECT * FROM bookings WHERE id = ?').get(bookingId);
    }

    // Atualiza a cobrança pendente deste gateway (se houver) ou registra uma nova.
    const pending = db
      .prepare(
        `SELECT id FROM payments WHERE booking_id = ? AND provider = ? AND status = 'pendente'
         ORDER BY id DESC LIMIT 1`,
      )
      .get(bookingId, provider);
    const nowIso = now.toISOString();
    if (pending) {
      db.prepare(
        `UPDATE payments SET status = 'aprovado', provider_ref = COALESCE(?, provider_ref),
                amount_cents = ?, updated_at = ? WHERE id = ?`,
      ).run(providerRef, amountCents, nowIso, pending.id);
    } else {
      db.prepare(
        `INSERT INTO payments (booking_id, provider, provider_ref, amount_cents, status)
         VALUES (?, ?, ?, ?, 'aprovado')`,
      ).run(bookingId, provider, providerRef, amountCents);
    }

    if (booking.paid_at) {
      // Sinal já estava pago (ex.: confirmação manual + webhook depois).
      return db.prepare('SELECT * FROM bookings WHERE id = ?').get(bookingId);
    }

    let status = booking.status;
    let notes = booking.notes;
    if (booking.status === 'aguardando_pagamento') {
      status = 'confirmado';
    } else if (booking.status === 'expirado') {
      // Pagou depois do prazo: confirma se o horário ainda estiver livre.
      if (hasRoomFor(db, booking, now)) {
        status = 'confirmado';
      } else {
        notes = `${notes}\nSinal pago após o prazo e o horário já foi ocupado: remarcar ou reembolsar.`.trim();
      }
    } else if (booking.status === 'cancelado') {
      notes = `${notes}\nSinal pago em agendamento cancelado: verificar reembolso.`.trim();
    }

    db.prepare(
      'UPDATE bookings SET status = ?, notes = ?, paid_at = ?, expires_at = NULL WHERE id = ?',
    ).run(status, notes, nowIso, bookingId);

    return db.prepare('SELECT * FROM bookings WHERE id = ?').get(bookingId);
  });
}

/** Formato público (sem dados sensíveis do cliente além do primeiro nome). */
function toPublicBooking(row) {
  return {
    codigo: row.code,
    servico: row.service_name,
    data: row.date,
    horario: time.minutesToTime(row.start_min),
    horarioFim: time.minutesToTime(row.end_min),
    duracaoMin: row.duration_min,
    status: row.status,
    statusTexto: STATUS_LABELS[row.status],
    precoCentavos: row.price_cents,
    sinalCentavos: row.deposit_cents,
    restanteCentavos: row.price_cents - row.deposit_cents,
    sinalPago: Boolean(row.paid_at),
    expiraEm: row.status === 'aguardando_pagamento' ? row.expires_at : null,
    cliente: row.customer_name.split(' ')[0],
  };
}

module.exports = {
  STATUS_LABELS,
  calcDeposit,
  createBooking,
  confirmDeposit,
  dateClosedReason,
  expireStaleBookings,
  generateCode,
  getAvailableSlots,
  hasRoomFor,
  parseSchedule,
  peakConcurrency,
  toPublicBooking,
};
