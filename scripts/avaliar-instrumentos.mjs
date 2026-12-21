// @ts-check
// Medidas do protocolo de avaliação de instrumentos (IN01b), ver docs/instrumentos-validacao.md.
// Parte pura (exportada, testável): pareamento de notas, métricas de sinal e ordem de escuta determinística.
// CLI mínima:
//   node scripts/avaliar-instrumentos.mjs notas <ref.json> <est.json> [--taxa 48000] [--janela-ms 50]
//   node scripts/avaliar-instrumentos.mjs ordem <seed> <itens...>
// Sem rede, sem dependências, sem escrita em disco.

import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { mulberry32 } from './gerar-fixtures-instrumentos.mjs';

export const JANELA_ATAQUE_MS = 50;
/** Abaixo deste RMS (amplitude normalizada, 1,0 = fundo de escala) a referência é tratada como silêncio (~ -120 dBFS). */
export const LIMIAR_SILENCIO_RMS = 1e-6;

/**
 * @typedef {{ id?: string, startFrame: number, durationFrames: number, pitch: number, velocity?: number, channel?: number }} NotaAval
 * @typedef {{ ref: number, est: number, deltaAtaque: number, deltaDuracao: number }} ParNotas
 */

/**
 * @param {NotaAval[]} notas
 * @param {string} nome
 */
function validarNotas(notas, nome) {
    if (!Array.isArray(notas)) throw new Error(`${nome}: esperado um array de notas`);
    notas.forEach((n, i) => {
        if (!n || ![n.startFrame, n.durationFrames, n.pitch].every((x) => Number.isFinite(x))) throw new Error(`${nome}[${i}]: startFrame, durationFrames e pitch devem ser números finitos`);
    });
}

/**
 * Pareia notas de referência e estimadas, um-a-um, de forma determinística.
 *
 * Candidatos: mesma altura MIDI e |startFrame_est - startFrame_ref| <= janela (inclusive), com
 * janela = round(janelaMs * taxa / 1000) quadros. Os candidatos são ordenados por custo
 * (|Δataque|, |Δduração|, índice da referência, índice da estimativa), todos crescentes, e atribuídos de forma gulosa
 * (cada nota entra em no máximo um par). Guloso com desempate estável é reprodutível, mas não minimiza o custo total.
 * Os índices são as posições nos arrays recebidos (a ordem de entrada faz parte do desempate).
 *
 * Erros de oitava: depois do pareamento principal, o mesmo procedimento é aplicado às sobras com altura a ±12 e ataque
 * dentro da janela. Eles continuam contando como falso negativo/positivo nas métricas principais.
 *
 * Precisão = pares/estimadas, cobertura = pares/referência, F1 = 2PR/(P+R). Denominador zero devolve `null`
 * (F1 vale 0 quando P+R = 0 e ambos existem; `null` se algum dos conjuntos é vazio).
 *
 * @param {NotaAval[]} referencia
 * @param {NotaAval[]} estimativa
 * @param {{ taxa?: number, janelaMs?: number }} [opcoes]
 */
export function parearNotas(referencia, estimativa, { taxa = 48000, janelaMs = JANELA_ATAQUE_MS } = {}) {
    validarNotas(referencia, 'referencia');
    validarNotas(estimativa, 'estimativa');
    if (!(taxa > 0)) throw new Error('taxa inválida');
    const janela = Math.round((janelaMs * taxa) / 1000);

    /** @param {(r: NotaAval, e: NotaAval) => boolean} compativel @param {Set<number>} refLivres @param {Set<number>} estLivres */
    const atribuir = (compativel, refLivres, estLivres) => {
        /** @type {{ r: number, e: number, a: number, d: number }[]} */
        const candidatos = [];
        for (const r of refLivres) {
            for (const e of estLivres) {
                if (!compativel(referencia[r], estimativa[e])) continue;
                const a = Math.abs(estimativa[e].startFrame - referencia[r].startFrame);
                if (a > janela) continue;
                candidatos.push({ r, e, a, d: Math.abs(estimativa[e].durationFrames - referencia[r].durationFrames) });
            }
        }
        candidatos.sort((x, y) => x.a - y.a || x.d - y.d || x.r - y.r || x.e - y.e);
        /** @type {ParNotas[]} */
        const pares = [];
        for (const c of candidatos) {
            if (!refLivres.has(c.r) || !estLivres.has(c.e)) continue;
            refLivres.delete(c.r);
            estLivres.delete(c.e);
            pares.push({ ref: c.r, est: c.e, deltaAtaque: estimativa[c.e].startFrame - referencia[c.r].startFrame, deltaDuracao: estimativa[c.e].durationFrames - referencia[c.r].durationFrames });
        }
        return pares;
    };

    const refLivres = new Set(referencia.keys());
    const estLivres = new Set(estimativa.keys());
    const pares = atribuir((r, e) => r.pitch === e.pitch, refLivres, estLivres);
    pares.sort((x, y) => x.ref - y.ref);
    const paresOitava = atribuir((r, e) => Math.abs(r.pitch - e.pitch) === 12, new Set(refLivres), new Set(estLivres));
    paresOitava.sort((x, y) => x.ref - y.ref);

    const vp = pares.length;
    const falsosNegativos = [...refLivres].sort((a, b) => a - b);
    const falsosPositivos = [...estLivres].sort((a, b) => a - b);
    const precisao = estimativa.length ? vp / estimativa.length : null;
    const cobertura = referencia.length ? vp / referencia.length : null;
    const f1 = precisao === null || cobertura === null ? null : precisao + cobertura === 0 ? 0 : (2 * precisao * cobertura) / (precisao + cobertura);
    const media = (/** @type {number[]} */ xs) => (xs.length ? xs.reduce((s, x) => s + x, 0) / xs.length : null);
    const erroDuracaoQuadros = media(pares.map((p) => Math.abs(p.deltaDuracao)));
    return {
        taxa,
        janelaQuadros: janela,
        pares,
        falsosNegativos,
        falsosPositivos,
        verdadeirosPositivos: vp,
        precisao,
        cobertura,
        f1,
        errosOitava: paresOitava.length,
        paresOitava,
        erroMedioAtaqueQuadros: media(pares.map((p) => Math.abs(p.deltaAtaque))),
        erroMedioDuracaoQuadros: erroDuracaoQuadros,
        erroMedioDuracaoSegundos: erroDuracaoQuadros === null ? null : erroDuracaoQuadros / taxa,
        erroMedioDuracaoComSinalQuadros: media(pares.map((p) => p.deltaDuracao)),
    };
}

// ---------- Métricas de sinal ----------

/** Canais de um sinal: um array de canais (cada um ArrayLike<number>). @typedef {ArrayLike<number>[]} Canais */

/** @param {Canais} a @param {Canais} b */
function conferirFormato(a, b) {
    if (a.length === 0 || a.length !== b.length) throw new Error('os sinais devem ter o mesmo número de canais (>= 1)');
    a.forEach((c, k) => { if (c.length !== b[k].length) throw new Error('os canais devem ter o mesmo número de quadros'); });
}

/** @param {Canais} x */
function energia(x) {
    let e = 0;
    for (const c of x) for (let i = 0; i < c.length; i += 1) e += c[i] * c[i];
    return e;
}

/** @param {Canais} x */
function totalAmostras(x) {
    return x.reduce((s, c) => s + c.length, 0);
}

/**
 * RMS sobre todas as amostras de todos os canais (0 se vazio).
 * @param {Canais} x
 */
export function rms(x) {
    const n = totalAmostras(x);
    return n ? Math.sqrt(energia(x) / n) : 0;
}

/**
 * Erro absoluto máximo entre dois sinais de mesmo formato.
 * @param {Canais} ref
 * @param {Canais} est
 */
export function erroAbsolutoMaximo(ref, est) {
    conferirFormato(ref, est);
    let m = 0;
    ref.forEach((c, k) => { for (let i = 0; i < c.length; i += 1) m = Math.max(m, Math.abs(est[k][i] - c[i])); });
    return m;
}

/**
 * SI-SDR (scale-invariant SDR) em dB: alpha = <est,ref>/<ref,ref>; alvo = alpha*ref; ruído = est - alvo;
 * SI-SDR = 10 log10(|alvo|^2 / |ruído|^2), somando todos os canais como um só sinal.
 *
 * Silêncio: se o RMS da referência é menor que `limiarSilencio`, a razão é indefinida; o resultado tem
 * `silencio: true`, `siSdrDb: null` e relata `erroAbsolutoMaximo` e `rmsErro` (RMS da estimativa menos a referência).
 * Estimativa proporcional à referência (ruído zero) dá `+Infinity`; estimativa sem componente da referência (alvo zero, p.ex. nula) dá `-Infinity`.
 *
 * @param {Canais} ref
 * @param {Canais} est
 * @param {{ limiarSilencio?: number }} [opcoes]
 * @returns {{ silencio: boolean, siSdrDb: number | null, erroAbsolutoMaximo: number, rmsErro: number, rmsReferencia: number, rmsEstimativa: number }}
 */
export function siSdr(ref, est, { limiarSilencio = LIMIAR_SILENCIO_RMS } = {}) {
    conferirFormato(ref, est);
    const n = totalAmostras(ref);
    const rmsRef = rms(ref);
    const rmsEst = rms(est);
    const erro = ref.map((c, k) => Float64Array.from(c, (v, i) => est[k][i] - v));
    const base = { erroAbsolutoMaximo: erroAbsolutoMaximo(ref, est), rmsErro: rms(erro), rmsReferencia: rmsRef, rmsEstimativa: rmsEst };
    if (n === 0 || rmsRef < limiarSilencio) return { silencio: true, siSdrDb: null, ...base };
    let produto = 0;
    ref.forEach((c, k) => { for (let i = 0; i < c.length; i += 1) produto += est[k][i] * c[i]; });
    const alpha = produto / energia(ref);
    const ruido = ref.map((c, k) => Float64Array.from(c, (v, i) => est[k][i] - alpha * v));
    const eAlvo = alpha * alpha * energia(ref);
    const eRuido = energia(ruido);
    const siSdrDb = eAlvo === 0 ? -Infinity : eRuido === 0 ? Infinity : 10 * Math.log10(eAlvo / eRuido);
    return { silencio: false, siSdrDb, ...base };
}

/**
 * Ganho que leva o RMS do sinal a `alvoDbfs` (dB relativos ao fundo de escala, padrão -20). Só para comparação de escuta
 * e medidas relativas: devolve cópias e nunca altera o sinal de entrada. Sinal silencioso fica com ganho 1.
 * @param {Canais} x
 * @param {number} [alvoDbfs]
 * @returns {{ ganho: number, sinal: Float32Array[], silencio: boolean }}
 */
export function normalizarRmsParaComparacao(x, alvoDbfs = -20) {
    const atual = rms(x);
    const silencio = atual < LIMIAR_SILENCIO_RMS;
    const ganho = silencio ? 1 : 10 ** (alvoDbfs / 20) / atual;
    return { ganho, silencio, sinal: x.map((c) => Float32Array.from(c, (v) => v * ganho)) };
}

// ---------- Ordem de escuta ----------

/**
 * Embaralhamento Fisher-Yates determinístico: PRNG mulberry32(seed inteira de 32 bits), de i = n-1 até 1,
 * j = floor(rnd() * (i + 1)), troca de [i] e [j]. Mesma seed e mesma lista (na mesma ordem) dão a mesma ordem
 * em qualquer ambiente. Não altera o array recebido.
 * @template T
 * @param {number} seed
 * @param {readonly T[]} itens
 * @returns {T[]}
 */
export function ordemDeEscuta(seed, itens) {
    if (!Number.isInteger(seed)) throw new Error('a seed deve ser um inteiro');
    const rnd = mulberry32(seed);
    const saida = [...itens];
    for (let i = saida.length - 1; i > 0; i -= 1) {
        const j = Math.floor(rnd() * (i + 1));
        [saida[i], saida[j]] = [saida[j], saida[i]];
    }
    return saida;
}

// ---------- CLI ----------

/**
 * @param {string} caminho
 * @returns {{ notas: NotaAval[], sampleRate?: number }}
 */
function lerNotas(caminho) {
    const j = JSON.parse(readFileSync(caminho, 'utf8'));
    if (Array.isArray(j)) return { notas: j };
    if (j && Array.isArray(j.notas)) return { notas: j.notas, sampleRate: j.sampleRate };
    throw new Error(`${caminho}: esperado um array de notas ou { notas, sampleRate }`);
}

/** @param {string[]} argv */
export function executar(argv) {
    const [comando, ...resto] = argv;
    if (comando === 'notas') {
        const posicionais = [];
        let taxa;
        let janelaMs;
        for (let i = 0; i < resto.length; i += 1) {
            if (resto[i] === '--taxa') taxa = Number(resto[++i]);
            else if (resto[i] === '--janela-ms') janelaMs = Number(resto[++i]);
            else posicionais.push(resto[i]);
        }
        if (posicionais.length !== 2) throw new Error('uso: notas <ref.json> <est.json> [--taxa N] [--janela-ms N]');
        const ref = lerNotas(posicionais[0]);
        const est = lerNotas(posicionais[1]);
        return parearNotas(ref.notas, est.notas, { taxa: taxa ?? ref.sampleRate ?? est.sampleRate ?? 48000, janelaMs });
    }
    if (comando === 'ordem') {
        const [seed, ...itens] = resto;
        if (seed === undefined || itens.length === 0) throw new Error('uso: ordem <seed> <itens...>');
        return { seed: Number(seed), ordem: ordemDeEscuta(Number(seed), itens) };
    }
    throw new Error('uso: notas <ref.json> <est.json> | ordem <seed> <itens...>');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
    try {
        console.log(JSON.stringify(executar(process.argv.slice(2)), null, 2));
    } catch (e) {
        console.error(/** @type {Error} */ (e).message);
        process.exit(1);
    }
}
