'use strict';

const config = require('../src/config');
const { openDatabase } = require('../src/db');
const { createApp } = require('../src/app');
const { createSimulatedGateway } = require('../src/payments/simulado');
const { createMercadoPagoGateway } = require('../src/payments/mercadopago');
const { hashPassword } = require('../src/middleware/auth');
const time = require('../src/lib/time');

/** Próxima data (a partir de daqui a `minDays` dias) em que a barbearia abre (seg–sáb). */
function nextOpenDate(minDays = 2, weekdays = [1, 2, 3, 4, 5, 6]) {
  const today = time.nowInZone(config.timeZone).date;
  for (let i = minDays; i < minDays + 7; i += 1) {
    const date = time.addDays(today, i);
    if (weekdays.includes(time.weekday(date))) return date;
  }
  throw new Error('sem data aberta');
}

function nextSunday() {
  const today = time.nowInZone(config.timeZone).date;
  for (let i = 1; i <= 7; i += 1) {
    const date = time.addDays(today, i);
    if (time.weekday(date) === 0) return date;
  }
  throw new Error('sem domingo');
}

/** Mercado Pago falso: responde como a API real, sem rede. */
function fakeMercadoPago() {
  const payments = new Map();
  const preferences = [];
  const fetchImpl = async (url, options) => {
    if (url.endsWith('/checkout/preferences')) {
      const body = JSON.parse(options.body);
      preferences.push({ body, headers: options.headers });
      return new Response(
        JSON.stringify({ id: `pref-${preferences.length}`, init_point: `https://mp.test/checkout/${preferences.length}` }),
        { status: 201 },
      );
    }
    const match = url.match(/\/v1\/payments\/(\d+)$/);
    if (match && payments.has(match[1])) {
      return new Response(JSON.stringify(payments.get(match[1])), { status: 200 });
    }
    return new Response(JSON.stringify({ message: 'not found' }), { status: 404 });
  };
  const gateway = createMercadoPagoGateway({
    accessToken: 'TEST-token',
    apiBase: 'https://api.mercadopago.test',
    publicUrl: 'https://barbeariaquero.test',
    fetchImpl,
  });
  return { gateway, payments, preferences };
}

async function setup({ gateway = createSimulatedGateway() } = {}) {
  const db = openDatabase(':memory:');
  db.prepare('INSERT INTO users (username, name, password_hash) VALUES (?, ?, ?)').run(
    'admin',
    'Administrador',
    await hashPassword('senha-forte-123'),
  );
  const app = createApp({ db, gateway, rateLimiting: false });
  return { db, app, gateway };
}

const cliente = {
  nome: 'João da Silva',
  telefone: '(62) 99999-8888',
  email: 'joao@example.com',
};

module.exports = { setup, nextOpenDate, nextSunday, fakeMercadoPago, cliente };
