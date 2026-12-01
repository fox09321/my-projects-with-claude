'use strict';

/**
 * Autenticação do painel administrativo.
 *
 * - Senhas guardadas com bcrypt (hash + salt, custo 12).
 * - Sessão = JWT assinado, guardado em cookie httpOnly (o JavaScript da página
 *   não consegue ler, o que protege contra roubo de sessão via XSS).
 * - SameSite=Strict: o navegador não envia o cookie em requisições vindas de
 *   outros sites, o que protege contra CSRF.
 * - A cada requisição conferimos se o usuário ainda existe no banco: excluir
 *   um usuário derruba a sessão dele imediatamente.
 */

const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const config = require('../config');
const { HttpError } = require('../lib/validation');

const COOKIE_NAME = 'bq_sessao';
const BCRYPT_COST = 12;

// Hash "falso" usado quando o usuário não existe, para que o tempo de resposta
// seja parecido e não dê para descobrir quais usuários existem.
const DUMMY_HASH = bcrypt.hashSync('senha-que-nao-existe', BCRYPT_COST);

function hashPassword(password) {
  return bcrypt.hash(password, BCRYPT_COST);
}

async function verifyCredentials(db, username, password) {
  const user = db.prepare('SELECT * FROM users WHERE username = ?').get(String(username ?? '').trim());
  const ok = await bcrypt.compare(String(password ?? ''), user ? user.password_hash : DUMMY_HASH);
  return ok && user ? user : null;
}

function cookieOptions() {
  return {
    httpOnly: true,
    sameSite: 'strict',
    secure: config.isProduction,
    path: '/',
    maxAge: config.sessionHours * 60 * 60 * 1000,
  };
}

function startSession(res, user) {
  const token = jwt.sign({ sub: String(user.id) }, config.jwtSecret, {
    expiresIn: `${config.sessionHours}h`,
  });
  res.cookie(COOKIE_NAME, token, cookieOptions());
}

function endSession(res) {
  const { maxAge, ...options } = cookieOptions();
  res.clearCookie(COOKIE_NAME, options);
}

function requireAuth(db) {
  return (req, res, next) => {
    const token = req.cookies?.[COOKIE_NAME];
    if (!token) return next(new HttpError(401, 'Faça login para continuar.'));
    try {
      const payload = jwt.verify(token, config.jwtSecret);
      const user = db
        .prepare('SELECT id, username, name, created_at FROM users WHERE id = ?')
        .get(Number(payload.sub));
      if (!user) throw new Error('usuário removido');
      req.user = user;
      return next();
    } catch {
      endSession(res);
      return next(new HttpError(401, 'Sessão expirada. Faça login novamente.'));
    }
  };
}

module.exports = {
  hashPassword,
  verifyCredentials,
  startSession,
  endSession,
  requireAuth,
};
