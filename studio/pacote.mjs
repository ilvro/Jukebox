// @ts-check
// Contrato puro do formato de pacote `.jukebox-studio` v1 (sem DOM, Web Audio ou armazenamento).

import { CLASSIFICACAO_DOCUMENTO, DISPONIBILIDADE_FONTE, carregarDocumentoProtegido, clonarProjeto } from './projeto.mjs';
import { ehObjetoSimples } from './validacao.mjs';
import { ehInteiroSeguro } from './tempo.mjs';
import {
    LIMITE_BYTES_ENTRADA_PACOTE,
    LIMITE_BYTES_TOTAL_PACOTE,
    LIMITE_ENTRADAS_PACOTE,
    validarCaminhoZip,
} from './zip.mjs';

export { LIMITE_ENTRADAS_PACOTE, LIMITE_BYTES_ENTRADA_PACOTE, LIMITE_BYTES_TOTAL_PACOTE };

export const FORMATO_PACOTE_STUDIO = 'jukebox-studio-pacote-v1';
export const VERSAO_PACOTE_STUDIO = 1;
export const EXTENSAO_PACOTE_STUDIO = '.jukebox-studio';
export const MIME_PACOTE_STUDIO = 'application/vnd.jukebox-studio+zip';
export const CAMINHO_MANIFESTO = 'manifest.json';
export const CAMINHO_PROJETO = 'projeto.json';

export const CODIGOS_PACOTE = Object.freeze({
    PACOTE_INVALIDO: /** @type {const} */ ('PACOTE_INVALIDO'),
    VERSAO_PACOTE_NAO_SUPORTADA: /** @type {const} */ ('VERSAO_PACOTE_NAO_SUPORTADA'),
    MANIFESTO_AUSENTE: /** @type {const} */ ('MANIFESTO_AUSENTE'),
    MANIFESTO_INVALIDO: /** @type {const} */ ('MANIFESTO_INVALIDO'),
    PROJETO_AUSENTE: /** @type {const} */ ('PROJETO_AUSENTE'),
    PROJETO_INVALIDO: /** @type {const} */ ('PROJETO_INVALIDO'),
    PROJETO_VERSAO_FUTURA: /** @type {const} */ ('PROJETO_VERSAO_FUTURA'),
    ENTRADA_ORFA: /** @type {const} */ ('ENTRADA_ORFA'),
    MIDIA_AUSENTE: /** @type {const} */ ('MIDIA_AUSENTE'),
    MIDIA_HASH_DIVERGENTE: /** @type {const} */ ('MIDIA_HASH_DIVERGENTE'),
    MIDIA_TAMANHO_DIVERGENTE: /** @type {const} */ ('MIDIA_TAMANHO_DIVERGENTE'),
    DERIVADO_AUSENTE: /** @type {const} */ ('DERIVADO_AUSENTE'),
    DERIVADO_HASH_DIVERGENTE: /** @type {const} */ ('DERIVADO_HASH_DIVERGENTE'),
    PUBLICACAO_AUSENTE: /** @type {const} */ ('PUBLICACAO_AUSENTE'),
    PUBLICACAO_HASH_DIVERGENTE: /** @type {const} */ ('PUBLICACAO_HASH_DIVERGENTE'),
    PUBLICACAO_MANIFESTO_INVALIDO: /** @type {const} */ ('PUBLICACAO_MANIFESTO_INVALIDO'),
    LIMITE_EXCEDIDO: /** @type {const} */ ('LIMITE_EXCEDIDO'),
    QUOTA_INSUFICIENTE: /** @type {const} */ ('QUOTA_INSUFICIENTE'),
    PROJETO_JA_EXISTE: /** @type {const} */ ('PROJETO_JA_EXISTE'),
    ABORTADO: /** @type {const} */ ('ABORTADO'),
    FALHA_REPOSITORIO: /** @type {const} */ ('FALHA_REPOSITORIO'),
});

/** @typedef {typeof CODIGOS_PACOTE[keyof typeof CODIGOS_PACOTE]} CodigoPacote */
/** @typedef {{ hash: string, caminho: string, nome: string, mimeType: string, byteLength: number }} ItemMidiaManifesto */
/** @typedef {{ key: string, hash: string, kind: string, caminho: string, sha256: string, byteLength: number }} ItemDerivadoManifesto */
/** @typedef {{ id: string, versao: number, hash: string, caminho: string, byteLength: number, manifesto: Record<string, unknown> }} ItemPublicacaoManifesto */
/**
 * @typedef {{
 *   formato: 'jukebox-studio-pacote-v1', versao: 1, criadoEm: string,
 *   projeto: { projectId: string, projectName: string, projectRevision: number, schemaVersion: number, sampleRate: number, caminho: 'projeto.json', extensoes: string[] },
 *   midias: ItemMidiaManifesto[],
 *   derivadosNaoReconstruiveis: ItemDerivadoManifesto[],
 *   publicacoes: ItemPublicacaoManifesto[],
 *   checksums: Record<string, string>,
 * }} ManifestoPacoteStudioV1
 */

const REGEX_SHA256 = /^[0-9a-f]{64}$/;
/** @type {Readonly<Record<string, string>>} */
const EXTENSAO_POR_MIME = Object.freeze({
    'audio/wav': 'wav', 'audio/wave': 'wav', 'audio/x-wav': 'wav',
    'audio/mpeg': 'mp3', 'audio/mp3': 'mp3', 'audio/ogg': 'ogg',
    'audio/opus': 'opus', 'audio/flac': 'flac', 'audio/mp4': 'm4a',
    'audio/aac': 'aac', 'audio/webm': 'webm',
});
const TIPOS_DERIVADO_EXCLUIDOS = new Set([
    'pcm', 'pcm-cache', 'picos', 'peaks', 'waveform', 'historico', 'history', 'ensaio', 'undo', 'redo',
]);
const CAMPOS_EFEMEROS_DOCUMENTO = ['selection', 'selecao', 'zoom', 'playhead', 'solo', 'historico', 'history', 'undo', 'redo', 'ensaio'];

/** @param {unknown} v @returns {v is string} */
const textoNaoVazio = (v) => typeof v === 'string' && v.trim().length > 0;
/** @param {unknown} v @returns {v is string} */
export const ehHashSha256Valido = (v) => typeof v === 'string' && REGEX_SHA256.test(v);

/** @param {string} nome @returns {string} */
export function sanitizarNomePacote(nome) {
    const base = String(nome || 'projeto-studio')
        .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
        .replace(/[^a-zA-Z0-9._-]+/g, '-').replace(/-+/g, '-').replace(/^-|-$/g, '').slice(0, 96);
    const limpo = base || 'projeto-studio';
    return limpo.endsWith(EXTENSAO_PACOTE_STUDIO) ? limpo : `${limpo}${EXTENSAO_PACOTE_STUDIO}`;
}

/** @param {string} mimeType @param {string} [nome] */
export function extensaoPorMime(mimeType, nome = '') {
    const mimeNorm = String(mimeType || '').split(';')[0].trim().toLowerCase();
    if (EXTENSAO_POR_MIME[mimeNorm]) return EXTENSAO_POR_MIME[mimeNorm];
    const ponto = String(nome || '').lastIndexOf('.');
    if (ponto > 0 && ponto < nome.length - 1) {
        const ext = nome.slice(ponto + 1).toLowerCase().replace(/[^a-z0-9]/g, '');
        if (ext.length >= 1 && ext.length <= 8) return ext;
    }
    return 'bin';
}

/** @param {string} hash @param {string} mimeType @param {string} [nome] */
export function caminhoMidiaNoPacote(hash, mimeType, nome = '') {
    return `midia/${hash.trim().toLowerCase()}.${extensaoPorMime(mimeType, nome)}`;
}

/** @param {string} key */
export function caminhoDerivadoNoPacote(key) {
    const seguro = String(key || 'derivado').replace(/[^a-zA-Z0-9._-]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 96) || 'derivado';
    return `derivados/${seguro}.json`;
}

/** @param {string} publicacaoId @param {number} versao */
export function caminhoPublicacaoNoPacote(publicacaoId, versao) {
    const seguro = String(publicacaoId || 'pub').replace(/[^a-zA-Z0-9._-]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 96) || 'pub';
    return `publicacoes/${seguro}-v${versao}.wav`;
}

/**
 * Decide se um registro do store `derived` é derivado NÃO reconstruível elegível ao pacote.
 * Exclui PCM temporário, picos e histórico de ensaio.
 * @param {Record<string, unknown> | null | undefined} derivado
 */
export function ehDerivadoNaoReconstruivel(derivado) {
    if (!ehObjetoSimples(derivado)) return false;
    const kind = typeof derivado.kind === 'string' ? derivado.kind.trim().toLowerCase() : '';
    if (TIPOS_DERIVADO_EXCLUIDOS.has(kind)) return false;
    const key = typeof derivado.key === 'string' ? derivado.key.trim().toLowerCase() : '';
    if (key.includes('pcm') || key.includes('picos') || key.includes('peaks') || key.includes('historico')) return false;
    return derivado.reconstruivel === false || derivado.naoReconstruivel === true;
}

/**
 * Clona o documento privado removendo campos efêmeros de UI, preservando `extensions` opacas.
 * @param {import('./projeto.mjs').ProjetoStudioV1} projeto
 * @returns {import('./projeto.mjs').ProjetoStudioV1}
 */
export function prepararDocumentoParaPacote(projeto) {
    const copia = /** @type {Record<string, unknown>} */ (/** @type {unknown} */ (clonarProjeto(projeto)));
    for (const campo of CAMPOS_EFEMEROS_DOCUMENTO) delete copia[campo];
    return /** @type {import('./projeto.mjs').ProjetoStudioV1} */ (/** @type {unknown} */ (copia));
}

/**
 * Calcula tetos efetivos de importação combinando constantes do pacote e quota disponível.
 * @param {{ limiteEntradas?: number, limiteBytesEntrada?: number, limiteBytesTotal?: number, quotaDisponivelBytes?: number | null }} [opcoes={}]
 * @returns {{ ok: true, limiteEntradas: number, limiteBytesEntrada: number, limiteBytesTotal: number } | { ok: false, codigo: CodigoPacote, mensagem: string }}
 */
export function calcularLimitesImportacao(opcoes = {}) {
    const limiteEntradas = ehInteiroSeguro(opcoes.limiteEntradas) && opcoes.limiteEntradas > 0 ? opcoes.limiteEntradas : LIMITE_ENTRADAS_PACOTE;
    let limiteBytesTotal = ehInteiroSeguro(opcoes.limiteBytesTotal) && opcoes.limiteBytesTotal > 0 ? opcoes.limiteBytesTotal : LIMITE_BYTES_TOTAL_PACOTE;
    let limiteBytesEntrada = ehInteiroSeguro(opcoes.limiteBytesEntrada) && opcoes.limiteBytesEntrada > 0 ? opcoes.limiteBytesEntrada : LIMITE_BYTES_ENTRADA_PACOTE;

    if (opcoes.quotaDisponivelBytes !== undefined && opcoes.quotaDisponivelBytes !== null) {
        if (typeof opcoes.quotaDisponivelBytes !== 'number' || !Number.isFinite(opcoes.quotaDisponivelBytes) || opcoes.quotaDisponivelBytes <= 0) {
            return { ok: false, codigo: CODIGOS_PACOTE.QUOTA_INSUFICIENTE, mensagem: 'Espaço disponível insuficiente para importar o pacote.' };
        }
        limiteBytesTotal = Math.min(limiteBytesTotal, Math.floor(opcoes.quotaDisponivelBytes));
    }
    limiteBytesEntrada = Math.min(limiteBytesEntrada, limiteBytesTotal);
    return { ok: true, limiteEntradas, limiteBytesEntrada, limiteBytesTotal };
}

/**
 * @param {{
 *   projeto: import('./projeto.mjs').ProjetoStudioV1,
 *   midias: ItemMidiaManifesto[],
 *   derivadosNaoReconstruiveis?: ItemDerivadoManifesto[],
 *   publicacoes?: ItemPublicacaoManifesto[],
 *   checksums: Record<string, string>,
 *   criadoEm: string,
 * }} dados
 * @returns {ManifestoPacoteStudioV1}
 */
export function construirManifestoPacote(dados) {
    const { projeto } = dados;
    return {
        formato: FORMATO_PACOTE_STUDIO,
        versao: VERSAO_PACOTE_STUDIO,
        criadoEm: dados.criadoEm,
        projeto: {
            projectId: projeto.id,
            projectName: projeto.name,
            projectRevision: projeto.revision,
            schemaVersion: projeto.schemaVersion,
            sampleRate: projeto.sampleRate,
            caminho: CAMINHO_PROJETO,
            extensoes: ehObjetoSimples(projeto.extensions) ? Object.keys(projeto.extensions) : [],
        },
        midias: dados.midias.map((m) => ({ ...m })),
        derivadosNaoReconstruiveis: (dados.derivadosNaoReconstruiveis ?? []).map((d) => ({ ...d })),
        publicacoes: (dados.publicacoes ?? []).map((p) => ({ ...p, manifesto: clonarProjeto(p.manifesto) })),
        checksums: { ...dados.checksums },
    };
}

/**
 * Valida estrutura e versão de `manifest.json`.
 * @param {unknown} bruto
 * @returns {{ ok: true, manifesto: ManifestoPacoteStudioV1 } | { ok: false, codigo: CodigoPacote, mensagem: string }}
 */
export function validarManifestoPacote(bruto) {
    /** @param {string} msg @returns {{ ok: false, codigo: CodigoPacote, mensagem: string }} */
    const invalido = (msg) => ({ ok: false, codigo: CODIGOS_PACOTE.MANIFESTO_INVALIDO, mensagem: `Manifesto inválido: ${msg}` });
    if (!ehObjetoSimples(bruto)) return invalido('objeto JSON ausente.');

    if (ehInteiroSeguro(bruto.versao) && bruto.versao !== VERSAO_PACOTE_STUDIO) {
        return { ok: false, codigo: CODIGOS_PACOTE.VERSAO_PACOTE_NAO_SUPORTADA, mensagem: `Versão de pacote não suportada: v${bruto.versao} (suportada: v${VERSAO_PACOTE_STUDIO}).` };
    }
    if (bruto.formato !== FORMATO_PACOTE_STUDIO) {
        return { ok: false, codigo: CODIGOS_PACOTE.VERSAO_PACOTE_NAO_SUPORTADA, mensagem: `Formato de pacote não suportado: "${String(bruto.formato ?? '')}".` };
    }
    if (bruto.versao !== VERSAO_PACOTE_STUDIO) return invalido('versao ausente ou inválida.');
    if (!textoNaoVazio(bruto.criadoEm)) return invalido('criadoEm ausente.');

    const proj = bruto.projeto;
    if (!ehObjetoSimples(proj) || !textoNaoVazio(proj.projectId) || typeof proj.projectName !== 'string'
        || !ehInteiroSeguro(proj.projectRevision) || proj.projectRevision < 0
        || !ehInteiroSeguro(proj.schemaVersion) || proj.schemaVersion < 1 || proj.caminho !== CAMINHO_PROJETO) {
        return invalido('metadados de projeto inválidos.');
    }

    if (!Array.isArray(bruto.midias)) return invalido('midias deve ser um array.');
    const derivados = bruto.derivadosNaoReconstruiveis ?? [];
    const publicacoes = bruto.publicacoes ?? [];
    if (!Array.isArray(derivados)) return invalido('derivadosNaoReconstruiveis deve ser um array.');
    if (!Array.isArray(publicacoes)) return invalido('publicacoes deve ser um array.');

    const caminhos = new Set([CAMINHO_MANIFESTO, CAMINHO_PROJETO]);
    /** @param {unknown} caminho @param {string} prefixo */
    const checarCaminho = (caminho, prefixo) => {
        const v = validarCaminhoZip(caminho);
        if (!v.valido || !v.caminho.startsWith(prefixo) || caminhos.has(v.caminho)) return false;
        caminhos.add(v.caminho);
        return true;
    };

    for (const m of bruto.midias) {
        if (!ehObjetoSimples(m) || !ehHashSha256Valido(m.hash) || !checarCaminho(m.caminho, 'midia/')
            || !textoNaoVazio(m.nome) || !textoNaoVazio(m.mimeType) || !ehInteiroSeguro(m.byteLength) || m.byteLength < 0) {
            return invalido('item de mídia inválido ou caminho duplicado.');
        }
    }
    for (const d of derivados) {
        if (!ehObjetoSimples(d) || !textoNaoVazio(d.key) || !ehHashSha256Valido(d.hash)
            || !checarCaminho(d.caminho, 'derivados/') || !ehHashSha256Valido(d.sha256)
            || !ehInteiroSeguro(d.byteLength) || d.byteLength < 0) {
            return invalido('item de derivado não reconstruível inválido.');
        }
    }
    for (const p of publicacoes) {
        if (!ehObjetoSimples(p) || !textoNaoVazio(p.id) || !ehInteiroSeguro(p.versao) || p.versao < 1
            || !ehHashSha256Valido(p.hash) || !checarCaminho(p.caminho, 'publicacoes/')
            || !ehInteiroSeguro(p.byteLength) || p.byteLength < 0 || !ehObjetoSimples(p.manifesto)) {
            return invalido('item de publicação inválido.');
        }
    }
    if (bruto.checksums !== undefined) {
        if (!ehObjetoSimples(bruto.checksums)) return invalido('checksums deve ser um objeto.');
        for (const [k, v] of Object.entries(bruto.checksums)) {
            if (!validarCaminhoZip(k).valido || !ehHashSha256Valido(v)) return invalido(`checksum inválido para "${k}".`);
        }
    }
    return { ok: true, manifesto: /** @type {ManifestoPacoteStudioV1} */ (/** @type {unknown} */ (bruto)) };
}

/**
 * Valida `projeto.json` via `carregarDocumentoProtegido` (preservando extensões IN/MA).
 * @param {Uint8Array} bytesProjeto
 * @returns {{ ok: true, documento: import('./projeto.mjs').ProjetoStudioV1 } | { ok: false, codigo: CodigoPacote, mensagem: string, problemas?: import('./validacao.mjs').ProblemaValidacao[] }}
 */
export function validarDocumentoDoPacote(bytesProjeto) {
    const leitura = carregarDocumentoProtegido(bytesProjeto);
    if (leitura.classificacao === CLASSIFICACAO_DOCUMENTO.FUTURA) {
        return { ok: false, codigo: CODIGOS_PACOTE.PROJETO_VERSAO_FUTURA, mensagem: leitura.aviso ?? 'Versão de esquema futura não suportada.' };
    }
    if (leitura.classificacao !== CLASSIFICACAO_DOCUMENTO.SUPORTADA || !leitura.documento) {
        return { ok: false, codigo: CODIGOS_PACOTE.PROJETO_INVALIDO, mensagem: 'Documento do projeto no pacote é inválido.', problemas: leitura.problemas };
    }
    return { ok: true, documento: leitura.documento };
}

/**
 * Confere referências entre manifesto, entradas no ZIP e documento do projeto.
 * @param {{ manifesto: ManifestoPacoteStudioV1, caminhosNoZip: Iterable<string>, projeto?: import('./projeto.mjs').ProjetoStudioV1 | null }} dados
 * @returns {{ ok: true } | { ok: false, codigo: CodigoPacote, mensagem: string }}
 */
export function verificarReferenciasPacote({ manifesto, caminhosNoZip, projeto = null }) {
    const noZip = new Set(caminhosNoZip);
    if (!noZip.has(CAMINHO_MANIFESTO)) return { ok: false, codigo: CODIGOS_PACOTE.MANIFESTO_AUSENTE, mensagem: 'manifest.json ausente no pacote.' };
    if (!noZip.has(CAMINHO_PROJETO)) return { ok: false, codigo: CODIGOS_PACOTE.PROJETO_AUSENTE, mensagem: 'projeto.json ausente no pacote.' };

    const declarados = new Set([CAMINHO_MANIFESTO, CAMINHO_PROJETO]);
    /** @type {Set<string>} */
    const hashesMidias = new Set();

    for (const m of manifesto.midias) {
        if (!noZip.has(m.caminho)) return { ok: false, codigo: CODIGOS_PACOTE.MIDIA_AUSENTE, mensagem: `Mídia declarada ausente no ZIP: "${m.caminho}".` };
        declarados.add(m.caminho);
        hashesMidias.add(m.hash.toLowerCase());
    }
    for (const d of manifesto.derivadosNaoReconstruiveis) {
        if (!noZip.has(d.caminho)) return { ok: false, codigo: CODIGOS_PACOTE.DERIVADO_AUSENTE, mensagem: `Derivado declarado ausente no ZIP: "${d.caminho}".` };
        declarados.add(d.caminho);
    }
    for (const p of manifesto.publicacoes) {
        if (!noZip.has(p.caminho)) return { ok: false, codigo: CODIGOS_PACOTE.PUBLICACAO_AUSENTE, mensagem: `Publicação declarada ausente no ZIP: "${p.caminho}".` };
        declarados.add(p.caminho);
    }
    for (const caminho of noZip) {
        if (!declarados.has(caminho)) return { ok: false, codigo: CODIGOS_PACOTE.ENTRADA_ORFA, mensagem: `Entrada não declarada no manifesto: "${caminho}".` };
    }

    if (projeto) {
        if (projeto.id !== manifesto.projeto.projectId || projeto.schemaVersion !== manifesto.projeto.schemaVersion) {
            return { ok: false, codigo: CODIGOS_PACOTE.MANIFESTO_INVALIDO, mensagem: 'Metadados do manifesto divergem de projeto.json.' };
        }
        for (const fonte of projeto.sources) {
            if (fonte.availability === DISPONIBILIDADE_FONTE.PENDENTE) continue;
            if (!hashesMidias.has(fonte.hash.trim().toLowerCase())) {
                return { ok: false, codigo: CODIGOS_PACOTE.MIDIA_AUSENTE, mensagem: `Mídia obrigatória "${fonte.name}" (hash ${fonte.hash.slice(0, 12)}…) ausente no pacote.` };
            }
        }
    }
    return { ok: true };
}
