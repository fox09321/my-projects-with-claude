'use strict';

/**
 * Configuração central da aplicação.
 *
 * Tudo que muda entre ambientes (dev, produção) vem de variáveis de ambiente.
 * O arquivo .env é carregado com process.loadEnvFile (nativo do Node >= 20.12),
 * então não precisamos do pacote "dotenv".
 */

const path = require('node:path');
const crypto = require('node:crypto');

const ROOT_DIR = path.resolve(__dirname, '..');

try {
  process.loadEnvFile(path.join(ROOT_DIR, '.env'));
} catch {
  // Sem .env: seguimos com as variáveis do ambiente e os valores padrão abaixo.
}

const env = process.env;

function intFromEnv(name, fallback) {
  const value = Number.parseInt(env[name] ?? '', 10);
  return Number.isFinite(value) ? value : fallback;
}

const isProduction = env.NODE_ENV === 'production';

let jwtSecret = env.JWT_SECRET;
if (!jwtSecret) {
  if (isProduction) {
    throw new Error('JWT_SECRET é obrigatório em produção. Defina-o no .env.');
  }
  // Em desenvolvimento geramos um segredo aleatório a cada start
  // (as sessões do painel caem quando o servidor reinicia).
  jwtSecret = crypto.randomBytes(32).toString('hex');
}

const paymentProvider = (env.PAYMENT_PROVIDER || 'simulado').toLowerCase();
if (!['simulado', 'mercadopago'].includes(paymentProvider)) {
  throw new Error(`PAYMENT_PROVIDER inválido: "${paymentProvider}". Use "simulado" ou "mercadopago".`);
}
if (paymentProvider === 'mercadopago' && !env.MP_ACCESS_TOKEN) {
  throw new Error('PAYMENT_PROVIDER=mercadopago exige MP_ACCESS_TOKEN no .env.');
}
if (paymentProvider === 'simulado' && isProduction && env.ALLOW_SIMULATED_PAYMENT !== 'true') {
  // Trava de segurança: em produção o sinal precisa ser cobrado de verdade.
  // Para um deploy de demonstração, defina ALLOW_SIMULATED_PAYMENT=true.
  throw new Error('O pagamento "simulado" não pode ser usado em produção. Configure o Mercado Pago.');
}

const port = intFromEnv('PORT', 3000);

module.exports = Object.freeze({
  rootDir: ROOT_DIR,
  isProduction,
  port,
  // URL pública do site (usada nos retornos/webhook do Mercado Pago).
  publicUrl: (env.PUBLIC_URL || `http://localhost:${port}`).replace(/\/+$/, ''),
  dbFile: env.DB_FILE || path.join(ROOT_DIR, 'data', 'barbearia.db'),
  timeZone: 'America/Sao_Paulo', // Goiânia segue o horário de Brasília (UTC-3)

  jwtSecret,
  sessionHours: intFromEnv('SESSION_HOURS', 8),

  admin: {
    username: env.ADMIN_USER || 'admin',
    password: env.ADMIN_PASSWORD || '',
    name: env.ADMIN_NAME || 'Administrador',
  },

  booking: {
    // Regra de negócio: para agendar o cliente paga metade do valor.
    depositPercent: intFromEnv('DEPOSIT_PERCENT', 50),
    // Tempo que o horário fica reservado aguardando o pagamento do sinal.
    paymentHoldMinutes: intFromEnv('PAYMENT_HOLD_MINUTES', 20),
    // Até quantos dias à frente o cliente pode agendar.
    maxDaysAhead: intFromEnv('MAX_DAYS_AHEAD', 30),
    // Granularidade da grade de horários (minutos).
    slotStepMinutes: intFromEnv('SLOT_STEP_MINUTES', 30),
  },

  payment: {
    provider: paymentProvider,
    mercadoPago: {
      accessToken: env.MP_ACCESS_TOKEN || '',
      apiBase: 'https://api.mercadopago.com',
    },
  },
});
