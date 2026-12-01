'use strict';

/**
 * Fábrica do gateway de pagamento (padrão Strategy).
 * O resto da aplicação só conhece a interface:
 *   - name
 *   - createCheckout(booking, settings) -> { providerRef, checkoutUrl }
 *   - getPayment(id) -> { id, status, externalReference, amountCents }  (gateways reais)
 * Para adicionar outro gateway (PagSeguro, Stripe, Asaas...), basta criar um
 * arquivo com essa mesma interface e registrá-lo aqui.
 */

const config = require('../config');
const { createSimulatedGateway } = require('./simulado');
const { createMercadoPagoGateway } = require('./mercadopago');

function createPaymentGateway(provider = config.payment.provider) {
  if (provider === 'mercadopago') {
    return createMercadoPagoGateway({
      accessToken: config.payment.mercadoPago.accessToken,
      apiBase: config.payment.mercadoPago.apiBase,
      publicUrl: config.publicUrl,
    });
  }
  return createSimulatedGateway();
}

module.exports = { createPaymentGateway };
