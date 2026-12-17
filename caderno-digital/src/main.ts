/**
 * Ponto de entrada: fontes manuscritas (subconjunto latino, empacotadas — funcionam offline),
 * estilos, armazenamento e a aplicação.
 */
import '@fontsource/caveat/latin-400.css';
import '@fontsource/caveat/latin-700.css';
import '@fontsource/patrick-hand/latin-400.css';
import '@fontsource/pacifico/latin-400.css';
import '@fontsource/special-elite/latin-400.css';
import './styles/app.css';
import { openRepository } from './storage/repository';
import { registerServiceWorker } from './platform';
import { App } from './ui/app';

async function boot(): Promise<void> {
  const root = document.getElementById('app')!;
  try {
    const repo = await openRepository();
    await new App(root, repo).start();
  } catch (e) {
    console.error(e);
    const msg = document.createElement('div');
    msg.className = 'boot';
    msg.innerHTML = '<p><strong>Não foi possível abrir o caderno.</strong></p><p></p><button class="btn primary" type="button">Tentar de novo</button>';
    msg.querySelector('p:nth-child(2)')!.textContent = (e as Error)?.message ?? String(e);
    msg.querySelector('button')!.addEventListener('click', () => location.reload());
    root.replaceChildren(msg);
  }
  registerServiceWorker();
}

void boot();
