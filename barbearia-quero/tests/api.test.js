'use strict';

/**
 * Testes de integração da API (HTTP de verdade, banco em memória).
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const request = require('supertest');

const { setup, nextOpenDate, nextSunday, fakeMercadoPago, cliente } = require('./helpers');

// Sem "async": devolve o objeto do supertest para permitir encadear .expect().
function book(app, overrides = {}) {
  return request(app)
    .post('/api/agendamentos')
    .send({ servicoId: 3, data: nextOpenDate(), horario: '10:00', ...cliente, ...overrides });
}

async function login(app, usuario = 'admin', senha = 'senha-forte-123') {
  const agent = request.agent(app);
  const res = await agent.post('/api/admin/login').send({ usuario, senha });
  assert.equal(res.status, 200, res.body.erro);
  return agent;
}

test('config pública: Goiânia, sinal de 50% e WhatsApp', async () => {
  const { app } = await setup();
  const res = await request(app).get('/api/config').expect(200);
  assert.equal(res.body.nome, 'Barbearia Quero');
  assert.equal(res.body.endereco, 'Goiânia - GO');
  assert.equal(res.body.percentualSinal, 50);
  assert.match(res.body.whatsapp, /^55\d{10,11}$/);
});

test('serviços listam preço e sinal (metade)', async () => {
  const { app } = await setup();
  const res = await request(app).get('/api/servicos').expect(200);
  assert.ok(res.body.length > 0);
  for (const s of res.body) assert.equal(s.sinalCentavos, Math.ceil(s.precoCentavos / 2));
});

test('fluxo completo: agendar → pagar sinal → aparecer na Área do Cliente', async () => {
  const { app } = await setup();

  const created = await book(app).expect(201);
  const ag = created.body.agendamento;
  assert.equal(ag.status, 'aguardando_pagamento');
  assert.equal(ag.precoCentavos, 7000);
  assert.equal(ag.sinalCentavos, 3500);
  assert.equal(ag.restanteCentavos, 3500);
  assert.equal(created.body.checkoutUrl, `/pagamento.html?codigo=${ag.codigo}`);

  const paid = await request(app).post(`/api/pagamentos/${ag.codigo}/simular`).expect(200);
  assert.equal(paid.body.status, 'confirmado');
  assert.equal(paid.body.sinalPago, true);

  // Pagar de novo não é permitido.
  await request(app).post(`/api/pagamentos/${ag.codigo}/simular`).expect(409);

  const mine = await request(app)
    .post('/api/cliente/agendamentos')
    .send({ email: 'JOAO@example.com', telefone: '62999998888' })
    .expect(200);
  assert.equal(mine.body.length, 1);
  assert.equal(mine.body[0].codigo, ag.codigo);

  // Outro telefone com o mesmo e-mail não vê nada.
  const other = await request(app)
    .post('/api/cliente/agendamentos')
    .send({ email: 'joao@example.com', telefone: '62911112222' })
    .expect(200);
  assert.equal(other.body.length, 0);
});

test('nome, telefone e e-mail são obrigatórios e validados', async () => {
  const { app } = await setup();
  assert.match((await book(app, { nome: 'Jo' }).expect(400)).body.erro, /nome/);
  assert.match((await book(app, { telefone: '123' }).expect(400)).body.erro, /telefone/);
  assert.match((await book(app, { email: 'sem-arroba' }).expect(400)).body.erro, /e-mail/);
  assert.match((await book(app, { email: undefined }).expect(400)).body.erro, /e-mail/);
});

test('não agenda em dia fechado, horário fora da grade ou data passada', async () => {
  const { app } = await setup();
  assert.match((await book(app, { data: nextSunday() }).expect(400)).body.erro, /não abre/);
  await book(app, { horario: '10:15' }).expect(409);
  await book(app, { horario: '23:00' }).expect(409);
  assert.match((await book(app, { data: '2020-01-01' }).expect(400)).body.erro, /já passou/);
});

test('capacidade: com 2 cadeiras, o 3º cliente no mesmo horário é recusado', async () => {
  const { app } = await setup();
  const date = nextOpenDate();
  await book(app, { data: date, email: 'a@example.com' }).expect(201);
  await book(app, { data: date, email: 'b@example.com' }).expect(201);
  const third = await book(app, { data: date, email: 'c@example.com' }).expect(409);
  assert.match(third.body.erro, /horário/);

  const slots = await request(app).get(`/api/disponibilidade?servicoId=3&data=${date}`).expect(200);
  assert.ok(!slots.body.horarios.includes('10:00'));
  assert.ok(!slots.body.horarios.includes('09:30')); // 09:30–10:30 também colide
  assert.ok(slots.body.horarios.includes('11:00'));
});

test('painel exige login e recusa senha errada', async () => {
  const { app } = await setup();
  await request(app).get('/api/admin/resumo').expect(401);
  await request(app).post('/api/admin/login').send({ usuario: 'admin', senha: 'errada' }).expect(401);
  await request(app).post('/api/admin/login').send({ usuario: 'naoexiste', senha: 'x' }).expect(401);
  const res = await request(app).post('/api/admin/login').send({ usuario: 'admin', senha: 'senha-forte-123' }).expect(200);
  const cookie = res.headers['set-cookie'][0];
  assert.match(cookie, /HttpOnly/);
  assert.match(cookie, /SameSite=Strict/);
});

test('painel: listar, concluir, cancelar e confirmar sinal manualmente', async () => {
  const { app } = await setup();
  const admin = await login(app);

  const paid = (await book(app, { email: 'pago@example.com' }).expect(201)).body.agendamento;
  await request(app).post(`/api/pagamentos/${paid.codigo}/simular`).expect(200);
  const pending = (await book(app, { email: 'pendente@example.com', horario: '15:00' }).expect(201)).body.agendamento;

  const list = await admin.get('/api/admin/agendamentos').expect(200);
  assert.equal(list.body.length, 2);
  const paidRow = list.body.find((b) => b.codigo === paid.codigo);
  const pendingRow = list.body.find((b) => b.codigo === pending.codigo);
  assert.equal(paidRow.email, 'pago@example.com'); // painel vê os dados completos
  assert.deepEqual(paidRow.proximosStatus, ['concluido', 'nao_compareceu', 'cancelado']);

  const filtered = await admin.get('/api/admin/agendamentos?status=confirmado').expect(200);
  assert.equal(filtered.body.length, 1);
  const searched = await admin.get(`/api/admin/agendamentos?busca=${pending.codigo}`).expect(200);
  assert.equal(searched.body[0].codigo, pending.codigo);

  const done = await admin.patch(`/api/admin/agendamentos/${paidRow.id}`).send({ status: 'concluido' }).expect(200);
  assert.equal(done.body.status, 'concluido');

  // Transição inválida: concluído não pode ir para "não compareceu".
  await admin.patch(`/api/admin/agendamentos/${paidRow.id}`).send({ status: 'nao_compareceu' }).expect(409);

  const manual = await admin.post(`/api/admin/agendamentos/${pendingRow.id}/confirmar-sinal`).expect(200);
  assert.equal(manual.body.status, 'confirmado');
  assert.equal(manual.body.sinalPago, true);
  await admin.post(`/api/admin/agendamentos/${pendingRow.id}/confirmar-sinal`).expect(409);

  const resumo = await admin.get('/api/admin/resumo').expect(200);
  assert.equal(resumo.body.sinaisRecebidosMesCentavos, 7000);
});

test('painel: serviços, configurações e usuários', async () => {
  const { app } = await setup();
  const admin = await login(app);

  const created = await admin
    .post('/api/admin/servicos')
    .send({ nome: 'Luzes', descricao: 'Mechas', precoCentavos: 9000, duracaoMin: 90 })
    .expect(201);
  assert.equal(created.body.sinalCentavos, 4500);
  await admin.post('/api/admin/servicos').send({ nome: 'X', precoCentavos: 0, duracaoMin: 10 }).expect(400);

  await admin
    .put(`/api/admin/servicos/${created.body.id}`)
    .send({ ...created.body, ativo: false })
    .expect(200);
  const publicServices = await request(app).get('/api/servicos').expect(200);
  assert.ok(!publicServices.body.some((s) => s.nome === 'Luzes'), 'serviço inativo não aparece no site');

  await admin.put('/api/admin/configuracoes').send({ whatsapp: '123' }).expect(400);
  await admin.put('/api/admin/configuracoes').send({ abertura: '20:00' }).expect(400);
  await admin
    .put('/api/admin/configuracoes')
    .send({ whatsapp: '(62) 98888-7777', endereco: 'Av. Goiás, 100 - Centro, Goiânia - GO' })
    .expect(200);
  const cfg = await request(app).get('/api/config').expect(200);
  assert.equal(cfg.body.whatsapp, '5562988887777');
  assert.equal(cfg.body.endereco, 'Av. Goiás, 100 - Centro, Goiânia - GO');

  const user = await admin
    .post('/api/admin/usuarios')
    .send({ nome: 'Carlos Barbeiro', usuario: 'carlos', senha: 'navalha-123' })
    .expect(201);
  await admin.post('/api/admin/usuarios').send({ nome: 'Outro', usuario: 'carlos', senha: 'navalha-123' }).expect(409);
  await admin.post('/api/admin/usuarios').send({ nome: 'Fraco', usuario: 'fraco', senha: '123' }).expect(400);

  const carlos = await login(app, 'carlos', 'navalha-123');
  await carlos.get('/api/admin/me').expect(200);

  const me = await admin.get('/api/admin/me').expect(200);
  await admin.delete(`/api/admin/usuarios/${me.body.id}`).expect(400); // não exclui a si mesmo
  await admin.delete(`/api/admin/usuarios/${user.body.id}`).expect(200);
  await carlos.get('/api/admin/me').expect(401); // sessão cai na hora

  await admin.put('/api/admin/senha').send({ senhaAtual: 'errada', novaSenha: 'nova-senha-123' }).expect(400);
  await admin.put('/api/admin/senha').send({ senhaAtual: 'senha-forte-123', novaSenha: 'nova-senha-123' }).expect(200);
  await login(app, 'admin', 'nova-senha-123');
});

test('Mercado Pago: checkout com 50%, webhook confirma e valida o dono do pagamento', async () => {
  const mp = fakeMercadoPago();
  const { app } = await setup({ gateway: mp.gateway });

  const created = await book(app).expect(201);
  const ag = created.body.agendamento;
  assert.equal(created.body.checkoutUrl, 'https://mp.test/checkout/1');

  const pref = mp.preferences[0].body;
  assert.equal(pref.items[0].unit_price, 35); // metade de R$ 70,00
  assert.equal(pref.external_reference, ag.codigo);
  assert.equal(pref.notification_url, 'https://barbeariaquero.test/api/pagamentos/webhook/mercadopago');
  assert.ok(mp.preferences[0].headers['X-Idempotency-Key']);

  // Simulação não existe com gateway real.
  await request(app).post(`/api/pagamentos/${ag.codigo}/simular`).expect(404);

  // Pagamento de outro agendamento não confirma este.
  mp.payments.set('111', { id: 111, status: 'approved', external_reference: 'OUTRO123', transaction_amount: 35 });
  await request(app).post(`/api/pagamentos/${ag.codigo}/verificar`).send({ paymentId: '111' }).expect(400);

  // Webhook com pagamento aprovado confirma o agendamento.
  mp.payments.set('222', { id: 222, status: 'approved', external_reference: ag.codigo, transaction_amount: 35 });
  await request(app)
    .post('/api/pagamentos/webhook/mercadopago?data.id=222&type=payment')
    .send({ type: 'payment', data: { id: '222' } })
    .expect(200);

  let status;
  for (let i = 0; i < 20 && status !== 'confirmado'; i += 1) {
    await new Promise((r) => setTimeout(r, 10)); // o webhook processa depois de responder 200
    status = (await request(app).get(`/api/agendamentos/${ag.codigo}`)).body.status;
  }
  assert.equal(status, 'confirmado');

  // Verificação no retorno do checkout é idempotente.
  const verified = await request(app).post(`/api/pagamentos/${ag.codigo}/verificar`).send({ paymentId: '222' }).expect(200);
  assert.equal(verified.body.status, 'confirmado');
  assert.equal(verified.body.statusPagamento, 'approved');
});

test('segurança: cabeçalhos, CSP e JSON inválido', async () => {
  const { app } = await setup();
  const res = await request(app).get('/').expect(200);
  assert.match(res.headers['content-security-policy'], /script-src 'self'/);
  assert.equal(res.headers['x-powered-by'], undefined);
  await request(app)
    .post('/api/agendamentos')
    .set('Content-Type', 'application/json')
    .send('{"quebrado":')
    .expect(400);
  await request(app).get('/api/nao-existe').expect(404);
  await request(app).get('/pagina-que-nao-existe').expect(404);
});
