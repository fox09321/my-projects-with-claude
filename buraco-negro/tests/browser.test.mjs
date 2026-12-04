// Teste de fumaça dos arquivos gerados (desktop e mobile) num Chromium headless.
// Requer Playwright:  npm run build && npm run test:gpu
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import path from 'node:path';

let playwright = null;
try { playwright = await import('playwright'); } catch (_) {
  try { playwright = createRequire(import.meta.url)('playwright'); } catch (_) { /* ausente */ }
}
const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const url = (file, hash = '') => pathToFileURL(path.join(root, file)).href + (hash ? '#' + hash : '');
const skip = !playwright && 'playwright não instalado';

// Avisos de desempenho do driver (ex.: "GPU stall due to ReadPixels" do próprio screenshot) não são erros
const isRealError = m => !/GL Driver Message|GPU stall/i.test(m);

async function open(browser, file, hash, ctxOpts) {
  const ctx = await browser.newContext(ctxOpts);
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', e => errors.push('pageerror: ' + e.message));
  page.on('console', m => { if (m.type() === 'error' && isRealError(m.text())) errors.push(m.text()); });
  await page.goto(url(file, hash));
  await page.waitForSelector('#loading', { state: 'detached', timeout: 60000 });
  return { ctx, page, errors };
}

const statusText = page => page.evaluate(() => (document.querySelector('#hud-text') || document.querySelector('#chip')).textContent);
async function waitReady(page, ms = 60000) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    if (/pronto/i.test(await statusText(page))) return true;
    await page.waitForTimeout(300);
  }
  return false;
}
const hashParam = (page, k) => page.evaluate(k => new URLSearchParams(location.hash.slice(1)).get(k), k);
// O estado vai para a URL com debounce (e a inércia do arrasto o adia): espera a condição.
// Prazo folgado: com renderização por software (CI, headless) cada quadro pode levar segundos.
async function waitHash(page, k, pred, ms = 40000) {
  const t0 = Date.now();
  let v = null;
  while (Date.now() - t0 < ms) {
    v = await hashParam(page, k);
    if (pred(v)) return v;
    await page.waitForTimeout(250);
  }
  assert.fail(`parâmetro "${k}" na URL não atingiu o esperado (valor: ${v})`);
}

test('desktop: inicia, refina, responde a gestos e roda todos os cenários', { skip }, async () => {
  const browser = await playwright.chromium.launch();
  try {
    const { page, errors } = await open(browser, 'Buraco Negro 3D.html', 'quality=low&animate=0', { viewport: { width: 900, height: 560 } });
    assert.ok(await waitReady(page), 'refinamento não terminou: ' + await statusText(page));

    // arrastar orbita a câmera (o azimute vai para a URL)
    const box = await page.locator('#gl').boundingBox();
    await page.mouse.move(box.x + box.width * 0.7, box.y + box.height * 0.5);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width * 0.7 - 120, box.y + box.height * 0.5, { steps: 6 });
    await page.mouse.up();
    await waitHash(page, 'azim', v => Math.abs(Number(v)) > 5);

    // roda do mouse aproxima
    await page.mouse.wheel(0, -400);
    await waitHash(page, 'dist', v => v !== null && Number(v) < 32);

    // teclado: G alterna a grade
    await page.keyboard.press('g');
    await waitHash(page, 'sky', v => v === 'grid');

    // todos os cenários renderizam sem erro
    const n = await page.locator('.preset').count();
    for (let i = 0; i < n; i++) {
      await page.locator('.preset').nth(i).click();
      await page.waitForTimeout(350);
      assert.equal(await page.locator('.preset').nth(i).getAttribute('aria-pressed'), 'true');
    }
    // painel de dados
    await page.keyboard.press('i');
    await page.waitForSelector('#data:not([hidden]) .data-table');
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});

test('mobile: inicia no iPhone, folha deslizante, pinça e cenário', { skip }, async () => {
  const browser = await playwright.chromium.launch();
  try {
    const { page, errors, ctx } = await open(browser, 'Buraco Negro Mobile.html', 'animate=0', { ...playwright.devices['iPhone 13'] });
    assert.ok(await waitReady(page), 'refinamento não terminou: ' + await statusText(page));

    // abre os ajustes e muda de aba
    await page.click('[data-sheet="controls"]');
    await page.waitForSelector('#sheet.open');
    await page.click('.tab[data-group="disk"]');
    assert.equal(await page.locator('.group-pane[data-group="disk"]').isVisible(), true);
    await page.click('#sheet-close');

    // pinça com dois dedos (CDP) aproxima a câmera
    const cdp = await ctx.newCDPSession(page);
    const pt = (x, y, id) => ({ x, y, id, radiusX: 2, radiusY: 2, force: 1 });
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [pt(150, 420, 1), pt(240, 420, 2)] });
    for (let k = 1; k <= 6; k++) {
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [pt(150 - 12 * k, 420, 1), pt(240 + 12 * k, 420, 2)] });
    }
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await waitHash(page, 'dist', v => v !== null && Number(v) < 34);

    // cenário pela folha
    await page.click('[data-sheet="presets"]');
    await page.click('.preset-card[data-preset="cinema"]');
    await waitHash(page, 'profile', v => v === 'art');
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});

test('desktop: foto em alta resolução gera um PNG do tamanho pedido e o app continua', { skip }, async () => {
  const browser = await playwright.chromium.launch();
  try {
    const { page, errors } = await open(browser, 'Buraco Negro 3D.html', 'quality=low&animate=0',
      { viewport: { width: 800, height: 500 }, acceptDownloads: true });
    const download = page.waitForEvent('download', { timeout: 120000 });
    const info = await page.evaluate(() => window.blackHoleApp.photo({ longSide: 480, samples: 2 }));
    const d = await download;
    assert.equal(info.w, 480);
    assert.equal(info.h, 300);
    assert.match(d.suggestedFilename(), /^buraco-negro-480x300-.*\.png$/);
    assert.ok(info.bytes > 10000, 'PNG suspeitamente pequeno');
    // o laço normal volta a renderizar
    assert.ok(await waitReady(page), 'o app não voltou a refinar depois da foto');
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});

test('desktop: tour guiado avança, aplica a cena de cada passo e fecha com Esc', { skip }, async () => {
  const browser = await playwright.chromium.launch();
  try {
    const { page, errors } = await open(browser, 'Buraco Negro 3D.html', 'quality=low&animate=0', { viewport: { width: 1000, height: 640 } });
    await page.keyboard.press('t');
    await page.waitForSelector('.tour-card:not([hidden])');
    assert.match(await page.textContent('.tour-step'), /1 de 8/);
    await waitHash(page, 'spin', v => Number(v) === 0);           // passo 1: Schwarzschild
    await page.click('.tour-next');
    assert.match(await page.textContent('.tour-title'), /Lente/);
    await waitHash(page, 'sky', v => v === 'grid');               // passo 2: grade celeste
    await page.keyboard.press('Escape');
    await page.waitForSelector('.tour-card', { state: 'hidden' });
    assert.ok(await waitReady(page), 'não voltou a refinar depois do tour');
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});

test('perda e recuperação do contexto WebGL (comum no celular) voltam a renderizar', { skip }, async () => {
  const browser = await playwright.chromium.launch();
  try {
    const { page, errors } = await open(browser, 'Buraco Negro 3D.html', 'quality=low&animate=0', { viewport: { width: 640, height: 400 } });
    assert.ok(await waitReady(page));
    await page.evaluate(() => {
      const gl = document.getElementById('gl').getContext('webgl2');
      window.__lose = gl.getExtension('WEBGL_lose_context');
      window.__lose.loseContext();
    });
    await page.waitForFunction(() => window.blackHoleApp.renderer.lost === true);
    await page.evaluate(() => window.__lose.restoreContext());
    // sem nenhuma interação, o app deve recompilar e voltar a refinar sozinho
    await page.waitForFunction(() => window.blackHoleApp.renderer.ready === true, null, { timeout: 60000 });
    assert.ok(await waitReady(page), 'não voltou a renderizar depois de restaurar o contexto');
    // lê a imagem pelo caminho oficial de captura (com preserveDrawingBuffer: false, ler o
    // canvas WebGL numa tarefa posterior ao desenho devolveria um buffer vazio)
    const nonBlack = await page.evaluate(async () => {
      const blob = await window.blackHoleApp.renderer.capture();
      const bmp = await createImageBitmap(blob);
      const c = document.createElement('canvas'); c.width = 64; c.height = 40;
      const ctx = c.getContext('2d'); ctx.drawImage(bmp, 0, 0, 64, 40);
      const d = ctx.getImageData(0, 0, 64, 40).data; let n = 0;
      for (let i = 0; i < d.length; i += 4) if (d[i] + d[i + 1] + d[i + 2] > 60) n++;
      return n;
    });
    assert.ok(nonBlack > 50, 'a tela ficou preta depois da recuperação');
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});

test('mobile: modo giroscópio orbita a câmera ao inclinar o aparelho', { skip }, async () => {
  const browser = await playwright.chromium.launch();
  try {
    const { page, errors, ctx } = await open(browser, 'Buraco Negro Mobile.html', 'animate=0', { ...playwright.devices['iPhone 13'] });
    // como no iOS, o navegador pede permissão aos sensores (o usuário concede)
    await ctx.grantPermissions(['accelerometer', 'gyroscope']);
    const before = await page.evaluate(() => ({ az: window.blackHoleApp.get('azim'), el: window.blackHoleApp.get('elev') }));
    await page.tap('#btn-gyro');
    await page.waitForFunction(() => document.querySelector('#btn-gyro').getAttribute('aria-pressed') === 'true');
    // eventos sintéticos: primeiro calibra (posição de referência), depois inclina
    const send = (beta, gamma) => page.evaluate(([b, g]) =>
      window.dispatchEvent(new DeviceOrientationEvent('deviceorientation', { alpha: 0, beta: b, gamma: g })), [beta, gamma]);
    await send(40, 0);
    for (let k = 1; k <= 12; k++) await send(40 + k, 1.5 * k); // inclina para frente e para a direita
    const after = await page.evaluate(() => ({ az: window.blackHoleApp.get('azim'), el: window.blackHoleApp.get('elev') }));
    assert.equal(await page.getAttribute('#btn-gyro', 'aria-pressed'), 'true');
    assert.ok(after.az < before.az - 5, `inclinar para a direita deveria girar o azimute: ${before.az} → ${after.az}`);
    assert.ok(after.el > before.el + 3, `inclinar para frente deveria subir a elevação: ${before.el} → ${after.el}`);
    await page.tap('#btn-gyro'); // desliga
    assert.equal(await page.getAttribute('#btn-gyro', 'aria-pressed'), 'false');
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});
