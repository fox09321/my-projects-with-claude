'use strict';

/**
 * Integração com o Mercado Pago (Checkout Pro), via API REST com fetch
 * nativo — sem SDK. O cliente é redirecionado para o checkout do Mercado Pago,
 * onde paga o sinal com Pix ou cartão.
 *
 * Documentação:
 *  - Preferências: https://www.mercadopago.com.br/developers/pt/reference/preferences/_checkout_preferences/post
 *  - Pagamentos:   https://www.mercadopago.com.br/developers/pt/reference/payments/_payments_id/get
 *  - Webhooks:     https://www.mercadopago.com.br/developers/pt/docs/your-integrations/notifications/webhooks
 *
 * Segurança do webhook: nunca confiamos no corpo da notificação. Recebemos só o
 * ID do pagamento e consultamos a API do Mercado Pago com o nosso token para
 * saber o status real e a qual agendamento (external_reference) ele pertence.
 */

const crypto = require('node:crypto');

function createMercadoPagoGateway({ accessToken, apiBase, publicUrl, fetchImpl = fetch }) {
  async function request(method, path, body) {
    const headers = {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json',
    };
    if (method === 'POST') headers['X-Idempotency-Key'] = crypto.randomUUID();

    const response = await fetchImpl(`${apiBase}${path}`, {
      method,
      headers,
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(15_000),
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      const error = new Error(`Mercado Pago ${method} ${path} falhou: HTTP ${response.status} ${data.message || ''}`);
      error.status = 502;
      throw error;
    }
    return data;
  }

  // O Mercado Pago só consegue chamar o webhook/retornar automaticamente para
  // uma URL pública com HTTPS. Em localhost a confirmação acontece pela rota
  // /verificar quando o cliente volta do checkout.
  const isPublicHttps = publicUrl.startsWith('https://');

  return {
    name: 'mercadopago',

    async createCheckout(booking, settings) {
      const returnUrl = `${publicUrl}/pagamento.html?codigo=${encodeURIComponent(booking.code)}`;
      const preference = {
        items: [
          {
            id: `sinal-${booking.code}`,
            title: `Sinal (50%) - ${booking.service_name} - ${settings.nome}`,
            quantity: 1,
            currency_id: 'BRL',
            unit_price: booking.deposit_cents / 100,
          },
        ],
        payer: { name: booking.customer_name, email: booking.customer_email },
        external_reference: booking.code,
        back_urls: { success: returnUrl, pending: returnUrl, failure: returnUrl },
        // O checkout deixa de aceitar pagamento quando a reserva do horário expira.
        expires: true,
        expiration_date_to: booking.expires_at,
        statement_descriptor: 'BARBEARIAQUERO',
      };
      if (isPublicHttps) {
        preference.auto_return = 'approved';
        preference.notification_url = `${publicUrl}/api/pagamentos/webhook/mercadopago`;
      }

      const created = await request('POST', '/checkout/preferences', preference);
      return { providerRef: created.id, checkoutUrl: created.init_point };
    },

    /** Consulta o pagamento direto na API (fonte da verdade). */
    async getPayment(paymentId) {
      const payment = await request('GET', `/v1/payments/${encodeURIComponent(paymentId)}`);
      return {
        id: String(payment.id),
        status: payment.status, // approved | pending | in_process | rejected | cancelled | refunded ...
        externalReference: payment.external_reference,
        amountCents: Math.round(Number(payment.transaction_amount) * 100),
      };
    },
  };
}

module.exports = { createMercadoPagoGateway };
