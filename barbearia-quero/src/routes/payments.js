'use strict';

/**
 * Rotas de pagamento do sinal (50% do valor do serviço).
 */

const express = require('express');
const { getSettings } = require('../db');
const bookings = require('../lib/bookings');
const { HttpError } = require('../lib/validation');

function paymentRoutes({ db, gateway }) {
  const router = express.Router();

  function findBookingByCode(code) {
    bookings.expireStaleBookings(db);
    const row = db
      .prepare('SELECT * FROM bookings WHERE code = ?')
      .get(String(code ?? '').toUpperCase());
    if (!row) throw new HttpError(404, 'Agendamento não encontrado.');
    return row;
  }

  // Devolve o link de pagamento do sinal (reaproveita a cobrança pendente).
  router.post('/:codigo/checkout', async (req, res) => {
    const booking = findBookingByCode(req.params.codigo);
    if (booking.status !== 'aguardando_pagamento') {
      throw new HttpError(409, 'Este agendamento não está aguardando pagamento.');
    }

    const pending = db
      .prepare(
        `SELECT checkout_url FROM payments
         WHERE booking_id = ? AND provider = ? AND status = 'pendente' AND checkout_url IS NOT NULL
         ORDER BY id DESC LIMIT 1`,
      )
      .get(booking.id, gateway.name);
    if (pending) return res.json({ checkoutUrl: pending.checkout_url });

    const checkout = await gateway.createCheckout(booking, getSettings(db));
    db.prepare(
      `INSERT INTO payments (booking_id, provider, provider_ref, amount_cents, status, checkout_url)
       VALUES (?, ?, ?, ?, 'pendente', ?)`,
    ).run(booking.id, gateway.name, checkout.providerRef, booking.deposit_cents, checkout.checkoutUrl);
    return res.json({ checkoutUrl: checkout.checkoutUrl });
  });

  // Somente no modo "simulado": aprova o pagamento sem cobrar nada.
  router.post('/:codigo/simular', (req, res) => {
    if (gateway.name !== 'simulado') throw new HttpError(404, 'Rota não encontrada.');
    const booking = findBookingByCode(req.params.codigo);
    if (booking.status !== 'aguardando_pagamento') {
      throw new HttpError(409, 'O prazo para pagar este sinal terminou ou ele já foi pago.');
    }
    const updated = bookings.confirmDeposit(db, booking.id, {
      provider: 'simulado',
      providerRef: `SIM-${booking.code}`,
      amountCents: booking.deposit_cents,
    });
    res.json(bookings.toPublicBooking(updated));
  });

  /**
   * Retorno do checkout do Mercado Pago: a página de pagamento recebe
   * ?payment_id=... na URL e chama esta rota. Consultamos o pagamento na API
   * (fonte da verdade) e confirmamos se estiver aprovado. Funciona mesmo em
   * localhost, onde o webhook não chega.
   */
  router.post('/:codigo/verificar', async (req, res) => {
    if (typeof gateway.getPayment !== 'function') throw new HttpError(404, 'Rota não encontrada.');
    const booking = findBookingByCode(req.params.codigo);
    const paymentId = String(req.body?.paymentId ?? '').replace(/\D/g, '');
    if (!paymentId) throw new HttpError(400, 'Pagamento não informado.');

    const payment = await gateway.getPayment(paymentId);
    if (payment.externalReference !== booking.code) {
      throw new HttpError(400, 'Este pagamento não pertence a este agendamento.');
    }
    let row = booking;
    if (payment.status === 'approved') {
      row = bookings.confirmDeposit(db, booking.id, {
        provider: gateway.name,
        providerRef: payment.id,
        amountCents: payment.amountCents,
      });
    }
    res.json({ ...bookings.toPublicBooking(row), statusPagamento: payment.status });
  });

  /**
   * Webhook do Mercado Pago. Formatos aceitos:
   *  - Webhooks: body { type: 'payment', data: { id } } (e ?data.id=&type=)
   *  - IPN antigo: ?topic=payment&id=
   * Sempre respondemos 200 rápido para o Mercado Pago não ficar reenviando;
   * erros vão para o log.
   */
  router.post('/webhook/mercadopago', async (req, res) => {
    if (gateway.name !== 'mercadopago') throw new HttpError(404, 'Rota não encontrada.');

    const type = req.body?.type || req.query.type || req.query.topic;
    const paymentId = String(req.body?.data?.id || req.query['data.id'] || req.query.id || '');
    res.sendStatus(200);
    if (type !== 'payment' || !/^\d+$/.test(paymentId)) return;

    try {
      const payment = await gateway.getPayment(paymentId);
      if (payment.status !== 'approved') return;
      const booking = db.prepare('SELECT id FROM bookings WHERE code = ?').get(payment.externalReference);
      if (!booking) {
        console.warn(`[webhook] pagamento ${paymentId} sem agendamento (${payment.externalReference})`);
        return;
      }
      bookings.confirmDeposit(db, booking.id, {
        provider: gateway.name,
        providerRef: payment.id,
        amountCents: payment.amountCents,
      });
    } catch (error) {
      console.error(`[webhook] erro ao processar pagamento ${paymentId}:`, error.message);
    }
  });

  return router;
}

module.exports = { paymentRoutes };
