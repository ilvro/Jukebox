// @ts-check
// Carregador opcional do editor avançado de fluxos (FG13). O Jukebox serve módulos ES direto, sem bundler: o editor
// compartilhado (`vendor/mesa-core/fluxos-ui.js` e `estilo-fluxos.css`) só é baixado, por `import()` e `<link>` com
// caminho relativo a este arquivo, quando o usuário abre o modo avançado. Funciona igual servido por qualquer host
// estático e no desktop (a pasta inteira é copiada), sem CDN. Este módulo não importa player, transporte nem Web
// Audio: abrir e fechar o editor não interrompe a música.

/**
 * @typedef {import('../../vendor/mesa-core/fluxos-ui.js').OpcoesEditorDeFluxo} OpcoesEditorDeFluxo
 * @typedef {import('../../vendor/mesa-core/fluxos-ui.js').ControladorEditorDeFluxo} ControladorEditorDeFluxo
 * @typedef {Omit<OpcoesEditorDeFluxo, 'tema' | 'aoCancelar'> & { tema?: OpcoesEditorDeFluxo['tema'], aoCancelar?: () => void }} OpcoesEditorAvancado
 * @typedef {{ fechar: () => void, pronto: Promise<ControladorEditorDeFluxo | null> }} EditorAvancadoAberto
 * @typedef {{ montarEditorDeFluxo: (container: HTMLElement, opcoes: OpcoesEditorDeFluxo) => ControladorEditorDeFluxo }} ModuloEditor
 */

/** O Jukebox já publica os tokens da plataforma (`--massa`, `--sinal`, `--texto`...) em `:root`; o editor os herda. */
export const TEMA_JUKEBOX = Object.freeze({ classe: 'mf-tema-jukebox', variaveis: Object.freeze({}) });

export const ID_CSS_EDITOR = 'mf-estilo-fluxos';
const TEMPO_MAXIMO_CSS_MS = 4000;

/** Insere (uma vez) o CSS do editor e espera carregar, para não piscar sem estilo. Falha de CSS não impede abrir. */
async function carregarCss() {
  if (document.getElementById(ID_CSS_EDITOR)) return;
  const link = document.createElement('link');
  link.id = ID_CSS_EDITOR;
  link.rel = 'stylesheet';
  link.href = new URL('../../vendor/mesa-core/estilo-fluxos.css', import.meta.url).href;
  await new Promise((resolver) => {
    const fim = () => resolver(undefined);
    link.addEventListener('load', fim, { once: true });
    link.addEventListener('error', fim, { once: true });
    setTimeout(fim, TEMPO_MAXIMO_CSS_MS);
    document.head.appendChild(link);
  });
}

/** @returns {Promise<ModuloEditor>} */
async function carregarPadrao() {
  const [modulo] = await Promise.all([import('../../vendor/mesa-core/fluxos-ui.js'), carregarCss()]);
  return modulo;
}

/** @type {WeakMap<HTMLElement, () => void>} */
const abertos = new WeakMap();

/**
 * Abre o editor avançado em `container`. Devolve na hora; `fechar()` pode vir antes de a interface terminar de
 * carregar (cancela a montagem) e é idempotente. Abrir de novo no mesmo container fecha o editor anterior.
 *
 * @param {HTMLElement} container
 * @param {OpcoesEditorAvancado} opcoes
 * @param {{ carregar?: () => Promise<ModuloEditor> }} [deps] Troca do carregamento (testes).
 * @returns {EditorAvancadoAberto}
 */
export function abrirEditorAvancado(container, opcoes, deps = {}) {
  abertos.get(container)?.();

  let fechado = false;
  /** @type {ControladorEditorDeFluxo | null} */
  let controlador = null;

  const fechar = () => {
    if (fechado) return;
    fechado = true;
    if (abertos.get(container) === fechar) abertos.delete(container);
    controlador?.destruir();
    controlador = null;
  };
  abertos.set(container, fechar);

  const carregar = deps.carregar ?? carregarPadrao;
  const pronto = carregar().then(
    (modulo) => {
      if (fechado) return null;
      controlador = modulo.montarEditorDeFluxo(container, {
        aoCancelar: () => {},
        ...opcoes,
        tema: opcoes.tema ?? TEMA_JUKEBOX,
      });
      return controlador;
    },
    (erro) => {
      fechar();
      throw erro;
    },
  );
  return { fechar, pronto };
}
