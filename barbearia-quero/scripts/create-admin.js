'use strict';

/**
 * Cria um usuário do painel ou redefine a senha de um existente.
 *
 * Uso:
 *   npm run create-admin -- <usuario> <senha> ["Nome Completo"]
 *
 * Útil quando você esquece a senha do painel.
 */

const config = require('../src/config');
const { openDatabase } = require('../src/db');
const { hashPassword } = require('../src/middleware/auth');

async function main() {
  const [username, password, name = 'Administrador'] = process.argv.slice(2);
  if (!username || !password) {
    console.error('Uso: npm run create-admin -- <usuario> <senha> ["Nome Completo"]');
    process.exit(1);
  }
  if (password.length < 8) {
    console.error('A senha deve ter pelo menos 8 caracteres.');
    process.exit(1);
  }

  const db = openDatabase(config.dbFile);
  const hash = await hashPassword(password);
  const existing = db.prepare('SELECT id FROM users WHERE username = ?').get(username.toLowerCase());
  if (existing) {
    db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(hash, existing.id);
    console.log(`Senha do usuário "${username}" redefinida.`);
  } else {
    db.prepare('INSERT INTO users (username, name, password_hash) VALUES (?, ?, ?)').run(
      username.toLowerCase(),
      name,
      hash,
    );
    console.log(`Usuário "${username}" criado.`);
  }
  db.close();
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
