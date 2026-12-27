// @ts-check
// Modo da interface do Studio (ST16a): catálogo puro de controles por nível e persistência da escolha.
// Sem DOM: o editor marca cada controle com `marcarControle` e o CSS esconde o nível avançado no modo simples.

/** Modos da interface. */
export const MODOS = Object.freeze({ SIMPLES: 'simples', AVANCADO: 'avancado' });

/** Chave do armazenamento local com o modo escolhido. */
export const CHAVE_MODO = 'jukebox-studio-modo-v1';

/** @typedef {'simples' | 'avancado'} Modo */

/** @typedef {{ getItem(chave: string): string | null, setItem(chave: string, valor: string): void }} ArmazenamentoModo */

/**
 * Nível de cada controle: `simples` aparece nos dois modos, `avancado` só no avançado.
 * @type {Readonly<Record<string, Modo>>}
 */
export const CONTROLES = Object.freeze({
    // Reprodução e zoom.
    tocar: 'simples',
    parar: 'simples',
    repetir: 'simples',
    'zoom-menos': 'simples',
    'zoom-mais': 'simples',
    'zoom-ajustar': 'simples',
    // Edição.
    desfazer: 'simples',
    refazer: 'simples',
    dividir: 'simples',
    duplicar: 'simples',
    excluir: 'simples',
    'mensagem-edicao': 'simples',
    // Mixer.
    'mixer-ganho': 'simples',
    'mixer-mudo': 'simples',
    'mixer-solo': 'simples',
    'mixer-medidor': 'simples',
    // Propriedades do clipe.
    'prop-ganho': 'simples',
    'prop-fade-in': 'simples',
    'prop-fade-out': 'simples',
    // Painéis, arquivos e avisos.
    'painel-audios': 'simples',
    publicar: 'simples',
    'abrir-projeto': 'simples',
    'importar-pacote': 'simples',
    'exportar-pacote': 'simples',
    backup: 'simples',
    salvar: 'simples',
    'fechar-projeto': 'simples',
    'restaurar-versao': 'simples',
    ouvir: 'simples',
    'alternar-modo': 'simples',
    'banner-salvamento': 'simples',
    'banner-pacote': 'simples',
    'banner-escuta': 'simples',

    // Navegação e régua.
    inicio: 'avancado',
    'ir-quadro': 'avancado',
    'ir-quadro-botao': 'avancado',
    'zoom-valor': 'avancado',
    'zoom-aplicar': 'avancado',
    'automacao-seletor': 'avancado',
    'janela-leitura': 'avancado',
    'selecao-inicio': 'avancado',
    'selecao-fim': 'avancado',
    'selecao-marcar': 'avancado',
    'selecao-limpar': 'avancado',
    'gerar-audio': 'avancado',
    // Edição fina.
    'passo-tras': 'avancado',
    'passo-frente': 'avancado',
    'curva-crossfade': 'avancado',
    crossfade: 'avancado',
    'deslocar-seguintes': 'avancado',
    snap: 'avancado',
    playhead: 'avancado',
    // Automação.
    'barra-automacao': 'avancado',
    'lane-automacao': 'avancado',
    // Propriedades do clipe.
    'prop-inicio': 'avancado',
    'prop-duracao': 'avancado',
    'prop-fim': 'avancado',
    'prop-deslocamento-fonte': 'avancado',
    'prop-inicio-em': 'avancado',
    // Mixer.
    'mixer-pan': 'avancado',
    'mixer-efeitos': 'avancado',
    'mixer-zerar-picos': 'avancado',
    'mixer-pico-leitura': 'avancado',
    // Lateral, piano roll e documento.
    'secao-stems': 'avancado',
    'secao-adaptativa': 'avancado',
    'piano-roll': 'avancado',
    'exportar-json': 'avancado',
    'documento-detalhes': 'avancado',
});

/**
 * Diz se o controle aparece no modo. Id desconhecido lança erro, para pegar erro de digitação.
 * @param {string} id
 * @param {string} modo
 * @returns {boolean}
 */
export function visivel(id, modo) {
    if (!Object.hasOwn(CONTROLES, id)) throw new Error(`Controle desconhecido: ${id}`);
    return CONTROLES[id] === MODOS.SIMPLES || modo === MODOS.AVANCADO;
}

/**
 * Lê o modo salvo. Valor ausente, inválido ou armazenamento que falha dão o modo simples.
 * @param {ArmazenamentoModo | null | undefined} armazenamento
 * @returns {Modo}
 */
export function lerModo(armazenamento) {
    try {
        return armazenamento?.getItem(CHAVE_MODO) === MODOS.AVANCADO ? MODOS.AVANCADO : MODOS.SIMPLES;
    } catch {
        return MODOS.SIMPLES;
    }
}

/**
 * Grava o modo. Devolve `false` se não conseguiu (o modo vale só nesta sessão).
 * @param {ArmazenamentoModo | null | undefined} armazenamento
 * @param {string} modo
 * @returns {boolean}
 */
export function gravarModo(armazenamento, modo) {
    if (modo !== MODOS.SIMPLES && modo !== MODOS.AVANCADO) return false;
    try {
        if (!armazenamento) return false;
        armazenamento.setItem(CHAVE_MODO, modo);
        return true;
    } catch {
        return false;
    }
}

/**
 * Marca um nó com o id e o nível do controle (`data-studio-controle`, `data-studio-nivel`).
 * Aceita qualquer objeto com `dataset`; id desconhecido lança erro.
 * @template {{ dataset: Record<string, string | undefined> | DOMStringMap }} T
 * @param {T} no
 * @param {string} id
 * @returns {T}
 */
export function marcarControle(no, id) {
    if (!Object.hasOwn(CONTROLES, id)) throw new Error(`Controle desconhecido: ${id}`);
    no.dataset.studioControle = id;
    no.dataset.studioNivel = CONTROLES[id];
    return no;
}
