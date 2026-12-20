// @ts-check
// Recuperação, abertura parcial com diagnóstico de mídia ausente, religação por hash
// e exportação de backup inicial do Studio (ST04c).

import { DISPONIBILIDADE_FONTE, clonarProjeto } from './projeto.mjs';
import { CODIGOS_RELIGACAO, religarMidiaPorHash } from './midias.js';

/** Identificador de formato do manifesto de backup inicial (antes do pacote ZIP ST14). */
export const FORMATO_BACKUP_STUDIO = 'jukebox-studio-backup-v1';

/**
 * Fonte ausente identificada durante a abertura parcial ou diagnóstico do projeto.
 * @typedef {Object} FonteAusenteDiagnostico
 * @property {string} sourceId
 * @property {string} hash
 * @property {string} name
 * @property {string} mimeType
 * @property {string} availability
 */

/**
 * Clipe indisponível por referenciar uma fonte com blob ausente ou pendente.
 * @typedef {Object} ClipeIndisponivelDiagnostico
 * @property {string} clipId
 * @property {string} trackId
 * @property {string} sourceId
 * @property {string} hash
 * @property {number} startFrame
 * @property {number} durationFrames
 */

/**
 * Resultado da checagem de prontidão para renderização/exportação.
 * Mídia necessária ausente bloqueia o render sem impedir edição ou religação.
 * @typedef {Object} ProntidaoRenderProjeto
 * @property {boolean} pronto
 * @property {boolean} bloqueado
 * @property {true} podeEditar
 * @property {FonteAusenteDiagnostico[]} fontesFaltantes
 * @property {ClipeIndisponivelDiagnostico[]} clipesBloqueados
 * @property {string | null} motivo
 */

/**
 * Resultado da abertura de projeto com diagnóstico de disponibilidade de mídia.
 * @typedef {import('./repositorio.js').ResultadoAberturaProjeto & {
 *   aberturaParcial: boolean,
 *   fontesDisponiveis: string[],
 *   fontesAusentes: FonteAusenteDiagnostico[],
 *   clipesIndisponiveis: ClipeIndisponivelDiagnostico[],
 *   prontidaoRender: ProntidaoRenderProjeto,
 * }} ResultadoAberturaComDiagnostico
 */

/**
 * Entrada de inventário do backup inicial.
 * @typedef {Object} ItemInventarioBackup
 * @property {string} sourceId
 * @property {string} hash
 * @property {string} name
 * @property {string} mimeType
 * @property {number | null} byteLength
 * @property {boolean} disponivel
 * @property {string | null} nomeArquivoBackup
 */

/**
 * Arquivo binário individual incluído no backup inicial.
 * @typedef {Object} ArquivoIndividualBackup
 * @property {string} hash
 * @property {string} nomeArquivo
 * @property {string} mimeType
 * @property {number} byteLength
 * @property {Blob} blob
 */

/**
 * Pacote de backup inicial (manifesto + inventário + arquivos individuais).
 * @typedef {Object} ResultadoBackupProjeto
 * @property {string} nomeArquivoManifesto
 * @property {string} manifestoJson
 * @property {Uint8Array} manifestoBytes
 * @property {{
 *   formato: 'jukebox-studio-backup-v1',
 *   criadoEm: string,
 *   projectId: string,
 *   projectRevision: number,
 *   projectName: string,
 *   sampleRate: number,
 *   documento: import('./projeto.mjs').ProjetoStudioV1,
 *   inventario: ItemInventarioBackup[],
 * }} manifesto
 * @property {ArquivoIndividualBackup[]} arquivos
 * @property {string[]} fontesAusentes
 */

/**
 * Normaliza um conjunto opcional de hashes disponíveis em `Set<string>`.
 * @param {Iterable<string> | null | undefined} fontesDisponiveis
 * @returns {Set<string> | null}
 */
function normalizarConjuntoHashes(fontesDisponiveis) {
    if (fontesDisponiveis == null) return null;
    /** @type {Set<string>} */
    const set = new Set();
    for (const h of fontesDisponiveis) {
        if (typeof h === 'string' && h.trim()) {
            set.add(h.trim().toLowerCase());
        }
    }
    return set;
}

/**
 * Sanitiza um nome de arquivo para uso determinístico no inventário de backup.
 * @param {string} nome
 * @returns {string}
 */
function sanitizarNomeArquivo(nome) {
    const limpo = String(nome || 'midia')
        .replace(/[/\\?%*:|"<>]/g, '-')
        .replace(/\s+/g, '-')
        .replace(/-+/g, '-')
        .replace(/^-|-$/g, '');
    return limpo || 'midia';
}

/**
 * Verifica se todas as mídias necessárias aos clipes do projeto estão disponíveis para renderização.
 * Bloqueia render/exportação quando alguma mídia necessária está ausente, sem impedir edição ou religação (`podeEditar: true`).
 *
 * @param {import('./projeto.mjs').ProjetoStudioV1} projeto
 * @param {{ fontesDisponiveis?: Iterable<string> | null }} [opcoes={}]
 * @returns {ProntidaoRenderProjeto}
 */
export function verificarProntidaoRender(projeto, opcoes = {}) {
    const conjuntoDisponivel = normalizarConjuntoHashes(opcoes.fontesDisponiveis);

    /** @type {Map<string, import('./projeto.mjs').FonteProjeto>} */
    const fontesPorId = new Map();
    for (const fonte of projeto.sources) {
        fontesPorId.set(fonte.id, fonte);
    }

    /** @type {Map<string, FonteAusenteDiagnostico>} */
    const faltantesPorId = new Map();
    /** @type {ClipeIndisponivelDiagnostico[]} */
    const clipesBloqueados = [];

    for (const clipe of projeto.clips) {
        const fonte = fontesPorId.get(clipe.sourceId);
        if (!fonte) continue;

        const hashNorm = fonte.hash.trim().toLowerCase();
        const disponivel = conjuntoDisponivel !== null
            ? conjuntoDisponivel.has(hashNorm)
            : fonte.availability === DISPONIBILIDADE_FONTE.DISPONIVEL;

        if (!disponivel) {
            if (!faltantesPorId.has(fonte.id)) {
                faltantesPorId.set(fonte.id, {
                    sourceId: fonte.id,
                    hash: fonte.hash,
                    name: fonte.name,
                    mimeType: fonte.mimeType,
                    availability: fonte.availability,
                });
            }
            clipesBloqueados.push({
                clipId: clipe.id,
                trackId: clipe.trackId,
                sourceId: fonte.id,
                hash: fonte.hash,
                startFrame: clipe.startFrame,
                durationFrames: clipe.durationFrames,
            });
        }
    }

    const fontesFaltantes = [...faltantesPorId.values()];
    const bloqueado = fontesFaltantes.length > 0;

    return {
        pronto: !bloqueado,
        bloqueado,
        podeEditar: true,
        fontesFaltantes,
        clipesBloqueados,
        motivo: bloqueado
            ? `Renderização bloqueada: ${fontesFaltantes.length} fonte(s) necessária(s) a ${clipesBloqueados.length} clipe(s) estão indisponíveis. Religue os arquivos pelo hash para liberar o render.`
            : null,
    };
}

/**
 * Abre um projeto do repositório com diagnóstico completo de disponibilidade de mídia:
 * - Se algum blob estiver ausente no store `media`, o projeto ainda abre parcialmente sem corromper o documento.
 * - Identifica explicitamente `fontesAusentes`, `clipesIndisponiveis` e `prontidaoRender`.
 * - Quando `registroMidias` é fornecido, hidrata em memória os blobs encontrados no repositório.
 *
 * @param {ReturnType<typeof import('./repositorio.js').criarRepositorioStudio>} repositorio
 * @param {string} projectId
 * @param {{
 *   revisao?: number,
 *   registroMidias?: ReturnType<typeof import('./midias.js').criarRegistroMidias> | null,
 * }} [opcoes={}]
 * @returns {Promise<ResultadoAberturaComDiagnostico | null>}
 */
export async function abrirProjetoComDiagnostico(repositorio, projectId, opcoes = {}) {
    const aberto = await repositorio.abrir(projectId, { revisao: opcoes.revisao });
    if (!aberto) return null;

    const registroMidias = opcoes.registroMidias ?? null;
    const projetoComEstado = clonarProjeto(aberto.projeto);

    /** @type {Set<string>} */
    const fontesDisponiveis = new Set();
    /** @type {FonteAusenteDiagnostico[]} */
    const fontesAusentes = [];
    /** @type {Set<string>} */
    const idsFontesAusentes = new Set();

    for (const fonte of projetoComEstado.sources) {
        const hash = fonte.hash;
        const emMemoria = Boolean(registroMidias?.possuiHash?.(hash));
        let disponivel = emMemoria;

        if (!disponivel) {
            const noBanco = await repositorio.obterMidia(hash);
            if (noBanco && noBanco.blob) {
                disponivel = true;
                if (registroMidias && typeof registroMidias.hidratarMidiaPersistida === 'function') {
                    registroMidias.hidratarMidiaPersistida(noBanco);
                }
            }
        }

        if (disponivel) {
            fontesDisponiveis.add(hash.trim().toLowerCase());
            fonte.availability = DISPONIBILIDADE_FONTE.DISPONIVEL;
        } else {
            fonte.availability = DISPONIBILIDADE_FONTE.BLOB_AUSENTE;
            idsFontesAusentes.add(fonte.id);
            fontesAusentes.push({
                sourceId: fonte.id,
                hash: fonte.hash,
                name: fonte.name,
                mimeType: fonte.mimeType,
                availability: fonte.availability,
            });
        }
    }

    /** @type {ClipeIndisponivelDiagnostico[]} */
    const clipesIndisponiveis = [];
    for (const clipe of projetoComEstado.clips) {
        if (!idsFontesAusentes.has(clipe.sourceId)) continue;
        const fonte = projetoComEstado.sources.find((f) => f.id === clipe.sourceId);
        clipesIndisponiveis.push({
            clipId: clipe.id,
            trackId: clipe.trackId,
            sourceId: clipe.sourceId,
            hash: fonte?.hash ?? '',
            startFrame: clipe.startFrame,
            durationFrames: clipe.durationFrames,
        });
    }

    const prontidaoRender = verificarProntidaoRender(projetoComEstado, { fontesDisponiveis });

    return {
        ...aberto,
        projeto: projetoComEstado,
        aberturaParcial: fontesAusentes.length > 0,
        fontesDisponiveis: [...fontesDisponiveis],
        fontesAusentes,
        clipesIndisponiveis,
        prontidaoRender,
    };
}

/**
 * Religa uma fonte ausente no projeto verificando estritamente o SHA-256 dos bytes candidatos.
 * Recusa candidatos com hash diferente (mesmo com nome igual) sem mutar o projeto nem persistir o blob.
 *
 * @param {{
 *   projeto: import('./projeto.mjs').ProjetoStudioV1,
 *   sourceId?: string,
 *   hashEsperado?: string,
 *   arquivoOuBytes: Blob | Uint8Array | ArrayBuffer | import('./midias.js').EntradaRegistroMidia,
 *   nome?: string,
 *   mimeType?: string,
 *   registroMidias?: ReturnType<typeof import('./midias.js').criarRegistroMidias> | null,
 *   repositorio?: ReturnType<typeof import('./repositorio.js').criarRepositorioStudio> | null,
 *   limiteBytesLeituraHash?: number,
 *   calcularHash?: (bytes: Uint8Array, opcoes?: { signal?: AbortSignal }) => Promise<string>,
 *   signal?: AbortSignal,
 * }} opcoes
 * @returns {Promise<
 *   | {
 *       ok: true,
 *       hash: string,
 *       entrada: import('./midias.js').EntradaMidiaDisponivel,
 *       projeto: import('./projeto.mjs').ProjetoStudioV1,
 *       prontidaoRender: ProntidaoRenderProjeto,
 *     }
 *   | {
 *       ok: false,
 *       codigo: string,
 *       hashEsperado: string,
 *       hashCalculado: string | null,
 *       mensagem: string,
 *       projeto: import('./projeto.mjs').ProjetoStudioV1,
 *     }
 * >}
 */
export async function religarFonteNoProjeto(opcoes) {
    const projeto = opcoes.projeto;
    const fonteAlvo = opcoes.sourceId
        ? projeto.sources.find((f) => f.id === opcoes.sourceId) ?? null
        : (opcoes.hashEsperado
            ? projeto.sources.find((f) => f.hash.toLowerCase() === opcoes.hashEsperado?.trim().toLowerCase()) ?? null
            : null);

    const hashEsperado = (opcoes.hashEsperado ?? fonteAlvo?.hash ?? '').trim().toLowerCase();
    if (!hashEsperado) {
        return {
            ok: false,
            codigo: CODIGOS_RELIGACAO.ENTRADA_INVALIDA,
            hashEsperado: '',
            hashCalculado: null,
            mensagem: 'Fonte alvo não encontrada no projeto para religação.',
            projeto,
        };
    }

    const res = await religarMidiaPorHash({
        hashEsperado,
        arquivoOuBytes: opcoes.arquivoOuBytes,
        nome: opcoes.nome,
        mimeType: opcoes.mimeType,
        registroMidias: opcoes.registroMidias,
        repositorio: opcoes.repositorio,
        limiteBytesLeituraHash: opcoes.limiteBytesLeituraHash,
        calcularHash: opcoes.calcularHash,
        signal: opcoes.signal,
    });

    if (!res.ok) {
        return {
            ok: false,
            codigo: res.codigo,
            hashEsperado: res.hashEsperado,
            hashCalculado: res.hashCalculado,
            mensagem: res.mensagem,
            projeto,
        };
    }

    const projetoAtualizado = clonarProjeto(projeto);
    for (const fonte of projetoAtualizado.sources) {
        if (fonte.hash.trim().toLowerCase() === res.hash) {
            fonte.availability = DISPONIBILIDADE_FONTE.DISPONIVEL;
        }
    }

    const prontidaoRender = verificarProntidaoRender(projetoAtualizado);

    return {
        ok: true,
        hash: res.hash,
        entrada: res.entrada,
        projeto: projetoAtualizado,
        prontidaoRender,
    };
}

/**
 * Gera o backup inicial do projeto (manifesto JSON + inventário de fontes + arquivos individuais disponíveis),
 * suficiente para recuperação e religação fora do banco antes do pacote ZIP de ST14.
 *
 * @param {{
 *   projeto: import('./projeto.mjs').ProjetoStudioV1,
 *   repositorio?: ReturnType<typeof import('./repositorio.js').criarRepositorioStudio> | null,
 *   registroMidias?: ReturnType<typeof import('./midias.js').criarRegistroMidias> | null,
 *   agora?: () => string,
 * }} opcoes
 * @returns {Promise<ResultadoBackupProjeto>}
 */
export async function gerarBackupProjeto(opcoes) {
    const projeto = clonarProjeto(opcoes.projeto);
    const repositorio = opcoes.repositorio ?? null;
    const registroMidias = opcoes.registroMidias ?? null;
    const criadoEm = typeof opcoes.agora === 'function' ? opcoes.agora() : new Date().toISOString();

    /** @type {ItemInventarioBackup[]} */
    const inventario = [];
    /** @type {Map<string, ArquivoIndividualBackup>} */
    const arquivosPorHash = new Map();
    /** @type {Set<string>} */
    const fontesAusentes = new Set();

    for (const fonte of projeto.sources) {
        const hash = fonte.hash;
        /** @type {Blob | null} */
        let blob = registroMidias?.obterBlobPorHash?.(hash) ?? null;
        if (!blob && repositorio) {
            const noBanco = await repositorio.obterMidia(hash);
            if (noBanco && noBanco.blob) {
                blob = noBanco.blob;
            }
        }

        const nomeSeguro = sanitizarNomeArquivo(fonte.name);
        const nomeArquivoBackup = `${hash.slice(0, 12)}-${nomeSeguro}`;

        if (blob) {
            const byteLength = typeof blob.size === 'number' ? blob.size : 0;
            if (!arquivosPorHash.has(hash)) {
                arquivosPorHash.set(hash, {
                    hash,
                    nomeArquivo: nomeArquivoBackup,
                    mimeType: fonte.mimeType || blob.type || 'application/octet-stream',
                    byteLength,
                    blob,
                });
            }
            inventario.push({
                sourceId: fonte.id,
                hash,
                name: fonte.name,
                mimeType: fonte.mimeType,
                byteLength,
                disponivel: true,
                nomeArquivoBackup: arquivosPorHash.get(hash)?.nomeArquivo ?? nomeArquivoBackup,
            });
        } else {
            fontesAusentes.add(hash);
            inventario.push({
                sourceId: fonte.id,
                hash,
                name: fonte.name,
                mimeType: fonte.mimeType,
                byteLength: null,
                disponivel: false,
                nomeArquivoBackup: null,
            });
        }
    }

    const manifesto = {
        formato: /** @type {'jukebox-studio-backup-v1'} */ (FORMATO_BACKUP_STUDIO),
        criadoEm,
        projectId: projeto.id,
        projectRevision: projeto.revision,
        projectName: projeto.name,
        sampleRate: projeto.sampleRate,
        documento: projeto,
        inventario,
    };

    const manifestoJson = JSON.stringify(manifesto, null, 2);
    const manifestoBytes = new TextEncoder().encode(manifestoJson);
    const idSeguro = sanitizarNomeArquivo(projeto.id);
    const nomeArquivoManifesto = `${idSeguro}.rev${projeto.revision}.backup.json`;

    return {
        nomeArquivoManifesto,
        manifestoJson,
        manifestoBytes,
        manifesto,
        arquivos: [...arquivosPorHash.values()],
        fontesAusentes: [...fontesAusentes],
    };
}
