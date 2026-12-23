/**
 * Criação, canonização, hash SHA-256 e validação de envelopes e anexos.
 * Usa apenas Web Crypto (`crypto.subtle`) e APIs padrão ES2023.
 */
import { ehRef } from '../refs.js';
import { ErroSincronizacao, LIMITES_SINCRONIZACAO_PADRAO, VERSAO_ENVELOPE_ATUAL, } from './tipos.js';
const HEX_SHA256 = /^[0-9a-f]{64}$/;
const encoder = new TextEncoder();
/** Serialização JSON determinística (chaves ordenadas recursivamente) para cálculo de hash. */
export function jsonCanonico(valor) {
    if (valor === null || typeof valor !== 'object')
        return JSON.stringify(valor);
    if (Array.isArray(valor))
        return `[${valor.map(v => (v === undefined ? 'null' : jsonCanonico(v))).join(',')}]`;
    const obj = valor;
    const chaves = Object.keys(obj).filter(k => obj[k] !== undefined).sort();
    return `{${chaves.map(k => `${JSON.stringify(k)}:${jsonCanonico(obj[k])}`).join(',')}}`;
}
export function bytesUtf8(texto) {
    return encoder.encode(texto).byteLength;
}
export async function hashBytesSha256(dados) {
    const copia = new Uint8Array(dados.byteLength);
    copia.set(dados);
    const digest = await globalThis.crypto.subtle.digest('SHA-256', copia);
    return Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, '0')).join('');
}
export async function hashTextoSha256(texto) {
    return hashBytesSha256(encoder.encode(texto));
}
export async function criarAnexoBinario(mime, dados) {
    if (!mime || typeof mime !== 'string' || mime.length > 120) {
        throw new ErroSincronizacao('envelope-invalido', 'MIME de anexo inválido.');
    }
    const copia = new Uint8Array(dados.byteLength);
    copia.set(dados);
    const hash = await hashBytesSha256(copia);
    return { hash, mime, dados: copia };
}
export function validarLimitesAnexo(anexo, limites = LIMITES_SINCRONIZACAO_PADRAO) {
    if (!HEX_SHA256.test(anexo.hash)) {
        throw new ErroSincronizacao('envelope-invalido', 'Hash de anexo deve ser SHA-256 hexadecimal minúsculo.');
    }
    if (!anexo.mime || anexo.mime.length > 120) {
        throw new ErroSincronizacao('envelope-invalido', 'MIME de anexo inválido.');
    }
    if (!Number.isInteger(anexo.bytes) || anexo.bytes < 0) {
        throw new ErroSincronizacao('envelope-invalido', 'Tamanho de anexo inválido.');
    }
    if (anexo.bytes > limites.maxBytesAnexo) {
        throw new ErroSincronizacao('limite-excedido', `Anexo excede o limite configurado (${anexo.bytes} > ${limites.maxBytesAnexo} bytes).`);
    }
}
export function validarLimitesEnvelope(envelope, limites = LIMITES_SINCRONIZACAO_PADRAO) {
    if (envelope.anexos.length > limites.maxAnexosPorEnvelope) {
        throw new ErroSincronizacao('limite-excedido', `Envelope excede o limite de anexos (${envelope.anexos.length} > ${limites.maxAnexosPorEnvelope}).`);
    }
    for (const anexo of envelope.anexos)
        validarLimitesAnexo(anexo, limites);
    const tamanho = bytesUtf8(JSON.stringify(envelope));
    if (tamanho > limites.maxBytesEnvelopeJson) {
        throw new ErroSincronizacao('limite-excedido', `Envelope JSON excede o limite configurado (${tamanho} > ${limites.maxBytesEnvelopeJson} bytes).`);
    }
}
function ordenarAnexos(anexos) {
    return [...anexos]
        .map(a => ({ hash: a.hash, mime: a.mime, bytes: a.bytes, obrigatorio: a.obrigatorio ?? true }))
        .sort((a, b) => (a.hash < b.hash ? -1 : a.hash > b.hash ? 1 : a.mime.localeCompare(b.mime)));
}
function normalizarPais(pais) {
    return [...new Set(pais.filter(p => typeof p === 'string' && p.length > 0))].sort();
}
export async function calcularHashConteudo(dados) {
    const base = {
        operacao: dados.operacao,
        versaoDocumento: dados.versaoDocumento,
        anexos: ordenarAnexos(dados.anexos),
        ...(dados.operacao === 'snapshot' ? { payload: dados.payload ?? null } : {}),
        ...(dados.restauradoDe ? { restauradoDe: dados.restauradoDe } : {}),
    };
    return hashTextoSha256(jsonCanonico(base));
}
function gerarRevisaoId() {
    if (typeof globalThis.crypto?.randomUUID === 'function') {
        return `rev-${globalThis.crypto.randomUUID()}`;
    }
    const bytes = new Uint8Array(16);
    globalThis.crypto.getRandomValues(bytes);
    return `rev-${Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('')}`;
}
export async function criarSnapshot(opcoes) {
    if (!ehRef(opcoes.ref))
        throw new ErroSincronizacao('envelope-invalido', 'Ref inválida para snapshot.');
    const anexos = ordenarAnexos(opcoes.anexos ?? []);
    const pais = normalizarPais(opcoes.pais);
    const hashConteudo = await calcularHashConteudo({
        operacao: 'snapshot',
        versaoDocumento: opcoes.versaoDocumento,
        anexos,
        payload: opcoes.payload,
        ...(opcoes.restauradoDe ? { restauradoDe: opcoes.restauradoDe } : {}),
    });
    const envelope = {
        versaoEnvelope: VERSAO_ENVELOPE_ATUAL,
        revisaoId: opcoes.revisaoId ?? gerarRevisaoId(),
        ref: { app: opcoes.ref.app, tipo: opcoes.ref.tipo, id: opcoes.ref.id },
        espaco: opcoes.espaco,
        operacao: 'snapshot',
        pais,
        dispositivoId: opcoes.dispositivoId,
        criadoEm: opcoes.criadoEm ?? new Date().toISOString(),
        versaoDocumento: opcoes.versaoDocumento,
        hashConteudo,
        anexos,
        payload: opcoes.payload,
        ...(opcoes.restauradoDe ? { restauradoDe: opcoes.restauradoDe } : {}),
    };
    validarEnvelopeEstrutural(envelope);
    validarLimitesEnvelope(envelope, opcoes.limites);
    return envelope;
}
/** Cria uma marca de exclusão (tombstone) com `pais`, impedindo que aparelhos offline ressuscitem o item. */
export async function criarMarcaExclusao(opcoes) {
    if (!ehRef(opcoes.ref))
        throw new ErroSincronizacao('envelope-invalido', 'Ref inválida para exclusão.');
    const pais = normalizarPais(opcoes.pais);
    const hashConteudo = await calcularHashConteudo({
        operacao: 'exclusao',
        versaoDocumento: opcoes.versaoDocumento,
        anexos: [],
    });
    const envelope = {
        versaoEnvelope: VERSAO_ENVELOPE_ATUAL,
        revisaoId: opcoes.revisaoId ?? gerarRevisaoId(),
        ref: { app: opcoes.ref.app, tipo: opcoes.ref.tipo, id: opcoes.ref.id },
        espaco: opcoes.espaco,
        operacao: 'exclusao',
        pais,
        dispositivoId: opcoes.dispositivoId,
        criadoEm: opcoes.criadoEm ?? new Date().toISOString(),
        versaoDocumento: opcoes.versaoDocumento,
        hashConteudo,
        anexos: [],
    };
    validarEnvelopeEstrutural(envelope);
    validarLimitesEnvelope(envelope, opcoes.limites);
    return envelope;
}
/** Restaurar uma revisão antiga (ou uma exclusão) cria sempre uma NOVA revisão apontando para as pontas atuais. */
export async function criarRestauracao(opcoes) {
    if (opcoes.origem.operacao !== 'snapshot') {
        throw new ErroSincronizacao('envelope-invalido', 'Só é possível restaurar a partir de uma revisão de snapshot.');
    }
    return criarSnapshot({
        ref: opcoes.origem.ref,
        espaco: opcoes.origem.espaco,
        pais: opcoes.pontasAtuais,
        dispositivoId: opcoes.dispositivoId,
        versaoDocumento: opcoes.origem.versaoDocumento,
        payload: opcoes.origem.payload,
        anexos: opcoes.origem.anexos,
        restauradoDe: opcoes.origem.revisaoId,
        ...(opcoes.revisaoId ? { revisaoId: opcoes.revisaoId } : {}),
        ...(opcoes.criadoEm ? { criadoEm: opcoes.criadoEm } : {}),
        ...(opcoes.limites ? { limites: opcoes.limites } : {}),
    });
}
export function ehEspacoValido(valor) {
    if (!valor || typeof valor !== 'object')
        return false;
    const e = valor;
    if (e.tipo === 'pessoal')
        return true;
    return e.tipo === 'campanha' && typeof e.campanhaId === 'string' && e.campanhaId.length > 0 && e.campanhaId.length <= 200;
}
export function validarEnvelopeEstrutural(valor) {
    if (!valor || typeof valor !== 'object') {
        throw new ErroSincronizacao('envelope-invalido', 'Envelope não é um objeto.');
    }
    const e = valor;
    if (typeof e.versaoEnvelope !== 'number' || !Number.isInteger(e.versaoEnvelope) || e.versaoEnvelope < 1) {
        throw new ErroSincronizacao('envelope-invalido', 'versaoEnvelope inválida.');
    }
    if (typeof e.revisaoId !== 'string' || e.revisaoId.length < 4 || e.revisaoId.length > 160 || /\s/.test(e.revisaoId)) {
        throw new ErroSincronizacao('envelope-invalido', 'revisaoId inválido.');
    }
    if (!ehRef(e.ref))
        throw new ErroSincronizacao('envelope-invalido', 'Ref do envelope inválida.');
    if (!ehEspacoValido(e.espaco))
        throw new ErroSincronizacao('envelope-invalido', 'Espaço do envelope inválido.');
    if (e.operacao !== 'snapshot' && e.operacao !== 'exclusao') {
        throw new ErroSincronizacao('envelope-invalido', 'Operação do envelope inválida.');
    }
    if (!Array.isArray(e.pais) || e.pais.some(p => typeof p !== 'string' || p.length === 0)) {
        throw new ErroSincronizacao('envelope-invalido', 'Lista de pais inválida.');
    }
    if (typeof e.dispositivoId !== 'string' || e.dispositivoId.length === 0 || e.dispositivoId.length > 160) {
        throw new ErroSincronizacao('envelope-invalido', 'dispositivoId inválido.');
    }
    if (typeof e.criadoEm !== 'string' || Number.isNaN(Date.parse(e.criadoEm))) {
        throw new ErroSincronizacao('envelope-invalido', 'criadoEm inválido.');
    }
    if (typeof e.versaoDocumento !== 'number' || !Number.isInteger(e.versaoDocumento) || e.versaoDocumento < 0) {
        throw new ErroSincronizacao('envelope-invalido', 'versaoDocumento inválida.');
    }
    if (typeof e.hashConteudo !== 'string' || !HEX_SHA256.test(e.hashConteudo)) {
        throw new ErroSincronizacao('envelope-invalido', 'hashConteudo inválido.');
    }
    if (!Array.isArray(e.anexos))
        throw new ErroSincronizacao('envelope-invalido', 'anexos deve ser uma lista.');
    for (const anexo of e.anexos) {
        if (!anexo || typeof anexo !== 'object')
            throw new ErroSincronizacao('envelope-invalido', 'Anexo inválido.');
        const a = anexo;
        if (typeof a.hash !== 'string' || !HEX_SHA256.test(a.hash)) {
            throw new ErroSincronizacao('envelope-invalido', 'Hash de anexo inválido.');
        }
        if (typeof a.mime !== 'string' || a.mime.length === 0) {
            throw new ErroSincronizacao('envelope-invalido', 'MIME de anexo inválido.');
        }
        if (typeof a.bytes !== 'number' || !Number.isInteger(a.bytes) || a.bytes < 0) {
            throw new ErroSincronizacao('envelope-invalido', 'Tamanho de anexo inválido.');
        }
    }
    if (e.operacao === 'snapshot' && e.payload === undefined) {
        throw new ErroSincronizacao('envelope-invalido', 'Snapshot exige payload.');
    }
}
export async function verificarIntegridadeEnvelope(envelope) {
    if (envelope.versaoEnvelope > VERSAO_ENVELOPE_ATUAL) {
        // Cliente antigo não recalcula hash de versão de envelope desconhecida para não descartar campos novos.
        return true;
    }
    const esperado = await calcularHashConteudo({
        operacao: envelope.operacao,
        versaoDocumento: envelope.versaoDocumento,
        anexos: envelope.anexos,
        payload: envelope.payload,
        ...(envelope.restauradoDe ? { restauradoDe: envelope.restauradoDe } : {}),
    });
    return esperado === envelope.hashConteudo;
}
/**
 * Avalia se o cliente atual pode editar este envelope sem descartar campos de uma versão futura.
 * Cliente antigo preserva documentos de versão desconhecida e impede edição incompatível.
 */
export function verificarCompatibilidadeEnvelope(envelope, versaoDocumentoSuportada, versaoEnvelopeSuportada = VERSAO_ENVELOPE_ATUAL) {
    if (envelope.versaoEnvelope > versaoEnvelopeSuportada) {
        return {
            compativel: false,
            motivo: 'versao-envelope-desconhecida',
            versaoRecebida: envelope.versaoEnvelope,
            versaoSuportada: versaoEnvelopeSuportada,
        };
    }
    if (envelope.versaoDocumento > versaoDocumentoSuportada) {
        return {
            compativel: false,
            motivo: 'versao-documento-desconhecida',
            versaoRecebida: envelope.versaoDocumento,
            versaoSuportada: versaoDocumentoSuportada,
        };
    }
    return { compativel: true };
}
export function anexosObrigatoriosFaltantes(envelope, hashesDisponiveis) {
    const faltantes = [];
    for (const anexo of envelope.anexos) {
        if (anexo.obrigatorio !== false && !hashesDisponiveis.has(anexo.hash)) {
            faltantes.push(anexo.hash);
        }
    }
    return faltantes;
}
