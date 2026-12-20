// @ts-check
// Transporte da prévia do Studio (ST07b): tocar, pausar, buscar, parar e repetir em quadros inteiros.
// Usa o contexto privado de `escuta.js` e o plano comum de `plano-audio.mjs`. `requestAnimationFrame` serve
// só à UI (posição); todo agendamento sai de `ctx.currentTime` e de índices de ciclo, sem acumular durações.

import { compilarPlano } from './plano-audio.mjs';
import { criarBufferDaVariante, criarExecucaoAudio, verificarCapacidadesMix } from './grafo-audio.js';
import { estimarOrcamentoReproducao } from './recursos.mjs';

/** Antecedência mínima centralizada entre `currentTime` e o primeiro quadro tocado. */
export const ANTECEDENCIA_MINIMA_SEGUNDOS = 0.1;
/** Janela de antecipação: ciclos de repetição são agendados quando começam dentro dela. */
export const JANELA_ANTECIPACAO_SEGUNDOS = 1.5;
/** Período do tick de manutenção (não define instantes de áudio). */
export const INTERVALO_TICK_MS = 250;
/** Menor seleção repetível, em segundos (evita enxame de nós). */
export const DURACAO_MINIMA_REPETICAO_SEGUNDOS = 0.05;

export const MENSAGEM_JANELA_PERDIDA =
    'A prévia foi interrompida: o navegador atrasou o agendamento do áudio além da janela de antecipação. Toque novamente.';
export const MENSAGEM_SUSPENSAO =
    'O áudio foi suspenso pelo navegador. A prévia foi pausada na posição atual; toque para retomar.';

/** @typedef {'parado' | 'preparando' | 'tocando' | 'pausado' | 'suspenso' | 'fechado'} EstadoTransporte */

/**
 * Adaptador de PCM: fontes do documento -> variante PCM do projeto, com pin por dono.
 * @typedef {Object} FontesPcm
 * @property {(fonte: import('./projeto.mjs').FonteProjeto) => { canais: Float32Array[], sampleRate: number, convertedFrames: number } | null} obterPcm
 * @property {(fonte: import('./projeto.mjs').FonteProjeto, dono: string) => boolean} pinar
 * @property {(fonte: import('./projeto.mjs').FonteProjeto, dono: string) => void} despinar
 * @property {() => number} [bytesPinados] Total de PCM pinado no cache (todos os donos); se ausente, usa a estimativa do plano.
 * @property {number} [limiteBytes] Teto de trabalho para PCM pinado mais cópias em `AudioBuffer`.
 */

/**
 * Liga o adaptador ao registro de mídias (`criarRegistroMidias`).
 * @param {{ obterDerivadoPcm: Function, pinarDerivadoPcm: Function, despinarDerivadoPcm: Function }} midias
 * @param {number} sampleRate
 * @returns {FontesPcm}
 */
export function criarFontesPcmDeMidias(midias, sampleRate) {
    return {
        obterPcm: (f) => midias.obterDerivadoPcm({ hash: f.hash, sampleRate }),
        pinar: (f, dono) => Boolean(midias.pinarDerivadoPcm({ hash: f.hash, sampleRate }, dono)),
        despinar: (f, dono) => { midias.despinarDerivadoPcm({ hash: f.hash, sampleRate }, dono); },
        bytesPinados: () => /** @type {any} */ (midias).obterResumoCachePcm?.().bytesPinados ?? 0,
        limiteBytes: /** @type {any} */ (midias).obterLimiteBytesTrabalhoPcm?.(),
    };
}

let contadorDono = 0;

/**
 * @param {{
 *   escuta: ReturnType<typeof import('./escuta.js').criarEscutaPrivada>,
 *   obterProjeto: () => import('./projeto.mjs').ProjetoStudioV1,
 *   fontesPcm: FontesPcm,
 *   relogio?: { agendarRepeticao: (fn: () => void, ms: number) => () => void },
 *   quadroAnimacao?: { pedir: (fn: () => void) => unknown, cancelar: (h: unknown) => void } | null,
 *   antecedenciaSegundos?: number,
 *   janelaSegundos?: number,
 *   obterSolo?: () => Iterable<string>,
 *   obterDisponibilidade?: () => Record<string, string> | Map<string, string> | undefined,
 * }} opcoes
 */
export function criarTransporte(opcoes) {
    const { escuta, obterProjeto, fontesPcm } = opcoes;
    const antecedencia = opcoes.antecedenciaSegundos ?? ANTECEDENCIA_MINIMA_SEGUNDOS;
    const janela = opcoes.janelaSegundos ?? JANELA_ANTECIPACAO_SEGUNDOS;
    const relogio = opcoes.relogio ?? {
        agendarRepeticao: (fn, ms) => {
            const id = setInterval(fn, ms);
            return () => clearInterval(id);
        },
    };
    const g = /** @type {any} */ (globalThis);
    const quadroAnim = opcoes.quadroAnimacao !== undefined
        ? opcoes.quadroAnimacao
        : (typeof g.requestAnimationFrame === 'function'
            ? { pedir: (/** @type {() => void} */ fn) => g.requestAnimationFrame(fn), cancelar: (/** @type {any} */ h) => g.cancelAnimationFrame?.(h) }
            : null);
    const dono = `transporte-${++contadorDono}`;

    /** @type {EstadoTransporte} */
    let estado = 'parado';
    /** @type {string | null} */
    let mensagem = null;
    let tokenSessao = 0;
    let fechado = false;
    /** @type {{ inicioFrame: number, fimFrame: number } | null} */
    let selecao = null;
    let repetir = false;
    /** @type {import('./plano-audio.mjs').PlanoAudio | null} */
    let plano = null;
    /** Posição relativa ao início da seleção quando não está tocando. */
    let posicaoRel = 0;

    /** @type {any} */
    let ctx = null;
    /** @type {ReturnType<typeof criarExecucaoAudio> | null} */
    let execucao = null;
    let geracaoExecucao = 0;
    let t0 = 0;
    let de0 = 0;
    let proximoCiclo = 0;
    /** @type {(() => void) | null} */
    let cancelarTick = null;
    /** @type {(() => void) | null} */
    let removerDescartavel = null;
    /** @type {(() => void) | null} */
    let removerEstadoCtx = null;
    /** @type {import('./projeto.mjs').FonteProjeto[]} */
    let fontesPinadas = [];
    /** @type {Map<string, any>} */
    let buffers = new Map();
    /** @type {any} */
    let bufferCtx = null;

    /** @type {Set<(s: ReturnType<typeof obterEstado>) => void>} */
    const ouvintes = new Set();
    /** @type {Set<(posicaoFrame: number) => void>} */
    const ouvintesPosicao = new Set();
    /** @type {unknown} */
    let uiHandle = null;

    /** @returns {EstadoTransporte} */
    function estadoAtual() { return estado; }

    function duracao() { return plano ? plano.duracaoFrames : 0; }

    function instante(/** @type {number} */ ciclo, /** @type {number} */ frame) {
        return t0 + (ciclo * duracao() + frame - de0) / /** @type {any} */ (plano).sampleRate;
    }

    function posicaoRelativaAtual() {
        if (estado !== 'tocando' || !plano || !ctx) return posicaoRel;
        const total = de0 + (ctx.currentTime - t0) * plano.sampleRate;
        if (total <= de0) return de0;
        const pos = repetir ? total % plano.duracaoFrames : Math.min(total, plano.duracaoFrames);
        return Math.floor(pos);
    }

    function obterEstado() {
        return {
            estado,
            mensagem,
            repetir,
            inicioFrame: selecao?.inicioFrame ?? 0,
            fimFrame: selecao?.fimFrame ?? 0,
            posicaoFrame: (selecao?.inicioFrame ?? 0) + posicaoRelativaAtual(),
            geracaoExecucao,
            nosAtivos: execucao ? execucao.nosAtivos() : 0,
        };
    }

    function notificar() {
        const snap = obterEstado();
        for (const fn of [...ouvintes]) {
            try { fn(snap); } catch { /* ouvinte de UI não quebra o áudio */ }
        }
        emitirPosicao();
        if (estado === 'tocando') ligarQuadroUi();
    }

    function emitirPosicao() {
        const p = obterEstado().posicaoFrame;
        for (const fn of [...ouvintesPosicao]) {
            try { fn(p); } catch { /* idem */ }
        }
    }

    function ligarQuadroUi() {
        if (uiHandle != null || !quadroAnim || ouvintesPosicao.size === 0 || estado !== 'tocando') return;
        uiHandle = quadroAnim.pedir(() => {
            uiHandle = null;
            if (estado !== 'tocando') return;
            emitirPosicao();
            ligarQuadroUi();
        });
    }

    function cancelarQuadroUi() {
        if (uiHandle != null && quadroAnim) quadroAnim.cancelar(uiHandle);
        uiHandle = null;
    }

    /** Descarta a execução atual, tick, observador de estado do contexto e registro na escuta. */
    function cancelarExecucao() {
        cancelarTick?.();
        cancelarTick = null;
        removerEstadoCtx?.();
        removerEstadoCtx = null;
        removerDescartavel?.();
        removerDescartavel = null;
        execucao?.cancelar();
        execucao = null;
        cancelarQuadroUi();
    }

    function liberarPins() {
        for (const f of fontesPinadas) {
            try { fontesPcm.despinar(f, dono); } catch { /* ignora */ }
        }
        fontesPinadas = [];
    }

    /** @param {string} motivo @param {string} texto */
    function falha(motivo, texto) {
        return /** @type {const} */ ({ ok: false, motivo, mensagem: texto });
    }

    /** Pausa preservando o quadro atual (usada por pausa do usuário, suspensão e parada externa). */
    function pausarInterno(/** @type {EstadoTransporte} */ novo, /** @type {string | null} */ texto) {
        if (estado === 'tocando') posicaoRel = posicaoRelativaAtual();
        tokenSessao += 1;
        cancelarExecucao();
        estado = novo;
        mensagem = texto;
        notificar();
    }

    /**
     * Agenda ciclos cujo início cai dentro da janela de antecipação. Retorna false se a janela foi perdida.
     */
    function agendarJanela() {
        if (!execucao || !plano || !ctx) return true;
        const agora = ctx.currentTime;
        const limite = agora + janela;
        const exec = execucao;
        const p = plano;
        for (;;) {
            const k = proximoCiclo;
            if (k > 0 && !repetir) break;
            const deFrame = k === 0 ? de0 : 0;
            const inicio = instante(k, deFrame);
            if (k > 0 && inicio >= limite) break;
            if (inicio < agora) {
                pausarInterno('parado', MENSAGEM_JANELA_PERDIDA);
                return false;
            }
            exec.agendarEventos({
                plano: p,
                bufferDaFonte: (id) => buffers.get(id),
                instanteDoQuadro: (f) => instante(k, f),
                deFrame,
            });
            proximoCiclo += 1;
            if (!repetir) break;
        }
        return true;
    }

    function tick() {
        if (estado !== 'tocando' || !ctx || !plano) return;
        if (repetir) {
            agendarJanela();
            return;
        }
        if (ctx.currentTime >= instante(0, plano.duracaoFrames)) concluir();
    }

    function concluir() {
        tokenSessao += 1;
        cancelarExecucao();
        posicaoRel = duracao();
        estado = 'parado';
        mensagem = null;
        notificar();
    }

    /** Cria execução nova a partir de `deRel` usando o contexto da escuta. Síncrona. */
    function iniciarExecucao(/** @type {number} */ deRel) {
        const destino = escuta.obterDestino();
        ctx = escuta.obterContexto();
        if (!ctx || !destino) return false;
        cancelarExecucao();
        const exec = criarExecucaoAudio(ctx, destino);
        execucao = exec;
        geracaoExecucao += 1;
        removerDescartavel = escuta.registrarDescartavel(() => {
            if (execucao !== exec || !exec.estaViva()) return;
            pausarInterno('pausado', 'A escuta foi parada; a prévia foi pausada.');
        });
        const c = ctx;
        const aoEstado = () => {
            if (execucao === exec && estado === 'tocando' && c.state !== 'running') pausarInterno('suspenso', MENSAGEM_SUSPENSAO);
        };
        if (typeof c.addEventListener === 'function') {
            c.addEventListener('statechange', aoEstado);
            removerEstadoCtx = () => c.removeEventListener?.('statechange', aoEstado);
        }
        de0 = deRel;
        t0 = c.currentTime + antecedencia;
        proximoCiclo = 0;
        estado = 'tocando';
        mensagem = null;
        if (!agendarJanela()) return false;
        cancelarTick = relogio.agendarRepeticao(tick, INTERVALO_TICK_MS);
        notificar();
        return true;
    }

    /**
     * Toca. Com `params`, define a seleção; sem, retoma de pausa/suspensão ou repete a seleção anterior.
     * @param {{
     *   inicioFrame?: number, fimFrame?: number, posicaoFrame?: number, repetir?: boolean,
     *   confirmarSimultaneo?: ((s: any) => boolean | Promise<boolean>) | null, permitirSimultaneo?: boolean,
     * }} [params]
     */
    async function tocar(params = {}) {
        if (fechado) return falha('transporte-fechado', 'O transporte está fechado.');
        if (estadoAtual() === 'preparando') return falha('ocupado', 'A prévia já está sendo preparada.');
        if (estadoAtual() === 'tocando' && params.inicioFrame === undefined) return { ok: true };

        if (params.inicioFrame !== undefined || params.fimFrame !== undefined) {
            const { inicioFrame, fimFrame } = params;
            if (!Number.isSafeInteger(inicioFrame) || !Number.isSafeInteger(fimFrame) || /** @type {number} */ (fimFrame) <= /** @type {number} */ (inicioFrame)) {
                return falha('selecao-invalida', 'A seleção precisa ser um intervalo não vazio em quadros.');
            }
            selecao = { inicioFrame: /** @type {number} */ (inicioFrame), fimFrame: /** @type {number} */ (fimFrame) };
            posicaoRel = params.posicaoFrame !== undefined ? Math.max(0, params.posicaoFrame - selecao.inicioFrame) : 0;
        }
        if (!selecao) return falha('sem-selecao', 'Não há seleção para tocar.');
        if (typeof params.repetir === 'boolean') repetir = params.repetir;

        tokenSessao += 1;
        const meu = tokenSessao;
        cancelarExecucao();
        estado = 'preparando';
        mensagem = null;
        notificar();

        const projeto = obterProjeto();
        const novo = compilarPlano(projeto, {
            inicioFrame: selecao.inicioFrame,
            fimFrame: selecao.fimFrame,
            modo: 'escuta',
            solo: opcoes.obterSolo?.(),
            disponibilidade: opcoes.obterDisponibilidade?.(),
        });
        const abortar = (/** @type {string} */ motivo, /** @type {string} */ texto) => {
            liberarPins();
            estado = 'parado';
            mensagem = texto;
            notificar();
            return falha(motivo, texto);
        };
        if (!novo.ok) return abortar('selecao-invalida', novo.erro.mensagem);
        if (novo.bloqueado) {
            const r = abortar('plano-bloqueado', `Há ${novo.problemas.length} clipe(s) sem mídia disponível: ${novo.problemas[0].mensagem}`);
            return { ...r, problemas: novo.problemas };
        }
        if (repetir && novo.duracaoFrames < novo.sampleRate * DURACAO_MINIMA_REPETICAO_SEGUNDOS) {
            return abortar('repeticao-curta', 'A seleção é curta demais para repetir.');
        }
        plano = novo;
        if (posicaoRel >= novo.duracaoFrames) posicaoRel = 0;

        // Pin antes de tocar; recusa antes de começar se não couber.
        liberarPins();
        const porId = new Map(projeto.sources.map((f) => [f.id, f]));
        /** @type {Map<string, { canais: Float32Array[], sampleRate: number, convertedFrames: number }>} */
        const variantes = new Map();
        for (const id of novo.recursos.fontesPin) {
            const fonte = /** @type {import('./projeto.mjs').FonteProjeto} */ (porId.get(id));
            const variante = fontesPcm.obterPcm(fonte);
            if (!variante || variante.sampleRate !== novo.sampleRate) {
                return abortar('pcm-indisponivel', `O áudio decodificado de "${fonte.name}" não está na memória na taxa do projeto.`);
            }
            if (!fontesPcm.pinar(fonte, dono)) {
                return abortar('pin-recusado', `Não foi possível reservar memória para "${fonte.name}".`);
            }
            fontesPinadas.push(fonte);
            variantes.set(id, variante);
        }

        // Orçamento: PCM pinado + cópias em AudioBuffer (uma por fonte do plano) antes de tocar.
        const orcamento = estimarOrcamentoReproducao({
            bytesPcmPinados: Math.max(fontesPcm.bytesPinados?.() ?? 0, novo.recursos.bytesPcmEstimados),
            fontes: novo.recursos.fontesPin.map((id) => {
                const f = /** @type {import('./projeto.mjs').FonteProjeto} */ (porId.get(id));
                return { quadros: f.projectFrames, canais: f.channels };
            }),
            limiteBytesTrabalho: fontesPcm.limiteBytes,
        });
        if (!orcamento.ok) return abortar('orcamento-excedido', orcamento.mensagem);

        const res = await escuta.iniciar({
            confirmarSimultaneo: params.confirmarSimultaneo ?? null,
            permitirSimultaneo: params.permitirSimultaneo,
        });
        if (fechado || meu !== tokenSessao) return falha('cancelado', 'A solicitação foi substituída ou cancelada.');
        if (!res.ok) {
            return abortar(res.motivo, res.mensagem ?? 'A escuta privada não pôde ser iniciada.');
        }

        const bloqueioMix = verificarCapacidadesMix(res.contexto, novo);
        if (bloqueioMix) return abortar('pan-indisponivel', bloqueioMix);

        if (bufferCtx !== res.contexto) {
            buffers = new Map();
            bufferCtx = res.contexto;
        }
        // Só ficam as cópias das fontes do plano atual (as demais não estão em uso e seriam memória a mais).
        for (const id of [...buffers.keys()]) if (!variantes.has(id)) buffers.delete(id);
        try {
            for (const [id, variante] of variantes) {
                if (!buffers.has(id)) buffers.set(id, criarBufferDaVariante(res.contexto, variante));
            }
        } catch (erro) {
            return abortar('erro-buffer', erro instanceof Error ? erro.message : 'Falha ao preparar o áudio.');
        }

        if (!iniciarExecucao(posicaoRel)) {
            return estadoAtual() === 'tocando' ? falha('erro', 'Falha ao agendar.') : falha('janela-perdida', mensagem ?? MENSAGEM_JANELA_PERDIDA);
        }
        return { ok: true };
    }

    function pausar() {
        if (estado !== 'tocando') return false;
        pausarInterno('pausado', null);
        return true;
    }

    /**
     * Busca (quadro absoluto da timeline). Invalida a execução atual e recria as fontes com offset.
     * @param {number} quadroAbsoluto
     */
    function buscar(quadroAbsoluto) {
        if (fechado || !selecao) return false;
        const dur = selecao.fimFrame - selecao.inicioFrame;
        const rel = Math.min(Math.max(0, Math.floor(quadroAbsoluto) - selecao.inicioFrame), dur);
        if (estadoAtual() === 'tocando') return iniciarExecucao(Math.min(rel, Math.max(0, dur - 1)));
        posicaoRel = rel;
        notificar();
        return true;
    }

    async function parar() {
        if (fechado) return false;
        tokenSessao += 1;
        cancelarExecucao();
        liberarPins();
        posicaoRel = 0;
        estado = 'parado';
        mensagem = null;
        notificar();
        await escuta.parar();
        return true;
    }

    function fechar() {
        if (fechado) return false;
        fechado = true;
        tokenSessao += 1;
        cancelarExecucao();
        liberarPins();
        buffers = new Map();
        bufferCtx = null;
        estado = 'fechado';
        mensagem = null;
        notificar();
        ouvintes.clear();
        ouvintesPosicao.clear();
        return true;
    }

    // Fechar a escuta privada encerra o transporte junto.
    escuta.registrarDescartavel(() => { fechar(); }, 'ciclo');

    return {
        tocar,
        pausar,
        buscar,
        parar,
        fechar,
        obterEstado,
        nosAtivos: () => (execucao ? execucao.nosAtivos() : 0),
        /** Pico de amostra por pista e do mestre da execução atual (`null` se parado). Só leitura. */
        lerPicos: () => (execucao ? execucao.lerPicos() : null),
        /** @param {(s: ReturnType<typeof obterEstado>) => void} fn */
        aoMudarEstado(fn) { ouvintes.add(fn); return () => { ouvintes.delete(fn); }; },
        /** @param {(posicaoFrame: number) => void} fn */
        aoMudarPosicao(fn) {
            ouvintesPosicao.add(fn);
            ligarQuadroUi();
            return () => { ouvintesPosicao.delete(fn); };
        },
    };
}
