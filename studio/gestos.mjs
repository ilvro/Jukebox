// @ts-check
// Gestos de edição do Studio (ST06b), domínio puro: arrasto, teclado e campos numéricos viram o
// MESMO comando de `comandos.mjs`. Sem DOM, Web Audio nem relógio. Nada aqui grava: quem confirma
// um gesto chama a sessão de edição, e um gesto cancelado nunca chega a ela.

import { aplicarComando, TIPOS_COMANDO } from './comandos.mjs';
import { AVISO_HISTORICO_REABERTURA, criarHistorico } from './historico.mjs';
import { ehInteiroSeguro, ehQuadroValido, fimDoIntervalo } from './tempo.mjs';

export const CODIGOS_GESTO = Object.freeze({
    SEM_SELECAO: 'SEM_SELECAO',
    CLIPE_INEXISTENTE: 'CLIPE_INEXISTENTE',
    SEM_MUDANCA: 'SEM_MUDANCA',
    DESLOCAMENTO_NEGATIVO: 'DESLOCAMENTO_NEGATIVO',
    DESLOCAMENTO_EXCEDE_LIMITE: 'DESLOCAMENTO_EXCEDE_LIMITE',
    QUADRO_FORA_DO_CLIPE: 'QUADRO_FORA_DO_CLIPE',
    PROPRIEDADE_INVALIDA: 'PROPRIEDADE_INVALIDA',
    GESTO_CANCELADO: 'GESTO_CANCELADO',
    SEM_DOCUMENTO: 'SEM_DOCUMENTO',
    SOMENTE_LEITURA: 'SOMENTE_LEITURA',
});

/** Tolerância padrão do snap a marcador, em pixels de tela. */
export const SNAP_TOLERANCIA_PX_PADRAO = 8;

/** @typedef {import('./projeto.mjs').ProjetoStudioV1} Projeto */
/** @typedef {import('./projeto.mjs').ClipeProjeto} Clipe */
/** @typedef {{ codigo: string, mensagem: string, caminho?: string }} ErroGesto */

/**
 * @typedef {Object} PlanoMover
 * @property {true} ok
 * @property {Record<string, any>} comando `mover` (um clipe) ou `lote` de `mover` (vários).
 * @property {number} deltaFrames Deslocamento efetivo, já com snap.
 * @property {string[]} afetados Clipes selecionados movidos.
 * @property {string[]} deslocados Clipes seguintes arrastados pelo "deslocar seguintes".
 * @property {string | null} snap ID do marcador usado no snap, se houve.
 */

/**
 * @param {string} codigo
 * @param {string} mensagem
 * @returns {{ ok: false, erro: ErroGesto }}
 */
function recusa(codigo, mensagem) {
    return { ok: false, erro: { codigo, mensagem } };
}

/**
 * Clipes de todas as pistas que pertencem a um grupo (inclusive subgrupos). Hierarquia cíclica
 * ou inconsistente não trava: cada grupo é visitado uma vez.
 * @param {Pick<Projeto, 'groups' | 'tracks' | 'clips'>} projeto
 * @param {string} grupoId
 * @returns {string[]} IDs de clipes, na ordem do documento
 */
export function clipesDoGrupo(projeto, grupoId) {
    const grupos = new Set([grupoId]);
    let mudou = true;
    while (mudou) {
        mudou = false;
        for (const g of projeto.groups) {
            if (g.parentGroupId && grupos.has(g.parentGroupId) && !grupos.has(g.id)) {
                grupos.add(g.id);
                mudou = true;
            }
        }
    }
    const pistas = new Set(projeto.tracks.filter((p) => p.parentGroupId && grupos.has(p.parentGroupId)).map((p) => p.id));
    return projeto.clips.filter((c) => pistas.has(c.trackId)).map((c) => c.id);
}

/**
 * Planeja mover clipes por `deltaFrames`. Um único comando para qualquer número de clipes.
 * - Modo padrão sobrepõe (não empurra nada).
 * - `deslocarSeguintes`: clipes NÃO selecionados que começam no/depois do fim da edição, só nas
 *   pistas dadas (padrão: pistas dos clipes selecionados), recebem o mesmo deslocamento.
 * - Snap: ajusta UM deslocamento comum ao início ou fim do grupo, então offsets relativos ficam intactos.
 * - Recusa quadro negativo ou fora dos inteiros seguros.
 * @param {Projeto} projeto
 * @param {{
 *   clipeIds: string[],
 *   deltaFrames: number,
 *   deslocarSeguintes?: boolean,
 *   pistaIds?: string[],
 *   snap?: { ativo: boolean, toleranciaFrames: number } | null,
 *   novaPistaId?: string | null,
 * }} opcoes
 * @returns {PlanoMover | { ok: false, erro: ErroGesto }}
 */
export function planejarMover(projeto, opcoes) {
    const ids = [...new Set(opcoes.clipeIds)];
    if (ids.length === 0) return recusa(CODIGOS_GESTO.SEM_SELECAO, 'Nenhum clipe selecionado.');
    if (!ehInteiroSeguro(opcoes.deltaFrames)) return recusa(CODIGOS_GESTO.SEM_MUDANCA, 'Deslocamento inválido.');
    const porId = new Map(projeto.clips.map((c) => [c.id, c]));
    /** @type {Clipe[]} */
    const selecionados = [];
    for (const id of ids) {
        const c = porId.get(id);
        if (!c) return recusa(CODIGOS_GESTO.CLIPE_INEXISTENTE, `Clipe "${id}" não existe.`);
        selecionados.push(c);
    }
    const menorInicio = Math.min(...selecionados.map((c) => c.startFrame));
    const fimEdicao = Math.max(...selecionados.map((c) => fimDoIntervalo(c.startFrame, c.durationFrames) ?? c.startFrame));

    let delta = opcoes.deltaFrames;
    /** @type {string | null} */
    let snapMarcador = null;
    if (opcoes.snap?.ativo && projeto.markers.length > 0) {
        let melhor = Infinity;
        for (const m of projeto.markers) {
            for (const ponto of [menorInicio + delta, fimEdicao + delta]) {
                const dist = Math.abs(m.frame - ponto);
                if (dist <= opcoes.snap.toleranciaFrames && dist < melhor && menorInicio + delta + (m.frame - ponto) >= 0) {
                    melhor = dist;
                    snapMarcador = m.id;
                    delta = opcoes.deltaFrames + (m.frame - ponto);
                }
            }
        }
    }

    if (menorInicio + delta < 0) {
        return recusa(
            CODIGOS_GESTO.DESLOCAMENTO_NEGATIVO,
            `Deslocamento recusado: o clipe ficaria antes do quadro 0 (início ${menorInicio}, deslocamento ${delta}).`
        );
    }
    if (delta === 0) return recusa(CODIGOS_GESTO.SEM_MUDANCA, 'O clipe já está nessa posição.');

    /** @type {Clipe[]} */
    let seguintes = [];
    if (opcoes.deslocarSeguintes) {
        const pistas = new Set(opcoes.pistaIds ?? selecionados.map((c) => c.trackId));
        const sel = new Set(ids);
        seguintes = projeto.clips.filter((c) => !sel.has(c.id) && pistas.has(c.trackId) && c.startFrame >= fimEdicao);
    }
    for (const c of [...selecionados, ...seguintes]) {
        const novo = c.startFrame + delta;
        if (novo < 0) {
            return recusa(CODIGOS_GESTO.DESLOCAMENTO_NEGATIVO, `Deslocamento recusado: o clipe "${c.id}" ficaria antes do quadro 0.`);
        }
        const fim = fimDoIntervalo(novo, c.durationFrames);
        if (!ehQuadroValido(novo) || fim === null) {
            return recusa(CODIGOS_GESTO.DESLOCAMENTO_EXCEDE_LIMITE, 'Deslocamento recusado: excede o limite de quadros seguros.');
        }
    }

    const movimentos = [...selecionados, ...seguintes].map((c, i) => {
        /** @type {Record<string, any>} */
        const m = { tipo: TIPOS_COMANDO.MOVER, clipeId: c.id, startFrame: c.startFrame + delta };
        if (i === 0 && selecionados.length === 1 && opcoes.novaPistaId && opcoes.novaPistaId !== c.trackId) m.trackId = opcoes.novaPistaId;
        return m;
    });
    return {
        ok: true,
        comando: movimentos.length === 1 ? movimentos[0] : { tipo: TIPOS_COMANDO.LOTE, comandos: movimentos },
        deltaFrames: delta,
        afetados: selecionados.map((c) => c.id),
        deslocados: seguintes.map((c) => c.id),
        snap: snapMarcador,
    };
}

/**
 * Gesto de arrasto com prévia: `atualizar` só calcula; nada é gravado até `confirmar`, e
 * `cancelar` (Escape, perda de captura) impede qualquer confirmação posterior.
 * @param {{
 *   projeto: Projeto,
 *   clipeIds: string[],
 *   xInicial: number,
 *   quadrosPorPixel: number,
 *   deslocarSeguintes?: boolean,
 *   pistaIds?: string[],
 *   snap?: { ativo: boolean, toleranciaPx?: number } | null,
 *   novaPistaId?: string | null,
 * }} entrada
 */
export function criarGestoArrasto(entrada) {
    /** @type {'ativo' | 'cancelado' | 'confirmado'} */
    let estado = 'ativo';
    /** @type {ReturnType<typeof planejarMover> | null} */
    let plano = null;
    const tolerancia = Math.max(0, Math.round((entrada.snap?.toleranciaPx ?? SNAP_TOLERANCIA_PX_PADRAO) * entrada.quadrosPorPixel));
    return {
        estaAtivo: () => estado === 'ativo',
        /**
         * @param {number} x Posição atual do ponteiro (px).
         * @param {string | null} [novaPistaId]
         */
        atualizar(x, novaPistaId = entrada.novaPistaId ?? null) {
            if (estado !== 'ativo') return plano;
            const delta = Math.round((x - entrada.xInicial) * entrada.quadrosPorPixel);
            plano = planejarMover(entrada.projeto, {
                clipeIds: entrada.clipeIds,
                deltaFrames: delta,
                deslocarSeguintes: entrada.deslocarSeguintes,
                pistaIds: entrada.pistaIds,
                snap: entrada.snap?.ativo ? { ativo: true, toleranciaFrames: tolerancia } : null,
                novaPistaId,
            });
            return plano;
        },
        obterPlano: () => plano,
        /** Comando a executar, ou recusa. Só funciona uma vez e nunca após cancelar. */
        confirmar() {
            if (estado !== 'ativo') return recusa(CODIGOS_GESTO.GESTO_CANCELADO, 'O arrasto foi cancelado.');
            estado = 'confirmado';
            return plano ?? recusa(CODIGOS_GESTO.SEM_MUDANCA, 'Nada a mover.');
        },
        cancelar() {
            if (estado === 'ativo') estado = 'cancelado';
        },
    };
}

/**
 * Mesmo plano do arrasto, vindo do teclado (Alt+setas): `passos` x `passoFrames`.
 * @param {Projeto} projeto
 * @param {string[]} clipeIds
 * @param {number} passos Positivo avança, negativo recua.
 * @param {number} passoFrames
 * @param {{ deslocarSeguintes?: boolean, pistaIds?: string[], snap?: { ativo: boolean, toleranciaFrames: number } | null }} [opcoes]
 */
export function planejarMoverPorPasso(projeto, clipeIds, passos, passoFrames, opcoes = {}) {
    return planejarMover(projeto, { clipeIds, deltaFrames: passos * passoFrames, ...opcoes });
}

/**
 * Divide, no `quadro` (playhead), todos os clipes selecionados que o contêm estritamente.
 * @param {Projeto} projeto
 * @param {string[]} clipeIds
 * @param {number} quadro
 */
export function planejarDividirNoQuadro(projeto, clipeIds, quadro) {
    if (clipeIds.length === 0) return recusa(CODIGOS_GESTO.SEM_SELECAO, 'Nenhum clipe selecionado.');
    const porId = new Map(projeto.clips.map((c) => [c.id, c]));
    const alvos = clipeIds.filter((id) => {
        const c = porId.get(id);
        const fim = c ? fimDoIntervalo(c.startFrame, c.durationFrames) : null;
        return c && fim !== null && quadro > c.startFrame && quadro < fim;
    });
    if (alvos.length === 0) {
        return recusa(CODIGOS_GESTO.QUADRO_FORA_DO_CLIPE, `O quadro ${quadro} não está dentro de nenhum clipe selecionado.`);
    }
    const comandos = alvos.map((id) => ({ tipo: TIPOS_COMANDO.DIVIDIR, clipeId: id, quadro }));
    return { ok: /** @type {const} */ (true), comando: comandos.length === 1 ? comandos[0] : { tipo: TIPOS_COMANDO.LOTE, comandos } };
}

/** @param {string[]} clipeIds */
export function planejarExcluir(clipeIds) {
    return clipeIds.length === 0
        ? recusa(CODIGOS_GESTO.SEM_SELECAO, 'Nenhum clipe selecionado.')
        : { ok: /** @type {const} */ (true), comando: { tipo: TIPOS_COMANDO.EXCLUIR, clipeIds: [...clipeIds] } };
}

/** @param {string[]} clipeIds */
export function planejarDuplicar(clipeIds) {
    return clipeIds.length === 0
        ? recusa(CODIGOS_GESTO.SEM_SELECAO, 'Nenhum clipe selecionado.')
        : { ok: /** @type {const} */ (true), comando: { tipo: TIPOS_COMANDO.DUPLICAR, clipeIds: [...clipeIds] } };
}

/** Campos numéricos editáveis do clipe e o comando que cada um produz. */
export const CAMPOS_EDITAVEIS = Object.freeze(['startFrame', 'durationFrames', 'gain', 'fadeIn', 'fadeOut']);

/**
 * Comando de uma edição numérica nas propriedades. Início usa `mover`, duração usa `aparar`;
 * ganho e fades usam `patch` do próprio clipe. O resultado final ainda passa por `validarProjeto`
 * em `aplicarComando` (ex.: duração além da fonte é recusada).
 * @param {Projeto} projeto
 * @param {string} clipeId
 * @param {string} campo
 * @param {unknown} valor
 */
export function planejarPropriedade(projeto, clipeId, campo, valor) {
    const indice = projeto.clips.findIndex((c) => c.id === clipeId);
    if (indice < 0) return recusa(CODIGOS_GESTO.CLIPE_INEXISTENTE, `Clipe "${clipeId}" não existe.`);
    const clipe = projeto.clips[indice];
    const numero = typeof valor === 'number' ? valor : Number(String(valor).trim().replace(',', '.'));
    if (!CAMPOS_EDITAVEIS.includes(campo) || !Number.isFinite(numero) || String(valor).trim() === '') {
        return recusa(CODIGOS_GESTO.PROPRIEDADE_INVALIDA, 'Valor numérico inválido.');
    }
    if (campo === 'startFrame' || campo === 'durationFrames' || campo === 'fadeIn' || campo === 'fadeOut') {
        if (!Number.isSafeInteger(numero) || numero < 0) {
            return recusa(CODIGOS_GESTO.PROPRIEDADE_INVALIDA, 'Use um número inteiro de quadros, 0 ou maior.');
        }
    }
    if (campo === 'gain' && numero < 0) return recusa(CODIGOS_GESTO.PROPRIEDADE_INVALIDA, 'O ganho não pode ser negativo.');
    if (campo === 'startFrame') {
        return numero === clipe.startFrame
            ? recusa(CODIGOS_GESTO.SEM_MUDANCA, 'Sem mudança.')
            : { ok: /** @type {const} */ (true), comando: { tipo: TIPOS_COMANDO.MOVER, clipeId, startFrame: numero } };
    }
    if (campo === 'durationFrames') {
        if (numero === clipe.durationFrames) return recusa(CODIGOS_GESTO.SEM_MUDANCA, 'Sem mudança.');
        if (numero < 1) return recusa(CODIGOS_GESTO.PROPRIEDADE_INVALIDA, 'A duração mínima é 1 quadro.');
        return { ok: /** @type {const} */ (true), comando: { tipo: TIPOS_COMANDO.APARAR, clipeId, fimFrame: clipe.startFrame + numero } };
    }
    if (numero === /** @type {any} */ (clipe)[campo]) return recusa(CODIGOS_GESTO.SEM_MUDANCA, 'Sem mudança.');
    const novo = { ...clipe, [campo]: numero };
    return {
        ok: /** @type {const} */ (true),
        comando: { tipo: TIPOS_COMANDO.PATCH, remover: [clipeId], inserir: [{ indice, clipe: novo }] },
    };
}

/**
 * Sessão de edição: aplica comandos, entrega o documento novo a `registrar` (que alimenta o
 * autosave) e guarda a inversa no histórico. `registrar` devolvendo `false` (somente leitura,
 * conflito) desfaz a tentativa sem rastro no histórico.
 * @param {{
 *   obterDocumento: () => Projeto | null,
 *   registrar: (documento: Projeto) => boolean,
 *   gerarId?: (prefixo?: string) => string,
 *   historico?: ReturnType<typeof criarHistorico>,
 * }} opcoes
 */
export function criarSessaoEdicao(opcoes) {
    const historico = opcoes.historico ?? criarHistorico();
    /** @param {Record<string, any>} comando @param {string} [rotulo] */
    function executar(comando, rotulo = String(comando.tipo)) {
        const doc = opcoes.obterDocumento();
        if (!doc) return recusa(CODIGOS_GESTO.SEM_DOCUMENTO, 'Nenhum projeto aberto.');
        const res = aplicarComando(doc, comando, { gerarId: opcoes.gerarId });
        if (!res.ok) return res;
        if (!opcoes.registrar(res.documento)) return recusa(CODIGOS_GESTO.SOMENTE_LEITURA, 'O projeto não aceita edição agora.');
        historico.registrar(res.inversa, rotulo);
        return res;
    }
    /** @param {'desfazer' | 'refazer'} qual */
    function percorrer(qual) {
        const doc = opcoes.obterDocumento();
        if (!doc) return recusa(CODIGOS_GESTO.SEM_DOCUMENTO, 'Nenhum projeto aberto.');
        const res = /** @type {any} */ (qual === 'desfazer' ? historico.desfazer(doc) : historico.refazer(doc));
        if (!res.ok) return res;
        opcoes.registrar(res.documento);
        return res;
    }
    return {
        executar,
        desfazer: () => percorrer('desfazer'),
        refazer: () => percorrer('refazer'),
        podeDesfazer: () => historico.podeDesfazer(),
        podeRefazer: () => historico.podeRefazer(),
        tamanho: () => historico.tamanho(),
        /** Descarta o histórico (reabertura/troca de projeto). */
        reiniciar: () => historico.limpar(),
        aviso: AVISO_HISTORICO_REABERTURA,
    };
}

/**
 * Tecla de desfazer/refazer conforme o padrão da plataforma: Ctrl/Cmd+Z, Ctrl/Cmd+Shift+Z, Ctrl+Y.
 * @param {{ key: string, ctrlKey: boolean, metaKey: boolean, shiftKey: boolean, altKey: boolean }} e
 * @returns {'desfazer' | 'refazer' | null}
 */
export function interpretarAtalhoHistorico(e) {
    if ((!e.ctrlKey && !e.metaKey) || e.altKey) return null;
    const k = e.key.toLowerCase();
    if (k === 'z') return e.shiftKey ? 'refazer' : 'desfazer';
    if (k === 'y' && !e.shiftKey) return 'refazer';
    return null;
}
