'use strict';

/**
 * Testes unitários das regras de negócio (sem HTTP).
 */

const test = require('node:test');
const assert = require('node:assert/strict');

const { getSettings } = require('../src/db');
const bookings = require('../src/lib/bookings');
const time = require('../src/lib/time');
const { normalizePhone, normalizeEmail } = require('../src/lib/validation');
const { setup, nextOpenDate } = require('./helpers');

const input = (date, t = '10:00', serviceId = 1) => ({
  serviceId,
  date,
  time: t,
  name: 'Maria Souza',
  phone: '62988887777',
  email: 'maria@example.com',
});

test('sinal é metade do preço, arredondado para cima', () => {
  assert.equal(bookings.calcDeposit(4500), 2250);
  assert.equal(bookings.calcDeposit(7000), 3500);
  assert.equal(bookings.calcDeposit(1599), 800); // R$ 15,99 -> R$ 8,00
});

test('pico de atendimentos simultâneos (linha de varredura)', () => {
  const busy = [
    { start_min: 540, end_min: 570 }, // 09:00–09:30
    { start_min: 570, end_min: 600 }, // 09:30–10:00
  ];
  // Encostados não contam como simultâneos.
  assert.equal(bookings.peakConcurrency(busy, 540, 600), 1);
  assert.equal(bookings.peakConcurrency([...busy, { start_min: 550, end_min: 580 }], 540, 600), 2);
  assert.equal(bookings.peakConcurrency(busy, 600, 660), 0);
});

test('telefone e e-mail são normalizados', () => {
  assert.equal(normalizePhone('(62) 99999-8888'), '62999998888');
  assert.equal(normalizePhone('+55 62 99999-8888'), '62999998888');
  assert.equal(normalizePhone('62 3333-4444'), '6233334444');
  assert.throws(() => normalizePhone('99999-8888'), /DDD/);
  assert.throws(() => normalizePhone('(62) 89999-8888'), /telefone/); // celular sem o 9
  assert.equal(normalizeEmail('  Joao@Example.COM '), 'joao@example.com');
  assert.throws(() => normalizeEmail('joao@'), /e-mail/);
});

test('datas inválidas são rejeitadas', () => {
  assert.equal(time.isValidDate('2026-02-31'), false);
  assert.equal(time.isValidDate('2026-12-01'), true);
  assert.equal(time.isValidDate('01/12/2026'), false);
});

test('horário reservado volta a ficar livre quando o sinal expira', async () => {
  const { db } = await setup();
  const settings = { ...getSettings(db), capacidade: '1' };
  const date = nextOpenDate();
  const now = new Date();

  const booking = bookings.createBooking(db, settings, input(date), now);
  assert.equal(booking.status, 'aguardando_pagamento');

  let slots = bookings.getAvailableSlots(db, settings, { date, durationMin: 40, now });
  assert.ok(!slots.includes('10:00'), 'horário deveria estar reservado');

  const later = new Date(now.getTime() + 21 * 60_000); // depois dos 20 min de reserva
  slots = bookings.getAvailableSlots(db, settings, { date, durationMin: 40, now: later });
  assert.ok(slots.includes('10:00'), 'horário deveria ter sido liberado');

  assert.equal(bookings.expireStaleBookings(db, later), 1);
  assert.equal(db.prepare('SELECT status FROM bookings WHERE id = ?').get(booking.id).status, 'expirado');
});

test('sinal pago depois do prazo confirma se o horário ainda estiver livre', async () => {
  const { db } = await setup();
  const settings = { ...getSettings(db), capacidade: '1' };
  db.prepare(`UPDATE settings SET value = '1' WHERE key = 'capacidade'`).run();
  const date = nextOpenDate();
  const now = new Date();

  const late = bookings.createBooking(db, settings, input(date), now);
  const later = new Date(now.getTime() + 25 * 60_000);
  bookings.expireStaleBookings(db, later);

  const confirmed = bookings.confirmDeposit(
    db,
    late.id,
    { provider: 'simulado', providerRef: 'X1', amountCents: late.deposit_cents },
    later,
  );
  assert.equal(confirmed.status, 'confirmado');
});

test('sinal pago depois do prazo NÃO confirma se o horário foi ocupado', async () => {
  const { db } = await setup();
  db.prepare(`UPDATE settings SET value = '1' WHERE key = 'capacidade'`).run();
  const settings = getSettings(db);
  const date = nextOpenDate();
  const now = new Date();

  const late = bookings.createBooking(db, settings, input(date), now);
  const later = new Date(now.getTime() + 25 * 60_000);
  bookings.expireStaleBookings(db, later);

  // Outro cliente pega o mesmo horário e paga.
  const other = bookings.createBooking(db, settings, { ...input(date), email: 'outro@example.com' }, later);
  bookings.confirmDeposit(db, other.id, { provider: 'simulado', providerRef: 'O1', amountCents: other.deposit_cents }, later);

  const result = bookings.confirmDeposit(
    db,
    late.id,
    { provider: 'simulado', providerRef: 'L1', amountCents: late.deposit_cents },
    later,
  );
  assert.equal(result.status, 'expirado');
  assert.match(result.notes, /remarcar ou reembolsar/);
  assert.ok(result.paid_at, 'pagamento deve ficar registrado');
});

test('confirmação de pagamento é idempotente (webhook repetido)', async () => {
  const { db } = await setup();
  const settings = getSettings(db);
  const b = bookings.createBooking(db, settings, input(nextOpenDate()));
  const payment = { provider: 'mercadopago', providerRef: '999', amountCents: b.deposit_cents };
  bookings.confirmDeposit(db, b.id, payment);
  bookings.confirmDeposit(db, b.id, payment);
  const { n } = db.prepare(`SELECT COUNT(*) AS n FROM payments WHERE status = 'aprovado'`).get();
  assert.equal(n, 1);
});

test('pagamento menor que o sinal é recusado', async () => {
  const { db } = await setup();
  const b = bookings.createBooking(db, getSettings(db), input(nextOpenDate()));
  assert.throws(
    () => bookings.confirmDeposit(db, b.id, { provider: 'simulado', providerRef: 'P', amountCents: b.deposit_cents - 1 }),
    /menor que o sinal/,
  );
});
