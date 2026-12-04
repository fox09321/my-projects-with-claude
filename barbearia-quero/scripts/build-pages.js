'use strict';

/**
 * Gera a versão estática do site para o GitHub Pages, na pasta docs/ da raiz
 * do repositório (o Pages publica a partir de "/docs" de uma branch):
 *
 *   docs/barbearia-quero/   cópia de public/ com o modo demonstração ligado
 *                           (o Pages não roda Node, então a API é simulada no navegador)
 *   docs/index.html         redireciona para barbearia-quero/
 *   docs/404.html           página de erro com os caminhos do Pages
 *   docs/.nojekyll          publica os arquivos como estão, sem processar com Jekyll
 *
 * Uso:
 *   npm run build:pages
 *   npm run build:pages -- --base=/outro-repositorio/
 *
 * O --base é o caminho do site no Pages: https://USUARIO.github.io/<base>.
 */

const fs = require('node:fs');
const path = require('node:path');

const PROJECT_DIR = path.resolve(__dirname, '..'); // barbearia-quero/
const REPO_DIR = path.resolve(PROJECT_DIR, '..');
const OUT_DIR = path.join(REPO_DIR, 'docs');
const SITE_NAME = 'barbearia-quero';
const SITE_DIR = path.join(OUT_DIR, SITE_NAME);
const PUBLIC_DIR = path.join(PROJECT_DIR, 'public');
const GENERATED = '<!-- gerado por barbearia-quero/scripts/build-pages.js: não edite à mão -->';

const baseArg = process.argv.find((arg) => arg.startsWith('--base='));
let base = baseArg ? baseArg.slice('--base='.length) : '/my-projects-with-claude/';
base = `/${base.replace(/^\/+|\/+$/g, '')}/`.replace(/^\/\/$/, '/');
const sitePrefix = `${base}${SITE_NAME}/`;

/** Escreve um arquivo da raiz de docs/ só se ele não existir ou tiver sido gerado por este script. */
function writeOwnedFile(file, content) {
  if (fs.existsSync(file) && !fs.readFileSync(file, 'utf8').includes(GENERATED)) {
    console.warn(`  ! ${path.relative(REPO_DIR, file)} foi editado à mão — mantido sem alterações.`);
    return;
  }
  fs.writeFileSync(file, content);
}

// 1. Copia o site (só a pasta que este script controla é apagada antes).
if (!SITE_DIR.startsWith(OUT_DIR + path.sep)) throw new Error('Caminho de saída inesperado.');
fs.rmSync(SITE_DIR, { recursive: true, force: true });
fs.mkdirSync(OUT_DIR, { recursive: true });
fs.cpSync(PUBLIC_DIR, SITE_DIR, { recursive: true });

// 2. Liga o modo demonstração.
fs.writeFileSync(
  path.join(SITE_DIR, 'js', 'env.js'),
  [
    '// Gerado por scripts/build-pages.js para o GitHub Pages (sem servidor Node).',
    '// A API roda simulada no navegador: veja js/demo-api.js.',
    'export const DEMO = true;',
    '',
  ].join('\n'),
);

// 3. Página 404: o Pages usa a docs/404.html para QUALQUER caminho inexistente,
//    então ela precisa de caminhos absolutos apontando para dentro do site.
const notFound = fs
  .readFileSync(path.join(PUBLIC_DIR, '404.html'), 'utf8')
  .replace(/(href|src)="\/(?!\/)/g, `$1="${sitePrefix}`)
  .replace('<!doctype html>', `<!doctype html>\n${GENERATED}`);
fs.rmSync(path.join(SITE_DIR, '404.html'));
writeOwnedFile(path.join(OUT_DIR, '404.html'), notFound);

// 4. Raiz do Pages: redireciona para o site da barbearia.
writeOwnedFile(
  path.join(OUT_DIR, 'index.html'),
  `<!doctype html>
${GENERATED}
<html lang="pt-BR">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <meta http-equiv="refresh" content="0; url=${SITE_NAME}/" />
    <link rel="canonical" href="${SITE_NAME}/" />
    <title>Barbearia Quero</title>
  </head>
  <body>
    <p><a href="${SITE_NAME}/">Ir para o site da Barbearia Quero</a></p>
  </body>
</html>
`,
);

// 5. Sem Jekyll: os arquivos são publicados exatamente como estão.
fs.writeFileSync(path.join(OUT_DIR, '.nojekyll'), '');

const count = fs.readdirSync(SITE_DIR, { recursive: true }).length;
console.log(`Site estático gerado em ${path.relative(REPO_DIR, OUT_DIR)}/ (${count} itens).`);
console.log(`Endereço no Pages: https://<usuario>.github.io${sitePrefix}`);
