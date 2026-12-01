'use strict';

/**
 * Monta a aplicação Express. Fica separado do server.js para que os testes
 * possam criar a app com um banco em memória (injeção de dependência).
 */

const path = require('node:path');
const express = require('express');
const helmet = require('helmet');
const cookieParser = require('cookie-parser');
const { rateLimit } = require('express-rate-limit');

const config = require('./config');
const { HttpError } = require('./lib/validation');
const { publicRoutes } = require('./routes/public');
const { paymentRoutes } = require('./routes/payments');
const { adminRoutes } = require('./routes/admin');

function buildLimiters(enabled) {
  const make = (windowMinutes, limit, message) =>
    enabled
      ? rateLimit({
          windowMs: windowMinutes * 60_000,
          limit,
          standardHeaders: 'draft-8',
          legacyHeaders: false,
          message: { erro: message },
        })
      : (req, res, next) => next();

  return {
    // Força bruta na senha do painel.
    login: make(15, 10, 'Muitas tentativas de login. Aguarde 15 minutos.'),
    // Alguém reservando todos os horários sem pagar.
    booking: make(60, 10, 'Muitos agendamentos em sequência. Tente novamente mais tarde.'),
    // Alguém tentando adivinhar e-mail + telefone de clientes.
    lookup: make(15, 20, 'Muitas consultas. Aguarde alguns minutos.'),
  };
}

function createApp({ db, gateway, rateLimiting = true }) {
  const app = express();
  const limiters = buildLimiters(rateLimiting);

  app.disable('x-powered-by');
  if (process.env.TRUST_PROXY) {
    // Atrás de proxy reverso (Render, Railway, Nginx...) para o rate limit ver o IP real.
    app.set('trust proxy', Number(process.env.TRUST_PROXY) || 1);
  }

  // Cabeçalhos de segurança + Content Security Policy: o navegador só executa
  // scripts do próprio site (nada de <script> inline), o que barra a maioria dos XSS.
  app.use(
    helmet({
      contentSecurityPolicy: {
        directives: {
          defaultSrc: ["'self'"],
          scriptSrc: ["'self'"],
          styleSrc: ["'self'", 'https://fonts.googleapis.com'],
          fontSrc: ["'self'", 'https://fonts.gstatic.com'],
          imgSrc: ["'self'", 'data:'],
          frameSrc: ['https://www.google.com', 'https://maps.google.com'],
          connectSrc: ["'self'"],
          formAction: ["'self'"],
          upgradeInsecureRequests: config.isProduction ? [] : null,
        },
      },
    }),
  );

  app.use(express.json({ limit: '20kb' }));
  app.use(cookieParser());

  app.use('/api/pagamentos', paymentRoutes({ db, gateway }));
  app.use('/api/admin', adminRoutes({ db, limiters }));
  app.use('/api', publicRoutes({ db, gateway, limiters }));
  app.use('/api', (req, res) => res.status(404).json({ erro: 'Rota não encontrada.' }));

  app.use(
    express.static(path.join(config.rootDir, 'public'), {
      extensions: ['html'],
      maxAge: config.isProduction ? '1h' : 0,
    }),
  );
  app.use((req, res) => res.status(404).sendFile(path.join(config.rootDir, 'public', '404.html')));

  // Tratamento central de erros: o cliente recebe { erro: "mensagem" }.
  // eslint-disable-next-line no-unused-vars
  app.use((err, req, res, next) => {
    if (err instanceof HttpError) {
      return res.status(err.status).json({ erro: err.message });
    }
    if (err.type === 'entity.parse.failed' || err.type === 'entity.too.large') {
      return res.status(400).json({ erro: 'Requisição inválida.' });
    }
    console.error('[erro]', err);
    return res.status(err.status >= 400 && err.status < 600 ? err.status : 500).json({
      erro: 'Erro interno. Tente novamente em instantes.',
    });
  });

  return app;
}

module.exports = { createApp };
