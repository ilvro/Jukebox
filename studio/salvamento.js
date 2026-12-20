// @ts-check
// Controlador de salvamento: autosave, serialização por projeto, conflitos entre abas,
// exportação de emergência em caso de quota e guarda de saída.

import { clonarProjeto } from './projeto.mjs';
import {
    CODIGOS_ERRO_REPOSITORIO,
    ErroRepositorioStudio,
    ehErroQuota,
} from './repositorio.js';

export const ATRASO_AUTOSAVE_PADRAO_MS = 1000;

export const ESTADO_SALVAMENTO = Object.freeze({
    SALVO: /** @type {const} */ ('salvo'),
    ALTERADO: /** @type {const} */ ('alterado'),
    SALVANDO: /** @type {const} */ ('salvando'),
    ERRO: /** @type {const} */ ('erro'),
    CONFLITO: /** @type {const} */ ('conflito'),
    SOMENTE_LEITURA: /** @type {const} */ ('somente-leitura'),
});

export const ACAO_SAIDA = Object.freeze({
    SALVAR_E_SAIR: /** @type {const} */ ('salvar-e-sair'),
    FICAR: /** @type {const} */ ('ficar'),
    DESCARTAR_E_SAIR: /** @type {const} */ ('descartar-e-sair'),
});

/** @typedef {'salvo' | 'alterado' | 'salvando' | 'erro' | 'conflito' | 'somente-leitura'} EstadoSalvamento */
/** @typedef {'salvar-e-sair' | 'ficar' | 'descartar-e-sair'} AcaoSaida */

/**
 * Detalhes de conflito de revisão (detectado na transação ou sinalizado via BroadcastChannel).
 * @typedef {Object} DetalheConflitoSalvamento
 * @property {string} projectId
 * @property {number} revisaoLocal
 * @property {number} revisaoAtual
 * @property {'transacao' | 'broadcast'} origem
 * @property {string} mensagem
 */

/**
 * Detalhes de erro de salvamento (inclusive quota esgotada).
 * @typedef {Object} DetalheErroSalvamento
 * @property {string} codigo
 * @property {string} mensagem
 * @property {boolean} quotaEsgotada
 */

/**
 * Snapshot observável do estado de salvamento para a UI.
 * @typedef {Object} SnapshotSalvamento
 * @property {EstadoSalvamento} estado
 * @property {string | null} projectId
 * @property {string | null} nomeProjeto
 * @property {number} revisaoConfirmada
 * @property {boolean} temAlteracoesNaoSalvas
 * @property {boolean} podeSalvar
 * @property {boolean} somenteLeitura
 * @property {boolean} escrevendo
 * @property {boolean} autosaveAgendado
 * @property {boolean} avisoSaidaPendente
 * @property {string | null} ultimoSalvoEm
 * @property {DetalheConflitoSalvamento | null} conflito
 * @property {DetalheErroSalvamento | null} erro
 */

/**
 * Pacote JSON de exportação de emergência gerado quando há erro de quota ou falha de gravação.
 * @typedef {Object} ExportacaoEmergenciaStudio
 * @property {string} nomeArquivo
 * @property {string} json
 * @property {Uint8Array} bytes
 * @property {{
 *   formato: 'jukebox-studio-emergencia-v1',
 *   exportadoEm: string,
 *   motivo: string,
 *   revisaoConfirmada: number,
 *   temAlteracoesNaoSalvas: boolean,
 *   documento: import('./projeto.mjs').ProjetoStudioV1,
 *   inventarioFontes: Array<{
 *     id: string,
 *     hash: string,
 *     name: string,
 *     mimeType: string,
 *     originalSampleRate: number,
 *     channels: number,
 *     originalFrames: number,
 *     projectFrames: number,
 *     availability: string,
 *     blobEmMemoria: boolean,
 *   }>,
 * }} dados
 */

/**
 * Interface mínima do repositório consumida pelo controlador de salvamento.
 * @typedef {Object} RepositorioSalvamentoCompat
 * @property {(projeto: import('./projeto.mjs').ProjetoStudioV1, revisaoEsperada: number, opcoes?: {
 *   blobsPorHash?: Map<string, import('./repositorio.js').EntradaBlobPorHash> | Record<string, import('./repositorio.js').EntradaBlobPorHash> | null,
 *   registroMidias?: import('./repositorio.js').RegistroMidiasCompat | null,
 *   signal?: AbortSignal,
 * }) => Promise<import('./repositorio.js').ResultadoSalvamentoProjeto>} salvar
 * @property {(id: string, opcoes?: { revisao?: number }) => Promise<import('./repositorio.js').ResultadoAberturaProjeto | null>} abrir
 */

/**
 * Canal opcional compatível com `BroadcastChannel` para notificações informativas entre abas.
 * @typedef {Object} CanalBroadcastEscuta
 * @property {(tipo: 'message', ouvinte: (evento: { data: unknown }) => void) => void} [addEventListener]
 * @property {(tipo: 'message', ouvinte: (evento: { data: unknown }) => void) => void} [removeEventListener]
 */

/**
 * Interface mínima de registro de mídias para enriquecer o inventário de emergência e salvar blobs.
 * @typedef {import('./repositorio.js').RegistroMidiasCompat & {
 *   possuiHash?: (hash: string) => boolean,
 * }} RegistroMidiasSalvamentoCompat
 */

/**
 * Opções de criação do controlador de salvamento do Studio.
 * @typedef {Object} OpcoesControladorSalvamento
 * @property {RepositorioSalvamentoCompat} repositorio
 * @property {number} [atrasoAutosaveMs]
 * @property {(fn: () => void, ms: number) => unknown} [agendarTimer]
 * @property {(id: unknown) => void} [cancelarTimer]
 * @property {(prefixo?: string) => string} [gerarId]
 * @property {() => string} [agora]
 * @property {CanalBroadcastEscuta | null} [broadcastChannel]
 * @property {RegistroMidiasSalvamentoCompat | null} [registroMidias]
 */

let contadorCopia = 0;

/**
 * @param {string} [prefixo='prj']
 * @returns {string}
 */
function gerarIdCopiaPadrao(prefixo = 'prj') {
    if (typeof globalThis.crypto?.randomUUID === 'function') {
        return `${prefixo}-${globalThis.crypto.randomUUID()}`;
    }
    contadorCopia += 1;
    return `${prefixo}-${Date.now().toString(36)}-${contadorCopia.toString(36)}`;
}

/**
 * Cria o controlador de salvamento e conflitos do Studio.
 * Escritas são serializadas; edição durante uma escrita mantém o estado `alterado`. Conflito nunca sobrescreve
 * (`recarregarDoRepositorio()` ou `salvarComoCopia()`) e quota esgotada nunca descarta dados
 * (`gerarExportacaoEmergencia()`).
 *
 * @param {OpcoesControladorSalvamento} opcoes
 */
export function criarControladorSalvamento(opcoes) {
    if (!opcoes || !opcoes.repositorio) {
        throw new TypeError('criarControladorSalvamento requer um repositorio.');
    }

    const repositorio = opcoes.repositorio;
    const atrasoAutosaveMs =
        typeof opcoes.atrasoAutosaveMs === 'number' &&
        Number.isFinite(opcoes.atrasoAutosaveMs) &&
        opcoes.atrasoAutosaveMs >= 0
            ? Math.floor(opcoes.atrasoAutosaveMs)
            : ATRASO_AUTOSAVE_PADRAO_MS;
    const agendarTimer = typeof opcoes.agendarTimer === 'function'
        ? opcoes.agendarTimer
        : (/** @type {() => void} */ fn, /** @type {number} */ ms) => setTimeout(fn, ms);
    const cancelarTimer = typeof opcoes.cancelarTimer === 'function'
        ? opcoes.cancelarTimer
        : (/** @type {unknown} */ id) => clearTimeout(/** @type {any} */ (id));
    const gerarId = typeof opcoes.gerarId === 'function' ? opcoes.gerarId : gerarIdCopiaPadrao;
    const agora = typeof opcoes.agora === 'function' ? opcoes.agora : () => new Date().toISOString();
    const broadcastChannel = opcoes.broadcastChannel ?? null;
    const registroMidias = opcoes.registroMidias ?? null;

    /** @type {import('./projeto.mjs').ProjetoStudioV1 | null} */
    let projetoAtual = null;
    /** @type {import('./projeto.mjs').ProjetoStudioV1 | null} */
    let ultimoProjetoSalvo = null;
    let revisaoConfirmada = 0;
    let versaoLocal = 0;
    let versaoSalva = 0;
    let somenteLeitura = false;
    /** @type {EstadoSalvamento} */
    let estado = ESTADO_SALVAMENTO.SALVO;
    /** @type {DetalheConflitoSalvamento | null} */
    let conflitoAtual = null;
    /** @type {DetalheErroSalvamento | null} */
    let erroAtual = null;
    let avisoSaidaPendente = false;
    /** @type {string | null} */
    let ultimoSalvoEm = null;
    let escrevendo = false;
    /** @type {Promise<unknown> | null} */
    let promessaEscritaAtual = null;
    /** @type {unknown | null} */
    let timerAutosave = null;
    let fechado = false;

    /** @type {Set<(snap: SnapshotSalvamento) => void>} */
    const ouvintes = new Set();

    function limparTimerAutosave() {
        if (timerAutosave !== null) {
            cancelarTimer(timerAutosave);
            timerAutosave = null;
        }
    }

    /** @returns {boolean} */
    function temAlteracoesNaoSalvas() {
        if (!projetoAtual || somenteLeitura) return false;
        return (
            versaoLocal > versaoSalva ||
            escrevendo ||
            estado === ESTADO_SALVAMENTO.ALTERADO ||
            estado === ESTADO_SALVAMENTO.ERRO ||
            estado === ESTADO_SALVAMENTO.CONFLITO
        );
    }

    /** @returns {SnapshotSalvamento} */
    function obterEstado() {
        const alterado = temAlteracoesNaoSalvas();
        return {
            estado,
            projectId: projetoAtual ? projetoAtual.id : null,
            nomeProjeto: projetoAtual ? projetoAtual.name : null,
            revisaoConfirmada,
            temAlteracoesNaoSalvas: alterado,
            podeSalvar: Boolean(projetoAtual && !somenteLeitura && !escrevendo && !conflitoAtual),
            somenteLeitura,
            escrevendo,
            autosaveAgendado: timerAutosave !== null,
            avisoSaidaPendente,
            ultimoSalvoEm,
            conflito: conflitoAtual ? { ...conflitoAtual } : null,
            erro: erroAtual ? { ...erroAtual } : null,
        };
    }

    function notificar() {
        const snap = obterEstado();
        for (const fn of [...ouvintes]) {
            try {
                fn(snap);
            } catch {
                // Falha em ouvinte de UI não deve quebrar o estado de salvamento
            }
        }
    }

    function agendarAutosave() {
        limparTimerAutosave();
        if (fechado || !projetoAtual || somenteLeitura || conflitoAtual) return;
        timerAutosave = agendarTimer(() => {
            timerAutosave = null;
            if (fechado || !projetoAtual || somenteLeitura || conflitoAtual) return;
            if (versaoLocal > versaoSalva && !escrevendo) {
                void salvarAgora();
            }
        }, atrasoAutosaveMs);
    }

    /**
     * Sinaliza atualização feita por outra aba (a autoridade segue sendo a transação do repositório).
     * @param {{ data: unknown }} evento
     */
    function aoReceberMensagemCanal(evento) {
        if (fechado || !projetoAtual || somenteLeitura) return;
        const dados = evento?.data;
        if (!dados || typeof dados !== 'object') return;
        const msg = /** @type {Record<string, unknown>} */ (dados);
        if (msg.tipo !== 'revisao-salva') return;
        if (msg.projectId !== projetoAtual.id) return;
        if (typeof msg.revision !== 'number' || msg.revision <= revisaoConfirmada) return;

        // Com escrita nossa em curso, a transação decide.
        if (escrevendo) return;

        limparTimerAutosave();
        conflitoAtual = {
            projectId: projetoAtual.id,
            revisaoLocal: revisaoConfirmada,
            revisaoAtual: msg.revision,
            origem: 'broadcast',
            mensagem: `Outra aba salvou a revisão ${msg.revision} deste projeto. Recarregue ou salve como nova cópia para não sobrescrever alterações.`,
        };
        estado = ESTADO_SALVAMENTO.CONFLITO;
        notificar();
    }

    if (broadcastChannel && typeof broadcastChannel.addEventListener === 'function') {
        broadcastChannel.addEventListener('message', aoReceberMensagemCanal);
    }

    /**
     * Define o projeto ativo (ou `null` para limpar).
     * @param {import('./projeto.mjs').ProjetoStudioV1 | null} projeto
     * @param {{
     *   revisaoBase?: number,
     *   somenteLeitura?: boolean,
     *   salvoInicialmente?: boolean,
     * }} [opcoesProjeto={}]
     * @returns {SnapshotSalvamento}
     */
    function definirProjeto(projeto, opcoesProjeto = {}) {
        limparTimerAutosave();
        erroAtual = null;
        conflitoAtual = null;
        avisoSaidaPendente = false;

        if (!projeto) {
            projetoAtual = null;
            ultimoProjetoSalvo = null;
            revisaoConfirmada = 0;
            versaoLocal = 0;
            versaoSalva = 0;
            somenteLeitura = false;
            ultimoSalvoEm = null;
            estado = ESTADO_SALVAMENTO.SALVO;
            notificar();
            return obterEstado();
        }

        const copia = clonarProjeto(projeto);
        const revBase = typeof opcoesProjeto.revisaoBase === 'number'
            ? opcoesProjeto.revisaoBase
            : (typeof copia.revision === 'number' ? copia.revision : 0);

        projetoAtual = copia;
        revisaoConfirmada = revBase;
        somenteLeitura = Boolean(opcoesProjeto.somenteLeitura);

        const salvoInicial = somenteLeitura || (opcoesProjeto.salvoInicialmente ?? (revBase > 0));
        ultimoProjetoSalvo = salvoInicial ? clonarProjeto(copia) : null;
        versaoLocal = salvoInicial ? 0 : 1;
        versaoSalva = 0;
        estado = somenteLeitura
            ? ESTADO_SALVAMENTO.SOMENTE_LEITURA
            : (salvoInicial ? ESTADO_SALVAMENTO.SALVO : ESTADO_SALVAMENTO.ALTERADO);

        notificar();
        return obterEstado();
    }

    /**
     * Registra uma edição local, marcando-o como alterado e agendando autosave. Durante uma gravação,
     * a nova versão permanece suja após o término dela.
     * @param {import('./projeto.mjs').ProjetoStudioV1} novoProjeto
     * @param {{ autosave?: boolean }} [opcoesAlt={}]
     * @returns {boolean}
     */
    function registrarAlteracao(novoProjeto, opcoesAlt = {}) {
        if (fechado || !projetoAtual || somenteLeitura) return false;

        projetoAtual = clonarProjeto(novoProjeto);
        versaoLocal += 1;
        erroAtual = null;

        if (!escrevendo && !conflitoAtual) {
            estado = ESTADO_SALVAMENTO.ALTERADO;
            if (opcoesAlt.autosave !== false) {
                agendarAutosave();
            }
        }

        notificar();
        return true;
    }

    /**
     * Registra uma falha de gravação (estado `erro`); nunca descarta dados.
     * @param {unknown} erro
     * @returns {{ codigo: string, quotaEsgotada: boolean }}
     */
    function registrarFalha(erro) {
        const quotaEsgotada = ehErroQuota(erro);
        const codigo = erro instanceof ErroRepositorioStudio
            ? erro.codigo
            : (quotaEsgotada ? CODIGOS_ERRO_REPOSITORIO.QUOTA_EXCEDIDA : 'ERRO_SALVAMENTO');
        erroAtual = { codigo, mensagem: erro instanceof Error ? erro.message : String(erro), quotaEsgotada };
        estado = ESTADO_SALVAMENTO.ERRO;
        notificar();
        return { codigo, quotaEsgotada };
    }

    /**
     * Salva o projeto atual; nunca há duas escritas simultâneas na mesma aba.
     * @param {{
     *   blobsPorHash?: Map<string, import('./repositorio.js').EntradaBlobPorHash> | Record<string, import('./repositorio.js').EntradaBlobPorHash> | null,
     *   signal?: AbortSignal,
     * }} [opcoesSalvar={}]
     * @returns {Promise<{
     *   ok: boolean,
     *   motivo?: string,
     *   resultado?: import('./repositorio.js').ResultadoSalvamentoProjeto,
     *   aindaAlterado?: boolean,
     *   conflito?: DetalheConflitoSalvamento,
     *   quotaEsgotada?: boolean,
     *   erro?: unknown,
     * }>}
     */
    async function salvarAgora(opcoesSalvar = {}) {
        if (fechado || !projetoAtual) {
            return { ok: false, motivo: 'SEM_PROJETO' };
        }
        if (somenteLeitura) {
            return { ok: false, motivo: 'SOMENTE_LEITURA' };
        }
        if (conflitoAtual) {
            return { ok: false, motivo: CODIGOS_ERRO_REPOSITORIO.CONFLITO_REVISAO, conflito: { ...conflitoAtual } };
        }

        if (escrevendo && promessaEscritaAtual) {
            await promessaEscritaAtual;
            if (fechado || !projetoAtual || somenteLeitura) {
                return { ok: false, motivo: 'CANCELADO' };
            }
            const conflitoAposEspera = /** @type {DetalheConflitoSalvamento | null} */ (conflitoAtual);
            if (conflitoAposEspera) {
                return { ok: false, motivo: CODIGOS_ERRO_REPOSITORIO.CONFLITO_REVISAO, conflito: { ...conflitoAposEspera } };
            }
            if (versaoLocal <= versaoSalva) {
                return { ok: true, aindaAlterado: false };
            }
            return salvarAgora(opcoesSalvar);
        }

        limparTimerAutosave();

        const snapshotProjeto = clonarProjeto(projetoAtual);
        const versaoEmEscrita = versaoLocal;
        const revisaoEsperada = revisaoConfirmada;
        const idProjetoEmEscrita = snapshotProjeto.id;

        escrevendo = true;
        erroAtual = null;
        estado = ESTADO_SALVAMENTO.SALVANDO;
        notificar();

        const tarefa = (async () => {
            try {
                const res = await repositorio.salvar(snapshotProjeto, revisaoEsperada, {
                    blobsPorHash: opcoesSalvar.blobsPorHash,
                    registroMidias,
                    signal: opcoesSalvar.signal,
                });

                escrevendo = false;

                if (fechado || !projetoAtual || projetoAtual.id !== idProjetoEmEscrita) {
                    return { ok: true, resultado: res, aindaAlterado: false };
                }

                revisaoConfirmada = res.revisao;
                ultimoProjetoSalvo = clonarProjeto(res.projeto);
                versaoSalva = versaoEmEscrita;
                ultimoSalvoEm = res.ponteiro.savedAt;
                erroAtual = null;

                // Edição durante a escrita: permanece 'alterado' e agenda novo autosave.
                const houveEdicaoDuranteEscrita = versaoLocal > versaoEmEscrita;
                projetoAtual = {
                    ...projetoAtual,
                    revision: res.revisao,
                    updatedAt: res.projeto.updatedAt,
                };

                if (conflitoAtual) {
                    estado = ESTADO_SALVAMENTO.CONFLITO;
                } else if (houveEdicaoDuranteEscrita) {
                    estado = ESTADO_SALVAMENTO.ALTERADO;
                    agendarAutosave();
                } else {
                    estado = ESTADO_SALVAMENTO.SALVO;
                }

                notificar();
                return { ok: true, resultado: res, aindaAlterado: houveEdicaoDuranteEscrita };
            } catch (erro) {
                escrevendo = false;

                if (fechado) {
                    return { ok: false, motivo: 'FECHADO', erro };
                }

                if (erro instanceof ErroRepositorioStudio && erro.codigo === CODIGOS_ERRO_REPOSITORIO.CONFLITO_REVISAO) {
                    conflitoAtual = {
                        projectId: idProjetoEmEscrita,
                        revisaoLocal: revisaoEsperada,
                        revisaoAtual: erro.revisaoAtual ?? revisaoEsperada + 1,
                        origem: 'transacao',
                        mensagem: erro.message,
                    };
                    estado = ESTADO_SALVAMENTO.CONFLITO;
                    notificar();
                    return {
                        ok: false,
                        motivo: CODIGOS_ERRO_REPOSITORIO.CONFLITO_REVISAO,
                        conflito: { ...conflitoAtual },
                        erro,
                    };
                }

                const { codigo, quotaEsgotada } = registrarFalha(erro);
                return { ok: false, motivo: codigo, quotaEsgotada, erro };
            }
        })();

        promessaEscritaAtual = tarefa;
        try {
            return await tarefa;
        } finally {
            if (promessaEscritaAtual === tarefa) {
                promessaEscritaAtual = null;
            }
        }
    }

    /**
     * Resolve conflito recarregando a revisão mais recente do repositório.
     * @returns {Promise<{ ok: boolean, projeto?: import('./projeto.mjs').ProjetoStudioV1, revisao?: number, motivo?: string }>}
     */
    async function recarregarDoRepositorio() {
        if (fechado || !projetoAtual) {
            return { ok: false, motivo: 'SEM_PROJETO' };
        }
        limparTimerAutosave();
        const aberto = await repositorio.abrir(projetoAtual.id);
        if (!aberto) {
            return { ok: false, motivo: 'NAO_ENCONTRADO' };
        }

        projetoAtual = clonarProjeto(aberto.projeto);
        ultimoProjetoSalvo = clonarProjeto(aberto.projeto);
        revisaoConfirmada = aberto.revisao;
        versaoSalva = versaoLocal;
        ultimoSalvoEm = aberto.savedAt;
        conflitoAtual = null;
        erroAtual = null;
        avisoSaidaPendente = false;
        estado = somenteLeitura ? ESTADO_SALVAMENTO.SOMENTE_LEITURA : ESTADO_SALVAMENTO.SALVO;
        notificar();

        return { ok: true, projeto: clonarProjeto(projetoAtual), revisao: revisaoConfirmada };
    }

    /**
     * Salva o documento atual como nova cópia com novo ID (revisão 0 -> 1).
     * @param {{
     *   novoNome?: string,
     *   gerarId?: (prefixo?: string) => string,
     *   blobsPorHash?: Map<string, import('./repositorio.js').EntradaBlobPorHash> | Record<string, import('./repositorio.js').EntradaBlobPorHash> | null,
     *   signal?: AbortSignal,
     * }} [opcoesCopia={}]
     * @returns {Promise<{
     *   ok: boolean,
     *   resultado?: import('./repositorio.js').ResultadoSalvamentoProjeto,
     *   motivo?: string,
     *   quotaEsgotada?: boolean,
     *   erro?: unknown,
     * }>}
     */
    async function salvarComoCopia(opcoesCopia = {}) {
        if (fechado || !projetoAtual) {
            return { ok: false, motivo: 'SEM_PROJETO' };
        }
        if (somenteLeitura) {
            return { ok: false, motivo: 'SOMENTE_LEITURA' };
        }

        limparTimerAutosave();

        const gerador = typeof opcoesCopia.gerarId === 'function' ? opcoesCopia.gerarId : gerarId;
        const instante = agora();
        const nomeBase = projetoAtual.name || 'Projeto';
        const nomeCopia = typeof opcoesCopia.novoNome === 'string' && opcoesCopia.novoNome.trim()
            ? opcoesCopia.novoNome.trim()
            : `${nomeBase} (cópia)`;

        /** @type {import('./projeto.mjs').ProjetoStudioV1} */
        const copia = {
            ...clonarProjeto(projetoAtual),
            id: gerador('prj'),
            revision: 0,
            name: nomeCopia,
            createdAt: instante,
            updatedAt: instante,
        };

        escrevendo = true;
        erroAtual = null;
        estado = ESTADO_SALVAMENTO.SALVANDO;
        notificar();

        try {
            const res = await repositorio.salvar(copia, 0, {
                blobsPorHash: opcoesCopia.blobsPorHash,
                registroMidias,
                signal: opcoesCopia.signal,
            });
            escrevendo = false;
            projetoAtual = clonarProjeto(res.projeto);
            ultimoProjetoSalvo = clonarProjeto(res.projeto);
            revisaoConfirmada = res.revisao;
            versaoSalva = versaoLocal;
            ultimoSalvoEm = res.ponteiro.savedAt;
            conflitoAtual = null;
            erroAtual = null;
            avisoSaidaPendente = false;
            estado = ESTADO_SALVAMENTO.SALVO;
            notificar();
            return { ok: true, resultado: res };
        } catch (erro) {
            escrevendo = false;
            const { codigo, quotaEsgotada } = registrarFalha(erro);
            return { ok: false, motivo: codigo, quotaEsgotada, erro };
        }
    }

    /**
     * Pacote JSON de emergência (documento + inventário de fontes); não altera estado nem repositório.
     * @returns {ExportacaoEmergenciaStudio | null}
     */
    function gerarExportacaoEmergencia() {
        if (!projetoAtual) return null;

        const exportadoEm = agora();
        const documento = clonarProjeto(projetoAtual);
        const inventarioFontes = documento.sources.map((fonte) => ({
            id: fonte.id,
            hash: fonte.hash,
            name: fonte.name,
            mimeType: fonte.mimeType,
            originalSampleRate: fonte.originalSampleRate,
            channels: fonte.channels,
            originalFrames: fonte.originalFrames,
            projectFrames: fonte.projectFrames,
            availability: fonte.availability,
            blobEmMemoria: typeof registroMidias?.possuiHash === 'function'
                ? registroMidias.possuiHash(fonte.hash)
                : false,
        }));

        const dados = {
            formato: /** @type {const} */ ('jukebox-studio-emergencia-v1'),
            exportadoEm,
            motivo: erroAtual?.codigo ?? (conflitoAtual ? CODIGOS_ERRO_REPOSITORIO.CONFLITO_REVISAO : 'EXPORTACAO_MANUAL'),
            revisaoConfirmada,
            temAlteracoesNaoSalvas: temAlteracoesNaoSalvas(),
            documento,
            inventarioFontes,
        };

        const json = JSON.stringify(dados, null, 2);
        const bytes = new TextEncoder().encode(json);
        const nomeSeguro = (documento.id || 'projeto-studio').replace(/[^a-zA-Z0-9._-]+/g, '-');
        const nomeArquivo = `${nomeSeguro}.emergencia.json`;

        return { nomeArquivo, json, bytes, dados };
    }

    /**
     * Descarta só as alterações não salvas, restaurando a última revisão confirmada.
     * @returns {{ restaurado: boolean, projeto: import('./projeto.mjs').ProjetoStudioV1 | null, revisao: number }}
     */
    function descartarAlteracoesNaoSalvas() {
        limparTimerAutosave();
        avisoSaidaPendente = false;
        erroAtual = null;
        conflitoAtual = null;

        if (ultimoProjetoSalvo) {
            projetoAtual = clonarProjeto(ultimoProjetoSalvo);
            versaoSalva = versaoLocal;
            estado = somenteLeitura ? ESTADO_SALVAMENTO.SOMENTE_LEITURA : ESTADO_SALVAMENTO.SALVO;
            notificar();
            return { restaurado: true, projeto: clonarProjeto(projetoAtual), revisao: revisaoConfirmada };
        }

        projetoAtual = null;
        versaoSalva = versaoLocal;
        revisaoConfirmada = 0;
        estado = ESTADO_SALVAMENTO.SALVO;
        notificar();
        return { restaurado: false, projeto: null, revisao: 0 };
    }

    /**
     * Informa se pode sair ou se há mudanças não salvas a decidir.
     * @returns {{ podeSairImediatamente: boolean, opcoes: AcaoSaida[] }}
     */
    function solicitarSaida() {
        if (!temAlteracoesNaoSalvas()) {
            avisoSaidaPendente = false;
            return { podeSairImediatamente: true, opcoes: [] };
        }
        avisoSaidaPendente = true;
        notificar();
        return {
            podeSairImediatamente: false,
            opcoes: [
                ACAO_SAIDA.SALVAR_E_SAIR,
                ACAO_SAIDA.FICAR,
                ACAO_SAIDA.DESCARTAR_E_SAIR,
            ],
        };
    }

    /**
     * Executa a escolha do usuário no diálogo de saída.
     * @param {AcaoSaida} acao
     * @returns {Promise<{
     *   sair: boolean,
     *   acao: AcaoSaida,
     *   revisaoPreservada?: number,
     *   resultado?: import('./repositorio.js').ResultadoSalvamentoProjeto,
     *   motivo?: string,
     * }>}
     */
    async function decidirSaida(acao) {
        if (acao === ACAO_SAIDA.FICAR) {
            avisoSaidaPendente = false;
            notificar();
            return { sair: false, acao };
        }

        if (acao === ACAO_SAIDA.DESCARTAR_E_SAIR) {
            const descarte = descartarAlteracoesNaoSalvas();
            return { sair: true, acao, revisaoPreservada: descarte.revisao };
        }

        if (acao === ACAO_SAIDA.SALVAR_E_SAIR) {
            const salvo = await salvarAgora();
            if (salvo.ok && !salvo.aindaAlterado) {
                avisoSaidaPendente = false;
                notificar();
                return { sair: true, acao, resultado: salvo.resultado };
            }
            // Falha ou nova edição durante a escrita: permanece no Studio.
            avisoSaidaPendente = false;
            notificar();
            return { sair: false, acao, motivo: salvo.motivo ?? 'PENDENTE' };
        }

        return { sair: false, acao };
    }

    /**
     * @returns {import('./projeto.mjs').ProjetoStudioV1 | null}
     */
    function obterProjetoAtual() {
        return projetoAtual ? clonarProjeto(projetoAtual) : null;
    }

    /**
     * @param {(snap: SnapshotSalvamento) => void} fn
     * @returns {() => void}
     */
    function aoMudarEstado(fn) {
        if (typeof fn !== 'function') return () => {};
        ouvintes.add(fn);
        return () => {
            ouvintes.delete(fn);
        };
    }

    function fechar() {
        if (fechado) return;
        fechado = true;
        limparTimerAutosave();
        if (broadcastChannel && typeof broadcastChannel.removeEventListener === 'function') {
            broadcastChannel.removeEventListener('message', aoReceberMensagemCanal);
        }
        ouvintes.clear();
    }

    return Object.freeze({
        definirProjeto,
        registrarAlteracao,
        salvarAgora,
        recarregarDoRepositorio,
        salvarComoCopia,
        gerarExportacaoEmergencia,
        descartarAlteracoesNaoSalvas,
        solicitarSaida,
        decidirSaida,
        temAlteracoesNaoSalvas,
        obterProjetoAtual,
        obterEstado,
        aoMudarEstado,
        fechar,
    });
}
