'use strict';

/**
 * Rotas públicas: dados do site, serviços, horários livres, criação de
 * agendamento e "Área do Cliente".
 */

const express = require('express');
const config = require('../config');
const { getSettings } = require('../db');
const bookings = require('../lib/bookings');
const time = require('../lib/time');
const {
  HttpError,
  normalizeName,
  normalizePhone,
  normalizeEmail,
  parsePositiveInt,
} = require('../lib/validation');

function publicRoutes({ db, gateway, limiters }) {
  const router = express.Router();

  // Dados institucionais usados pelo site (nome, WhatsApp, endereço, horários).
  router.get('/config', (req, res) => {
    const s = getSettings(db);
    res.json({
      nome: s.nome,
      slogan: s.slogan,
      whatsapp: s.whatsapp,
      endereco: s.endereco,
      abertura: s.abertura,
      fechamento: s.fechamento,
      diasFuncionamento: s.dias_funcionamento.split(',').filter(Boolean).map(Number),
      percentualSinal: config.booking.depositPercent,
      minutosParaPagar: config.booking.paymentHoldMinutes,
      diasAntecedenciaMax: config.booking.maxDaysAhead,
      hoje: time.nowInZone(config.timeZone).date,
      gatewayPagamento: gateway.name,
    });
  });

  router.get('/servicos', (req, res) => {
    const rows = db
      .prepare('SELECT * FROM services WHERE active = 1 ORDER BY sort_order, name')
      .all();
    res.json(
      rows.map((s) => ({
        id: s.id,
        nome: s.name,
        descricao: s.description,
        precoCentavos: s.price_cents,
        sinalCentavos: bookings.calcDeposit(s.price_cents),
        duracaoMin: s.duration_min,
      })),
    );
  });

  // GET /api/disponibilidade?servicoId=1&data=2026-12-02
  router.get('/disponibilidade', (req, res) => {
    const serviceId = parsePositiveInt(req.query.servicoId, 'Serviço inválido.');
    const date = String(req.query.data ?? '');
    const service = db.prepare('SELECT * FROM services WHERE id = ? AND active = 1').get(serviceId);
    if (!service) throw new HttpError(404, 'Serviço não encontrado.');

    const settings = getSettings(db);
    bookings.expireStaleBookings(db);
    res.json({
      data: date,
      fechado: bookings.dateClosedReason(settings, date),
      horarios: bookings.getAvailableSlots(db, settings, { date, durationMin: service.duration_min }),
    });
  });

  // Cria o agendamento (status "aguardando_pagamento") e gera a cobrança do sinal.
  router.post('/agendamentos', limiters.booking, async (req, res) => {
    const body = req.body ?? {};
    const input = {
      serviceId: parsePositiveInt(body.servicoId, 'Escolha um serviço.'),
      date: String(body.data ?? ''),
      time: String(body.horario ?? ''),
      name: normalizeName(body.nome),
      phone: normalizePhone(body.telefone),
      email: normalizeEmail(body.email),
    };

    const settings = getSettings(db);
    const booking = bookings.createBooking(db, settings, input);

    let checkout;
    try {
      checkout = await gateway.createCheckout(booking, settings);
    } catch (error) {
      // Sem cobrança não há como confirmar: libera o horário na hora.
      db.prepare(
        `UPDATE bookings SET status = 'cancelado', expires_at = NULL,
                notes = 'Falha ao gerar a cobrança do sinal.' WHERE id = ?`,
      ).run(booking.id);
      console.error('[pagamento] erro ao criar checkout:', error.message);
      throw new HttpError(502, 'Não foi possível gerar o pagamento agora. Tente novamente em instantes.');
    }

    db.prepare(
      `INSERT INTO payments (booking_id, provider, provider_ref, amount_cents, status, checkout_url)
       VALUES (?, ?, ?, ?, 'pendente', ?)`,
    ).run(booking.id, gateway.name, checkout.providerRef, booking.deposit_cents, checkout.checkoutUrl);

    res.status(201).json({
      agendamento: bookings.toPublicBooking(booking),
      checkoutUrl: checkout.checkoutUrl,
    });
  });

  // Consulta por código (o código funciona como um "token" do agendamento).
  router.get('/agendamentos/:codigo', (req, res) => {
    bookings.expireStaleBookings(db);
    const row = db
      .prepare('SELECT * FROM bookings WHERE code = ?')
      .get(String(req.params.codigo).toUpperCase());
    if (!row) throw new HttpError(404, 'Agendamento não encontrado.');
    res.json(bookings.toPublicBooking(row));
  });

  // Área do Cliente: lista os agendamentos de quem informar e-mail + telefone.
  router.post('/cliente/agendamentos', limiters.lookup, (req, res) => {
    const email = normalizeEmail(req.body?.email);
    const phone = normalizePhone(req.body?.telefone);
    bookings.expireStaleBookings(db);
    const rows = db
      .prepare(
        `SELECT * FROM bookings
         WHERE customer_email = ? AND customer_phone = ?
         ORDER BY date DESC, start_min DESC
         LIMIT 50`,
      )
      .all(email, phone);
    res.json(rows.map(bookings.toPublicBooking));
  });

  return router;
}

module.exports = { publicRoutes };
