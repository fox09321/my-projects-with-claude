import { ACCENT_COLORS } from '../core/color';
import { collectGarbage } from '../storage/repository';
import { settings, type PenMode, type Symmetry, type ThemeMode } from '../storage/settings';
import { hosted, isStandalone, requestPersistence, storageEstimate } from '../platform';
import type { App } from './app';
import { h, icon } from './dom';
import { openDialog, popover, toast } from './overlay';
import { section, seg, slider, swatches, toggle } from './controls';
import { colorButton, colorPicker } from './color-picker';
import { createWelcomeNotebook } from './welcome';

const DESK_COLORS = ['#0f1115', '#1c2230', '#2b2f36', '#20352b', '#3a2f2a', '#e7e4dc', '#d9d4c7', '#cfd8e3', '#e9e0f5', '#f3e6d8'];

const fmtBytes = (n: number) => (n < 1024 * 1024 ? `${Math.max(1, Math.round(n / 1024))} KB` : n < 1024 ** 3 ? `${(n / 1024 / 1024).toFixed(1)} MB` : `${(n / 1024 ** 3).toFixed(2)} GB`);

/** Configurações gerais: aparência, escrita com caneta/dedo, imagens e armazenamento. */
export function openSettingsDialog(app: App): void {
  const s = settings.get();
  const body = h('div', { class: 'settings' });

  const accentCustom = colorButton(s.accent, 'Cor de destaque personalizada', () =>
    popover(accentCustom, colorPicker({ value: settings.get().accent, onChange: (c) => settings.update({ accent: c }) }), { title: 'Cor de destaque' }),
  );
  const deskCustom = colorButton(s.desk ?? '#888888', 'Cor da mesa personalizada', () =>
    popover(deskCustom, colorPicker({ value: settings.get().desk ?? '#2b2f36', onChange: (c) => settings.update({ desk: c }) }), { title: 'Cor da mesa' }),
  );

  const deskSwatches = swatches(DESK_COLORS, s.desk, (c) => {
    settings.update({ desk: c });
    autoDesk.classList.remove('active');
  });
  const autoDesk = h('button', {
    type: 'button',
    class: 'chip' + (s.desk ? '' : ' active'),
    onclick: () => {
      settings.update({ desk: null });
      autoDesk.classList.add('active');
      for (const b of deskSwatches.querySelectorAll('.swatch')) b.setAttribute('aria-selected', 'false');
    },
  }, 'Automática');

  /* ---------- armazenamento ---------- */
  const storageInfo = h('p', { class: 'hint' }, 'Calculando…');
  const persistBtn = h('button', {
    type: 'button',
    class: 'btn sm',
    hidden: true,
    onclick: async () => {
      const ok = await requestPersistence();
      toast(ok ? 'Pronto: o navegador não vai apagar seus cadernos para liberar espaço.' : 'O navegador não permitiu agora (instalar o app costuma liberar).');
      void loadStorage();
    },
  }, icon('lock'), 'Proteger meus dados');
  const loadStorage = async () => {
    if (app.repo.kind === 'memory') {
      storageInfo.textContent = 'Armazenamento bloqueado neste ambiente: as notas ficam só enquanto a página estiver aberta. Exporte um backup para guardar.';
      return;
    }
    const e = await storageEstimate();
    if (!e) {
      storageInfo.textContent = 'Seus cadernos ficam salvos neste dispositivo (IndexedDB), funcionam offline e não vão para nenhum servidor.';
      return;
    }
    storageInfo.textContent = `Usando ${fmtBytes(e.usage)}${e.quota ? ` de ${fmtBytes(e.quota)} disponíveis` : ''}. Tudo fica neste dispositivo, offline.${e.persisted ? ' Dados protegidos contra limpeza automática.' : ''}`;
    persistBtn.hidden = e.persisted;
  };
  void loadStorage();

  body.append(
    section(
      'Aparência',
      h('div', { class: 'field-label' }, 'Tema'),
      seg(
        [
          { value: 'system', label: 'Sistema', icon: 'settings' },
          { value: 'light', label: 'Claro', icon: 'sun' },
          { value: 'dark', label: 'Escuro', icon: 'moon' },
        ] as { value: ThemeMode; label: string; icon: 'settings' | 'sun' | 'moon' }[],
        s.theme,
        (v) => settings.update({ theme: v }),
        { label: 'Tema' },
      ),
      h('div', { class: 'field-label' }, 'Cor de destaque'),
      h('div', { class: 'opt-row wrap' }, swatches(ACCENT_COLORS, s.accent, (c) => settings.update({ accent: c })), accentCustom),
      h('div', { class: 'field-label' }, 'Cor da mesa (fundo atrás das páginas)'),
      h(
        'div',
        { class: 'opt-row wrap' },
        autoDesk,
        deskSwatches,
        deskCustom,
      ),
      h('div', { class: 'field-label' }, 'Barra de ferramentas'),
      seg(
        [
          { value: 'auto', label: 'Automática' },
          { value: 'top', label: 'No topo' },
          { value: 'bottom', label: 'Embaixo' },
        ] as const,
        s.toolbar,
        (v) => settings.update({ toolbar: v }),
        { label: 'Posição da barra de ferramentas' },
      ),
      h('p', { class: 'hint' }, 'Automática: embaixo no celular (perto do polegar), no topo em telas maiores.'),
    ),
    section(
      'Caneta e toque',
      h('div', { class: 'field-label' }, 'Modo caneta (stylus)'),
      seg(
        [
          { value: 'auto', label: 'Automático' },
          { value: 'on', label: 'Sempre' },
          { value: 'off', label: 'Desligado' },
        ] as { value: PenMode; label: string }[],
        s.penMode,
        (v) => settings.update({ penMode: v }),
        { label: 'Modo caneta' },
      ),
      h('p', { class: 'hint' }, 'Com o modo caneta ativo, só a caneta escreve: o dedo rola e dá zoom e a palma da mão é ignorada. “Automático” liga ao detectar uma caneta (Apple Pencil, S Pen, Wacom…).'),
      toggle('Pressão da caneta', s.pressure, (v) => settings.update({ pressure: v }), 'Sem caneta sensível, a espessura varia com a velocidade'),
      slider('Sensibilidade à pressão', { min: 40, max: 200, value: Math.round(s.pressureGamma * 100), format: (v) => (v < 85 ? 'suave' : v > 125 ? 'firme' : 'normal'), onInput: (v) => settings.update({ pressureGamma: v / 100 }) }),
      slider('Estabilização do traço', { min: 0, max: 100, value: Math.round(s.smoothing * 100), format: (v) => v + '%', onInput: (v) => settings.update({ smoothing: v / 100 }) }),
      toggle('Segurar para linha reta', s.holdToStraighten, (v) => settings.update({ holdToStraighten: v }), 'Pare no fim do traço por ~0,6 s e ele vira uma reta'),
      toggle('Toque com 2 dedos desfaz (3 refaz)', s.twoFingerUndo, (v) => settings.update({ twoFingerUndo: v })),
      h('div', { class: 'field-label' }, 'Desenho espelhado (simetria)'),
      seg(
        [
          { value: 'none', label: 'Desligado' },
          { value: 'vertical', label: 'Vertical' },
          { value: 'horizontal', label: 'Horizontal' },
          { value: 'both', label: 'Quatro lados' },
        ] as { value: Symmetry; label: string }[],
        s.symmetry,
        (v) => settings.update({ symmetry: v }),
        { label: 'Simetria' },
      ),
      h('p', { class: 'hint' }, 'Espelha a caneta e o marca-texto em relação ao centro da página — ótimo para mandalas e desenhos simétricos.'),
    ),
    section(
      'Imagens',
      h('div', { class: 'field-label' }, 'Qualidade das fotos inseridas'),
      seg(
        [
          { value: 1280, label: 'Econômica' },
          { value: 2048, label: 'Padrão' },
          { value: 3072, label: 'Alta' },
          { value: 4096, label: 'Máxima' },
        ] as const,
        ([1280, 2048, 3072, 4096] as const).find((v) => v === s.imageMax) ?? 2048,
        (v) => settings.update({ imageMax: v }),
        { label: 'Qualidade das imagens' },
      ),
      h('p', { class: 'hint' }, 'Fotos são reduzidas para o maior lado ter no máximo esse tamanho (em pixels). Maior = mais nítido e mais espaço.'),
    ),
    section(
      'Armazenamento',
      storageInfo,
      h(
        'div',
        { class: 'opt-row wrap' },
        persistBtn,
        h('button', {
          type: 'button',
          class: 'btn sm ghost',
          onclick: async () => {
            const n = await collectGarbage(app.repo);
            toast(n ? `${n} imagem${n > 1 ? 'ns' : ''} sem uso removida${n > 1 ? 's' : ''}.` : 'Nada para limpar.');
            void loadStorage();
          },
        }, icon('trash'), 'Limpar imagens sem uso'),
      ),
    ),
    section(
      'Sobre',
      h('p', { class: 'hint' }, 'Caderno Digital — escreva à mão ou no teclado, desenhe, cole fotos e crie stickers. Funciona offline e é instalável (PWA).'),
      !hosted && !isStandalone() ? h('p', { class: 'hint' }, 'Dica: instale pelo menu do navegador (“Instalar app” ou “Adicionar à tela inicial”) para abrir em tela cheia, como um app.') : null,
      h(
        'div',
        { class: 'opt-row wrap' },
        h('button', {
          type: 'button',
          class: 'btn sm ghost',
          onclick: async () => {
            d.close();
            const nb = await createWelcomeNotebook(app.repo);
            await app.openNotebook(nb.id);
          },
        }, icon('book'), 'Abrir o caderno de boas-vindas'),
      ),
    ),
  );

  const d = openDialog({ title: 'Configurações', body, className: 'settings-dlg', wide: true });
}
