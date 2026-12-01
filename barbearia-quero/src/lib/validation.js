'use strict';

/**
 * Validação e normalização dos dados que chegam do cliente.
 * Regra de ouro: nunca confiar no frontend — tudo é revalidado aqui.
 */

class HttpError extends Error {
  constructor(status, message, details) {
    super(message);
    this.status = status;
    this.details = details;
  }
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

function normalizeName(value) {
  const name = String(value ?? '').trim().replace(/\s+/g, ' ');
  if (name.length < 3 || name.length > 80) {
    throw new HttpError(400, 'Informe seu nome completo (3 a 80 caracteres).');
  }
  return name;
}

/**
 * Aceita "(62) 99999-8888", "62999998888", "+55 62 99999-8888"...
 * e devolve só os dígitos com DDD: "62999998888".
 */
function normalizePhone(value) {
  let digits = String(value ?? '').replace(/\D/g, '');
  if (digits.length > 11 && digits.startsWith('55')) digits = digits.slice(2);
  const validDdd = /^[1-9][1-9]/.test(digits);
  const validLength = digits.length === 10 || digits.length === 11;
  // Celular (11 dígitos) começa com 9 depois do DDD.
  const validMobile = digits.length !== 11 || digits[2] === '9';
  if (!validDdd || !validLength || !validMobile) {
    throw new HttpError(400, 'Informe um telefone válido com DDD. Ex.: (62) 99999-8888.');
  }
  return digits;
}

function normalizeEmail(value) {
  const email = String(value ?? '').trim().toLowerCase();
  if (email.length > 120 || !EMAIL_RE.test(email)) {
    throw new HttpError(400, 'Informe um e-mail válido.');
  }
  return email;
}

function parsePositiveInt(value, message) {
  const n = Number(value);
  if (!Number.isInteger(n) || n <= 0) throw new HttpError(400, message);
  return n;
}

module.exports = {
  HttpError,
  normalizeName,
  normalizePhone,
  normalizeEmail,
  parsePositiveInt,
};
