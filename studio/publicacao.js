// @ts-check
// Publicações do Studio (ST12a): WAV renderizado + manifesto, guardados no store `publications` como versões
// imutáveis, independentes do projeto, das fontes e de `derived`. Também guarda as pendências de integração
// (estado `pendente`/`integrada`/`descartada`, idempotentes por ID) que ST12b consome no player/cenas.
//
// Não existe transação única entre o IndexedDB do Studio e o `localStorage` das cenas: por isso a mídia e o
// manifesto são gravados (e verificados) ANTES de qualquer integração, e a integração é uma pendência
// retomável, nunca um efeito colateral da publicação.
//
// A URL de reprodução (`URL.createObjectURL`) nasce em `resolver` e é revogada em `liberar`; nunca é persistida.

import { calcularSha256Bytes } from './midias.js';
import { BYTES_CABECALHO_WAV } from './wav.mjs';
import { CODIGOS_ERRO_REPOSITORIO } from './repositorio.js';

export const DESTINOS_PUBLICACAO = Object.freeze(['faixa', 'sfx', 'cena']);
export const ESTADOS_INTEGRACAO = Object.freeze({ PENDENTE: 'pendente', INTEGRADA: 'integrada', DESCARTADA: 'descartada' });
export const MIME_WAV = 'audio/wav';
const PREFIXO_INTEGRACAO = 'integracao:';

export const CODIGOS_PUBLICACAO = Object.freeze({
    ENTRADA_INVALIDA: 'ENTRADA_INVALIDA',
    MANIFESTO_INVALIDO: 'MANIFESTO_INVALIDO',
    WAV_INVALIDO: 'WAV_INVALIDO',
    HASH_DIVERGENTE: 'HASH_DIVERGENTE',
    RENDER_RECUSADO: 'RENDER_RECUSADO',
    NAO_ENCONTRADA: 'NAO_ENCONTRADA',
    QUOTA_EXCEDIDA: 'QUOTA_EXCEDIDA',
    CANCELADO: 'CANCELADO',
    CONFLITO_VERSAO: 'CONFLITO_VERSAO',
    TRANSICAO_INVALIDA: 'TRANSICAO_INVALIDA',
    FALHA_REPOSITORIO: 'FALHA_REPOSITORIO',
    URL_INDISPONIVEL: 'URL_INDISPONIVEL',
});

/**
 * @typedef {Object} ManifestoPublicacao
 * @property {string} publicacaoId ID estável da publicação (todas as versões compartilham).
 * @property {number} versao Inteiro >= 1; cada nova versão incrementa.
 * @property {string} projectId
 * @property {number} projectRevision Revisão congelada que originou o áudio.
 * @property {string} nome
 * @property {'faixa' | 'sfx' | 'cena'} destino
 * @property {'wav'} formato
 * @property {'audio/wav'} mime
 * @property {number} canais
 * @property {number} sampleRate
 * @property {number} quadros
 * @property {number} picoAmostra Pico de amostra (não é true peak).
 * @property {string} hash SHA-256 hex dos bytes do WAV.
 * @property {number} bytes Tamanho do WAV (44 + quadros * canais * 2).
 * @property {string} criadoEm
 */

/**
 * @typedef {Object} RegistroIntegracao
 * @property {string} integracaoId
 * @property {string} publicacaoId
 * @property {number} versao
 * @property {'faixa' | 'sfx' | 'cena'} destino
 * @property {'pendente' | 'integrada' | 'descartada'} estado
 * @property {string} criadoEm
 * @property {string} atualizadoEm
 * @property {unknown} [resultado] Dado opcional da integração concluída (ex.: ID da faixa no player).
 */

/** @typedef {{ ok: false, codigo: string, mensagem: string }} FalhaPublicacao */

/** @param {string} codigo @param {string} mensagem @returns {FalhaPublicacao} */
function falha(codigo, mensagem) {
    return { ok: false, codigo, mensagem };
}

const ehInteiro = (/** @type {unknown} */ n, min = 0) => typeof n === 'number' && Number.isSafeInteger(n) && n >= min;
const ehTexto = (/** @type {unknown} */ t) => typeof t === 'string' && t.trim().length > 0;
const ID_VALIDO = /^[\w.-]{1,128}$/;

/**
 * Valida um manifesto de publicação. Não consulta bytes.
 * @param {unknown} m
 * @returns {{ ok: true, manifesto: ManifestoPublicacao } | FalhaPublicacao}
 */
export function validarManifesto(m) {
    const bad = (/** @type {string} */ msg) => falha(CODIGOS_PUBLICACAO.MANIFESTO_INVALIDO, `Manifesto inválido: ${msg}`);
    if (!m || typeof m !== 'object') return bad('objeto ausente.');
    const x = /** @type {Record<string, unknown>} */ (m);
    if (typeof x.publicacaoId !== 'string' || !ID_VALIDO.test(x.publicacaoId)) return bad('publicacaoId.');
    if (!ehInteiro(x.versao, 1)) return bad('versao.');
    if (!ehTexto(x.projectId)) return bad('projectId.');
    if (!ehInteiro(x.projectRevision, 0)) return bad('projectRevision.');
    if (!ehTexto(x.nome)) return bad('nome.');
    if (!DESTINOS_PUBLICACAO.includes(/** @type {string} */ (x.destino))) return bad('destino.');
    if (x.formato !== 'wav') return bad('formato.');
    if (x.mime !== MIME_WAV) return bad('mime.');
    if (!ehInteiro(x.canais, 1) || /** @type {number} */ (x.canais) > 2) return bad('canais.');
    if (!ehInteiro(x.sampleRate, 1)) return bad('sampleRate.');
    if (!ehInteiro(x.quadros, 1)) return bad('quadros.');
    if (typeof x.picoAmostra !== 'number' || !Number.isFinite(x.picoAmostra) || x.picoAmostra < 0) return bad('picoAmostra.');
    if (typeof x.hash !== 'string' || !/^[0-9a-f]{64}$/.test(x.hash)) return bad('hash.');
    if (!ehInteiro(x.bytes, BYTES_CABECALHO_WAV)) return bad('bytes.');
    if (x.bytes !== BYTES_CABECALHO_WAV + /** @type {number} */ (x.quadros) * /** @type {number} */ (x.canais) * 2) {
        return bad('bytes não bate com quadros e canais.');
    }
    if (!ehTexto(x.criadoEm)) return bad('criadoEm.');
    return { ok: true, manifesto: /** @type {ManifestoPublicacao} */ (x) };
}

/**
 * Lê o cabeçalho de um WAV PCM 16-bit de 44 bytes (o que `codificarWavPcm16` produz).
 * @param {Uint8Array} bytes
 * @returns {{ ok: true, canais: number, sampleRate: number, quadros: number } | FalhaPublicacao}
 */
export function lerCabecalhoWav(bytes) {
    const bad = (/** @type {string} */ msg) => falha(CODIGOS_PUBLICACAO.WAV_INVALIDO, `WAV inválido: ${msg}`);
    if (!(bytes instanceof Uint8Array) || bytes.length < BYTES_CABECALHO_WAV) return bad('menor que o cabeçalho.');
    const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const tag = (/** @type {number} */ o) => String.fromCharCode(bytes[o], bytes[o + 1], bytes[o + 2], bytes[o + 3]);
    if (tag(0) !== 'RIFF' || tag(8) !== 'WAVE' || tag(12) !== 'fmt ' || tag(36) !== 'data') return bad('marcadores RIFF/WAVE/fmt/data ausentes.');
    if (v.getUint16(20, true) !== 1 || v.getUint16(34, true) !== 16) return bad('não é PCM 16-bit.');
    const canais = v.getUint16(22, true);
    const sampleRate = v.getUint32(24, true);
    const bytesDados = v.getUint32(40, true);
    if (canais < 1 || sampleRate < 1) return bad('canais ou taxa inválidos.');
    if (BYTES_CABECALHO_WAV + bytesDados !== bytes.length || bytesDados % (canais * 2) !== 0) return bad('tamanho dos dados não bate com o arquivo.');
    return { ok: true, canais, sampleRate, quadros: bytesDados / (canais * 2) };
}

/**
 * @param {{
 *   repositorio: ReturnType<typeof import('./repositorio.js').criarRepositorioStudio>,
 *   criarUrl?: ((blob: Blob) => string) | null,
 *   revogarUrl?: ((url: string) => void) | null,
 *   agora?: () => string,
 *   gerarId?: () => string,
 * }} opcoes
 */
export function criarServicoPublicacoes(opcoes) {
    const repo = opcoes.repositorio;
    const agora = opcoes.agora ?? (() => new Date().toISOString());
    const gerarId = opcoes.gerarId ?? (() => `pub-${globalThis.crypto.randomUUID()}`);
    const criarUrl = opcoes.criarUrl ?? (typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function' ? (/** @type {Blob} */ b) => URL.createObjectURL(b) : null);
    const revogarUrl = opcoes.revogarUrl ?? (typeof URL !== 'undefined' && typeof URL.revokeObjectURL === 'function' ? (/** @type {string} */ u) => URL.revokeObjectURL(u) : () => {});
    /** @type {Set<string>} */
    const urlsAtivas = new Set();

    const idVersao = (/** @type {string} */ publicacaoId, /** @type {number} */ versao) => `${publicacaoId}@v${versao}`;

    /** @param {unknown} erro @returns {FalhaPublicacao} */
    function traduzirErro(erro) {
        const e = /** @type {{ codigo?: string, name?: string, message?: string }} */ (erro ?? {});
        if (e.codigo === CODIGOS_ERRO_REPOSITORIO.ABORTADO || e.name === 'AbortError') return falha(CODIGOS_PUBLICACAO.CANCELADO, 'Publicação cancelada.');
        if (e.codigo === CODIGOS_ERRO_REPOSITORIO.QUOTA_EXCEDIDA) return falha(CODIGOS_PUBLICACAO.QUOTA_EXCEDIDA, 'Sem espaço no armazenamento do navegador para publicar. A versão anterior foi mantida.');
        return falha(CODIGOS_PUBLICACAO.FALHA_REPOSITORIO, e.message ?? 'Falha ao acessar as publicações.');
    }

    /** @returns {Promise<Record<string, any>[]>} */
    async function registrosDeVersao() {
        const todos = /** @type {Record<string, any>[]} */ (/** @type {unknown} */ (await repo.listarPublicacoes()));
        return todos.filter((r) => r.tipo === 'versao' && r.manifesto);
    }

    /**
     * Valida e grava os bytes de um WAV como nova versão. Falhas (quota, cancelamento, validação) não alteram
     * versões anteriores: cada versão é um registro novo, criado só se o ID ainda não existir.
     * @param {{
     *   bytes: Uint8Array, projectId: string, projectRevision: number, nome: string,
     *   destino: 'faixa' | 'sfx' | 'cena', picoAmostra: number, publicacaoId?: string,
     *   hashEsperado?: string, signal?: AbortSignal,
     * }} p
     * @returns {Promise<{ ok: true, manifesto: ManifestoPublicacao } | FalhaPublicacao>}
     */
    async function publicarWav(p) {
        if (p.signal?.aborted) return falha(CODIGOS_PUBLICACAO.CANCELADO, 'Publicação cancelada.');
        const cab = lerCabecalhoWav(p.bytes);
        if (!cab.ok) return cab;
        const publicacaoId = p.publicacaoId ?? gerarId();
        if (typeof publicacaoId !== 'string' || !ID_VALIDO.test(publicacaoId)) return falha(CODIGOS_PUBLICACAO.ENTRADA_INVALIDA, 'publicacaoId inválido.');
        let hash;
        try {
            hash = await calcularSha256Bytes(p.bytes, { signal: p.signal });
        } catch (e) {
            return traduzirErro(e);
        }
        if (p.hashEsperado !== undefined && p.hashEsperado !== hash) {
            return falha(CODIGOS_PUBLICACAO.HASH_DIVERGENTE, 'O hash informado não corresponde aos bytes do WAV.');
        }
        try {
            for (let tentativa = 0; tentativa < 3; tentativa += 1) {
                if (p.signal?.aborted) return falha(CODIGOS_PUBLICACAO.CANCELADO, 'Publicação cancelada.');
                const existentes = (await registrosDeVersao()).filter((r) => r.publicacaoId === publicacaoId);
                const versao = existentes.reduce((m, r) => Math.max(m, r.versao), 0) + 1;
                /** @type {ManifestoPublicacao} */
                const manifesto = {
                    publicacaoId, versao, projectId: p.projectId, projectRevision: p.projectRevision, nome: p.nome,
                    destino: p.destino, formato: 'wav', mime: MIME_WAV, canais: cab.canais, sampleRate: cab.sampleRate,
                    quadros: cab.quadros, picoAmostra: p.picoAmostra, hash, bytes: p.bytes.length, criadoEm: agora(),
                };
                const valido = validarManifesto(manifesto);
                if (!valido.ok) return valido;
                try {
                    await repo.criarPublicacaoImutavel({
                        id: idVersao(publicacaoId, versao),
                        projectId: p.projectId, projectRevision: p.projectRevision, hash, formato: 'wav', mimeType: MIME_WAV,
                        blob: new Blob([/** @type {BlobPart} */ (p.bytes)], { type: MIME_WAV }),
                        manifesto: /** @type {Record<string, unknown>} */ (/** @type {unknown} */ (manifesto)),
                        tipo: 'versao', publicacaoId, versao,
                    }, { signal: p.signal });
                    return { ok: true, manifesto };
                } catch (e) {
                    if (/** @type {any} */ (e)?.codigo === CODIGOS_ERRO_REPOSITORIO.REGISTRO_EXISTENTE) continue; // outra aba publicou antes
                    throw e;
                }
            }
            return falha(CODIGOS_PUBLICACAO.CONFLITO_VERSAO, 'Outra publicação concorrente ocupou a versão; tente novamente.');
        } catch (e) {
            return traduzirErro(e);
        }
    }

    /**
     * Publica o resultado de um render (ST11a/b). O render já foi feito sobre a revisão congelada informada.
     * @param {{
     *   render: import('./renderizador.js').ResultadoRender, projectId: string, projectRevision: number, nome: string,
     *   destino: 'faixa' | 'sfx' | 'cena', publicacaoId?: string, confirmarClipping?: boolean, signal?: AbortSignal,
     * }} p
     */
    async function publicar(p) {
        if (!p.render || p.render.ok !== true || typeof p.render.gerarWav !== 'function') return falha(CODIGOS_PUBLICACAO.ENTRADA_INVALIDA, 'Resultado de render inválido.');
        if (!ehTexto(p.projectId) || !ehInteiro(p.projectRevision, 0) || !ehTexto(p.nome) || !DESTINOS_PUBLICACAO.includes(p.destino)) {
            return falha(CODIGOS_PUBLICACAO.ENTRADA_INVALIDA, 'projectId, projectRevision, nome e destino são obrigatórios.');
        }
        const wav = p.render.gerarWav({ confirmarClipping: p.confirmarClipping === true });
        if (!wav.ok) return falha(CODIGOS_PUBLICACAO.RENDER_RECUSADO, wav.mensagem);
        return publicarWav({
            bytes: wav.bytes, projectId: p.projectId, projectRevision: p.projectRevision, nome: p.nome, destino: p.destino,
            picoAmostra: p.render.analise.picoAmostra, publicacaoId: p.publicacaoId, signal: p.signal,
        });
    }

    /**
     * Manifestos de todas as versões, ordenados por publicação e versão. Filtros opcionais.
     * @param {{ publicacaoId?: string, destino?: string, projectId?: string }} [filtro]
     * @returns {Promise<ManifestoPublicacao[]>}
     */
    async function listarVersoes(filtro = {}) {
        const regs = await registrosDeVersao();
        return regs
            .map((r) => /** @type {ManifestoPublicacao} */ (r.manifesto))
            .filter((m) => validarManifesto(m).ok)
            .filter((m) => (filtro.publicacaoId === undefined || m.publicacaoId === filtro.publicacaoId)
                && (filtro.destino === undefined || m.destino === filtro.destino)
                && (filtro.projectId === undefined || m.projectId === filtro.projectId))
            .sort((a, b) => (a.publicacaoId < b.publicacaoId ? -1 : a.publicacaoId > b.publicacaoId ? 1 : a.versao - b.versao));
    }

    /**
     * Catálogo leve: a última versão de cada publicação, sem tocar nos bytes.
     * @param {{ destino?: string }} [filtro]
     * @returns {Promise<ManifestoPublicacao[]>}
     */
    async function listar(filtro = {}) {
        /** @type {Map<string, ManifestoPublicacao>} */
        const ultimas = new Map();
        for (const m of await listarVersoes(filtro)) ultimas.set(m.publicacaoId, m);
        return [...ultimas.values()];
    }

    /**
     * Resolve uma versão por (publicacaoId[, versao]) ou por hash e devolve blob, manifesto e uma URL de
     * reprodução nova. Sem `versao`, usa a mais recente. Recalcula o SHA-256 dos bytes (desligável).
     * Chame `liberar(resultado)` ao terminar de tocar.
     * @param {{ publicacaoId?: string, versao?: number, hash?: string, comUrl?: boolean, verificarHash?: boolean, signal?: AbortSignal }} p
     * @returns {Promise<{ ok: true, manifesto: ManifestoPublicacao, blob: Blob, url: string | null } | FalhaPublicacao>}
     */
    async function resolver(p) {
        if (!p || (p.publicacaoId === undefined && p.hash === undefined)) return falha(CODIGOS_PUBLICACAO.ENTRADA_INVALIDA, 'Informe publicacaoId ou hash.');
        try {
            const regs = (await registrosDeVersao())
                .filter((r) => (p.publicacaoId === undefined || r.publicacaoId === p.publicacaoId)
                    && (p.versao === undefined || r.versao === p.versao)
                    && (p.hash === undefined || r.manifesto?.hash === p.hash))
                .sort((a, b) => b.versao - a.versao);
            const reg = regs[0];
            if (!reg) return falha(CODIGOS_PUBLICACAO.NAO_ENCONTRADA, 'Publicação não encontrada.');
            const valido = validarManifesto(reg.manifesto);
            if (!valido.ok) return valido;
            const blob = reg.blob;
            if (!(blob instanceof Blob) || blob.size !== valido.manifesto.bytes) {
                return falha(CODIGOS_PUBLICACAO.WAV_INVALIDO, 'O áudio guardado não bate com o manifesto.');
            }
            if (p.verificarHash !== false) {
                const hash = await calcularSha256Bytes(new Uint8Array(await blob.arrayBuffer()), { signal: p.signal });
                if (hash !== valido.manifesto.hash) return falha(CODIGOS_PUBLICACAO.HASH_DIVERGENTE, 'O áudio guardado está corrompido (hash divergente).');
            }
            let url = null;
            if (p.comUrl !== false) {
                if (!criarUrl) return falha(CODIGOS_PUBLICACAO.URL_INDISPONIVEL, 'Este ambiente não cria URLs de reprodução.');
                url = criarUrl(blob);
                urlsAtivas.add(url);
            }
            return { ok: true, manifesto: valido.manifesto, blob, url };
        } catch (e) {
            return traduzirErro(e);
        }
    }

    /**
     * Revoga a URL de reprodução (idempotente). Aceita a URL ou o resultado de `resolver`.
     * @param {string | { url?: string | null } | null | undefined} alvo
     */
    function liberar(alvo) {
        const url = typeof alvo === 'string' ? alvo : alvo?.url;
        if (!url || !urlsAtivas.has(url)) return false;
        urlsAtivas.delete(url);
        revogarUrl?.(url);
        return true;
    }

    /** Revoga todas as URLs ainda vivas. */
    function liberarTudo() {
        for (const u of [...urlsAtivas]) liberar(u);
    }

    // --- Integração pendente (idempotente por ID) ---------------------------------------------------------

    /** @param {Record<string, any>} r @returns {RegistroIntegracao} */
    const paraIntegracao = (r) => /** @type {RegistroIntegracao} */ (r.integracao);

    /**
     * Registra a intenção de integrar uma versão publicada (player/cenas, ST12b). Repetir com o mesmo ID não
     * duplica nem reabre uma integração já concluída ou descartada. ID padrão: publicação + versão + destino.
     * @param {{ publicacaoId: string, versao: number, destino?: 'faixa' | 'sfx' | 'cena', integracaoId?: string }} p
     * @returns {Promise<{ ok: true, integracao: RegistroIntegracao, criada: boolean } | FalhaPublicacao>}
     */
    async function registrarIntegracao(p) {
        try {
            const reg = (await registrosDeVersao()).find((r) => r.publicacaoId === p?.publicacaoId && r.versao === p?.versao);
            if (!reg) return falha(CODIGOS_PUBLICACAO.NAO_ENCONTRADA, 'Só é possível integrar uma versão já publicada.');
            const manifesto = /** @type {ManifestoPublicacao} */ (reg.manifesto);
            const destino = p.destino ?? manifesto.destino;
            if (!DESTINOS_PUBLICACAO.includes(destino)) return falha(CODIGOS_PUBLICACAO.ENTRADA_INVALIDA, 'destino inválido.');
            const integracaoId = p.integracaoId ?? `${manifesto.publicacaoId}@v${manifesto.versao}:${destino}`;
            if (typeof integracaoId !== 'string' || !integracaoId.trim() || integracaoId.length > 200) return falha(CODIGOS_PUBLICACAO.ENTRADA_INVALIDA, 'integracaoId inválido.');
            const t = agora();
            const r = await repo.atualizarPublicacao(PREFIXO_INTEGRACAO + integracaoId, (atual) => (atual ? null : /** @type {any} */ ({
                id: PREFIXO_INTEGRACAO + integracaoId, tipo: 'integracao', publicacaoId: manifesto.publicacaoId, versao: manifesto.versao,
                estado: ESTADOS_INTEGRACAO.PENDENTE, criadaEm: t,
                integracao: { integracaoId, publicacaoId: manifesto.publicacaoId, versao: manifesto.versao, destino, estado: ESTADOS_INTEGRACAO.PENDENTE, criadoEm: t, atualizadoEm: t },
            })));
            return { ok: true, integracao: paraIntegracao(/** @type {any} */ (r.registro)), criada: r.alterado };
        } catch (e) {
            return traduzirErro(e);
        }
    }

    /**
     * @param {string} integracaoId
     * @param {'integrada' | 'descartada'} destinoEstado
     * @param {unknown} resultado
     */
    async function transicionar(integracaoId, destinoEstado, resultado) {
        try {
            /** @type {FalhaPublicacao | null} */
            let recusa = null;
            const r = await repo.atualizarPublicacao(PREFIXO_INTEGRACAO + integracaoId, (atual) => {
                if (!atual) { recusa = falha(CODIGOS_PUBLICACAO.NAO_ENCONTRADA, 'Integração não encontrada.'); return null; }
                const info = paraIntegracao(/** @type {any} */ (atual));
                if (info.estado === destinoEstado) return null; // repetir é no-op
                if (info.estado !== ESTADOS_INTEGRACAO.PENDENTE) {
                    recusa = falha(CODIGOS_PUBLICACAO.TRANSICAO_INVALIDA, `Integração já está ${info.estado}.`);
                    return null;
                }
                const novo = { ...info, estado: destinoEstado, atualizadoEm: agora(), ...(resultado !== undefined ? { resultado } : {}) };
                return /** @type {any} */ ({ ...atual, estado: destinoEstado, integracao: novo });
            });
            if (recusa) return recusa;
            return { ok: true, integracao: paraIntegracao(/** @type {any} */ (r.registro)), alterada: r.alterado };
        } catch (e) {
            return traduzirErro(e);
        }
    }

    /** Marca como integrada (idempotente). @param {string} integracaoId @param {unknown} [resultado] */
    const marcarIntegrada = (integracaoId, resultado) => transicionar(integracaoId, ESTADOS_INTEGRACAO.INTEGRADA, resultado);
    /** Descarta uma pendência (idempotente). @param {string} integracaoId */
    const descartarIntegracao = (integracaoId) => transicionar(integracaoId, ESTADOS_INTEGRACAO.DESCARTADA, undefined);

    /**
     * Lista integrações, opcionalmente por estado ou publicação.
     * @param {{ estado?: string, publicacaoId?: string }} [filtro]
     * @returns {Promise<RegistroIntegracao[]>}
     */
    async function listarIntegracoes(filtro = {}) {
        const todos = /** @type {Record<string, any>[]} */ (/** @type {unknown} */ (await repo.listarPublicacoes()));
        return todos
            .filter((r) => r.tipo === 'integracao' && r.integracao)
            .map(paraIntegracao)
            .filter((i) => (filtro.estado === undefined || i.estado === filtro.estado) && (filtro.publicacaoId === undefined || i.publicacaoId === filtro.publicacaoId))
            .sort((a, b) => (a.criadoEm < b.criadoEm ? -1 : a.criadoEm > b.criadoEm ? 1 : 0));
    }

    return Object.freeze({
        publicar, publicarWav, listar, listarVersoes, resolver, liberar, liberarTudo,
        registrarIntegracao, marcarIntegrada, descartarIntegracao, listarIntegracoes,
    });
}
