'use strict';

/**
 * Acesso ao banco SQLite usando o módulo nativo node:sqlite (Node >= 22.13).
 * Sem dependências nativas para compilar: `npm install` funciona em qualquer SO.
 *
 * Migrações: usamos PRAGMA user_version para saber qual versão do schema o
 * arquivo já tem e aplicar só as que faltam (estilo "migrations" do Knex/Prisma,
 * mas bem enxuto).
 */

const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');

const MIGRATIONS = [
  // v1 — schema inicial
  `
  CREATE TABLE users (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    username      TEXT NOT NULL UNIQUE COLLATE NOCASE,
    name          TEXT NOT NULL,
    password_hash TEXT NOT NULL,
    created_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
  );

  CREATE TABLE services (
    id           INTEGER PRIMARY KEY AUTOINCREMENT,
    name         TEXT NOT NULL,
    description  TEXT NOT NULL DEFAULT '',
    price_cents  INTEGER NOT NULL CHECK (price_cents > 0),
    duration_min INTEGER NOT NULL CHECK (duration_min > 0),
    active       INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
    sort_order   INTEGER NOT NULL DEFAULT 0
  );

  -- Os dados do serviço e do cliente são copiados (snapshot) para o agendamento:
  -- se o preço mudar amanhã, o agendamento de hoje continua com o valor pago.
  CREATE TABLE bookings (
    id             INTEGER PRIMARY KEY AUTOINCREMENT,
    code           TEXT NOT NULL UNIQUE,
    service_id     INTEGER NOT NULL REFERENCES services(id),
    service_name   TEXT NOT NULL,
    price_cents    INTEGER NOT NULL,
    deposit_cents  INTEGER NOT NULL,
    duration_min   INTEGER NOT NULL,
    date           TEXT NOT NULL,     -- YYYY-MM-DD no horário de Brasília
    start_min      INTEGER NOT NULL,  -- minutos desde 00:00 (ex.: 09:30 = 570)
    end_min        INTEGER NOT NULL,
    customer_name  TEXT NOT NULL,
    customer_phone TEXT NOT NULL,     -- só dígitos, com DDD (ex.: 62999998888)
    customer_email TEXT NOT NULL,
    status         TEXT NOT NULL CHECK (status IN (
                     'aguardando_pagamento', 'confirmado', 'concluido',
                     'cancelado', 'expirado', 'nao_compareceu')),
    expires_at     TEXT,              -- ISO UTC; prazo para pagar o sinal
    paid_at        TEXT,              -- ISO UTC; quando o sinal foi confirmado
    notes          TEXT NOT NULL DEFAULT '',
    created_at     TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
  );
  CREATE INDEX idx_bookings_date_status ON bookings(date, status);
  CREATE INDEX idx_bookings_customer ON bookings(customer_email, customer_phone);

  CREATE TABLE payments (
    id           INTEGER PRIMARY KEY AUTOINCREMENT,
    booking_id   INTEGER NOT NULL REFERENCES bookings(id),
    provider     TEXT NOT NULL,       -- simulado | mercadopago | manual
    provider_ref TEXT,                -- id da preferência/pagamento no gateway
    amount_cents INTEGER NOT NULL,
    status       TEXT NOT NULL CHECK (status IN ('pendente', 'aprovado', 'recusado')),
    checkout_url TEXT,
    created_at   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    updated_at   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
  );
  CREATE INDEX idx_payments_booking ON payments(booking_id);

  CREATE TABLE settings (
    key   TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );
  `,
];

// Configurações editáveis pelo painel. Como não há endereço definido,
// a barbearia fica em Goiânia - GO.
const DEFAULT_SETTINGS = {
  nome: 'Barbearia Quero',
  slogan: 'Estilo de quem sabe o que quer.',
  whatsapp: '5562900000000', // TROQUE pelo número real (55 + DDD + número)
  endereco: 'Goiânia - GO',
  abertura: '09:00',
  fechamento: '19:00',
  dias_funcionamento: '1,2,3,4,5,6', // 0 = domingo ... 6 = sábado
  capacidade: '2', // quantos clientes podem ser atendidos ao mesmo tempo (cadeiras)
};

const DEFAULT_SERVICES = [
  ['Corte de cabelo', 'Corte na tesoura ou máquina, lavagem e finalização.', 4500, 40],
  ['Barba', 'Barba modelada com toalha quente e navalha.', 3500, 30],
  ['Corte + Barba', 'O combo completo para sair renovado.', 7000, 60],
  ['Pezinho / Acabamento', 'Contorno e acabamento entre um corte e outro.', 1500, 15],
  ['Sobrancelha', 'Design e limpeza na navalha.', 1500, 15],
  ['Pigmentação', 'Disfarça falhas na barba ou no cabelo.', 4000, 30],
  ['Corte infantil', 'Para a garotada até 12 anos.', 3500, 30],
];

function migrate(db) {
  const { user_version: current } = db.prepare('PRAGMA user_version').get();
  for (let version = current; version < MIGRATIONS.length; version += 1) {
    transaction(db, () => {
      db.exec(MIGRATIONS[version]);
      db.exec(`PRAGMA user_version = ${version + 1}`);
    });
  }
}

function seed(db) {
  const insertSetting = db.prepare('INSERT OR IGNORE INTO settings (key, value) VALUES (?, ?)');
  for (const [key, value] of Object.entries(DEFAULT_SETTINGS)) {
    insertSetting.run(key, value);
  }

  const { total } = db.prepare('SELECT COUNT(*) AS total FROM services').get();
  if (total === 0) {
    const insertService = db.prepare(
      'INSERT INTO services (name, description, price_cents, duration_min, sort_order) VALUES (?, ?, ?, ?, ?)',
    );
    DEFAULT_SERVICES.forEach(([name, description, price, duration], index) => {
      insertService.run(name, description, price, duration, index);
    });
  }
}

/**
 * Executa `fn` dentro de uma transação. BEGIN IMMEDIATE trava o banco para
 * escrita logo no início, o que evita duas reservas simultâneas do mesmo
 * horário caso existam vários processos usando o mesmo arquivo.
 */
function transaction(db, fn) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

function openDatabase(file) {
  if (file !== ':memory:') {
    fs.mkdirSync(path.dirname(file), { recursive: true });
  }
  const db = new DatabaseSync(file);
  db.exec('PRAGMA foreign_keys = ON');
  if (file !== ':memory:') {
    db.exec('PRAGMA journal_mode = WAL'); // leituras não bloqueiam escritas
  }
  migrate(db);
  seed(db);
  return db;
}

function getSettings(db) {
  const rows = db.prepare('SELECT key, value FROM settings').all();
  return Object.fromEntries(rows.map((row) => [row.key, row.value]));
}

module.exports = { openDatabase, transaction, getSettings, DEFAULT_SETTINGS };
