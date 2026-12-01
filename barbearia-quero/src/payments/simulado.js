'use strict';

/**
 * Gateway "simulado": para desenvolvimento e demonstração.
 * Não cobra nada de verdade — a página de pagamento mostra um botão que
 * simula a aprovação (rota POST /api/pagamentos/:codigo/simular).
 * O config.js impede o uso deste gateway em produção.
 */
function createSimulatedGateway() {
  return {
    name: 'simulado',

    async createCheckout(booking) {
      return {
        providerRef: `SIM-${booking.code}`,
        checkoutUrl: `/pagamento.html?codigo=${encodeURIComponent(booking.code)}`,
      };
    },
  };
}

module.exports = { createSimulatedGateway };
