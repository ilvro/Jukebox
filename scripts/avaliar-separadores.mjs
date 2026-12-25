// @ts-check
// Harness reproduzível de avaliação de separadores de fontes (IN04a / IN04b).
// Ver docs/instrumentos.md e docs/instrumentos-validacao.md.
//
// Parte pura (exportada e testável sem rede, sem modelos e sem escrita no repo):
//   - CANDIDATOS_SEPARACAO, decodificarWav, lerWav, avaliarSeparacaoAlvo,
//     validarDiretorioSaida, medirRecursos, decidirCapacidadesPorAlvo
//
// CLI:
//   node scripts/avaliar-separadores.mjs [--fixtures <dir>] [--saida <dir>] [--candidato <id>] [--json]
//
// Padrão de saída: $XDG_CACHE_HOME/jukebox/bench-separadores (ou ~/.cache/jukebox/bench-separadores).
// Recusa qualquer diretório dentro do repositório Jukebox/.

import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
    erroAbsolutoMaximo,
    normalizarRmsParaComparacao,
    rms,
    siSdr,
} from './avaliar-instrumentos.mjs';

/**
 * @typedef {'aprovado' | 'experimental' | 'nao-aprovado'} EstadoCapacidade
 * @typedef {{
 *   id: string,
 *   nome: string,
 *   papel: 'baseline-4-fontes' | 'especializado-mantido' | 'controle-deterministico',
 *   repositorio: string,
 *   estadoRepo: 'arquivado' | 'mantido' | 'local-interno',
 *   versao: string,
 *   modelo: string,
 *   hashPesos: string,
 *   licencaCodigo: string,
 *   licencaPesos: string,
 *   redistribuicao: string,
 *   alvosDeclarados: string[],
 *   parametrosFixados: Record<string, string | number | boolean>,
 *   estadoAmbiente: 'disponivel-localmente' | 'ausente-localmente',
 *   observacoes: string,
 * }} CandidatoSeparacao
 *
 * @typedef {{
 *   sampleRate: number,
 *   numChannels: number,
 *   bitsPerSample: number,
 *   audioFormat: number,
 *   quadros: number,
 *   canais: Float32Array[],
 * }} WavDecodificado
 */

/** Catálogo fixado de candidatos para IN04a/IN04b (versão, hashes e licenças separados). */
export const CANDIDATOS_SEPARACAO = /** @type {readonly CandidatoSeparacao[]} */ (Object.freeze([
    Object.freeze({
        id: 'htdemucs-4stems',
        nome: 'HTDemucs (referência histórica 4 fontes)',
        papel: 'baseline-4-fontes',
        repositorio: 'https://github.com/facebookresearch/demucs',
        estadoRepo: 'arquivado',
        versao: '4.0.1',
        modelo: 'htdemucs',
        hashPesos: 'pendente-download-local',
        licencaCodigo: 'MIT',
        licencaPesos: 'MIT (treinado em MUSDB18-HQ + acervo proprietário não redistribuível)',
        redistribuicao: 'Pesos não embutidos no Jukebox; instalação externa consentida sujeita à revisão de licença e manutenção (repositório arquivado)',
        alvosDeclarados: ['bateria', 'baixo', 'outros', 'vocais'],
        parametrosFixados: { shifts: 1, overlap: 0.25, split: true, float32: true },
        estadoAmbiente: 'ausente-localmente',
        observacoes: 'Referência histórica de 4 fontes; repositório original arquivado. Não oferece stem dedicado de piano no modelo de 4 fontes.',
    }),
    Object.freeze({
        id: 'audio-separator-bs-roformer',
        nome: 'audio-separator + BS-RoFormer ViperX 1297',
        papel: 'especializado-mantido',
        repositorio: 'https://github.com/nomadkaraoke/python-audio-separator',
        estadoRepo: 'mantido',
        versao: '0.30.2',
        modelo: 'model_bs_roformer_ep_317_sdr_129755.ckpt',
        hashPesos: 'pendente-download-local',
        licencaCodigo: 'MIT (python-audio-separator)',
        licencaPesos: 'MIT (checkpoint comunitário ViperX; verificar procedência dos dados de treino antes de distribuição)',
        redistribuicao: 'Pesos externos baixados apenas sob consentimento do usuário fora da pasta do app; nunca versionados no repositório',
        alvosDeclarados: ['vocais', 'instrumental'],
        parametrosFixados: { normalization: 0, amplification: 0, output_format: 'WAV' },
        estadoAmbiente: 'ausente-localmente',
        observacoes: 'Candidato especializado mantido ativamente. Para piano/baixo/bateria exige checkpoints específicos por alvo e auditoria de licença de cada peso.',
    }),
    Object.freeze({
        id: 'controle-identidade',
        nome: 'Controle determinístico local (identidade sem separação)',
        papel: 'controle-deterministico',
        repositorio: 'local://scripts/avaliar-separadores.mjs',
        estadoRepo: 'local-interno',
        versao: '1.0.0',
        modelo: 'identidade-sem-separacao',
        hashPesos: 'nao-aplicavel-sem-pesos',
        licencaCodigo: 'Proprietária do projeto Jukebox (interno)',
        licencaPesos: 'Não aplicável (sem pesos neurais)',
        redistribuicao: 'Código interno de benchmark; não é separador de produção',
        alvosDeclarados: ['piano', 'baixo', 'bateria', 'sobreposicao'],
        parametrosFixados: { estimativaAlvo: 'copia-mistura', estimativaFundo: 'silencio' },
        estadoAmbiente: 'disponivel-localmente',
        observacoes: 'Estabelece o piso sem separação e comprova o harness sem modelos instalados. Produz resíduo de reconstrução zero (mistura + 0 = mistura), demonstrando que soma perfeita não comprova isolamento.',
    }),
]));

export const ALVOS_AVALIACAO = Object.freeze(['piano', 'baixo', 'bateria', 'sobreposicao']);

/** Quadros reservados (compassos 5-8) em `seca-48000`, conforme docs/instrumentos-validacao.md. */
export const RESERVADO_SECA_48000 = Object.freeze({ inicio: 384000, fim: 768000 });

// ---------- Diretórios e segurança ----------

export function raizDoRepositorio() {
    return path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
}

export function saidaPadraoBench() {
    const cache = process.env.XDG_CACHE_HOME || path.join(os.homedir(), '.cache');
    return path.join(cache, 'jukebox', 'bench-separadores');
}

export function dirFixturesPadrao() {
    const cache = process.env.XDG_CACHE_HOME || path.join(os.homedir(), '.cache');
    return path.join(cache, 'jukebox', 'fixtures-instrumentos');
}

/**
 * Recusa qualquer diretório de saída que coincida ou fique dentro do repositório `Jukebox/`.
 * Evita que artefatos de benchmark ou pesos entrem na cópia desktop da Mesa.
 * @param {string} dirSaida
 * @param {string} [dirRepo]
 * @returns {string} caminho absoluto validado
 */
export function validarDiretorioSaida(dirSaida, dirRepo = raizDoRepositorio()) {
    if (!dirSaida || typeof dirSaida !== 'string') {
        throw new Error('Diretório de saída inválido.');
    }
    const raiz = path.resolve(dirRepo);
    const destino = path.resolve(dirSaida);
    const rel = path.relative(raiz, destino);
    if (rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel))) {
        throw new Error(
            `Diretório de saída recusado: "${destino}" fica dentro do repositório "${raiz}". Use um diretório externo (ex.: ~/.cache/jukebox/bench-separadores).`,
        );
    }
    return destino;
}

// ---------- Leitor WAV (PCM16 e IEEE Float32) ----------

/**
 * Decodifica um buffer WAV PCM16 (formato 1) ou IEEE Float32 (formato 3) em canais `Float32Array`.
 * @param {Uint8Array | ArrayBuffer} entrada
 * @returns {WavDecodificado}
 */
export function decodificarWav(entrada) {
    const bytes = entrada instanceof Uint8Array ? entrada : new Uint8Array(entrada);
    if (bytes.byteLength < 44) {
        throw new Error('WAV inválido: arquivo menor que 44 bytes.');
    }
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const lerAscii = (/** @type {number} */ offset, /** @type {number} */ len) =>
        String.fromCharCode(...bytes.subarray(offset, offset + len));

    if (lerAscii(0, 4) !== 'RIFF' || lerAscii(8, 4) !== 'WAVE') {
        throw new Error('WAV inválido: cabeçalho RIFF/WAVE ausente.');
    }

    let offset = 12;
    let audioFormat = 0;
    let numChannels = 0;
    let sampleRate = 0;
    let bitsPerSample = 0;
    let dataOffset = -1;
    let dataSize = 0;

    while (offset + 8 <= bytes.byteLength) {
        const chunkId = lerAscii(offset, 4);
        const chunkSize = view.getUint32(offset + 4, true);
        const chunkStart = offset + 8;
        if (chunkStart + chunkSize > bytes.byteLength) {
            throw new Error(`WAV truncado no chunk "${chunkId}".`);
        }
        if (chunkId === 'fmt ') {
            if (chunkSize < 16) throw new Error('WAV inválido: chunk fmt menor que 16 bytes.');
            audioFormat = view.getUint16(chunkStart, true);
            numChannels = view.getUint16(chunkStart + 2, true);
            sampleRate = view.getUint32(chunkStart + 4, true);
            bitsPerSample = view.getUint16(chunkStart + 14, true);
        } else if (chunkId === 'data') {
            dataOffset = chunkStart;
            dataSize = chunkSize;
        }
        offset = chunkStart + chunkSize + (chunkSize % 2);
    }

    if (dataOffset < 0 || numChannels <= 0 || sampleRate <= 0) {
        throw new Error('WAV inválido: chunks fmt/data obrigatórios ausentes.');
    }
    const ehPcm16 = audioFormat === 1 && bitsPerSample === 16;
    const ehFloat32 = audioFormat === 3 && bitsPerSample === 32;
    if (!ehPcm16 && !ehFloat32) {
        throw new Error(`Formato WAV não suportado: format=${audioFormat}, bits=${bitsPerSample} (suportados: PCM16 e Float32).`);
    }

    const bytesPorAmostra = bitsPerSample / 8;
    const bytesPorQuadro = bytesPorAmostra * numChannels;
    const quadros = Math.floor(dataSize / bytesPorQuadro);
    const canais = Array.from({ length: numChannels }, () => new Float32Array(quadros));

    for (let i = 0; i < quadros; i += 1) {
        const base = dataOffset + i * bytesPorQuadro;
        for (let c = 0; c < numChannels; c += 1) {
            const pos = base + c * bytesPorAmostra;
            canais[c][i] = ehPcm16
                ? view.getInt16(pos, true) / 32768
                : view.getFloat32(pos, true);
        }
    }

    return { sampleRate, numChannels, bitsPerSample, audioFormat, quadros, canais };
}

/**
 * Lê e decodifica um arquivo WAV do disco.
 * @param {string} caminho
 * @returns {WavDecodificado}
 */
export function lerWav(caminho) {
    const buf = readFileSync(caminho);
    return decodificarWav(new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength));
}

// ---------- Helpers de sinal ----------

/**
 * Expande um sinal mono para estéreo (duplicando o canal sem ganho oculto) ou recorta/valida compatibilidade.
 * @param {Float32Array[]} canais
 * @param {number} numCanaisAlvo
 * @returns {Float32Array[]}
 */
export function adequarCanais(canais, numCanaisAlvo) {
    if (canais.length === numCanaisAlvo) return canais;
    if (canais.length === 1 && numCanaisAlvo === 2) {
        return [canais[0], canais[0]];
    }
    throw new Error(`Incompatibilidade de canais: recebido ${canais.length}, esperado ${numCanaisAlvo}.`);
}

/**
 * Recorta um intervalo `[inicio, fim)` em quadros sem modificar o original.
 * @param {Float32Array[]} canais
 * @param {number} inicio
 * @param {number} fim
 * @returns {Float32Array[]}
 */
export function recortarQuadros(canais, inicio, fim) {
    return canais.map((c) => c.subarray(inicio, fim));
}

/**
 * Subtrai dois sinais de mesmo formato (`a - b`).
 * @param {ArrayLike<number>[]} a
 * @param {ArrayLike<number>[]} b
 * @returns {Float32Array[]}
 */
export function subtrairSinais(a, b) {
    if (a.length !== b.length) throw new Error('subtrairSinais: número de canais divergente.');
    return a.map((canalA, k) => {
        const canalB = b[k];
        if (canalA.length !== canalB.length) throw new Error('subtrairSinais: comprimento divergente.');
        const out = new Float32Array(canalA.length);
        for (let i = 0; i < canalA.length; i += 1) out[i] = canalA[i] - canalB[i];
        return out;
    });
}

/**
 * Soma dois sinais de mesmo formato (`a + b`).
 * @param {ArrayLike<number>[]} a
 * @param {ArrayLike<number>[]} b
 * @returns {Float32Array[]}
 */
export function somarSinais(a, b) {
    if (a.length !== b.length) throw new Error('somarSinais: número de canais divergente.');
    return a.map((canalA, k) => {
        const canalB = b[k];
        if (canalA.length !== canalB.length) throw new Error('somarSinais: comprimento divergente.');
        const out = new Float32Array(canalA.length);
        for (let i = 0; i < canalA.length; i += 1) out[i] = canalA[i] + canalB[i];
        return out;
    });
}

// ---------- Avaliação de separação por alvo ----------

/**
 * Avalia uma separação de alvo + fundo contra as referências de IN01.
 * Proíbe normalização independente oculta dos stems; registra apenas ganhos de comparação
 * calculados sobre cópias sem alterar as fontes.
 *
 * @param {{
 *   mistura: ArrayLike<number>[],
 *   referenciaAlvo: ArrayLike<number>[],
 *   referenciaFundo: ArrayLike<number>[],
 *   estimativaAlvo: ArrayLike<number>[],
 *   estimativaFundo: ArrayLike<number>[],
 *   taxa: number,
 *   normalizarOculto?: boolean,
 * }} entrada
 */
export function avaliarSeparacaoAlvo({
    mistura,
    referenciaAlvo,
    referenciaFundo,
    estimativaAlvo,
    estimativaFundo,
    taxa,
    normalizarOculto = false,
}) {
    if (normalizarOculto) {
        throw new Error('Normalização independente oculta dos stems é proibida pelo protocolo IN04a.');
    }
    if (!(taxa > 0)) {
        throw new Error('Taxa de amostragem inválida.');
    }

    const metricaAlvo = siSdr(referenciaAlvo, estimativaAlvo);
    const metricaFundo = siSdr(referenciaFundo, estimativaFundo);

    const reconstrucao = somarSinais(estimativaAlvo, estimativaFundo);
    const residuo = subtrairSinais(mistura, reconstrucao);
    const residuoRms = rms(residuo);
    const residuoErroMax = erroAbsolutoMaximo(mistura, reconstrucao);

    // Ganhos de comparação registrados apenas sobre cópias (nunca alteram as fontes).
    const compMistura = normalizarRmsParaComparacao(mistura);
    const compRefAlvo = normalizarRmsParaComparacao(referenciaAlvo);
    const compEstAlvo = normalizarRmsParaComparacao(estimativaAlvo);
    const compRefFundo = normalizarRmsParaComparacao(referenciaFundo);
    const compEstFundo = normalizarRmsParaComparacao(estimativaFundo);

    return {
        taxa,
        quadros: mistura[0]?.length ?? 0,
        canais: mistura.length,
        normalizacaoOcultaAplicada: false,
        alvo: {
            siSdrDb: metricaAlvo.siSdrDb,
            silencio: metricaAlvo.silencio,
            erroAbsolutoMaximo: metricaAlvo.erroAbsolutoMaximo,
            rmsErro: metricaAlvo.rmsErro,
            rmsReferencia: metricaAlvo.rmsReferencia,
            rmsEstimativa: metricaAlvo.rmsEstimativa,
        },
        fundo: {
            siSdrDb: metricaFundo.siSdrDb,
            silencio: metricaFundo.silencio,
            erroAbsolutoMaximo: metricaFundo.erroAbsolutoMaximo,
            rmsErro: metricaFundo.rmsErro,
            rmsReferencia: metricaFundo.rmsReferencia,
            rmsEstimativa: metricaFundo.rmsEstimativa,
        },
        residuoReconstrucao: {
            rms: residuoRms,
            erroAbsolutoMaximo: residuoErroMax,
            somaPerfeitaNaoComprovaIsolamento: true,
        },
        ganhosComparacao: {
            alvoDbfs: -20,
            mistura: compMistura.ganho,
            referenciaAlvo: compRefAlvo.ganho,
            estimativaAlvo: compEstAlvo.ganho,
            referenciaFundo: compRefFundo.ganho,
            estimativaFundo: compEstFundo.ganho,
        },
    };
}

// ---------- Medição de recursos ----------

/**
 * Soma recursivamente o tamanho em bytes de um diretório existente.
 * @param {string | undefined} dir
 * @returns {number}
 */
function calcularBytesEmDisco(dir) {
    if (!dir || !existsSync(dir)) return 0;
    let total = 0;
    const itens = readdirSync(dir, { withFileTypes: true });
    for (const item of itens) {
        const caminho = path.join(dir, item.name);
        if (item.isDirectory()) total += calcularBytesEmDisco(caminho);
        else if (item.isFile()) total += statSync(caminho).size;
    }
    return total;
}

/**
 * Lê o pico de RAM (VmHWM em bytes no Linux, fallback `process.resourceUsage().maxRSS * 1024`).
 * @returns {number}
 */
function lerPicoRamBytes() {
    try {
        const status = readFileSync('/proc/self/status', 'utf8');
        const match = status.match(/^VmHWM:\s+(\d+)\s+kB$/m);
        if (match) return Number(match[1]) * 1024;
    } catch {
        // Fallback para sistemas sem /proc/self/status
    }
    return process.resourceUsage().maxRSS * 1024;
}

/**
 * Detecta presença de GPU NVIDIA via `nvidia-smi`. Sem GPU, marca explicitamente `nao-testada`.
 * @returns {{ estado: 'disponivel' | 'nao-testada', nome: string | null, motivo: string }}
 */
export function detectarGpu() {
    const res = spawnSync('nvidia-smi', ['--query-gpu=name', '--format=csv,noheader'], {
        encoding: 'utf8',
        timeout: 2000,
    });
    if (res.status === 0 && res.stdout && res.stdout.trim()) {
        return {
            estado: 'disponivel',
            nome: res.stdout.trim().split('\n')[0].trim(),
            motivo: 'GPU NVIDIA detectada via nvidia-smi',
        };
    }
    return {
        estado: 'nao-testada',
        nome: null,
        motivo: 'Sem GPU NVIDIA disponível no ambiente (nvidia-smi ausente ou sem dispositivo)',
    };
}

/**
 * Executa `fn` medindo tempo decorrido, tempo por minuto de áudio, pico de RAM, disco e GPU.
 * @template T
 * @param {() => T | Promise<T>} fn
 * @param {{ duracaoAudioSegundos?: number, dirSaida?: string }} [opcoes]
 * @returns {Promise<{
 *   resultado: T,
 *   recursos: {
 *     tempoDecorridoMs: number,
 *     duracaoAudioSegundos: number,
 *     tempoPorMinutoAudioMs: number | null,
 *     tempoPorMinutoAudioSegundos: number | null,
 *     picoRamBytes: number,
 *     picoRamMb: number,
 *     bytesEmDisco: number,
 *     gpu: { estado: 'disponivel' | 'nao-testada', nome: string | null, motivo: string },
 *   }
 * }>}
 */
export async function medirRecursos(fn, { duracaoAudioSegundos = 0, dirSaida } = {}) {
    const inicio = performance.now();
    const resultado = await fn();
    const tempoDecorridoMs = performance.now() - inicio;
    const picoRamBytes = lerPicoRamBytes();
    const bytesEmDisco = calcularBytesEmDisco(dirSaida);
    const tempoPorMinutoAudioMs = duracaoAudioSegundos > 0
        ? (tempoDecorridoMs / duracaoAudioSegundos) * 60
        : null;

    return {
        resultado,
        recursos: {
            tempoDecorridoMs: Number(tempoDecorridoMs.toFixed(3)),
            duracaoAudioSegundos: Number(duracaoAudioSegundos.toFixed(3)),
            tempoPorMinutoAudioMs: tempoPorMinutoAudioMs === null ? null : Number(tempoPorMinutoAudioMs.toFixed(3)),
            tempoPorMinutoAudioSegundos: tempoPorMinutoAudioMs === null ? null : Number((tempoPorMinutoAudioMs / 1000).toFixed(4)),
            picoRamBytes,
            picoRamMb: Number((picoRamBytes / (1024 * 1024)).toFixed(2)),
            bytesEmDisco,
            gpu: detectarGpu(),
        },
    };
}

// ---------- Decisão de capacidades por alvo (IN04b) ----------

/**
 * @typedef {{
 *   alvo: string,
 *   candidatoId: string,
 *   modeloHomologado: boolean,
 *   siSdrAlvoDb: number | null,
 *   siSdrFundoDb: number | null,
 *   escutaHumanaRegistrada: boolean,
 *   medianaEscuta?: number | null,
 * }} MedicaoAlvoDecisao
 */

/**
 * Gera o inventário de capacidades proposto por alvo.
 * Aprova um alvo para uso padrão SOMENTE se:
 *  1. houver modelo homologado (não controle de identidade),
 *  2. cumprir limiares técnicos de SI-SDR de alvo e fundo, E
 *  3. houver escuta humana registrada com mediana >= 4/5.
 *
 * @param {MedicaoAlvoDecisao[]} medicoes
 * @param {{ limiarSiSdrAlvoDb?: number, limiarSiSdrFundoDb?: number, medianaMinimaEscuta?: number }} [criterios]
 */
export function decidirCapacidadesPorAlvo(
    medicoes,
    { limiarSiSdrAlvoDb = 6, limiarSiSdrFundoDb = 6, medianaMinimaEscuta = 4 } = {},
) {
    return medicoes.map((m) => {
        /** @type {string[]} */
        const motivos = [];
        const tecnicoAlvoOk = typeof m.siSdrAlvoDb === 'number' && Number.isFinite(m.siSdrAlvoDb) && m.siSdrAlvoDb >= limiarSiSdrAlvoDb;
        const tecnicoFundoOk = typeof m.siSdrFundoDb === 'number' && Number.isFinite(m.siSdrFundoDb) && m.siSdrFundoDb >= limiarSiSdrFundoDb;
        const escutaOk = m.escutaHumanaRegistrada === true
            && typeof m.medianaEscuta === 'number'
            && m.medianaEscuta >= medianaMinimaEscuta;

        if (!m.modeloHomologado) {
            motivos.push('sem modelo neural homologado instalado/executado neste ambiente');
        }
        if (!tecnicoAlvoOk) {
            motivos.push(`SI-SDR do alvo (${m.siSdrAlvoDb === null ? 'null' : Number.isFinite(m.siSdrAlvoDb) ? m.siSdrAlvoDb.toFixed(2) : String(m.siSdrAlvoDb)} dB) abaixo do critério mínimo (${limiarSiSdrAlvoDb} dB)`);
        }
        if (!tecnicoFundoOk) {
            motivos.push(`SI-SDR do fundo (${m.siSdrFundoDb === null ? 'null' : Number.isFinite(m.siSdrFundoDb) ? m.siSdrFundoDb.toFixed(2) : String(m.siSdrFundoDb)} dB) abaixo do critério mínimo (${limiarSiSdrFundoDb} dB)`);
        }
        if (!m.escutaHumanaRegistrada) {
            motivos.push('escuta humana cega pendente');
        } else if (!escutaOk) {
            motivos.push(`mediana de escuta (${m.medianaEscuta}) abaixo de ${medianaMinimaEscuta}/5`);
        }

        /** @type {EstadoCapacidade} */
        let estado = 'nao-aprovado';
        if (m.modeloHomologado && tecnicoAlvoOk && tecnicoFundoOk && escutaOk) {
            estado = 'aprovado';
        } else if (m.modeloHomologado && tecnicoAlvoOk && tecnicoFundoOk && !m.escutaHumanaRegistrada) {
            estado = 'experimental';
        }

        return {
            alvo: m.alvo,
            candidatoId: m.candidatoId,
            estado,
            usoPadraoPermitido: estado === 'aprovado',
            motivos,
        };
    });
}

// ---------- Execução do benchmark ----------

/**
 * Executa o candidato `controle-identidade` sobre uma mistura (cópia fiel da mistura como alvo, zeros como fundo).
 * @param {Float32Array[]} mistura
 * @returns {{ estimativaAlvo: Float32Array[], estimativaFundo: Float32Array[] }}
 */
function executarControleIdentidade(mistura) {
    return {
        estimativaAlvo: mistura.map((c) => new Float32Array(c)),
        estimativaFundo: mistura.map((c) => new Float32Array(c.length)),
    };
}

/**
 * Executa o benchmark completo para um candidato sobre as fixtures de IN01.
 * @param {{ dirFixtures: string, dirSaida: string, candidatoId: string }} opcoes
 */
export async function executarBenchmark({ dirFixtures, dirSaida, candidatoId }) {
    const saidaValidada = validarDiretorioSaida(dirSaida);
    const candidato = CANDIDATOS_SEPARACAO.find((c) => c.id === candidatoId);
    if (!candidato) {
        const disponiveis = CANDIDATOS_SEPARACAO.map((c) => c.id).join(', ');
        throw new Error(`Candidato desconhecido: "${candidatoId}". Disponíveis: ${disponiveis}`);
    }
    if (candidato.estadoAmbiente !== 'disponivel-localmente') {
        throw new Error(
            `Candidato "${candidato.id}" não está instalado localmente (${candidato.estadoAmbiente}). Pesos não são baixados automaticamente no benchmark.`,
        );
    }
    if (!existsSync(dirFixtures)) {
        throw new Error(`Diretório de fixtures não encontrado: "${dirFixtures}". Execute "node scripts/gerar-fixtures-instrumentos.mjs" primeiro.`);
    }

    mkdirSync(saidaValidada, { recursive: true });

    const variantes = [
        { id: 'seca-48000', recorte: RESERVADO_SECA_48000, descricao: 'compassos 5-8 reservados' },
        { id: 'seca-44100', recorte: null, descricao: 'integral 44,1 kHz' },
        { id: 'silencio-48000', recorte: null, descricao: 'integral com silêncio inicial' },
        { id: 'cauda-48000', recorte: null, descricao: 'integral com cauda RT60 2,5 s' },
    ];

    let duracaoTotalSegundos = 0;

    const { resultado: avaliacoes, recursos } = await medirRecursos(() => {
        /** @type {Record<string, any>} */
        const porVariante = {};
        for (const v of variantes) {
            const dirVar = path.join(dirFixtures, v.id);
            const somaWav = lerWav(path.join(dirVar, 'soma.wav'));
            const mistura = v.recorte
                ? recortarQuadros(somaWav.canais, v.recorte.inicio, v.recorte.fim)
                : somaWav.canais;
            const durVarSeg = mistura[0].length / somaWav.sampleRate;

            /** @type {Record<string, any>} */
            const porAlvo = {};
            for (const alvo of ALVOS_AVALIACAO) {
                const alvoWav = lerWav(path.join(dirVar, `${alvo}.wav`));
                const refAlvoBruto = adequarCanais(alvoWav.canais, somaWav.numChannels);
                const referenciaAlvo = v.recorte
                    ? recortarQuadros(refAlvoBruto, v.recorte.inicio, v.recorte.fim)
                    : refAlvoBruto;
                const referenciaFundo = subtrairSinais(mistura, referenciaAlvo);

                const { estimativaAlvo, estimativaFundo } = executarControleIdentidade(mistura);
                duracaoTotalSegundos += durVarSeg;

                porAlvo[alvo] = avaliarSeparacaoAlvo({
                    mistura,
                    referenciaAlvo,
                    referenciaFundo,
                    estimativaAlvo,
                    estimativaFundo,
                    taxa: somaWav.sampleRate,
                });
            }
            porVariante[v.id] = {
                descricao: v.descricao,
                sampleRate: somaWav.sampleRate,
                quadros: mistura[0].length,
                duracaoSegundos: Number(durVarSeg.toFixed(3)),
                alvos: porAlvo,
            };
        }
        return porVariante;
    }, { duracaoAudioSegundos: 0, dirSaida: saidaValidada });

    // Recalcula tempo por minuto usando a duração total efetivamente processada.
    const tempoPorMinutoAudioMs = duracaoTotalSegundos > 0
        ? Number(((recursos.tempoDecorridoMs / duracaoTotalSegundos) * 60).toFixed(3))
        : null;
    const tempoPorMinutoAudioSegundos = tempoPorMinutoAudioMs === null
        ? null
        : Number((tempoPorMinutoAudioMs / 1000).toFixed(4));

    const medicoesSecaReservada = ALVOS_AVALIACAO.map((alvo) => {
        const m = avaliacoes['seca-48000'].alvos[alvo];
        return {
            alvo,
            candidatoId: candidato.id,
            modeloHomologado: candidato.papel !== 'controle-deterministico',
            siSdrAlvoDb: m.alvo.siSdrDb,
            siSdrFundoDb: m.fundo.siSdrDb,
            escutaHumanaRegistrada: false,
            medianaEscuta: null,
        };
    });

    const inventarioCapacidades = decidirCapacidadesPorAlvo(medicoesSecaReservada);

    const relatorio = {
        schemaVersion: 1,
        candidato,
        ambiente: {
            node: process.version,
            plataforma: process.platform,
            arquitetura: process.arch,
            cpus: os.cpus().length,
            gpu: recursos.gpu,
        },
        fixtures: dirFixtures,
        saida: saidaValidada,
        recursos: {
            ...recursos,
            duracaoAudioSegundos: Number(duracaoTotalSegundos.toFixed(3)),
            tempoPorMinutoAudioMs,
            tempoPorMinutoAudioSegundos,
        },
        resultados: avaliacoes,
        inventarioCapacidades,
    };

    const caminhoRelatorio = path.join(saidaValidada, `relatorio-${candidato.id}.json`);
    writeFileSync(caminhoRelatorio, `${JSON.stringify(relatorio, null, 2)}\n`, 'utf8');
    relatorio.recursos.bytesEmDisco = calcularBytesEmDisco(saidaValidada);

    return relatorio;
}

// ---------- CLI ----------

/** @param {string[]} argv */
export async function principal(argv) {
    let dirFixtures = dirFixturesPadrao();
    let dirSaida = saidaPadraoBench();
    let candidatoId = 'controle-identidade';
    let formatoJson = false;

    for (let i = 0; i < argv.length; i += 1) {
        if (argv[i] === '--fixtures') dirFixtures = path.resolve(argv[++i] ?? '');
        else if (argv[i] === '--saida') dirSaida = path.resolve(argv[++i] ?? '');
        else if (argv[i] === '--candidato') candidatoId = argv[++i] ?? '';
        else if (argv[i] === '--json') formatoJson = true;
        else throw new Error(`Argumento desconhecido: ${argv[i]}`);
    }

    const relatorio = await executarBenchmark({ dirFixtures, dirSaida, candidatoId });

    if (formatoJson) {
        console.log(JSON.stringify(relatorio, null, 2));
        return relatorio;
    }

    console.log(`=== Benchmark de separadores (IN04) ===`);
    console.log(`Candidato: ${relatorio.candidato.id} (${relatorio.candidato.nome})`);
    console.log(`Ambiente: Node ${relatorio.ambiente.node} | ${relatorio.ambiente.plataforma}/${relatorio.ambiente.arquitetura} | ${relatorio.ambiente.cpus} CPUs | GPU: ${relatorio.ambiente.gpu.estado}`);
    console.log(`Recursos: ${relatorio.recursos.tempoDecorridoMs} ms total | ${relatorio.recursos.tempoPorMinutoAudioMs} ms/min de áudio | Pico RAM: ${relatorio.recursos.picoRamMb} MB | Disco (saída): ${relatorio.recursos.bytesEmDisco} bytes`);
    console.log('');
    for (const [varId, v] of Object.entries(relatorio.resultados)) {
        console.log(`Variante ${varId} (${v.descricao}, ${v.sampleRate} Hz, ${v.quadros} quadros):`);
        for (const [alvo, m] of Object.entries(v.alvos)) {
            const sdrAlvo = m.alvo.siSdrDb === null ? 'silencio' : Number.isFinite(m.alvo.siSdrDb) ? `${m.alvo.siSdrDb.toFixed(2)} dB` : String(m.alvo.siSdrDb);
            const sdrFundo = m.fundo.siSdrDb === null ? 'silencio' : Number.isFinite(m.fundo.siSdrDb) ? `${m.fundo.siSdrDb.toFixed(2)} dB` : String(m.fundo.siSdrDb);
            console.log(`  - ${alvo.padEnd(13)} SI-SDR alvo: ${sdrAlvo.padEnd(10)} | SI-SDR fundo: ${sdrFundo.padEnd(10)} | resíduo RMS: ${m.residuoReconstrucao.rms.toFixed(6)}`);
        }
    }
    console.log('');
    console.log('Inventário de capacidades proposto (seca-48000 reservada):');
    for (const item of relatorio.inventarioCapacidades) {
        console.log(`  - ${item.alvo.padEnd(13)} ${item.estado} (usoPadrao=${item.usoPadraoPermitido}) — ${item.motivos.join('; ')}`);
    }
    return relatorio;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
    principal(process.argv.slice(2)).catch((e) => {
        console.error(/** @type {Error} */ (e).message);
        process.exit(1);
    });
}
