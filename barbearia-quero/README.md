# Barbearia Quero 💈

**Demonstração online (GitHub Pages):** https://fox09321.github.io/my-projects-with-claude/barbearia-quero/
— roda em [modo demonstração](#github-pages-modo-demonstração): agendamentos e pagamentos são simulados no navegador. Painel: usuário `admin`, senha `demo1234`.

Site completo para a **Barbearia Quero** (Goiânia - GO), com backend próprio:

- **Site público**: hero, tabela de serviços, "como funciona", localização com mapa e botão do **WhatsApp** (no topo, no meio da página e flutuante).
- **Agendamento online com sinal de 50%**: o cliente escolhe serviço, dia e horário, informa **nome, telefone e e-mail** e paga **metade do valor** para confirmar. O restante é pago na barbearia.
- **Área do Cliente** (aba própria): consulta dos agendamentos por e-mail + telefone, com abas *Próximos* / *Histórico*, link para pagar sinal pendente e para remarcar pelo WhatsApp.
- **Painel administrativo** com login (usuários guardados no backend): resumo do dia, agenda, ações em agendamentos, cadastro de serviços e preços, usuários do painel e configurações (WhatsApp, endereço, horários, dias e cadeiras).

> Endereço: como não há um local definido, a barbearia aparece como **"Goiânia - GO"** (o mapa aponta para Goiânia). Troque em **Painel → Configurações → Endereço** quando tiver o endereço completo — o site e o mapa atualizam na hora.

---

## Sumário

1. [Como rodar](#como-rodar)
2. [Primeiro acesso ao painel](#primeiro-acesso-ao-painel)
3. [Fluxo do agendamento e do sinal](#fluxo-do-agendamento-e-do-sinal)
4. [Pagamentos: simulado × Mercado Pago](#pagamentos-simulado--mercado-pago)
5. [Arquitetura e decisões](#arquitetura-e-decisões)
6. [API](#api)
7. [Segurança](#segurança)
8. [Testes](#testes)
9. [Deploy](#deploy)
10. [GitHub Pages (modo demonstração)](#github-pages-modo-demonstração)
11. [Limitações e próximos passos](#limitações-e-próximos-passos)

---

## Como rodar

**Requisito:** Node.js **22.13 ou superior** (usa o SQLite nativo `node:sqlite`; não precisa instalar banco nem compilar nada).

```bash
cd barbearia-quero
npm install
cp .env.example .env      # ajuste ADMIN_PASSWORD e, se quiser, os demais valores
npm run dev               # reinicia sozinho ao salvar arquivos
```

Abra:

| Página            | URL                                    |
| ----------------- | -------------------------------------- |
| Site              | http://localhost:3000                  |
| Área do Cliente   | http://localhost:3000/cliente          |
| Painel            | http://localhost:3000/admin            |

O banco é criado automaticamente em `data/barbearia.db` com 7 serviços de exemplo.

| Script                 | O que faz                                              |
| ---------------------- | ------------------------------------------------------ |
| `npm start`            | Sobe o servidor                                        |
| `npm run dev`          | Sobe com `--watch` (recarrega ao editar)               |
| `npm test`             | Roda os testes automatizados                           |
| `npm run create-admin` | Cria usuário do painel ou redefine senha (veja abaixo) |
| `npm run build:pages`  | Gera a versão de demonstração para o GitHub Pages em `docs/` |

## Primeiro acesso ao painel

Na primeira execução, se não existir nenhum usuário, o servidor cria um com `ADMIN_USER` / `ADMIN_PASSWORD` do `.env`. Se `ADMIN_PASSWORD` estiver vazio, ele **gera uma senha aleatória e mostra no console uma única vez**.

Esqueceu a senha? Rode:

```bash
npm run create-admin -- admin minha-nova-senha "Seu Nome"
```

Depois de entrar, troque a senha em **Usuários → Trocar minha senha** e configure o **WhatsApp real** em **Configurações** (o número que vem de fábrica, `(62) 90000-0000`, é só um marcador).

---

## Fluxo do agendamento e do sinal

```mermaid
sequenceDiagram
    actor C as Cliente
    participant S as Site
    participant API as Backend
    participant G as Gateway (Mercado Pago)

    C->>S: escolhe serviço, dia, horário + nome/telefone/e-mail
    S->>API: POST /api/agendamentos
    API->>API: valida dados e disponibilidade (transação)
    API->>G: cria cobrança de 50% do valor
    API-->>S: agendamento "aguardando_pagamento" + link do checkout
    Note over API: horário fica reservado por 20 min
    C->>G: paga o sinal (Pix ou cartão)
    G->>API: webhook (id do pagamento)
    API->>G: consulta o pagamento (fonte da verdade)
    API->>API: status "confirmado"
    S-->>C: "Horário confirmado!"
```

### Estados de um agendamento

```mermaid
stateDiagram-v2
    [*] --> aguardando_pagamento: cliente agenda
    aguardando_pagamento --> confirmado: sinal pago
    aguardando_pagamento --> expirado: 20 min sem pagar (horário liberado)
    aguardando_pagamento --> cancelado: painel
    expirado --> confirmado: pagou atrasado e o horário ainda está livre
    confirmado --> concluido: painel
    confirmado --> nao_compareceu: painel
    confirmado --> cancelado: painel
    concluido --> confirmado: desfazer
    nao_compareceu --> confirmado: desfazer (se houver vaga)
```

Regras importantes (todas em `src/lib/bookings.js`):

- **Sinal** = `ceil(preço × 50%)`. Ex.: Corte + Barba R$ 70,00 → sinal R$ 35,00, restante R$ 35,00.
- **Reserva temporária**: enquanto o sinal não é pago, o horário fica bloqueado por `PAYMENT_HOLD_MINUTES` (20). Depois disso ele volta a ficar livre (expiração "preguiçosa" nas consultas + uma varredura a cada minuto).
- **Capacidade**: `Atendimentos simultâneos` (padrão 2 cadeiras). O cálculo usa *linha de varredura* para achar o **pico** de atendimentos simultâneos — contar só "quantos se sobrepõem" daria errado (09:00–09:30 e 09:30–10:00 não acontecem ao mesmo tempo).
- **Pagou depois do prazo?** Se o horário ainda estiver livre, confirma; se não, o pagamento fica registrado e o painel mostra uma **pendência** ("remarcar ou reembolsar").
- **Idempotência**: o mesmo pagamento confirmado duas vezes (webhook repetido) não gera efeito duplicado.
- **Fuso**: datas e horários são sempre do horário de Brasília (Goiânia), mesmo se o servidor rodar em UTC.
- O painel também permite **confirmar o sinal manualmente** (cliente pagou por Pix direto ou em dinheiro).

---

## Pagamentos: simulado × Mercado Pago

Configurado por `PAYMENT_PROVIDER` no `.env`.

### `simulado` (padrão em desenvolvimento)

Nenhum valor é cobrado. A página de pagamento mostra um botão "Pagar (simulação)". Por segurança, o servidor **se recusa a subir** em `NODE_ENV=production` com o modo simulado (a não ser que você defina `ALLOW_SIMULATED_PAYMENT=true` para uma demo).

### `mercadopago` (produção)

Usa o **Checkout Pro** do Mercado Pago (Pix e cartão) via API REST — sem SDK.

1. Crie uma conta em <https://www.mercadopago.com.br/developers> → *Suas integrações* → crie uma aplicação.
2. Copie o **Access Token**. Comece com as credenciais **de teste**.
3. No `.env`:
   ```env
   PAYMENT_PROVIDER=mercadopago
   MP_ACCESS_TOKEN=TEST-xxxxxxxx
   PUBLIC_URL=https://seu-dominio.com.br
   ```
4. Com `PUBLIC_URL` em **HTTPS**, o backend envia automaticamente a `notification_url` (`/api/pagamentos/webhook/mercadopago`) em cada cobrança — não precisa cadastrar o webhook no painel do MP.

Em `localhost` o Mercado Pago não consegue chamar o webhook. Por isso, quando o cliente volta do checkout, a página de pagamento chama `/api/pagamentos/:codigo/verificar` com o `payment_id` da URL e o backend confirma consultando a API. Ou seja: **funciona também em desenvolvimento**.

> ⚠️ A integração com o Mercado Pago foi escrita conforme a documentação oficial e está coberta por testes com uma API **simulada**, mas não foi executada contra a API real do Mercado Pago. Valide com as credenciais de teste antes de usar com clientes.

Quer outro gateway (Asaas, PagSeguro, Stripe…)? Crie um arquivo em `src/payments/` com a mesma interface (`createCheckout` e `getPayment`) e registre em `src/payments/index.js` — padrão **Strategy**, o resto do código não muda.

---

## Arquitetura e decisões

```
barbearia-quero/
├── src/
│   ├── server.js            # ponto de entrada: abre o banco, cria admin, sobe o HTTP
│   ├── app.js               # monta o Express (segurança, rotas, erros) — testável
│   ├── config.js            # variáveis de ambiente + validação
│   ├── db.js                # SQLite, migrações (PRAGMA user_version), seed
│   ├── lib/
│   │   ├── bookings.js      # REGRAS DE NEGÓCIO (disponibilidade, sinal, confirmação)
│   │   ├── time.js          # datas no fuso de Brasília
│   │   └── validation.js    # validação/normalização de nome, telefone, e-mail
│   ├── middleware/auth.js   # bcrypt + JWT em cookie httpOnly
│   ├── payments/            # gateways (Strategy): simulado e Mercado Pago
│   └── routes/              # public.js, payments.js, admin.js
├── public/                  # frontend estático (HTML + CSS + JS modules, sem build)
│   ├── index.html           # site
│   ├── cliente.html         # Área do Cliente
│   ├── pagamento.html       # pagamento do sinal
│   ├── admin/index.html     # painel
│   ├── css/  img/
│   └── js/
│       ├── common.js        # api(), siteUrl(), helpers de DOM e formatação
│       ├── env.js           # DEMO = false (servidor) | true (GitHub Pages)
│       └── demo-api.js      # API simulada no navegador (só no modo demonstração)
├── scripts/
│   ├── create-admin.js
│   └── build-pages.js       # gera ../docs/ para o GitHub Pages
└── tests/                   # node:test + supertest

../docs/                     # GERADO por build:pages — publicado pelo GitHub Pages
```

| Decisão | Por quê |
| --- | --- |
| **Node + Express 5** | Express 5 já trata erros de funções `async` (sem `try/catch` em toda rota). |
| **SQLite nativo (`node:sqlite`)** | Zero configuração e zero compilação nativa (o `better-sqlite3` costuma dar dor de cabeça no Windows). Para uma barbearia, um arquivo SQLite aguenta folgado. |
| **Valores em centavos (inteiros)** | Evita erro de ponto flutuante (`0.1 + 0.2 !== 0.3`). |
| **Snapshot no agendamento** | Nome do serviço, preço e sinal são copiados para o agendamento: mudar o preço amanhã não altera o que o cliente já pagou. |
| **Serviços não são apagados** | Só desativados — agendamentos antigos continuam apontando para eles. |
| **`createApp({ db, gateway })`** | Injeção de dependência: os testes usam banco em memória e um Mercado Pago falso. |
| **Frontend sem framework** | HTML/CSS/JS puros com ES Modules — nada para compilar, fácil de ler e hospedar. |
| **Transação `BEGIN IMMEDIATE`** | Checagem de vaga + INSERT são atômicos: dois clientes não pegam a última vaga do mesmo horário. |

---

## API

Respostas de erro sempre no formato `{ "erro": "mensagem" }`.

### Pública

| Método | Rota | Descrição |
| --- | --- | --- |
| GET | `/api/config` | Nome, WhatsApp, endereço, horários, % do sinal |
| GET | `/api/servicos` | Serviços ativos com preço e sinal |
| GET | `/api/disponibilidade?servicoId=&data=` | Horários livres no dia |
| POST | `/api/agendamentos` | Cria agendamento `{ servicoId, data, horario, nome, telefone, email }` → `{ agendamento, checkoutUrl }` |
| GET | `/api/agendamentos/:codigo` | Consulta por código |
| POST | `/api/cliente/agendamentos` | Área do Cliente `{ email, telefone }` |
| POST | `/api/pagamentos/:codigo/checkout` | Link de pagamento do sinal |
| POST | `/api/pagamentos/:codigo/simular` | Só no modo simulado |
| POST | `/api/pagamentos/:codigo/verificar` | Retorno do Mercado Pago `{ paymentId }` |
| POST | `/api/pagamentos/webhook/mercadopago` | Webhook do Mercado Pago |

### Painel (exige login)

| Método | Rota | Descrição |
| --- | --- | --- |
| POST | `/api/admin/login` · `/logout` | Sessão |
| GET | `/api/admin/me` | Usuário logado |
| GET | `/api/admin/resumo` | Números do dia/mês, agenda de hoje, pendências |
| GET | `/api/admin/agendamentos?de=&ate=&status=&busca=` | Lista com filtros |
| PATCH | `/api/admin/agendamentos/:id` | Muda status `{ status }` (respeita a máquina de estados) |
| POST | `/api/admin/agendamentos/:id/confirmar-sinal` | Confirmação manual do sinal |
| PATCH | `/api/admin/agendamentos/:id/notas` | Observações |
| GET/POST/PUT | `/api/admin/servicos[/:id]` | Serviços |
| GET/POST/DELETE | `/api/admin/usuarios[/:id]` | Usuários do painel |
| PUT | `/api/admin/senha` | Trocar a própria senha |
| GET/PUT | `/api/admin/configuracoes` | Dados da barbearia |

---

## Segurança

- **Senhas** com bcrypt (custo 12); comparação com hash "falso" quando o usuário não existe, para não revelar quais usuários existem pelo tempo de resposta.
- **Sessão** em JWT dentro de cookie `httpOnly` (JS não lê → protege de roubo via XSS) e `SameSite=Strict` (protege de CSRF). O usuário é conferido no banco a cada requisição: excluí-lo derruba a sessão na hora.
- **SQL injection**: só consultas parametrizadas.
- **XSS**: o frontend monta o DOM com `textContent` (helper `h()` em `public/js/common.js`), nunca `innerHTML` com dados do usuário; **Content-Security-Policy** só permite scripts do próprio site.
- **Rate limit** no login (10/15 min), na criação de agendamentos (10/h) e na consulta da Área do Cliente (20/15 min).
- **Webhook**: não confiamos no corpo da notificação; consultamos o pagamento na API do Mercado Pago e conferimos `external_reference` e valor.
- Corpo JSON limitado a 20 KB; cabeçalhos de segurança via Helmet.

## Testes

```bash
npm test
```

20 testes (unitários + integração HTTP) com banco em memória cobrindo: cálculo do sinal, validações, disponibilidade e capacidade, expiração da reserva, pagamento atrasado, idempotência, fluxo completo cliente → pagamento → Área do Cliente, painel (login, permissões, transições de status, serviços, usuários, configurações) e o fluxo do Mercado Pago com uma API falsa (checkout com 50%, webhook, pagamento de outro agendamento sendo recusado).

## Deploy

Qualquer serviço que rode Node 22+ serve (Render, Railway, Fly.io, VPS). Pontos de atenção:

- `NODE_ENV=production`, `JWT_SECRET` forte, `PUBLIC_URL` com **https** e `TRUST_PROXY=1` se houver proxy na frente.
- **O SQLite é um arquivo**: use um **disco persistente** (em planos gratuitos o disco costuma ser apagado a cada deploy — você perderia os agendamentos). Aponte `DB_FILE` para o disco persistente.
- Faça backup do arquivo `.db` periodicamente.

## GitHub Pages (modo demonstração)

O GitHub Pages **só hospeda arquivos estáticos** — não executa Node.js. Por isso a versão publicada lá é uma **demonstração**:

```mermaid
flowchart LR
    subgraph Servidor["npm start (produção)"]
      F1[Frontend] -->|fetch /api| B[Backend Node + SQLite]
    end
    subgraph Pages["GitHub Pages (demo)"]
      F2[Mesmo frontend] -->|api&#40;&#41;| D[demo-api.js<br/>localStorage]
    end
```

- O frontend é o mesmo. A única diferença é `js/env.js`: com `DEMO = true`, a função `api()` de `common.js` deixa de chamar o servidor e passa a chamar `js/demo-api.js`, que implementa **as mesmas rotas e respostas** da API Node guardando os dados no `localStorage`.
- Cada visitante vê só os próprios dados; nada é cobrado; a senha do painel (`admin` / `demo1234`) aparece na tela de login. Uma faixa no topo avisa que é demonstração e tem o botão **Reiniciar demo**.
- O site usa **caminhos relativos** (e `siteUrl()` no JS, calculado com `import.meta.url`), então funciona tanto na raiz (`/`) do servidor Node quanto no subcaminho do Pages (`/my-projects-with-claude/barbearia-quero/`).
- As regras de negócio "de verdade", cobertas por testes, ficam em `src/lib/bookings.js`. O `demo-api.js` é um espelho simplificado: ao mudar uma regra, atualize os dois.

### Atualizar a demonstração

```bash
cd barbearia-quero
npm run build:pages     # regenera ../docs/ a partir de public/
git add ../docs && git commit -m "Atualiza demonstração do GitHub Pages"
git push
```

Não edite `docs/` à mão: ele é sobrescrito a cada build.

### Ativar o Pages (uma vez)

No GitHub: **Settings → Pages → Build and deployment → Source: _Deploy from a branch_** → escolha a branch e a pasta **`/docs`** → **Save**. Em 1–2 minutos o site fica em `https://<usuario>.github.io/my-projects-with-claude/barbearia-quero/`.

## Limitações e próximos passos

- **Reembolso** de sinal em cancelamento não é automático (fica a cargo da barbearia; o painel avisa).
- Sem envio de **e-mail/WhatsApp automático** de confirmação (boa evolução: e-mail via Resend/SES, ou WhatsApp Business API).
- Sem escolha de **barbeiro específico** — a agenda trabalha com "cadeiras simultâneas".
- Agendamento manual pelo painel (cliente que marcou por telefone) é um próximo passo natural.
