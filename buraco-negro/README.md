# Buraco Negro — simulador de Kerr em WebGL2

![Buraco negro de Kerr com a = 0,9 visto quase de lado](docs/hero.jpg)

Simulador interativo de um **buraco negro em rotação (métrica de Kerr)**. Cada pixel é um raio
de luz integrado para trás no tempo ao longo da **geodésica nula exata**. O disco de acreção
segue o modelo relativístico de **Novikov–Thorne**, e cor e brilho vêm do espectro de Planck
visto com o **redshift exato** (Doppler + gravitacional + arrasto de referenciais).

Há duas versões, geradas a partir do mesmo motor:

| Arquivo | Para quê |
|---|---|
| [`../Buraco Negro 3D.html`](../Buraco%20Negro%203D.html) | computador: painel lateral, atalhos de teclado, painel de dados |
| [`../Buraco Negro Mobile.html`](../Buraco%20Negro%20Mobile.html) | celular: toque, pinça, giroscópio, folha deslizante, compartilhar imagem |

Os dois são **arquivos únicos e autocontidos**: abrem com duplo clique, sem servidor e sem internet.

---

## Como abrir

- **Computador:** dê duplo clique em `Buraco Negro 3D.html`. Funciona em Chrome, Edge, Firefox e Safari 15+.
- **Celular:** o jeito mais simples é publicar o repositório no **GitHub Pages**
  (*Settings → Pages → Branch*) e abrir `…/Buraco%20Negro%20Mobile.html`. O **giroscópio exige
  HTTPS**, então ele não funciona com o arquivo aberto localmente (`file://`); o resto funciona.
  Também dá para mandar o `.html` para o celular e abrir no navegador.
- Requisito: **WebGL2**, presente em praticamente todo aparelho desde 2021 (iOS 15+).
  Sem render targets em ponto flutuante, o app entra num modo de compatibilidade, sem HDR nem refinamento.

### Controles

| Computador | Celular | Ação |
|---|---|---|
| arrastar | 1 dedo | orbitar (com inércia) |
| roda / `+` `−` | pinça | aproximar / afastar |
| duplo clique / `R` | toque duplo | restaurar a vista |
| `←` `→` `↑` `↓` / `WASD` | botão **Inclinar** | orbitar (teclado / giroscópio) |
| `Espaço` | **Animar** | pausar / retomar o disco |
| `1`…`0` | **Cenários** | cenários prontos |
| `G` · `O` · `I` | | grade celeste · sombra teórica · dados físicos |
| `P` · `F` · `H` · `?` | 📷 · ⛶ · ? | salvar PNG · tela cheia · ocultar interface · ajuda |
| `Shift`+`P` | | **foto 4K** com 16 amostras por pixel (renderizada fora da tela, com progresso) |
| `T` | **Cenários → Tour guiado** | **tour guiado** em 8 passos pela física (`Esc` encerra) |

O estado completo vai para a URL (`#spin=0.95&elev=4…`). O botão 🔗 copia um link que reproduz exatamente a mesma vista.

**Tour guiado.** Oito passos contam a história da física: a sombra de Schwarzschild e sua
previsão analítica, a lente gravitacional sobre a grade celeste, as imagens do disco por cima e
por baixo, a rotação de Kerr (sombra em "D"), Doppler e beaming no mapa de redshift, a vista de
M87*, a aberração relativística da câmera em órbita e os números do painel de dados. Cada passo
leva a cena até lá com uma transição suave: a sombra se deforma continuamente quando o spin muda.

![Interface desktop com o painel de dados físicos e o diagrama de trajetórias](docs/interface-desktop.jpg)

![Versão para celular: vista principal e painel de dados](docs/mobile.jpg)

---

## O que mudou em relação à versão anterior

| | Antes | Agora |
|---|---|---|
| Geodésicas | Schwarzschild no plano + "torção" ad hoc imitando Lense–Thirring | **Kerr exato** (Hamiltoniano completo, constante de Carter) |
| Integração | RK4 com passo fixo em φ, até 900 passos | RK4 adaptativo no tempo de Mino, ~100–300 passos |
| Redshift | gravitacional de Schwarzschild × Doppler especial | **g = E_obs/E_em exato** para órbitas de Kerr e gás em queda |
| Perfil do disco | T ∝ r^−3/4 | **Novikov–Thorne** (Page–Thorne), validado contra a integral |
| Cor | ajuste empírico (Tanner Helland) | **Planck × CIE 1931 → sRGB** |
| Câmera | estática, sem aberração | observador **ZAMO**, opcionalmente em movimento (aberração relativística) |
| Imagem | LDR, Reinhard, sem anti-aliasing | HDR, bloom em mips, **AgX**/ACES, refinamento progressivo com jitter |
| Desempenho | quadro inteiro bloqueante (`gl.finish`) | resolução dinâmica, tiles, **cache de geodésicas** para animar |
| Céu | pontos por hash (cintilavam) | estrelas com PSF e temperatura, **Via Láctea** procedural, grade celeste |
| Extras | — | tour guiado, sombra teórica, dados físicos em SI, diagrama de trajetórias, modos de diagnóstico, 10 cenários com transições suaves, foto 4K |
| Celular | — | versão dedicada |
| Testes | — | **31 testes**: física, aplicação, GPU × CPU pixel a pixel (céu e disco), cache, navegador (desktop, mobile, giroscópio, foto, tour e perda de contexto) |

---

## A física

Unidades geométricas: `G = c = M = 1`. Distâncias em `M = GM/c²` e tempos em `GM/c³`.
O spin `a = J/(Mc)` tem sinal: com `a > 0` o buraco gira no mesmo sentido do disco, e com `a < 0` o disco é retrógrado.

### Geodésicas nulas

Com energia no infinito `E = −p_t = 1`, momento angular axial `b = p_φ` e constante de Carter
`Q = p_θ² + cos²θ (b²/sin²θ − a²)`, o vínculo `g^{μν}p_μp_ν = 0` separa em

```
(Δ p_r)² = R(r) = (r² + a² − ab)² − Δ [Q + (b − a)²],      Δ = r² − 2r + a²
```

No **tempo de Mino** σ (`dλ = Σ dσ`, `Σ = r² + a²cos²θ`) as equações radial e polar
**desacoplam**. Para a parte polar usamos `u = cos θ`, o que transforma a equação num
oscilador anarmônico **sem singularidade nos polos**:

```
dr/dσ   = Δ p_r
dp_r/dσ = −(r − 1)(p_r² + P²/Δ²) + 2rP/Δ,          P = r² + a² − ab
du/dσ   = w
dw/dσ   = −(Q + b² − a²) u − 2a² u³
dφ/dσ   = b/(1 − u²) − a + aP/Δ
dt/dσ   = a(b − a(1 − u²)) + (r² + a²) P/Δ
```

Detalhes de implementação que importam (e que os testes pegaram):

- **Passo adaptativo**: limita a variação de `ln r`, da fase do oscilador em `u` e do giro em φ por passo, e nunca anda mais que metade da distância restante até o horizonte.
- **Passagem pelo polo**: quando o raio passa perto do eixo (`b ≈ 0`), φ gira ~π numa escala angular menor que qualquer passo. Dentro de um capuz polar (`sin θ < 0,03`) esse giro é calculado **analiticamente**: perto do polo a trajetória é quase reta e o ângulo varrido é `χ(s) = arccos(d/s)`, com `d = |b|/√(Q + b² + a²)`.
- **Raio de escape**: em Boyer–Lindquist, a direção da velocidade coordenada já incorpora quase toda a curvatura (o que falta até o infinito é O(M b³/r⁴)). Uma "correção de deflexão residual" de campo fraco, O(M b/r²), *piorou* o resultado, porque vale para coordenadas euclidianas. A integração para em `max(2 r_câmera, 80 M)`, com erro mediano de 0,007° (p99 0,02°).
- **Condição inicial consistente na GPU**: `sin`/`cos` de GPU podem ter erro ~10⁻⁴, e se `sin² + cos² ≠ 1` o oscilador nasce com "energia" errada (isso criava uma costura vertical na imagem). Por isso `cos θ₀`/`sin θ₀` vêm do JS em precisão dupla e `w₀ = −sinal(p_θ)·√U(u₀)` sai do próprio vínculo.

A câmera é um observador **ZAMO** (momento angular nulo). A direção local `n` de cada pixel vira
momentos por `E_F = 1/(α + ωϖ n_φ)`, `p_r = E_F ρ n_r/√Δ`, `p_θ = E_F ρ n_θ`, `b = E_F ϖ n_φ`
(James et al. 2015). Com velocidade própria, aplica-se antes um boost de Lorentz, o que produz aberração.

### O disco

Gás em órbita circular de Kerr: `Ω = 1/(r^{3/2} + a)`, `u^t = (r^{3/2} + a)/[r^{3/4}√(r^{3/2} − 3r^{1/2} + 2a)]`.
O fator espectral é exato e inclui tudo de uma vez:

```
g = ν_obs/ν_em = E_câmera / (−p·u_gás) = E_câmera / [u^t (1 − Ω b)]
```

Dentro do ISCO o gás mergulha numa geodésica com `E` e `L` do ISCO, e o redshift usa a quadrivelocidade
completa, inclusive `u^r`. Os interruptores "Doppler" e "gravitacional" separam `g` usando o ZAMO no
ponto de emissão.

O fluxo é o de **Novikov–Thorne** em forma fechada (Page & Thorne 1974):

```
F(r) = (3Ṁ / 8πM²) · B(x) / [x⁴(x³ − 3x + 2a)],    x = √r
B(x) = x − x₀ − (3/2)a ln(x/x₀) − Σᵢ 3(xᵢ − a)²/[xᵢ(xᵢ − xⱼ)(xᵢ − xₖ)] · ln[(x − xᵢ)/(x₀ − xᵢ)]
```

com `T ∝ F^{1/4}`. Como `I_ν/ν³` é invariante, um corpo negro a `T` visto com fator `g` é
**exatamente** um corpo negro a `g·T`. A cor vem de uma tabela pré-calculada integrando
Planck × funções CIE 1931 (aprox. de Wyman, Sloan & Shirley 2013) → sRGB linear. Por isso o
brilho visível cresce exponencialmente com `g` em discos frios (regime de Wien) e só
linearmente em discos muito quentes (Rayleigh–Jeans).

O tempo de viagem da luz (`dt/dσ`) é integrado junto, então cada parte do disco aparece no
instante em que emitiu a luz, com o atraso de Shapiro incluído. Isso fica visível com o **ponto
quente** opcional, uma mancha em órbita kepleriana como os flares de Sagitário A* observados pelo
GRAVITY em 2018: a imagem primária e a secundária mostram fases diferentes da órbita, e o
Doppler faz o ponto brilhar quando vem em nossa direção. A turbulência é um ruído periódico em
`(ln r, φ_comóvel)`, animado com um *flow map* de duas fases que segue `Ω(r)` sem enrolar indefinidamente.

### Sombra teórica

O contorno tracejado (tecla `O`) é calculado **analiticamente**. Para cada órbita esférica de fótons de raio `r_p`
(Bardeen 1973), `ξ = [(r² − a²) − rΔ]/[a(r − 1)]` e `η = r³[4Δ − r(r − 1)²]/[a²(r − 1)²]`.
O fóton com essas constantes é projetado no referencial da câmera. O resultado é exato a
distância finita e independe do integrador, por isso serve de validação visual.

### Dados físicos

O painel converte tudo para o SI na massa e na distância escolhidas: horizontes, ergosfera, ISCO,
órbitas de fótons, eficiência `η = 1 − E_ISCO`, energia rotacional extraível (`1 − M_irr/M`),
`Ω_H`, temperatura de Hawking, entropia de Bekenstein–Hawking, temperatura máxima física do disco
para a fração de Eddington dada e **tamanho angular da sombra** visto da Terra. Para M87*
(6,5×10⁹ M☉ a 16,8 Mpc) dá ~40 μas, compatível com os ~42 μas do EHT.

![Diagnósticos: mapa de redshift, ordem da imagem e lente sobre a grade com a sombra teórica](docs/diagnosticos.jpg)

---

## Validação

```bash
npm test          # física e camada de aplicação (Node puro, < 1 s)
npm run test:gpu  # GPU × CPU, cache e navegador (requer Playwright + Chromium)
npm run test:all  # tudo
```

| Teste | O que garante |
|---|---|
| raios característicos, eficiência | ISCO = 6M (a=0), 1,237M (a=0,998), 9M (retrógrado); η = 5,72% e 32,1% |
| órbitas circulares | `u·u = −1` e `E = −u_t`, `L = u_φ` coerentes para spins de −0,95 a 0,998; `g = √(1 − 3M/r)` para b = 0 |
| Novikov–Thorne | forma fechada = **integral de Page–Thorne** calculada numericamente (razão 1,000000) |
| vínculos e Carter | `(Δp_r)² − R` e `w² − U(u)` ficam em ~10⁻⁷ ao longo da integração |
| Schwarzschild × Binet | deflexão igual à equação `u'' = −u + 3u²` integrada de forma independente |
| **sombra** | raios 1% dentro do contorno analítico são capturados e 1% fora escapam (6 configurações, incl. câmera a 2° do polo e a 0,4c) |
| sombra a distância finita | `sen α = 3√3 √(1 − 2/r)/r` |
| passagem pelo polo | grande círculo preservado e direção contínua através de `b = 0` |
| grandezas em SI | T_Hawking(1 M☉) = 6,17×10⁻⁸ K, L_Edd, sombra de M87* |
| cor | 6504 K ≈ branco, luminância ∝ T no regime de Rayleigh–Jeans |
| aplicação | esquema de parâmetros consistente, cenários válidos, escala log inversível, formatação pt-BR, uniformes finitos em todos os cenários × qualidades |
| **GPU × CPU** | o shader (float32) concorda com o integrador JS (float64) **pixel a pixel**: mediana 0,004°, zero divergências de captura em 30 720 pixels |
| **GPU × CPU no disco** | raio do cruzamento e **fator de redshift g** do shader = `Kerr.diskRedshift` independente em JS: mediana ~10⁻⁷ (limite do float32), inclusive no gás em queda e com câmera em movimento |
| cache × traçado | re-sombrear o G-buffer reproduz o traçado completo (diferença média < 0,1%) |
| navegador | as duas versões carregam sem erros, refinam, respondem a arrastar/roda/teclado/**pinça multitoque** e rodam todos os cenários; a foto em alta resolução gera o PNG certo; o tour avança e fecha; após **perder e recuperar o contexto WebGL** o app volta a desenhar sozinho; o **giroscópio** (eventos sintéticos, com permissão como no iOS) orbita a câmera |

---

## Arquitetura

```
buraco-negro/
├── build.mjs                 build sem dependências → dois HTML autocontidos
├── src/
│   ├── physics/
│   │   ├── kerr.js           física de Kerr + integrador de referência (usado nos testes)
│   │   └── color.js          Planck × CIE 1931 → tabela de cor
│   ├── render/
│   │   ├── renderer.js       pipeline WebGL2
│   │   └── shaders/          trace (geodésicas), shade (cache), common, bloom, composite
│   ├── app/
│   │   ├── params.js         esquema declarativo de TODOS os parâmetros
│   │   ├── presets.js        cenários
│   │   ├── scene.js          parâmetros → uniformes (física por quadro em JS)
│   │   └── controller.js     estado, entrada, laço, URL, sombra teórica
│   └── ui/
│       ├── common/           CSS base, controles, ícones, painel de dados, diagrama
│       ├── desktop/          template, CSS e lógica do desktop
│       └── mobile/           template, CSS e lógica do celular
├── tests/                    node:test (física, GPU × CPU, navegador)
└── docs/                     imagens deste README
```

```mermaid
flowchart LR
  P[params.js<br/>esquema] --> UI[UI desktop / mobile]
  UI -->|app.set| C[controller.js]
  C --> S[scene.js<br/>Kerr: ZAMO, ISCO, NT]
  S -->|uniformes| R[renderer.js]
  R --> T{mudou a<br/>geometria?}
  T -->|sim| TR[trace.frag<br/>geodésicas]
  T -->|só emissão| SH[shade.frag<br/>cache G-buffer]
  TR --> B[bloom] --> CP[composite<br/>AgX · bicúbico] --> TELA((tela))
  SH --> B
```

Decisões de projeto:

- **Uma fonte, dois alvos.** Física, shaders, renderer e controlador são compartilhados; só a interface muda. O `build.mjs` concatena tudo num IIFE e embute shaders e CSS, gerando arquivos que abrem com duplo clique.
- **Parâmetros declarativos.** Cada controle é descrito uma vez em `params.js` (faixa, escala log, formatação, ajuda, o que afeta). As duas UIs, a serialização na URL e a decisão de re-traçar ou só recompor saem desse esquema.
- **Física em JS, números no shader.** Tudo que é por quadro (referencial ZAMO, ISCO, coeficientes de Novikov–Thorne) é calculado em JS com precisão dupla. O shader só integra.
- **Estratégia de desempenho do renderer:**
  - *Interativo*: quadro inteiro em resolução dinâmica, ajustada pelo tempo de quadro medido, com ampliação Catmull-Rom.
  - *Refinamento*: parado, acumula N amostras com jitter de Halton por blending de hardware (`CONSTANT_ALPHA = 1/(n+1)`), em tiles para nunca acionar o watchdog da GPU no celular. Depois **para de renderizar**, o que economiza bateria.
  - *Cache de geodésicas*: com a câmera parada, as geodésicas não mudam. Um traçado com MRT grava os dois primeiros cruzamentos do disco e o céu, e a animação, assim como os ajustes de temperatura, turbulência e opacidade, só re-sombreia em resolução cheia.
  - Mudanças de pós-processamento (exposição, bloom, tone mapping) só recompõem a imagem.
  - *Adaptação*: se nem a resolução mínima alcança o tempo de quadro, a qualidade desce um nível sozinha; refinamento e cache têm teto de pixels (monitores 4K, celulares).
  - *Foto*: 4K fora da tela, em tiles com orçamento de tempo (a página não trava), composta num alvo RGBA8 e lida com `readPixels`.
- **Abertura rápida:** a tabela de cor (Planck × CIE) é pré-calculada no build e embutida em base64, e os shaders do cache compilam só depois da primeira imagem (inicialização do renderer: 143 ms → 31 ms).
- **Medir antes de otimizar:** o céu custa só ~6% do shader e a integração domina. As tolerâncias de passo foram calibradas comparando imagens: −26% de tempo com diferença de ~10⁻⁵ na luminância.
- **Robustez:** a perda de contexto WebGL (comum no celular) é recuperada sozinha (e testada), a compilação de shaders é assíncrona (`KHR_parallel_shader_compile`), há fallback sem float e as pausas usam `visibilitychange`.

## Desenvolvimento

```bash
cd buraco-negro
npm run build     # gera ../Buraco Negro 3D.html e ../Buraco Negro Mobile.html
npm run watch     # refaz ao salvar
npm test
```

Edite os fontes em `src/`. Os dois `.html` na raiz são **gerados** e trazem um aviso no topo.
Para os testes de navegador: `npm i -D playwright && npx playwright install chromium`.

## Limitações

- Disco geometricamente fino e opticamente espesso: sem transporte radiativo volumétrico, coroa, jatos ou polarização.
- A turbulência e a emissão do gás em queda são artísticas; a dinâmica e o redshift são exatos.
- A velocidade "de Kepler" da câmera usa a fórmula equatorial, então fora do plano é aproximação.
- Cores abaixo de ~2000 K saem do gamut sRGB e são cortadas.
- O cache guarda só duas camadas do disco: uma terceira, visível em regiões semitransparentes, aparece só no traçado completo.

## Referências

- J. M. Bardeen, W. H. Press, S. A. Teukolsky (1972), *Rotating black holes: locally nonrotating frames…*, ApJ 178, 347.
- J. M. Bardeen (1973), *Timelike and null geodesics in the Kerr metric*, em *Black Holes* (Les Houches).
- D. N. Page, K. S. Thorne (1974), *Disk-accretion onto a black hole*, ApJ 191, 499.
- Y. Mino (2003), *Perturbative approach to an orbital evolution around a supermassive black hole*, PRD 67, 084027.
- O. James, E. von Tunzelmann, P. Franklin, K. S. Thorne (2015), *Gravitational lensing by spinning black holes in astrophysics, and in the movie Interstellar*, CQG 32, 065001.
- A. Chael, M. D. Johnson, A. Lupsasca (2021), *Observing the inner shadow of a black hole*, ApJ 918, 6.
- C. Wyman, P.-P. Sloan, P. Shirley (2013), *Simple analytic approximations to the CIE XYZ color matching functions*, JCGT 2(2).
- Event Horizon Telescope Collaboration (2019), *First M87 EHT results. I*, ApJL 875, L1.
