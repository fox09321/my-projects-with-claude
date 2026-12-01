'use strict';

/**
 * API do painel administrativo. Tudo (exceto login) exige sessão válida.
 */

const express = require('express');
const config = require('../config');
const { getSettings, transaction } = require('../db');
const bookings = require('../lib/bookings');
const time = require('../lib/time');
const {
  HttpError,
  normalizeName,
  parsePositiveInt,
} = require('../lib/validation');
const {
  hashPassword,
  verifyCredentials,
  startSession,
  endSession,
  requireAuth,
} = require('../middleware/auth');

// Máquina de estados: para quais status cada agendamento pode ir pelo painel.
const TRANSITIONS = {
  aguardando_pagamento: ['cancelado'],
  confirmado: ['concluido', 'nao_compareceu', 'cancelado'],
  concluido: ['confirmado'], // desfazer
  nao_compareceu: ['confirmado'], // desfazer
  cancelado: [],
  expirado: [],
};
const BLOCKING_STATUSES = new Set(['confirmado', 'concluido']);

function toAdminBooking(row) {
  return {
    id: row.id,
    ...bookings.toPublicBooking(row),
    cliente: row.customer_name,
    telefone: row.customer_phone,
    email: row.customer_email,
    notas: row.notes,
    pagoEm: row.paid_at,
    criadoEm: row.created_at,
    proximosStatus: TRANSITIONS[row.status] ?? [],
  };
}

function toAdminService(s) {
  return {
    id: s.id,
    nome: s.name,
    descricao: s.description,
    precoCentavos: s.price_cents,
    sinalCentavos: bookings.calcDeposit(s.price_cents),
    duracaoMin: s.duration_min,
    ativo: Boolean(s.active),
    ordem: s.sort_order,
  };
}

function validateServiceInput(body) {
  const name = String(body.nome ?? '').trim();
  if (name.length < 2 || name.length > 60) throw new HttpError(400, 'Nome do serviço: 2 a 60 caracteres.');
  const description = String(body.descricao ?? '').trim().slice(0, 200);
  const price = Number(body.precoCentavos);
  if (!Number.isInteger(price) || price < 100 || price > 1_000_000) {
    throw new HttpError(400, 'Preço inválido (mínimo R$ 1,00).');
  }
  const duration = Number(body.duracaoMin);
  if (!Number.isInteger(duration) || duration < 5 || duration > 480) {
    throw new HttpError(400, 'Duração inválida (5 a 480 minutos).');
  }
  const order = Number.isInteger(Number(body.ordem)) ? Number(body.ordem) : 0;
  return { name, description, price, duration, active: body.ativo === false ? 0 : 1, order };
}

function validateUsername(value) {
  const username = String(value ?? '').trim().toLowerCase();
  if (!/^[a-z0-9._-]{3,30}$/.test(username)) {
    throw new HttpError(400, 'Usuário: 3 a 30 caracteres (letras minúsculas, números, ponto, hífen ou _).');
  }
  return username;
}

function validatePassword(value) {
  const password = String(value ?? '');
  if (password.length < 8 || password.length > 72) {
    throw new HttpError(400, 'A senha deve ter de 8 a 72 caracteres.');
  }
  return password;
}

function validateSettings(body, current) {
  const next = { ...current };
  const text = (key, min, max, label) => {
    if (body[key] === undefined) return;
    const value = String(body[key]).trim();
    if (value.length < min || value.length > max) {
      throw new HttpError(400, `${label}: ${min} a ${max} caracteres.`);
    }
    next[key] = value;
  };
  text('nome', 2, 60, 'Nome da barbearia');
  text('slogan', 0, 120, 'Slogan');
  text('endereco', 3, 200, 'Endereço');

  if (body.whatsapp !== undefined) {
    let digits = String(body.whatsapp).replace(/\D/g, '');
    if (digits.length === 10 || digits.length === 11) digits = `55${digits}`;
    if (!/^55[1-9][1-9]\d{8,9}$/.test(digits)) {
      throw new HttpError(400, 'WhatsApp inválido. Use DDD + número, ex.: (62) 99999-8888.');
    }
    next.whatsapp = digits;
  }
  for (const key of ['abertura', 'fechamento']) {
    if (body[key] === undefined) continue;
    if (!time.isValidTime(String(body[key]))) throw new HttpError(400, 'Horário inválido (use HH:MM).');
    next[key] = String(body[key]);
  }
  if (time.timeToMinutes(next.abertura) >= time.timeToMinutes(next.fechamento)) {
    throw new HttpError(400, 'O horário de abertura deve ser antes do fechamento.');
  }
  if (body.diasFuncionamento !== undefined) {
    const days = [...new Set([].concat(body.diasFuncionamento).map(Number))]
      .filter((d) => Number.isInteger(d) && d >= 0 && d <= 6)
      .sort();
    if (days.length === 0) throw new HttpError(400, 'Selecione pelo menos um dia de funcionamento.');
    next.dias_funcionamento = days.join(',');
  }
  if (body.capacidade !== undefined) {
    const capacity = Number(body.capacidade);
    if (!Number.isInteger(capacity) || capacity < 1 || capacity > 20) {
      throw new HttpError(400, 'Atendimentos simultâneos: de 1 a 20.');
    }
    next.capacidade = String(capacity);
  }
  return next;
}

function adminRoutes({ db, limiters }) {
  const router = express.Router();
  const auth = requireAuth(db);

  // ---------- Sessão ----------
  router.post('/login', limiters.login, async (req, res) => {
    const user = await verifyCredentials(db, req.body?.usuario, req.body?.senha);
    if (!user) throw new HttpError(401, 'Usuário ou senha incorretos.');
    startSession(res, user);
    res.json({ id: user.id, usuario: user.username, nome: user.name });
  });

  router.post('/logout', (req, res) => {
    endSession(res);
    res.json({ ok: true });
  });

  router.use(auth); // daqui para baixo só com login

  router.get('/me', (req, res) => {
    res.json({ id: req.user.id, usuario: req.user.username, nome: req.user.name });
  });

  // ---------- Resumo / dashboard ----------
  router.get('/resumo', (req, res) => {
    bookings.expireStaleBookings(db);
    const today = time.nowInZone(config.timeZone).date;
    // Início do mês no horário de Brasília (UTC-3, sem horário de verão desde 2019).
    const monthStartUtc = `${today.slice(0, 8)}01T03:00:00.000Z`;

    const one = (sql, ...params) => db.prepare(sql).get(...params);
    res.json({
      hoje: today,
      atendimentosHoje: one(
        `SELECT COUNT(*) AS n FROM bookings WHERE date = ? AND status IN ('confirmado','concluido')`,
        today,
      ).n,
      proximosConfirmados: one(
        `SELECT COUNT(*) AS n FROM bookings WHERE date >= ? AND status = 'confirmado'`,
        today,
      ).n,
      aguardandoPagamento: one(
        `SELECT COUNT(*) AS n FROM bookings WHERE status = 'aguardando_pagamento'`,
      ).n,
      sinaisRecebidosMesCentavos: one(
        `SELECT COALESCE(SUM(amount_cents), 0) AS v FROM payments
         WHERE status = 'aprovado' AND updated_at >= ?`,
        monthStartUtc,
      ).v,
      previstoHojeCentavos: one(
        `SELECT COALESCE(SUM(price_cents), 0) AS v FROM bookings
         WHERE date = ? AND status IN ('confirmado','concluido')`,
        today,
      ).v,
      agendaHoje: db
        .prepare(
          `SELECT * FROM bookings WHERE date = ?
           AND status IN ('confirmado','concluido','aguardando_pagamento','nao_compareceu')
           ORDER BY start_min`,
        )
        .all(today)
        .map(toAdminBooking),
      pendencias: db
        .prepare(`SELECT * FROM bookings WHERE notes != '' AND date >= ? ORDER BY date, start_min LIMIT 20`)
        .all(time.addDays(today, -30))
        .map(toAdminBooking),
    });
  });

  // ---------- Agendamentos ----------
  // GET /agendamentos?de=2026-12-01&ate=2026-12-31&status=confirmado&busca=joao
  router.get('/agendamentos', (req, res) => {
    bookings.expireStaleBookings(db);
    const where = [];
    const params = {};
    if (req.query.de) {
      if (!time.isValidDate(req.query.de)) throw new HttpError(400, 'Data inicial inválida.');
      where.push('date >= :de');
      params.de = req.query.de;
    }
    if (req.query.ate) {
      if (!time.isValidDate(req.query.ate)) throw new HttpError(400, 'Data final inválida.');
      where.push('date <= :ate');
      params.ate = req.query.ate;
    }
    if (req.query.status) {
      if (!bookings.STATUS_LABELS[req.query.status]) throw new HttpError(400, 'Status inválido.');
      where.push('status = :status');
      params.status = req.query.status;
    }
    if (req.query.busca) {
      // Parâmetros nomeados: nada do usuário é concatenado no SQL (evita SQL injection).
      where.push(`(customer_name LIKE :busca OR customer_email LIKE :busca
                  OR customer_phone LIKE :busca OR code LIKE :busca)`);
      params.busca = `%${String(req.query.busca).trim().slice(0, 60)}%`;
    }
    const sql = `SELECT * FROM bookings ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
                 ORDER BY date DESC, start_min DESC LIMIT 500`;
    res.json(db.prepare(sql).all(params).map(toAdminBooking));
  });

  router.patch('/agendamentos/:id', (req, res) => {
    const id = parsePositiveInt(req.params.id, 'Agendamento inválido.');
    const nextStatus = String(req.body?.status ?? '');

    const updated = transaction(db, () => {
      const row = db.prepare('SELECT * FROM bookings WHERE id = ?').get(id);
      if (!row) throw new HttpError(404, 'Agendamento não encontrado.');
      if (!(TRANSITIONS[row.status] ?? []).includes(nextStatus)) {
        throw new HttpError(409, `Não é possível mudar de "${bookings.STATUS_LABELS[row.status]}" para "${bookings.STATUS_LABELS[nextStatus] ?? nextStatus}".`);
      }
      // Voltar para um status que ocupa a agenda exige vaga no horário.
      if (BLOCKING_STATUSES.has(nextStatus) && !BLOCKING_STATUSES.has(row.status)) {
        if (!bookings.hasRoomFor(db, row)) {
          throw new HttpError(409, 'Esse horário já foi ocupado por outro cliente.');
        }
      }
      db.prepare('UPDATE bookings SET status = ?, expires_at = NULL WHERE id = ?').run(nextStatus, id);
      return db.prepare('SELECT * FROM bookings WHERE id = ?').get(id);
    });
    res.json(toAdminBooking(updated));
  });

  // Confirmação manual do sinal (ex.: cliente pagou por Pix direto ou em dinheiro).
  router.post('/agendamentos/:id/confirmar-sinal', (req, res) => {
    const id = parsePositiveInt(req.params.id, 'Agendamento inválido.');
    const row = db.prepare('SELECT * FROM bookings WHERE id = ?').get(id);
    if (!row) throw new HttpError(404, 'Agendamento não encontrado.');
    if (row.paid_at) throw new HttpError(409, 'O sinal deste agendamento já está pago.');
    if (!['aguardando_pagamento', 'expirado'].includes(row.status)) {
      throw new HttpError(409, 'Só é possível confirmar o sinal de agendamentos pendentes ou expirados.');
    }
    const updated = bookings.confirmDeposit(db, id, {
      provider: 'manual',
      providerRef: `MANUAL-${row.code}-${req.user.username}`,
      amountCents: row.deposit_cents,
    });
    res.json(toAdminBooking(updated));
  });

  router.patch('/agendamentos/:id/notas', (req, res) => {
    const id = parsePositiveInt(req.params.id, 'Agendamento inválido.');
    const notes = String(req.body?.notas ?? '').trim().slice(0, 500);
    const { changes } = db.prepare('UPDATE bookings SET notes = ? WHERE id = ?').run(notes, id);
    if (!changes) throw new HttpError(404, 'Agendamento não encontrado.');
    res.json(toAdminBooking(db.prepare('SELECT * FROM bookings WHERE id = ?').get(id)));
  });

  // ---------- Serviços ----------
  router.get('/servicos', (req, res) => {
    res.json(db.prepare('SELECT * FROM services ORDER BY sort_order, name').all().map(toAdminService));
  });

  router.post('/servicos', (req, res) => {
    const s = validateServiceInput(req.body ?? {});
    const { lastInsertRowid } = db
      .prepare(
        `INSERT INTO services (name, description, price_cents, duration_min, active, sort_order)
         VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .run(s.name, s.description, s.price, s.duration, s.active, s.order);
    res.status(201).json(toAdminService(db.prepare('SELECT * FROM services WHERE id = ?').get(lastInsertRowid)));
  });

  router.put('/servicos/:id', (req, res) => {
    const id = parsePositiveInt(req.params.id, 'Serviço inválido.');
    const s = validateServiceInput(req.body ?? {});
    const { changes } = db
      .prepare(
        `UPDATE services SET name = ?, description = ?, price_cents = ?, duration_min = ?,
                active = ?, sort_order = ? WHERE id = ?`,
      )
      .run(s.name, s.description, s.price, s.duration, s.active, s.order, id);
    if (!changes) throw new HttpError(404, 'Serviço não encontrado.');
    res.json(toAdminService(db.prepare('SELECT * FROM services WHERE id = ?').get(id)));
  });
  // Não há DELETE: agendamentos antigos referenciam o serviço. Use "ativo: false".

  // ---------- Usuários do painel ----------
  router.get('/usuarios', (req, res) => {
    const rows = db.prepare('SELECT id, username, name, created_at FROM users ORDER BY name').all();
    res.json(rows.map((u) => ({ id: u.id, usuario: u.username, nome: u.name, criadoEm: u.created_at })));
  });

  router.post('/usuarios', async (req, res) => {
    const username = validateUsername(req.body?.usuario);
    const name = normalizeName(req.body?.nome);
    const hash = await hashPassword(validatePassword(req.body?.senha));
    try {
      const { lastInsertRowid } = db
        .prepare('INSERT INTO users (username, name, password_hash) VALUES (?, ?, ?)')
        .run(username, name, hash);
      res.status(201).json({ id: Number(lastInsertRowid), usuario: username, nome: name });
    } catch (error) {
      if (String(error.message).includes('UNIQUE')) throw new HttpError(409, 'Esse usuário já existe.');
      throw error;
    }
  });

  router.delete('/usuarios/:id', (req, res) => {
    const id = parsePositiveInt(req.params.id, 'Usuário inválido.');
    if (id === req.user.id) throw new HttpError(400, 'Você não pode excluir o próprio usuário.');
    const { changes } = db.prepare('DELETE FROM users WHERE id = ?').run(id);
    if (!changes) throw new HttpError(404, 'Usuário não encontrado.');
    res.json({ ok: true });
  });

  router.put('/senha', async (req, res) => {
    const user = await verifyCredentials(db, req.user.username, req.body?.senhaAtual);
    if (!user) throw new HttpError(400, 'A senha atual está incorreta.');
    const hash = await hashPassword(validatePassword(req.body?.novaSenha));
    db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(hash, req.user.id);
    res.json({ ok: true });
  });

  // ---------- Configurações da barbearia ----------
  function settingsResponse() {
    const s = getSettings(db);
    return {
      nome: s.nome,
      slogan: s.slogan,
      whatsapp: s.whatsapp,
      endereco: s.endereco,
      abertura: s.abertura,
      fechamento: s.fechamento,
      diasFuncionamento: s.dias_funcionamento.split(',').filter(Boolean).map(Number),
      capacidade: Number(s.capacidade),
    };
  }

  router.get('/configuracoes', (req, res) => res.json(settingsResponse()));

  router.put('/configuracoes', (req, res) => {
    const next = validateSettings(req.body ?? {}, getSettings(db));
    const upsert = db.prepare(
      'INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
    );
    transaction(db, () => {
      for (const [key, value] of Object.entries(next)) upsert.run(key, value);
    });
    res.json(settingsResponse());
  });

  return router;
}

module.exports = { adminRoutes };
