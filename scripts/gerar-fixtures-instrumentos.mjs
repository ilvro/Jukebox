// @ts-check
// Fixtures reproduzíveis do plano de instrumentos (IN01a). Tudo é sintetizado por este script, com PRNG de seed fixa;
// não há bancos, amostras nem modelos externos (portanto nenhuma licença de terceiros) e não há rede.
//
// Parte pura (importável pelos testes, sem tocar o disco): partitura, síntese, reverberação, codificação WAV/SMF e hashes.
// Parte de I/O (apenas quando executado como CLI): escrever WAVs fora do repositório e, opcionalmente, as fixtures versionadas.
//
//   node scripts/gerar-fixtures-instrumentos.mjs [--saida <dir>] [--gravar-fixtures]
//
// Padrão de saída: $XDG_CACHE_HOME/jukebox/fixtures-instrumentos (ou ~/.cache/jukebox/fixtures-instrumentos).
// Nunca grava em `sample/` nem em qualquer pasta do repositório (o app desktop copia o Jukebox inteiro).

import { createHash } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { codificarWavPcm16 } from '../studio/wav.mjs';

// ---------- Constantes registradas ----------

/** Versão do gerador; mude quando a síntese ou a partitura mudarem (os hashes mudam junto). */
export const VERSAO_GERADOR = 1;
/** Seed fixa de todo o conteúdo pseudoaleatório (data da criação, AAAAMMDD). */
export const SEED = 20261213;
export const BPM = 120;
export const COMPASSOS = 8;
export const BATIDAS_POR_COMPASSO = 4;
export const SEGUNDOS_POR_BATIDA = 60 / BPM; // 0,5 s: exato em binário
export const DURACAO_SEGUNDOS = COMPASSOS * BATIDAS_POR_COMPASSO * SEGUNDOS_POR_BATIDA; // 16 s
export const TAXA_PROJETO = 48000;
/** Silêncio inicial da variante `silencio`: 0,5 s = 24.000 quadros a 48 kHz. */
export const SILENCIO_INICIAL_SEGUNDOS = 0.5;
/** Quadros extras da variante `cauda`: 4 s = 192.000 quadros a 48 kHz (reverberação truncada). */
export const CAUDA_SEGUNDOS = 4;
/** Tempo de reverberação (RT60) do reverb Schroeder da variante `cauda`. */
export const RT60_SEGUNDOS = 2.5;
export const PPQ_MIDI = 480;
/** Ganho fixo aplicado a todos os stems para que a soma (inclusive a variante com cauda) fique abaixo de 0 dBFS. */
export const GANHO_MESTRE = 0.75;

/**
 * @typedef {{ id: string, startFrame: number, durationFrames: number, pitch: number, velocity: number, channel: number }} Nota
 * @typedef {{ type: 'cc', controller: number, frame: number, value: number }} Controle
 * @typedef {{ id: string, nome: string, canais: number, notas: Nota[], controles: Controle[], sintese: Record<string, unknown> }} StemPartitura
 * @typedef {{ sampleRate: number, offsetFrames: number, quadros: number, stems: StemPartitura[] }} Partitura
 * @typedef {{ id: string, descricao: string, sampleRate: number, offsetFrames: number, quadros: number, reverb: boolean }} Variante
 */

/** Variantes da cena. Todas derivam da mesma partitura em segundos/batidas. */
export const VARIANTES = /** @type {Variante[]} */ ([
    { id: 'seca-48000', descricao: 'Cena seca de 16 s a 48 kHz.', sampleRate: 48000, offsetFrames: 0, quadros: 768000, reverb: false },
    { id: 'seca-44100', descricao: 'Mesma partitura sintetizada diretamente a 44,1 kHz (705.600 quadros).', sampleRate: 44100, offsetFrames: 0, quadros: 705600, reverb: false },
    { id: 'silencio-48000', descricao: 'Seca a 48 kHz com 0,5 s (24.000 quadros) de silêncio inicial; todas as notas deslocadas, comprimento final 792.000.', sampleRate: 48000, offsetFrames: 24000, quadros: 792000, reverb: false },
    { id: 'cauda-48000', descricao: 'Seca a 48 kHz mais 4 s (192.000 quadros) de cauda de reverberação longa (RT60 de 2,5 s, truncada); comprimento final 960.000.', sampleRate: 48000, offsetFrames: 0, quadros: 960000, reverb: true },
]);

// ---------- PRNG ----------

/**
 * mulberry32: PRNG de 32 bits determinístico em qualquer plataforma (só aritmética inteira).
 * @param {number} semente
 * @returns {() => number} função que devolve números em [0, 1)
 */
export function mulberry32(semente) {
    let a = semente | 0;
    return () => {
        a = (a + 0x6D2B79F5) | 0;
        let t = Math.imul(a ^ (a >>> 15), 1 | a);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

/** PRNG independente por (stem, nota), para que o ruído não dependa da ordem de renderização. */
function prngDeNota(/** @type {number} */ indiceStem, /** @type {number} */ indiceNota) {
    return mulberry32((SEED ^ Math.imul(indiceStem + 1, 0x9E3779B1) ^ Math.imul(indiceNota + 1, 0x85EBCA6B)) >>> 0);
}

// ---------- Partitura (em batidas, independente da taxa) ----------

/** Acordes por compasso (Am F C G Am F C G): raiz do baixo, raiz da mão esquerda, tríade da mão direita. */
const ACORDES = [
    { baixo: 33, raiz: 45, triade: [57, 60, 64] },
    { baixo: 29, raiz: 41, triade: [53, 57, 60] },
    { baixo: 36, raiz: 48, triade: [55, 60, 64] },
    { baixo: 31, raiz: 43, triade: [55, 59, 62] },
];

/** Linha com vibrato: [batida, duração em batidas, altura]. */
const LINHA = [
    [0, 3, 76], [3, 1, 74], [4, 2, 72], [6, 2, 69], [8, 3, 72], [11, 1, 76], [12, 4, 74],
    [16, 2, 76], [18, 2, 81], [20, 3, 77], [23, 1, 76], [24, 2, 79], [26, 2, 76], [28, 3, 74], [31, 1, 71],
];

/** Voz A e voz B do caso de sobreposição: semitom na primeira metade, uníssono (B +12 cents) na segunda. */
const SOBREPOSICAO_A = [[0, 8, 64], [8, 8, 62], [16, 8, 64], [24, 8, 62]];
const SOBREPOSICAO_B = [[2, 6, 65], [10, 6, 63], [18, 6, 64], [26, 6, 62]];
export const DETUNE_VOZ_B_CENTS = 12;

/** Pad: tríades de 8 batidas (2 compassos) com release de 1 s. */
const PAD = [[0, [57, 60, 64]], [8, [55, 60, 64]], [16, [53, 57, 60]], [24, [55, 59, 62]]];

/**
 * @typedef {{ id: string, batida: number, duracao: number, pitch: number, velocity: number, channel: number }} NotaBatida
 * @typedef {{ id: string, nome: string, canais: number, notas: NotaBatida[], pedal: { batida: number, valor: number }[], sintese: Record<string, unknown> }} StemBatidas
 */

/**
 * Partitura em batidas (andamento fixo de 120 BPM). Variações de velocity vêm do PRNG com seed fixa.
 * @returns {StemBatidas[]}
 */
export function criarPartituraEmBatidas() {
    const rnd = mulberry32(SEED);
    const vel = (/** @type {number} */ base, /** @type {number} */ var_) => Math.max(1, Math.min(127, base + Math.round((rnd() * 2 - 1) * var_)));
    /** @type {NotaBatida[]} */ const baixo = [];
    /** @type {NotaBatida[]} */ const piano = [];
    /** @type {{ batida: number, valor: number }[]} */ const pedal = [];
    /** @type {NotaBatida[]} */ const bateria = [];
    for (let c = 0; c < COMPASSOS; c += 1) {
        const a = ACORDES[c % 4];
        const b0 = c * 4;
        baixo.push({ id: `baixo-${baixo.length + 1}`, batida: b0, duracao: 1.5, pitch: a.baixo, velocity: vel(100, 8), channel: 1 });
        baixo.push({ id: `baixo-${baixo.length + 1}`, batida: b0 + 2, duracao: 1.5, pitch: a.baixo, velocity: vel(90, 8), channel: 1 });
        const durAcorde = c < 4 ? 2 : 1;
        for (const p of [a.raiz, ...a.triade]) piano.push({ id: `piano-${piano.length + 1}`, batida: b0, duracao: durAcorde, pitch: p, velocity: vel(80, 10), channel: 0 });
        if (c >= 4) {
            for (const [i, p] of [a.triade[0], a.triade[1], a.triade[2], a.triade[1]].entries()) {
                piano.push({ id: `piano-${piano.length + 1}`, batida: b0 + 2 + i * 0.5, duracao: 0.5, pitch: p + 12, velocity: vel(72, 8), channel: 0 });
            }
        }
        pedal.push({ batida: b0, valor: 127 }, { batida: b0 + 3.75, valor: 0 });
        for (const bt of [0, 2, ...(c >= 4 ? [3.5] : [])]) bateria.push({ id: `bateria-${bateria.length + 1}`, batida: b0 + bt, duracao: 0.25, pitch: 36, velocity: vel(105, 5), channel: 9 });
        for (const bt of [1, 3]) bateria.push({ id: `bateria-${bateria.length + 1}`, batida: b0 + bt, duracao: 0.25, pitch: 38, velocity: vel(100, 5), channel: 9 });
        for (let h = 0; h < 8; h += 1) bateria.push({ id: `bateria-${bateria.length + 1}`, batida: b0 + h * 0.5, duracao: 0.25, pitch: 42, velocity: vel(h % 2 === 0 ? 82 : 62, 6), channel: 9 });
    }
    bateria.sort((x, y) => x.batida - y.batida || x.pitch - y.pitch);
    bateria.forEach((n, i) => { n.id = `bateria-${i + 1}`; });
    const linha = LINHA.map(([b, d, p], i) => ({ id: `linha-${i + 1}`, batida: b, duracao: d, pitch: p, velocity: vel(92, 6), channel: 2 }));
    /** @type {NotaBatida[]} */ const pad = [];
    for (const [b, tons] of PAD) for (const p of tons) pad.push({ id: `ambiente-${pad.length + 1}`, batida: b, duracao: 8, pitch: p, velocity: 70, channel: 3 });
    /** @type {NotaBatida[]} */ const sobreposicao = [];
    for (const [b, d, p] of SOBREPOSICAO_A) sobreposicao.push({ id: `sobreposicao-${sobreposicao.length + 1}`, batida: b, duracao: d, pitch: p, velocity: 90, channel: 4 });
    for (const [b, d, p] of SOBREPOSICAO_B) sobreposicao.push({ id: `sobreposicao-${sobreposicao.length + 1}`, batida: b, duracao: d, pitch: p, velocity: 90, channel: 5 });
    sobreposicao.sort((x, y) => x.batida - y.batida || x.channel - y.channel);
    sobreposicao.forEach((n, i) => { n.id = `sobreposicao-${i + 1}`; });
    return [
        { id: 'baixo', nome: 'Baixo', canais: 1, notas: baixo, pedal: [], sintese: { canalMidi: 1 } },
        { id: 'piano', nome: 'Piano (acordes com pedal sustentado)', canais: 2, notas: piano, pedal, sintese: { canalMidi: 0, pedal: 'CC64 desce no início de cada compasso e sobe 0,25 batida antes do fim; o release da nota dura até a subida do pedal' } },
        { id: 'linha-vibrato', nome: 'Linha com vibrato', canais: 1, notas: linha, pedal: [], sintese: { canalMidi: 2, vibrato: 'senoidal de 5,5 Hz, profundidade de 30 cents, rampa de 0,4 s; faz parte da síntese da nota, não é controle da partitura' } },
        { id: 'bateria', nome: 'Bateria (kick 36, caixa 38, chimbal 42)', canais: 1, notas: bateria, pedal: [], sintese: { canalMidi: 9 } },
        { id: 'ambiente', nome: 'Ambiente/pad', canais: 2, notas: pad, pedal: [], sintese: { canalMidi: 3, vozes: 'duas vozes por altura, +-7 cents, abertas no estéreo; tremolo de 0,2 Hz' } },
        { id: 'sobreposicao', nome: 'Sobreposição difícil (duas vozes próximas)', canais: 1, notas: sobreposicao, pedal: [], sintese: { canalMidi: [4, 5], vozB: { detuneCents: DETUNE_VOZ_B_CENTS }, nota: 'Voz A (canal 4, harmônicos ímpares) e voz B (canal 5, todos os harmônicos); semitom afastadas no início, em uníssono (B +12 cents) a partir da batida 18.' } },
    ];
}

/**
 * Converte a partitura em batidas para quadros de uma taxa. Início = round(batida * 0,5 s * taxa) + offset;
 * duração = diferença entre os quadros de fim e de início (notas encadeadas não acumulam erro).
 * @param {number} taxa
 * @param {number} [offsetFrames]
 * @returns {Partitura}
 */
export function criarPartitura(taxa, offsetFrames = 0) {
    const q = (/** @type {number} */ batida) => Math.round(batida * SEGUNDOS_POR_BATIDA * taxa) + offsetFrames;
    return {
        sampleRate: taxa,
        offsetFrames,
        quadros: Math.round(DURACAO_SEGUNDOS * taxa) + offsetFrames,
        stems: criarPartituraEmBatidas().map((s) => ({
            id: s.id,
            nome: s.nome,
            canais: s.canais,
            sintese: s.sintese,
            notas: s.notas.map((n) => ({ id: n.id, startFrame: q(n.batida), durationFrames: q(n.batida + n.duracao) - q(n.batida), pitch: n.pitch, velocity: n.velocity, channel: n.channel })),
            controles: s.pedal.map((p) => /** @type {Controle} */ ({ type: 'cc', controller: 64, frame: q(p.batida), value: p.valor })),
        })),
    };
}

// ---------- Síntese ----------

const mtof = (/** @type {number} */ m) => 440 * 2 ** ((m - 69) / 12);

/**
 * Soma uma nota de parciais senoidais com decaimento exponencial por parcial (osciladores por rotação de fasor).
 * @param {{ bufs: Float32Array[], ganhos: number[], inicio: number, duracao: number, release: number, ataque: number, freq: number, taxa: number, amp: number, parciais: { m: number, a: number, tau: number }[], tremolo?: { hz: number, prof: number } }} p
 */
function somarNota({ bufs, ganhos, inicio, duracao, release, ataque, freq, taxa, amp, parciais, tremolo }) {
    const total = bufs[0].length;
    const n = Math.min(duracao + release, total - inicio);
    if (n <= 0) return;
    const env = new Float64Array(n);
    for (let i = 0; i < n; i += 1) {
        let e = i < ataque ? i / ataque : 1;
        if (i >= duracao) e *= Math.max(0, 1 - (i - duracao) / release);
        if (tremolo) e *= 1 - tremolo.prof * 0.5 * (1 - Math.cos((2 * Math.PI * tremolo.hz * i) / taxa));
        env[i] = e;
    }
    for (const { m, a, tau } of parciais) {
        const f = freq * m;
        if (f >= taxa * 0.45) continue;
        const w = (2 * Math.PI * f) / taxa;
        const cw = Math.cos(w);
        const sw = Math.sin(w);
        const d = Math.exp(-1 / (tau * taxa));
        let c = 1;
        let s = 0;
        let amplitude = amp * a;
        const b0 = bufs[0];
        const g0 = ganhos[0];
        const b1 = bufs.length > 1 ? bufs[1] : null;
        const g1 = ganhos.length > 1 ? ganhos[1] : 0;
        for (let i = 0; i < n; i += 1) {
            if (amplitude < 1e-7) break; // abaixo de -140 dBFS: parcial já extinta
            const v = s * amplitude * env[i];
            b0[inicio + i] += v * g0;
            if (b1) b1[inicio + i] += v * g1;
            const nc = c * cw - s * sw;
            s = s * cw + c * sw;
            c = nc;
            amplitude *= d;
        }
    }
}

/** Ruído branco filtrado de uma batida de percussão (diferença de primeira ordem = passa-altas). */
function ruidoAltas(/** @type {() => number} */ rnd, /** @type {number} */ n) {
    const r = new Float64Array(n);
    let anterior = 0;
    for (let i = 0; i < n; i += 1) {
        const x = rnd() * 2 - 1;
        r[i] = x - anterior;
        anterior = x;
    }
    return r;
}

/**
 * Renderiza um stem em canais Float32 de `total` quadros. Gerador de uso interno de `renderizarVariante`.
 * @param {number} indiceStem
 * @param {StemPartitura} stem
 * @param {number} taxa
 * @param {number} total
 * @returns {Float32Array[]}
 */
function renderizarStem(indiceStem, stem, taxa, total) {
    const canais = Array.from({ length: stem.canais }, () => new Float32Array(total));
    const [L, R] = canais;
    const vel = (/** @type {Nota} */ n) => (n.velocity / 127) ** 1.2;
    switch (stem.id) {
        case 'baixo':
            for (const n of stem.notas) {
                somarNota({ bufs: [L], ganhos: [1], inicio: n.startFrame, duracao: n.durationFrames, release: 0.08 * taxa, ataque: 0.01 * taxa, freq: mtof(n.pitch), taxa, amp: 0.3 * vel(n), parciais: [{ m: 1, a: 1, tau: 1.5 }, { m: 2, a: 0.35, tau: 0.8 }, { m: 3, a: 0.15, tau: 0.5 }] });
            }
            break;
        case 'piano': {
            const pedal = stem.controles;
            for (const n of stem.notas) {
                let fim = n.startFrame + n.durationFrames;
                // pedal pressionado no fim da nota: o release começa quando o pedal sobe
                for (let i = 0; i < pedal.length; i += 1) {
                    if (pedal[i].value === 0 && i > 0 && pedal[i - 1].value > 0 && pedal[i - 1].frame <= fim && fim < pedal[i].frame) { fim = pedal[i].frame; break; }
                }
                const pan = Math.max(0.2, Math.min(0.8, 0.3 + (0.4 * (n.pitch - 40)) / 50));
                const tauBase = Math.max(0.8, Math.min(3, 3 - (n.pitch - 40) * 0.03));
                const parciais = [1, 2, 3, 4, 5, 6].map((k) => ({ m: k * Math.sqrt(1 + 0.0004 * k * k), a: [1, 0.6, 0.35, 0.2, 0.12, 0.07][k - 1], tau: tauBase / (1 + 0.5 * (k - 1)) }));
                somarNota({ bufs: [L, R], ganhos: [Math.cos((pan * Math.PI) / 2), Math.sin((pan * Math.PI) / 2)], inicio: n.startFrame, duracao: fim - n.startFrame, release: 0.15 * taxa, ataque: 0.004 * taxa, freq: mtof(n.pitch), taxa, amp: 0.11 * vel(n), parciais });
            }
            break;
        }
        case 'linha-vibrato':
            for (const n of stem.notas) renderizarVibrato(L, n, taxa, 0.13 * vel(n));
            break;
        case 'bateria':
            stem.notas.forEach((n, i) => {
                const rnd = prngDeNota(indiceStem, i);
                const a = vel(n);
                if (n.pitch === 36) {
                    const len = Math.min(Math.round(0.35 * taxa), total - n.startFrame);
                    let fase = 0;
                    for (let k = 0; k < len; k += 1) {
                        const t = k / taxa;
                        fase += (2 * Math.PI * (45 + 75 * Math.exp(-t * 30))) / taxa;
                        L[n.startFrame + k] += 0.5 * a * Math.sin(fase) * Math.exp(-t * 11) * Math.min(1, k / 24);
                    }
                } else if (n.pitch === 38) {
                    const len = Math.min(Math.round(0.25 * taxa), total - n.startFrame);
                    const ruido = ruidoAltas(rnd, len);
                    for (let k = 0; k < len; k += 1) {
                        const t = k / taxa;
                        L[n.startFrame + k] += 0.3 * a * (0.7 * ruido[k] * Math.exp(-t * 22) + 0.5 * Math.sin(2 * Math.PI * 190 * t) * Math.exp(-t * 28));
                    }
                } else {
                    const len = Math.min(Math.round(0.08 * taxa), total - n.startFrame);
                    const ruido = ruidoAltas(rnd, len);
                    for (let k = 0; k < len; k += 1) L[n.startFrame + k] += 0.12 * a * ruido[k] * Math.exp(-(k / taxa) * 70);
                }
            });
            break;
        case 'ambiente':
            for (const n of stem.notas) {
                for (const [cents, gl, gr] of [[-7, 0.85, 0.35], [7, 0.35, 0.85]]) {
                    somarNota({ bufs: [L, R], ganhos: [gl, gr], inicio: n.startFrame, duracao: n.durationFrames, release: 1 * taxa, ataque: 1 * taxa, freq: mtof(n.pitch) * 2 ** (cents / 1200), taxa, amp: 0.045, parciais: [{ m: 1, a: 1, tau: 30 }, { m: 2, a: 0.4, tau: 30 }, { m: 3, a: 0.2, tau: 30 }], tremolo: { hz: 0.2, prof: 0.15 } });
                }
            }
            break;
        case 'sobreposicao':
            for (const n of stem.notas) {
                const vozB = n.channel === 5;
                const freq = mtof(n.pitch) * (vozB ? 2 ** (DETUNE_VOZ_B_CENTS / 1200) : 1);
                const parciais = vozB
                    ? [{ m: 1, a: 1, tau: 30 }, { m: 2, a: 0.5, tau: 30 }, { m: 3, a: 0.25, tau: 30 }, { m: 4, a: 0.12, tau: 30 }]
                    : [{ m: 1, a: 1, tau: 30 }, { m: 3, a: 0.4, tau: 30 }, { m: 5, a: 0.2, tau: 30 }];
                somarNota({ bufs: [L], ganhos: [1], inicio: n.startFrame, duracao: n.durationFrames, release: 0.2 * taxa, ataque: 0.05 * taxa, freq, taxa, amp: 0.1, parciais });
            }
            break;
        default:
            throw new Error(`stem desconhecido: ${stem.id}`);
    }
    for (const c of canais) for (let i = 0; i < total; i += 1) c[i] *= GANHO_MESTRE;
    return canais;
}

/** Nota com vibrato (fase acumulada, harmônicos 1/k^1,3). */
function renderizarVibrato(/** @type {Float32Array} */ buf, /** @type {Nota} */ n, /** @type {number} */ taxa, /** @type {number} */ amp) {
    const f0 = mtof(n.pitch);
    const release = 0.1 * taxa;
    const ataque = 0.03 * taxa;
    const len = Math.min(n.durationFrames + release, buf.length - n.startFrame);
    let fase = 0;
    for (let i = 0; i < len; i += 1) {
        const t = i / taxa;
        const cents = 30 * Math.min(1, t / 0.4) * Math.sin(2 * Math.PI * 5.5 * t);
        fase += (2 * Math.PI * f0 * 2 ** (cents / 1200)) / taxa;
        let e = i < ataque ? i / ataque : 1;
        if (i >= n.durationFrames) e *= Math.max(0, 1 - (i - n.durationFrames) / release);
        buf[n.startFrame + i] += amp * e * (Math.sin(fase) + Math.sin(2 * fase) / 2 ** 1.3 + Math.sin(3 * fase) / 3 ** 1.3 + Math.sin(4 * fase) / 4 ** 1.3);
    }
}

/**
 * Reverb Schroeder determinístico (4 combs paralelos + 2 allpass em série), linear: a soma de stems reverberados
 * é a reverberação da soma. `lado` afasta ligeiramente os atrasos para decorrelacionar L e R.
 * @param {Float32Array} entrada
 * @param {number} taxa
 * @param {number} lado 0 ou 1
 * @returns {Float32Array}
 */
export function reverberar(entrada, taxa, lado) {
    const saida = new Float32Array(entrada.length);
    const combs = [0.0297, 0.0371, 0.0411, 0.0437].map((s) => {
        const atraso = Math.round((s + lado * 0.0007) * taxa);
        return { atraso, ganho: 10 ** ((-3 * atraso) / (RT60_SEGUNDOS * taxa)), buf: new Float64Array(atraso), i: 0 };
    });
    const alls = [0.005, 0.0017].map((s) => {
        const atraso = Math.round((s + lado * 0.0003) * taxa);
        return { atraso, buf: new Float64Array(atraso), i: 0 };
    });
    for (let n = 0; n < entrada.length; n += 1) {
        const x = entrada[n];
        let soma = 0;
        for (const c of combs) {
            const y = x + c.ganho * c.buf[c.i];
            c.buf[c.i] = y;
            c.i = (c.i + 1) % c.atraso;
            soma += y;
        }
        let w = soma * 0.25;
        for (const a of alls) {
            const atrasado = a.buf[a.i];
            const v = w + 0.5 * atrasado;
            a.buf[a.i] = v;
            a.i = (a.i + 1) % a.atraso;
            w = atrasado - 0.5 * v;
        }
        saida[n] = x + 0.2 * w;
    }
    return saida;
}

/**
 * Renderiza uma variante inteira em memória: um conjunto de canais Float32 por stem e a soma estéreo de referência
 * (soma simples dos stems; mono vai igual para L e R, sem lei de pan).
 * @param {Variante} variante
 * @returns {{ partitura: Partitura, stems: { id: string, canais: Float32Array[] }[], soma: Float32Array[] }}
 */
export function renderizarVariante(variante) {
    const partitura = criarPartitura(variante.sampleRate, variante.offsetFrames);
    const total = variante.quadros;
    const stems = partitura.stems.map((s, i) => {
        let canais = renderizarStem(i, s, variante.sampleRate, total);
        if (variante.reverb) canais = canais.map((c, k) => reverberar(c, variante.sampleRate, k));
        return { id: s.id, canais };
    });
    const soma = [new Float32Array(total), new Float32Array(total)];
    for (const s of stems) {
        for (let k = 0; k < 2; k += 1) {
            const c = s.canais[s.canais.length === 1 ? 0 : k];
            const alvo = soma[k];
            for (let i = 0; i < total; i += 1) alvo[i] += c[i];
        }
    }
    return { partitura, stems, soma };
}

// ---------- Arquivos (WAV e SMF) ----------

/**
 * @param {Variante} variante
 * @returns {{ partitura: Partitura, arquivos: { nome: string, canais: number, quadros: number, sampleRate: number, bytes: Uint8Array }[] }}
 */
export function gerarArquivosDaVariante(variante) {
    const { partitura, stems, soma } = renderizarVariante(variante);
    const entradas = [...stems.map((s) => ({ nome: `${s.id}.wav`, canais: s.canais })), { nome: 'soma.wav', canais: soma }];
    const arquivos = entradas.map(({ nome, canais }) => {
        const r = codificarWavPcm16({ canais, sampleRate: variante.sampleRate });
        if (!r.ok) throw new Error(`${variante.id}/${nome}: ${r.mensagem}`);
        return { nome, canais: canais.length, quadros: canais[0].length, sampleRate: variante.sampleRate, bytes: r.bytes };
    });
    return { partitura, arquivos };
}

/** @param {Uint8Array} bytes */
export function sha256(bytes) {
    return createHash('sha256').update(bytes).digest('hex');
}

/** @param {number} v */
function vlq(v) {
    const out = [v & 0x7f];
    let r = v >>> 7;
    while (r > 0) { out.unshift((r & 0x7f) | 0x80); r >>>= 7; }
    return out;
}

/**
 * Escritor SMF mínimo (formato 0, 480 PPQ, 120 BPM, 4/4) do stem de piano da variante 48 kHz seca:
 * notas no canal 0 e CC64. ticks = round(quadro * 960 / taxa).
 * @param {Partitura} partitura
 * @param {string} [stemId]
 * @returns {Uint8Array}
 */
export function escreverMidiDoStem(partitura, stemId = 'piano') {
    const stem = partitura.stems.find((s) => s.id === stemId);
    if (!stem) throw new Error(`stem ${stemId} ausente`);
    const tick = (/** @type {number} */ f) => Math.round(((f - partitura.offsetFrames) * PPQ_MIDI * 2) / partitura.sampleRate);
    /** @type {{ tick: number, ordem: number, bytes: number[] }[]} */
    const ev = [];
    for (const n of stem.notas) {
        ev.push({ tick: tick(n.startFrame), ordem: 2, bytes: [0x90 | n.channel, n.pitch, n.velocity] });
        ev.push({ tick: tick(n.startFrame + n.durationFrames), ordem: 0, bytes: [0x80 | n.channel, n.pitch, 64] });
    }
    for (const c of stem.controles) ev.push({ tick: tick(c.frame), ordem: 1, bytes: [0xb0, c.controller, c.value] });
    ev.sort((a, b) => a.tick - b.tick || a.ordem - b.ordem);
    const tempo = Math.round(60_000_000 / BPM);
    /** @type {number[]} */
    const trilha = [0x00, 0xff, 0x51, 0x03, (tempo >> 16) & 0xff, (tempo >> 8) & 0xff, tempo & 0xff, 0x00, 0xff, 0x58, 0x04, 0x04, 0x02, 0x18, 0x08];
    let anterior = 0;
    for (const e of ev) { trilha.push(...vlq(e.tick - anterior), ...e.bytes); anterior = e.tick; }
    trilha.push(0x00, 0xff, 0x2f, 0x00);
    const cab = [0x4d, 0x54, 0x68, 0x64, 0, 0, 0, 6, 0, 0, 0, 1, (PPQ_MIDI >> 8) & 0xff, PPQ_MIDI & 0xff];
    const n = trilha.length;
    return Uint8Array.from([...cab, 0x4d, 0x54, 0x72, 0x6b, (n >>> 24) & 0xff, (n >>> 16) & 0xff, (n >>> 8) & 0xff, n & 0xff, ...trilha]);
}

// ---------- Fixtures versionadas ----------

/**
 * Gera tudo em memória e monta o documento `cena.json` (somente notas e metadados, sem áudio) e o `piano.mid`.
 * Variantes cujas notas são a seca de 48 kHz deslocada guardam só `notasDe` + `offsetFrames`.
 * @returns {{ cena: Record<string, any>, midi: Uint8Array, arquivosPorVariante: Record<string, { nome: string, bytes: Uint8Array }[]> }}
 */
export function gerarFixtures() {
    /** @type {Record<string, any>} */ const variantes = {};
    /** @type {Record<string, { nome: string, bytes: Uint8Array }[]>} */ const arquivosPorVariante = {};
    /** @type {Uint8Array | null} */ let midi = null;
    for (const v of VARIANTES) {
        const { partitura, arquivos } = gerarArquivosDaVariante(v);
        arquivosPorVariante[v.id] = arquivos.map((a) => ({ nome: a.nome, bytes: a.bytes }));
        const reaproveita = v.sampleRate === TAXA_PROJETO && v.id !== 'seca-48000';
        variantes[v.id] = {
            descricao: v.descricao,
            sampleRate: v.sampleRate,
            offsetFrames: v.offsetFrames,
            quadros: v.quadros,
            reverb: v.reverb,
            ...(reaproveita ? { notasDe: 'seca-48000' } : { stems: Object.fromEntries(partitura.stems.map((s) => [s.id, { notas: s.notas, controles: s.controles }])) }),
            arquivos: Object.fromEntries(arquivos.map((a) => [a.nome, { canais: a.canais, quadros: a.quadros, sha256: sha256(a.bytes) }])),
        };
        if (v.id === 'seca-48000') midi = escreverMidiDoStem(partitura, 'piano');
    }
    const base = criarPartitura(TAXA_PROJETO);
    const cena = {
        geradorVersao: VERSAO_GERADOR,
        seed: SEED,
        prng: 'mulberry32',
        origemDoAudio: 'sintetizado integralmente por scripts/gerar-fixtures-instrumentos.mjs; sem bancos, amostras ou modelos externos',
        bpm: BPM,
        compasso: '4/4',
        compassos: COMPASSOS,
        duracaoSegundos: DURACAO_SEGUNDOS,
        silencioInicialSegundos: SILENCIO_INICIAL_SEGUNDOS,
        caudaSegundos: CAUDA_SEGUNDOS,
        rt60Segundos: RT60_SEGUNDOS,
        conversaoParaQuadros: 'startFrame = round(batida * 0,5 * taxa) + offsetFrames; durationFrames = round((batida + dur) * 0,5 * taxa) - round(batida * 0,5 * taxa)',
        stems: base.stems.map((s) => ({ id: s.id, nome: s.nome, canais: s.canais, sintese: s.sintese })),
        midi: { 'piano.mid': { origem: 'seca-48000/piano', ppq: PPQ_MIDI, bytes: midi?.length, sha256: midi ? sha256(midi) : null } },
        variantes,
    };
    return { cena, midi: /** @type {Uint8Array} */ (midi), arquivosPorVariante };
}

/**
 * JSON legível e pequeno: uma nota/controle por linha.
 * @param {unknown} cena
 */
export function serializarCena(cena) {
    const marcador = '@@LINHA@@';
    const texto = JSON.stringify(cena, (chave, valor) => (chave === 'notas' || chave === 'controles') && Array.isArray(valor)
        ? valor.map((x) => marcador + JSON.stringify(x))
        : valor, 2);
    return `${texto.replace(/"@@LINHA@@(.*?)"(?=,?\n)/g, (_m, j) => JSON.parse(`"${j}"`))}\n`;
}

// ---------- CLI ----------

function raizDoRepositorio() {
    return path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
}

function saidaPadrao() {
    const cache = process.env.XDG_CACHE_HOME || path.join(os.homedir(), '.cache');
    return path.join(cache, 'jukebox', 'fixtures-instrumentos');
}

/** @param {string[]} argv */
export async function principal(argv) {
    let saida = saidaPadrao();
    let gravarFixtures = false;
    for (let i = 0; i < argv.length; i += 1) {
        if (argv[i] === '--saida') saida = path.resolve(argv[++i] ?? '');
        else if (argv[i] === '--gravar-fixtures') gravarFixtures = true;
        else throw new Error(`argumento desconhecido: ${argv[i]}`);
    }
    const raiz = raizDoRepositorio();
    const rel = path.relative(raiz, saida);
    if (!rel.startsWith('..') && !path.isAbsolute(rel)) throw new Error(`A saída não pode ficar dentro do repositório (${saida}); áudio gerado não é versionado.`);
    const { cena, midi, arquivosPorVariante } = gerarFixtures();
    for (const [id, arquivos] of Object.entries(arquivosPorVariante)) {
        const dir = path.join(saida, id);
        await mkdir(dir, { recursive: true });
        for (const a of arquivos) {
            await writeFile(path.join(dir, a.nome), a.bytes);
            const meta = cena.variantes[id].arquivos[a.nome];
            console.log(`${id}/${a.nome}\t${meta.canais} canal(is)\t${meta.quadros} quadros\t${meta.sha256}`);
        }
    }
    if (gravarFixtures) {
        const dirFix = path.join(raiz, 'tests', 'fixtures', 'instrumentos');
        await mkdir(dirFix, { recursive: true });
        await writeFile(path.join(dirFix, 'cena.json'), serializarCena(cena));
        await writeFile(path.join(dirFix, 'piano.mid'), midi);
        console.log(`fixtures gravadas em ${dirFix}`);
    }
    console.log(`WAVs em ${saida}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
    principal(process.argv.slice(2)).catch((e) => { console.error(e.message); process.exit(1); });
}
