// @ts-check
// Pacote da composição: manifesto runtime + WAV de cada camada + reserva estéreo. Compila a partir do PCM já decodificado
// (um canal por vez) e confere um pacote recebido sem depender do projeto, do Studio nem de modelos. Não grava nada.
//
// O áudio é recortado em `[0, loop.endFrame)`, com o deslocamento da camada já embutido: todo canal nasce no mesmo quadro
// e tem o mesmo comprimento. O hash prova que os bytes são os mesmos, não que estão alinhados; por isso canais, taxa e
// quadros são conferidos à parte, no PCM e no cabeçalho do WAV.

import { calcularSha256Bytes } from '../studio/midias.js';
import { lerCabecalhoWav } from '../studio/publicacao.js';
import { codificarWavPcm16 } from '../studio/wav.mjs';
import { medirCanais } from './camadas.mjs';
import { GANHO_MAXIMO_CAMADA, VERSAO_FORMATO_MANIFESTO, validarManifestoRuntime } from './documento.mjs';
import { lerExtensaoAdaptativa } from './validacao.mjs';
import { compilarTransicoes } from './transicoes.mjs';
import { MAXIMO_CANAIS_FONTE } from './transporte.js';

/** @typedef {import('./documento.mjs').ProblemaAdaptativa} Problema */
/** @typedef {import('./documento.mjs').ManifestoRuntime} ManifestoRuntime */
/** @typedef {{ ok: false, problemas: Problema[], cancelado?: boolean }} FalhaPacote */
/** @typedef {{ hash: string, bytes: Uint8Array, ref: string }} ArquivoPacote */

const BASE = 'extensions.adaptativa.data';

export const CODIGOS_PACOTE = Object.freeze({
    COMPOSICAO_AUSENTE: 'COMPOSICAO_AUSENTE',
    RESERVA_AUSENTE: 'RESERVA_AUSENTE',
    CANAL_INVALIDO: 'CANAL_INVALIDO',
    CANAIS_DEMAIS: 'CANAIS_DEMAIS',
    ARQUIVO_AUSENTE: 'ARQUIVO_AUSENTE',
    ARQUIVO_DIVERGENTE: 'ARQUIVO_DIVERGENTE',
    CANCELADO: 'CANCELADO',
});
const P = CODIGOS_PACOTE;

/** @param {string} codigo @param {string} caminho @param {string} mensagem @returns {FalhaPacote} */
const falha = (codigo, caminho, mensagem) => ({ ok: false, problemas: [{ codigo, caminho, mensagem }], ...(codigo === P.CANCELADO ? { cancelado: true } : {}) });

/** Nome de arquivo derivado do conteúdo: canais iguais são o mesmo arquivo. @param {string} hash */
export const nomeDoArquivo = (hash) => `adaptativa-${hash.slice(0, 32)}.wav`;

/**
 * Compila a revisão recebida. `aoArquivo` recebe cada WAV assim que fica pronto (camadas e, por último, a reserva): quem
 * grava não precisa manter todos na memória. Nada é entregue como pacote se algo falhar.
 * @param {{
 *   projeto: any,
 *   reserva: { stateId: string } | null,
 *   obterPcm: (hash: string, sampleRate: number, signal?: AbortSignal) => Promise<{ canais: Float32Array[], sampleRate?: number }>,
 *   aoArquivo: (arquivo: ArquivoPacote, papel: 'canal' | 'reserva') => void | Promise<void>,
 *   aoEtapa?: (feitos: number, total: number) => void,
 *   signal?: AbortSignal,
 * }} p
 * @returns {Promise<{ ok: true, manifesto: ManifestoRuntime, picoReserva: number } | FalhaPacote>}
 */
export async function compilarPacote({ projeto, reserva, obterPcm, aoArquivo, aoEtapa, signal }) {
    const cancelado = () => falha(P.CANCELADO, '$', 'A publicação foi cancelada.');
    const leitura = lerExtensaoAdaptativa(projeto);
    if (leitura.estado === 'invalida') return { ok: false, problemas: leitura.problemas };
    if (leitura.estado !== 'valida') return falha(P.COMPOSICAO_AUSENTE, BASE, leitura.estado === 'futura' ? 'A composição é de uma versão futura.' : 'O projeto não tem composição adaptativa.');
    const bloqueios = leitura.avisosPublicacao.filter((x) => !x.aviso);
    if (bloqueios.length > 0) return { ok: false, problemas: bloqueios };
    // Cópia da revisão (a leitura já clonou): editar durante a compilação não muda o pacote.
    const d = leitura.envelope.data;
    const taxa = projeto.sampleRate;
    const fontes = new Map(projeto.sources.map((/** @type {any} */ f) => [f.id, f.hash]));
    const loop = /** @type {import('./documento.mjs').LoopAdaptativa} */ (d.loop);
    const estadoReserva = reserva ? d.states.find((s) => s.id === reserva.stateId) : null;
    if (!estadoReserva) return falha(P.RESERVA_AUSENTE, 'fallback', 'Escolha o estado que vai ser a reserva estéreo.');
    const regras = compilarTransicoes(d, taxa);
    if (!regras.ok) return { ok: false, problemas: regras.problemas };

    const quadros = loop.endFrame;
    const duracaoLoop = loop.endFrame - loop.startFrame;
    const mix = [new Float32Array(duracaoLoop), new Float32Array(duracaoLoop)];
    /** @type {import('./documento.mjs').CanalManifesto[]} */
    const channels = [];
    let totalCanais = 0;

    for (const [i, camada] of d.layers.entries()) {
        const k = `${BASE}.layers[${i}]`;
        const invalido = (/** @type {string} */ m) => falha(P.CANAL_INVALIDO, k, `Camada "${camada.name}": ${m}`);
        if (signal?.aborted) return cancelado();
        aoEtapa?.(i, d.layers.length + 1);
        /** @type {{ canais: Float32Array[], sampleRate?: number }} */
        let pcm;
        try {
            pcm = await obterPcm(/** @type {string} */ (fontes.get(camada.sourceId)), taxa, signal);
        } catch (e) {
            if (signal?.aborted) return cancelado();
            return invalido(`não foi possível decodificar (${e instanceof Error ? e.message : String(e)}).`);
        }
        if (signal?.aborted) return cancelado();
        const medida = /** @type {import('./documento.mjs').AnaliseCamada} */ (camada.analysis);
        const origem = pcm?.canais;
        if (!Array.isArray(origem) || origem.length === 0 || !origem.every((c) => c instanceof Float32Array && c.length === origem[0].length)) return invalido('canais ausentes ou de comprimentos diferentes.');
        if (pcm.sampleRate !== undefined && pcm.sampleRate !== taxa) return invalido(`o áudio veio a ${pcm.sampleRate} Hz; o projeto usa ${taxa} Hz.`);
        if (origem.length !== medida.channels || origem[0].length !== medida.frames) return invalido('o áudio decodificado difere do que foi analisado. Analise a camada de novo.');
        totalCanais += origem.length;
        if (totalCanais > MAXIMO_CANAIS_FONTE) return falha(P.CANAIS_DEMAIS, `${BASE}.layers`, `A composição soma mais de ${MAXIMO_CANAIS_FONTE} canais de áudio.`);

        const inicio = camada.offsetFrames ?? 0;
        if (inicio + origem[0].length < quadros) return invalido('o áudio termina antes do fim do loop.');
        const alinhados = origem.map((c) => {
            const saida = new Float32Array(quadros);
            if (inicio < quadros) saida.set(c.subarray(0, quadros - inicio), inicio);
            return saida;
        });
        // Acima de 0 dBFS o WAV de 16 bits cortaria: o excesso vai para o ganho, e o som continua igual.
        const { peak } = medirCanais(alinhados);
        if (!Number.isFinite(peak)) return invalido('há amostras não finitas.');
        const escala = peak > 1 ? peak : 1;
        const gain = camada.gain * escala;
        if (gain > GANHO_MAXIMO_CAMADA) return invalido(`o ganho necessário (${gain.toFixed(2)}) passa do limite de ${GANHO_MAXIMO_CAMADA}.`);
        const ganhoReserva = (estadoReserva.gains[camada.id] ?? 0) * camada.gain;
        if (ganhoReserva > 0) {
            mix.forEach((saida, lado) => {
                const c = alinhados[Math.min(lado, alinhados.length - 1)];
                for (let q = 0; q < duracaoLoop; q += 1) saida[q] += c[loop.startFrame + q] * ganhoReserva;
            });
        }
        if (escala !== 1) for (const c of alinhados) for (let q = 0; q < quadros; q += 1) c[q] /= escala;

        const arquivo = await codificar(alinhados, taxa, signal);
        if (!arquivo) return cancelado();
        await aoArquivo(arquivo, 'canal');
        channels.push({ layerId: camada.id, name: camada.name, gain, ref: arquivo.ref, hash: arquivo.hash, format: 'wav-pcm', channelCount: origem.length, frames: quadros });
    }

    if (signal?.aborted) return cancelado();
    aoEtapa?.(d.layers.length, d.layers.length + 1);
    const arquivoReserva = await codificar(mix, taxa, signal);
    if (!arquivoReserva) return cancelado();
    await aoArquivo(arquivoReserva, 'reserva');

    /** @type {ManifestoRuntime} */
    const manifesto = {
        formatVersion: VERSAO_FORMATO_MANIFESTO, catalogVersion: 1, engineVersion: 1,
        compositionId: d.id, revision: d.revision, sampleRate: taxa, originFrame: 0, lengthFrames: quadros,
        grid: d.grid, markers: d.markers, channels, states: d.states,
        transitions: /** @type {any} */ (regras.transitions),
        loop, exit: d.exit, initialStateId: d.initialStateId,
        fallback: { ref: arquivoReserva.ref, hash: arquivoReserva.hash, stateId: estadoReserva.id, frames: duracaoLoop, channelCount: 2 },
    };
    const problemas = validarManifestoRuntime(manifesto);
    if (problemas.length > 0) return { ok: false, problemas };
    return { ok: true, manifesto, picoReserva: medirCanais(mix).peak };
}

/** @param {Float32Array[]} canais @param {number} sampleRate @param {AbortSignal} [signal] @returns {Promise<ArquivoPacote | null>} `null`: cancelado. */
async function codificar(canais, sampleRate, signal) {
    const wav = codificarWavPcm16({ canais, sampleRate });
    if (!wav.ok) throw new Error(wav.mensagem);
    try {
        const hash = await calcularSha256Bytes(wav.bytes, { signal });
        return { hash, bytes: wav.bytes, ref: nomeDoArquivo(hash) };
    } catch (e) {
        if (signal?.aborted) return null;
        throw e;
    }
}

/** Arquivos que o pacote exige, com o caminho no manifesto. @param {ManifestoRuntime} m */
export function arquivosDoManifesto(m) {
    return [
        ...m.channels.map((c, i) => ({ caminho: `channels[${i}]`, papel: /** @type {const} */ ('canal'), nome: c.name, ref: c.ref, hash: c.hash, channelCount: c.channelCount, frames: c.frames })),
        ...(m.fallback ? [{ caminho: 'fallback', papel: /** @type {const} */ ('reserva'), nome: 'reserva estéreo', ref: m.fallback.ref, hash: m.fallback.hash, channelCount: m.fallback.channelCount, frames: m.fallback.frames }] : []),
    ];
}

/**
 * Confere um pacote sem o projeto: manifesto, reserva e, de cada arquivo, presença, hash e cabeçalho.
 * @param {{ manifesto: unknown, obterArquivo: (arquivo: { ref: string, hash: string }) => Promise<Uint8Array | Blob | null>, signal?: AbortSignal }} p
 * @returns {Promise<{ ok: true, manifesto: ManifestoRuntime } | FalhaPacote>}
 */
export async function verificarPacote({ manifesto, obterArquivo, signal }) {
    const problemas = validarManifestoRuntime(manifesto);
    if (problemas.length > 0) return { ok: false, problemas };
    const m = /** @type {ManifestoRuntime} */ (manifesto);
    if (!m.fallback) return falha(P.RESERVA_AUSENTE, 'fallback', 'O pacote não tem a reserva estéreo.');
    /** @type {Set<string>} */
    const conferidos = new Set();
    for (const a of arquivosDoManifesto(m)) {
        if (signal?.aborted) return falha(P.CANCELADO, '$', 'A conferência foi cancelada.');
        const chave = `${a.hash}:${a.channelCount}:${a.frames}`;
        if (conferidos.has(chave)) continue;
        const bruto = await obterArquivo(a);
        if (!bruto) return falha(P.ARQUIVO_AUSENTE, a.caminho, `Falta o áudio de "${a.nome}" (${a.ref}).`);
        const bytes = bruto instanceof Uint8Array ? bruto : new Uint8Array(await bruto.arrayBuffer());
        if (await calcularSha256Bytes(bytes) !== a.hash) return falha(P.ARQUIVO_DIVERGENTE, `${a.caminho}.hash`, `O áudio de "${a.nome}" não é o que foi publicado (hash divergente).`);
        const cab = lerCabecalhoWav(bytes);
        if (!cab.ok) return falha(P.ARQUIVO_DIVERGENTE, a.caminho, `"${a.nome}": ${cab.mensagem}`);
        if (cab.canais !== a.channelCount || cab.quadros !== a.frames || cab.sampleRate !== m.sampleRate) {
            return falha(P.ARQUIVO_DIVERGENTE, a.caminho, `O áudio de "${a.nome}" tem ${cab.canais} canais, ${cab.quadros} quadros e ${cab.sampleRate} Hz; o manifesto pede ${a.channelCount}, ${a.frames} e ${m.sampleRate}.`);
        }
        conferidos.add(chave);
    }
    return { ok: true, manifesto: m };
}

/** Tamanho do WAV descrito. @param {{ channelCount: number, frames: number }} a */
export const bytesDoArquivo = (a) => 44 + a.frames * a.channelCount * 2;

/**
 * O que `criarSessaoAdaptativa.preparar` recebe para tocar este pacote.
 * @param {ManifestoRuntime} m
 */
export function pedidoDeSessao(m) {
    const canal = (/** @type {{ hash: string, channelCount: number, frames: number }} */ a) => ({ hash: a.hash, sampleRate: m.sampleRate, channelCount: a.channelCount, frames: a.frames, bytesComprimidos: bytesDoArquivo(a) });
    return {
        sampleRate: m.sampleRate,
        dados: /** @type {import('./documento.mjs').DadosAdaptativa} */ ({
            id: m.compositionId, revision: m.revision, groupId: null, grid: m.grid, markers: m.markers, loop: m.loop, initialStateId: m.initialStateId, exit: m.exit,
            layers: m.channels.map((c) => ({ id: c.layerId, name: c.name, sourceId: null, gain: c.gain, mode: 'additive', offsetFrames: m.originFrame })),
            states: m.states, transitions: m.transitions,
        }),
        canais: m.channels.map((c) => ({ layerId: c.layerId, ...canal(c) })),
        reserva: m.fallback ? canal(m.fallback) : null,
    };
}
