'use strict';

const crypto = require('node:crypto');
const config = require('./config');
const { openDatabase } = require('./db');
const { createApp } = require('./app');
const { createPaymentGateway } = require('./payments');
const { hashPassword } = require('./middleware/auth');
const { expireStaleBookings } = require('./lib/bookings');

/**
 * Garante que exista pelo menos um usuário no painel.
 * Usa ADMIN_USER/ADMIN_PASSWORD do .env; sem senha definida, gera uma
 * aleatória e mostra uma única vez no console.
 */
async function ensureAdminUser(db) {
  const { total } = db.prepare('SELECT COUNT(*) AS total FROM users').get();
  if (total > 0) return;

  const password = config.admin.password || crypto.randomBytes(9).toString('base64url');
  db.prepare('INSERT INTO users (username, name, password_hash) VALUES (?, ?, ?)').run(
    config.admin.username,
    config.admin.name,
    await hashPassword(password),
  );
  console.log('\n=== Usuário do painel criado ===');
  console.log(`  usuário: ${config.admin.username}`);
  console.log(config.admin.password ? '  senha:   (a definida em ADMIN_PASSWORD)' : `  senha:   ${password}   <- anote e troque no painel`);
  console.log('================================\n');
}

async function main() {
  const db = openDatabase(config.dbFile);
  await ensureAdminUser(db);

  const gateway = createPaymentGateway();
  const app = createApp({ db, gateway });

  // Libera horários de reservas não pagas a cada minuto.
  const timer = setInterval(() => expireStaleBookings(db), 60_000);
  timer.unref();

  const server = app.listen(config.port, () => {
    console.log(`Barbearia Quero rodando em ${config.publicUrl}`);
    console.log(`Painel administrativo:   ${config.publicUrl}/admin`);
    console.log(`Gateway de pagamento:    ${gateway.name}`);
  });

  const shutdown = () => {
    server.close(() => {
      db.close();
      process.exit(0);
    });
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

main().catch((error) => {
  console.error('Falha ao iniciar o servidor:', error);
  process.exit(1);
});
