// @ts-check
// Estado explícito de superfície (biblioteca / studio) e roteamento puro de atalhos.
// Módulo de domínio puro: não importa DOM, Web Audio nem armazenamento.

/** @typedef {'biblioteca' | 'studio'} Superficie */
/** @typedef {'hotkey-faixa' | 'hotkey-atribuicao' | 'escape-popup' | 'escape-cena' | 'busca-rapida' | 'busca-barra'} CanalAtalhoBiblioteca */
/** @typedef {'parar' | 'cena' | 'efeito' | 'prontidao' | 'ouvir'} TipoPedidoExterno */

/**
 * @typedef {Object} DescritorAlvo
 * @property {string} [tagName]
 * @property {boolean} [isContentEditable]
 * @property {boolean} [dentroDeEditavel]
 * @property {string | null} [contentEditable]
 * @property {(seletor: string) => unknown} [closest]
 */

/**
 * @typedef {Object} EventoTecladoPuro
 * @property {string} key
 * @property {boolean} [ctrlKey]
 * @property {boolean} [metaKey]
 * @property {boolean} [altKey]
 * @property {boolean} [shiftKey]
 * @property {boolean} [repeat]
 * @property {boolean} [editavel]
 * @property {DescritorAlvo | null} [target]
 * @property {DescritorAlvo | null} [activeElement]
 */

/**
 * @typedef {Object} ContextoAtalhoBiblioteca
 * @property {Superficie} [superficie]
 * @property {CanalAtalhoBiblioteca} canal
 * @property {boolean} [embutidoNaCasca]
 * @property {boolean} [modalBloqueante]
 * @property {boolean} [buscaAberta]
 */

/**
 * @typedef {Object} DecisaoAtalhoBiblioteca
 * @property {boolean} permitir
 * @property {'executar' | 'repassar-casca' | 'ignorar'} acao
 * @property {string} motivo
 */

/**
 * @typedef {Object} ContextoAtalhoStudio
 * @property {Superficie} [superficie]
 * @property {boolean} [dialogoAberto]
 * @property {boolean} [editavel]
 */

/**
 * @typedef {Object} DecisaoAtalhoStudio
 * @property {boolean} permitir
 * @property {'sair-studio' | 'ignorar'} acao
 * @property {string} motivo
 */

export const SUPERFICIE_BIBLIOTECA = /** @type {const} */ ('biblioteca');
export const SUPERFICIE_STUDIO = /** @type {const} */ ('studio');

const TAGS_EDITAVEIS = new Set(['INPUT', 'TEXTAREA', 'SELECT']);
const PEDIDOS_EXTERNOS_PERMITIDOS = new Set(['parar', 'cena', 'efeito', 'prontidao', 'ouvir']);

/**
 * Extrai informações de editabilidade de um alvo (DOM ou descritor puro).
 * @param {unknown} alvo
 * @returns {{ tagName: string, isContentEditable: boolean, dentroDeEditavel: boolean }}
 */
export function inspecionarAlvoEvento(alvo) {
    if (!alvo || typeof alvo !== 'object') {
        return { tagName: '', isContentEditable: false, dentroDeEditavel: false };
    }
    const obj = /** @type {DescritorAlvo} */ (alvo);
    const tagName = typeof obj.tagName === 'string' ? obj.tagName.toUpperCase() : '';
    const isContentEditable = obj.isContentEditable === true || obj.contentEditable === 'true' || obj.contentEditable === '';
    let dentroDeEditavel = obj.dentroDeEditavel === true;
    if (!dentroDeEditavel && typeof obj.closest === 'function') {
        try {
            dentroDeEditavel = Boolean(obj.closest('[contenteditable="true"], [contenteditable=""], [contenteditable="plaintext-only"]'));
        } catch {
            dentroDeEditavel = false;
        }
    }
    return { tagName, isContentEditable, dentroDeEditavel };
}

/**
 * Indica se o alvo é um campo editável (input, textarea, select ou contenteditable).
 * @param {unknown} alvo
 * @returns {boolean}
 */
export function alvoEditavel(alvo) {
    const info = inspecionarAlvoEvento(alvo);
    return TAGS_EDITAVEIS.has(info.tagName) || info.isContentEditable || info.dentroDeEditavel;
}

/**
 * Determina se o evento de teclado tem origem em conteúdo editável.
 * @param {EventoTecladoPuro | null | undefined} evento
 * @returns {boolean}
 */
function eventoEhEditavel(evento) {
    if (!evento) return false;
    if (evento.editavel === true) return true;
    if (alvoEditavel(evento.target)) return true;
    if (alvoEditavel(evento.activeElement)) return true;
    return false;
}

/**
 * Cria um controlador isolado do estado de superfície (biblioteca / studio) e foco de origem.
 * @param {Superficie} [inicial='biblioteca']
 */
export function criarControladorSuperficie(inicial = SUPERFICIE_BIBLIOTECA) {
    /** @type {Superficie} */
    let superficie = inicial === SUPERFICIE_STUDIO ? SUPERFICIE_STUDIO : SUPERFICIE_BIBLIOTECA;
    /** @type {unknown} */
    let focoOrigem = null;
    /** @type {Set<(atual: Superficie, anterior: Superficie) => void>} */
    const ouvintes = new Set();

    /** @param {Superficie} anterior */
    function notificar(anterior) {
        for (const fn of [...ouvintes]) {
            try {
                fn(superficie, anterior);
            } catch {
                // Um ouvinte defeituoso não deve impedir a transição de superfície.
            }
        }
    }

    return {
        /** @returns {Superficie} */
        obterSuperficie() {
            return superficie;
        },

        ehStudioAtivo() {
            return superficie === SUPERFICIE_STUDIO;
        },

        ehBibliotecaAtiva() {
            return superficie === SUPERFICIE_BIBLIOTECA;
        },

        /**
         * Entra na superfície do Studio, preservando o foco de origem quando vindo da biblioteca.
         * @param {unknown} [origem=null]
         */
        entrarNoStudio(origem = null) {
            if (superficie === SUPERFICIE_STUDIO) {
                return { mudou: false, superficie, focoOrigem };
            }
            const anterior = superficie;
            focoOrigem = origem ?? null;
            superficie = SUPERFICIE_STUDIO;
            notificar(anterior);
            return { mudou: true, superficie, focoOrigem };
        },

        /**
         * Volta para a superfície da biblioteca e devolve o foco de origem para restauração.
         */
        voltarParaBiblioteca() {
            if (superficie === SUPERFICIE_BIBLIOTECA) {
                return { mudou: false, superficie, focoOrigem: null };
            }
            const anterior = superficie;
            const origemSalva = focoOrigem;
            focoOrigem = null;
            superficie = SUPERFICIE_BIBLIOTECA;
            notificar(anterior);
            return { mudou: true, superficie, focoOrigem: origemSalva };
        },

        obterFocoOrigem() {
            return focoOrigem;
        },

        /**
         * @param {(atual: Superficie, anterior: Superficie) => void} ouvinte
         * @returns {() => void}
         */
        aoMudar(ouvinte) {
            ouvintes.add(ouvinte);
            return () => {
                ouvintes.delete(ouvinte);
            };
        },
    };
}

const controladorPadrao = criarControladorSuperficie(SUPERFICIE_BIBLIOTECA);

export const obterSuperficie = () => controladorPadrao.obterSuperficie();
export const ehStudioAtivo = () => controladorPadrao.ehStudioAtivo();
export const ehBibliotecaAtiva = () => controladorPadrao.ehBibliotecaAtiva();
/** @param {unknown} [origem=null] */
export const entrarNoStudio = (origem = null) => controladorPadrao.entrarNoStudio(origem);
export const voltarParaBiblioteca = () => controladorPadrao.voltarParaBiblioteca();
export const obterFocoOrigem = () => controladorPadrao.obterFocoOrigem();
/** @param {(atual: Superficie, anterior: Superficie) => void} ouvinte */
export const aoMudarSuperficie = (ouvinte) => controladorPadrao.aoMudar(ouvinte);

/**
 * Roteamento puro dos atalhos globais da biblioteca.
 * Impede disparos da biblioteca quando o Studio está ativo, inclusive em conteúdo editável.
 * @param {EventoTecladoPuro} evento
 * @param {ContextoAtalhoBiblioteca} contexto
 * @returns {DecisaoAtalhoBiblioteca}
 */
export function decidirAtalhoBiblioteca(evento, contexto) {
    const superficie = contexto.superficie ?? obterSuperficie();
    const editavel = eventoEhEditavel(evento);
    const key = typeof evento?.key === 'string' ? evento.key : '';
    const isCtrlK = Boolean(evento?.ctrlKey || evento?.metaKey) && key.toLowerCase() === 'k';

    if (superficie !== SUPERFICIE_BIBLIOTECA) {
        if (contexto.canal === 'busca-rapida' && isCtrlK && contexto.embutidoNaCasca && !editavel) {
            return { permitir: false, acao: 'repassar-casca', motivo: 'casca-busca-global' };
        }
        return { permitir: false, acao: 'ignorar', motivo: 'studio-ativo' };
    }

    switch (contexto.canal) {
        case 'hotkey-faixa': {
            if (editavel) return { permitir: false, acao: 'ignorar', motivo: 'campo-editavel' };
            if (evento.repeat) return { permitir: false, acao: 'ignorar', motivo: 'repeticao' };
            if (evento.ctrlKey || evento.metaKey || evento.altKey) {
                return { permitir: false, acao: 'ignorar', motivo: 'modificador' };
            }
            if (!/^[1-9]$/.test(key)) return { permitir: false, acao: 'ignorar', motivo: 'tecla-fora-da-faixa' };
            return { permitir: true, acao: 'executar', motivo: 'biblioteca-ativa' };
        }

        case 'hotkey-atribuicao': {
            if (key === 'Escape' || /^[1-9]$/.test(key)) {
                return { permitir: true, acao: 'executar', motivo: 'biblioteca-ativa' };
            }
            return { permitir: false, acao: 'ignorar', motivo: 'tecla-irrelevante' };
        }

        case 'escape-popup':
        case 'escape-cena': {
            if (key !== 'Escape') return { permitir: false, acao: 'ignorar', motivo: 'nao-escape' };
            return { permitir: true, acao: 'executar', motivo: 'biblioteca-ativa' };
        }

        case 'busca-rapida': {
            if (!isCtrlK) return { permitir: false, acao: 'ignorar', motivo: 'nao-ctrl-k' };
            if (contexto.embutidoNaCasca) {
                return { permitir: false, acao: 'repassar-casca', motivo: 'casca-busca-global' };
            }
            return { permitir: true, acao: 'executar', motivo: 'biblioteca-ativa' };
        }

        case 'busca-barra': {
            const isSlash = key === '/' && !evento.ctrlKey && !evento.metaKey && !evento.altKey;
            if (!isSlash) return { permitir: false, acao: 'ignorar', motivo: 'nao-barra' };
            if (contexto.buscaAberta) return { permitir: false, acao: 'ignorar', motivo: 'busca-aberta' };
            if (editavel) return { permitir: false, acao: 'ignorar', motivo: 'campo-editavel' };
            if (contexto.modalBloqueante) return { permitir: false, acao: 'ignorar', motivo: 'modal-bloqueante' };
            return { permitir: true, acao: 'executar', motivo: 'biblioteca-ativa' };
        }

        default:
            return { permitir: false, acao: 'ignorar', motivo: 'canal-desconhecido' };
    }
}

/**
 * Roteamento puro dos atalhos da superfície do Studio.
 * @param {EventoTecladoPuro} evento
 * @param {ContextoAtalhoStudio} [contexto={}]
 * @returns {DecisaoAtalhoStudio}
 */
export function decidirAtalhoStudio(evento, contexto = {}) {
    const superficie = contexto.superficie ?? obterSuperficie();
    if (superficie !== SUPERFICIE_STUDIO) {
        return { permitir: false, acao: 'ignorar', motivo: 'biblioteca-ativa' };
    }
    const key = typeof evento?.key === 'string' ? evento.key : '';
    if (key === 'Escape') {
        if (contexto.dialogoAberto) {
            return { permitir: false, acao: 'ignorar', motivo: 'dialogo-aberto' };
        }
        if (contexto.editavel || eventoEhEditavel(evento)) {
            return { permitir: false, acao: 'ignorar', motivo: 'campo-editavel' };
        }
        return { permitir: true, acao: 'sair-studio', motivo: 'escape-studio' };
    }
    return { permitir: false, acao: 'ignorar', motivo: 'nao-mapeado' };
}

/**
 * Pedidos externos da Mesa (parar, cena, efeito, prontidão, ouvir) continuam sempre atendidos,
 * independentemente de o Studio estar aberto ou fechado.
 * @param {TipoPedidoExterno} tipo
 * @param {{ superficie?: Superficie }} [contexto={}]
 * @returns {{ permitir: boolean, motivo: string }}
 */
export function decidirPedidoExterno(tipo, contexto = {}) {
    if (!PEDIDOS_EXTERNOS_PERMITIDOS.has(tipo)) {
        return { permitir: false, motivo: 'pedido-desconhecido' };
    }
    const superficie = contexto.superficie ?? obterSuperficie();
    return {
        permitir: true,
        motivo: superficie === SUPERFICIE_STUDIO ? 'externo-mantido-no-studio' : 'externo-na-biblioteca',
    };
}
