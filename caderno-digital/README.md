# Caderno Digital

Caderno digital para **celular, tablet e notebook**, feito como **PWA** (Progressive Web App): instala como
aplicativo, abre em tela cheia, **funciona offline** e guarda tudo **no próprio aparelho** (sem conta, sem servidor).

Escreva à mão com o dedo ou com a caneta (com **pressão**), digite pelo teclado, cole imagens da galeria,
crie **stickers com as suas fotos** e personalize o papel (pautado, quadriculado, pontilhado, milimetrado, planner…).

---

## Funcionalidades

### Escrever e desenhar
- **8 pontas de caneta**: esferográfica, tinteiro, pincel, lápis, giz de cera, marcador, caligrafia e neon.
- **Pressão real** da caneta (Apple Pencil, S Pen, canetas Wacom/USI) com curva ajustável; sem caneta, a espessura
  varia com a velocidade (pressão simulada).
- **Estabilização do traço** (streamline), **pontas afinadas** e opacidade por caneta.
- **Segurar para linha reta**: pare a caneta ~0,6 s no fim do traço e ele vira uma reta (com ímã de 45°).
- **Marca-texto** translúcido (modo "reto" para grifar) que não escurece o texto embaixo (`multiply`).
- **Borracha** parcial (corta o traço) ou de traço inteiro, com opção "só marca-texto";
  o **botão lateral da caneta** apaga sem trocar de ferramenta.
- **Formas**: linha, seta, seta dupla, retângulo, arredondado, elipse, triângulo, losango, estrela, hexágono,
  coração e balão de fala — com contorno contínuo/tracejado/pontilhado e preenchimento.
- **Simetria** (espelho vertical, horizontal ou nos dois eixos), **laser** para apresentar e **conta-gotas**.

### Texto pelo teclado
- 7 fontes (inclui manuscrita, letra de forma, cursiva e máquina de escrever), tamanho, **negrito**, *itálico*,
  sublinhado, tachado, alinhamento, cor e **fundo de post-it**.

### Imagens e stickers
- **Galeria ou arquivos**, **câmera**, **colar** (Ctrl+V) e **arrastar e soltar**; também recebe imagens pelo
  menu **Compartilhar** do celular (Web Share Target) quando instalado.
- **Criador de stickers**: recorte em formato (círculo, arredondado, coração, estrela, hexágono, selo), **laço livre**
  ou **varinha mágica** (com "remover fundo automático"), papel branco → transparente, **contorno** colorido,
  sombra e bordas suaves. Os stickers ficam guardados em **"Meus stickers"**.
- Stickers prontos: **emojis**, **etiquetas** (IMPORTANTE, REVISAR, PROVA…) e **fitas washi**.
- Qualquer seleção pode virar sticker.

### Papel e organização
- Padrões: liso, pautado, quadriculado, pontilhado, milimetrado, isométrico, hexagonal, pauta musical,
  Cornell, caligrafia, lista de tarefas, planner semanal e calendário — com cor do papel, cor/espaçamento/espessura
  das linhas, margem e **foto como fundo** (cobrir, caber, esticar ou repetir).
- Modelos prontos (Clássico, Lousa, Noite, Kraft, Planner…) e aplicação na página, na seção ou no caderno todo.
- **Biblioteca** com capas personalizáveis, pastas, favoritos, busca, ordenação e lixeira (com desfazer).
- **Seções coloridas** (matérias), **marcadores** de página, painel de páginas com miniaturas,
  **arrastar para reordenar** e **busca no texto** das páginas.
- Seleção por laço ou retângulo: mover, redimensionar, girar, espelhar, alinhar/distribuir, recolorir,
  trazer para frente, duplicar, copiar/colar entre páginas e cadernos.
- **Desfazer/refazer** de até 300 passos por caderno aberto (Ctrl+Z, ou toque com 2/3 dedos).

### Personalização
- Tema claro/escuro/sistema, **cor de destaque**, cor da mesa, posição da barra (topo/embaixo/automática),
  modo caneta (o dedo só navega), sensibilidade da pressão, suavização, gestos e qualidade das imagens.

### Exportar e guardar
- **PDF** do caderno inteiro, **PNG** da página e **backup** `.caderno.json` (inclui as imagens) para levar a
  outro aparelho — importação pela biblioteca.
- Salvamento automático no **IndexedDB**; em Configurações → "Proteger meus dados" o app pede armazenamento
  persistente, para o navegador não apagar as notas quando faltar espaço.

---

## Como rodar

Requisitos: **Node.js 20.19+ ou 22.12+** (exigência do Vite 7).

```bash
cd caderno-digital
npm install
npm run dev        # servidor de desenvolvimento (abre na rede local: teste no celular pelo IP do PC)
npm run build      # checagem de tipos (tsc) + build de produção em dist/
npm run preview    # serve o build de produção (com service worker / offline)
npm test           # testes unitários (Vitest)
```

> Para instalar como aplicativo no celular/tablet é preciso **HTTPS** (ou `localhost`). Publique a pasta `dist/`
> em qualquer hospedagem estática (GitHub Pages, Netlify, Vercel, Cloudflare Pages…) e use
> **"Adicionar à tela inicial"** (iOS/iPadOS: Safari → Compartilhar; Android/Chrome/Edge: menu → Instalar app).

### Atalhos de teclado (notebook / tablet com teclado)

| Tecla | Ação |
| --- | --- |
| `P` `M` `E` | Caneta, marca-texto, borracha |
| `S` `T` `F` | Seleção, texto, formas |
| `H` `L` `D` | Mão, laser, conta-gotas |
| `[` `]` | Diminuir / aumentar espessura |
| `Ctrl+Z` · `Ctrl+Shift+Z` / `Ctrl+Y` | Desfazer · refazer |
| `Ctrl+C` / `X` / `V` · `Ctrl+D` · `Ctrl+A` | Copiar/recortar/colar · duplicar · selecionar tudo |
| `Delete` · setas (+`Shift`) | Excluir · mover a seleção |
| `Ctrl+roda` / pinça · `Ctrl+0` | Zoom · ajustar à largura |
| `Espaço`+arrastar · `Shift` ao desenhar | Mover a folha · linha reta / proporção travada |
| `Page Up` / `Page Down` | Página anterior / próxima |

---

## Arquitetura

**TypeScript + Vite**, sem framework de UI: a parte pesada (desenho) é **Canvas 2D** com **Pointer Events**, e a
interface é DOM leve criado por funções utilitárias. Resultado: ~85 kB de JS (gzip), abertura instantânea e
latência baixa da caneta.

```
src/
├── core/       domínio puro (sem DOM), coberto por testes
│   ├── types.ts         modelo imutável: Notebook → Section → Page → PageElement (stroke/text/shape/image)
│   ├── stroke.ts        contorno do traço com pressão (polígono), caligrafia, pressão simulada
│   ├── eraser.ts        borracha parcial (interseção segmento × círculo, divide traços)
│   ├── history.ts       desfazer/refazer por comandos de snapshot (estado imutável ⇒ barato)
│   ├── text-layout.ts   quebra de linha e medição de texto
│   ├── shapes.ts        geometria das formas
│   ├── imageops.ts      varinha mágica (flood fill), remoção de fundo, contorno por transformada de distância
│   ├── pdf.ts           gerador de PDF mínimo (páginas JPEG)
│   └── backup.ts        validação e remapeamento de IDs do backup
├── render/     papel (padrões), cache de imagens, renderizador (Path2D + cache por identidade em WeakMap)
├── editor/     editor: câmera (zoom/pan), páginas em rolagem contínua, ferramentas e entrada
│   ├── input.ts         caneta × dedo × mouse, rejeição de palma, pinça, inércia, toques de 2/3 dedos
│   └── tools/           caneta/marca-texto, borracha, seleção, texto, formas, mão/laser/conta-gotas
├── storage/    repositório IndexedDB (com fallback em memória), assets por hash SHA-256, configurações
├── ui/         biblioteca, caderno, barra de ferramentas, painel de páginas, diálogos, stickers, exportação
├── platform.ts integração com o ambiente (service worker, salvar/compartilhar arquivos, Share Target)
└── main.ts     inicialização
```

Decisões principais:
- **Estado imutável + snapshots**: cada alteração cria novos objetos de página; o histórico guarda referências
  (não cópias profundas) e os caches de renderização (`Path2D`, layout de texto, miniaturas) são `WeakMap` pela
  identidade do objeto — o que não mudou não é recalculado.
- **Duas camadas de canvas**: a principal (conteúdo salvo, com *snapshot* para zoom/pan fluido) e a de sobreposição
  (traço ao vivo, seleção, laser), mantendo o traço em andamento a 60/120 Hz sem redesenhar a página.
- **Eventos coalescidos e previstos** (`getCoalescedEvents`/`getPredictedEvents`) para o traço acompanhar a caneta.
- **Assets endereçados por conteúdo** (SHA-256): a mesma imagem colada várias vezes é guardada uma única vez;
  limpeza de imagens sem uso nas Configurações.
- **Service worker** gerado no build (plugin do Vite): pré-cache dos arquivos, navegação *network-first* e
  recebimento de imagens do menu Compartilhar.

### Testes
- **Unitários (Vitest)**: geometria, cores, traço, borracha, histórico, layout de texto, operações de imagem, PDF e backup.
- **E2E (Playwright)** usados no desenvolvimento, em três perfis: notebook (mouse/teclado), celular (toque: desenhar
  com o dedo, pinça, 2 dedos = desfazer, gaveta de páginas) e tablet (caneta com pressão, rejeição de palma,
  botão lateral = borracha, segurar = linha reta).
