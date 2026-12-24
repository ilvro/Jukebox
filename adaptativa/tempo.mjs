// @ts-check
// Relógio musical puro: grade, loop e posição absoluta. Sem DOM, Web Audio nem I/O.
//
// Dois domínios de quadro, sempre explícitos nos nomes:
// - `quadroExecucao`: quadros decorridos desde o início da execução (frame 0 do material = execução 0). O transporte
//   toca o material de 0 até `loop.endFrame` e depois repete `[startFrame, endFrame)` indefinidamente.
// - `quadroMaterial`: posição dentro do material/projeto.
// O ciclo começa em 1 e só reinicia em nova execução. Tudo é calculado a partir do índice absoluto (nunca somando
// deltas arredondados). Funções avulsas recebem o `relogio` criado por `criarRelogio`.

import { ehInteiroSeguro, ehQuadroValido, ehTaxaAmostragemValida } from '../studio/tempo.mjs';

/**
 * @typedef {Object} Relogio
 * @property {true} ok
 * @property {number} sampleRate
 * @property {import('./documento.mjs').LoopAdaptativa} loop
 * @property {import('./documento.mjs').GradeAdaptativa | null} grid
 * @property {number} quadrosPorPulso Fracionário (`sampleRate * 60 / bpm`); 0 sem grade. Só informativo: os cálculos usam o índice absoluto.
 * @property {number} pulsosPorCompasso `numerator * pulseUnit / denominator` (pode ser fracionário); 0 sem grade.
 */

/** @typedef {{ ok: false, codigo: string, mensagem: string }} Falha */

/** @param {string} codigo @param {string} mensagem @returns {Falha} */
const falha = (codigo, mensagem) => ({ ok: false, codigo, mensagem });

/**
 * Cria o relógio (congelado). Exige loop; a grade é opcional (sem ela só há quadros, não pulsos nem compassos).
 * @param {{ grid: import('./documento.mjs').GradeAdaptativa | null, loop: import('./documento.mjs').LoopAdaptativa | null }} data
 * @param {number} sampleRate
 * @returns {Readonly<Relogio> | Falha}
 */
export function criarRelogio(data, sampleRate) {
    if (!ehTaxaAmostragemValida(sampleRate)) return falha('TAXA_INVALIDA', 'sampleRate deve ser inteiro positivo.');
    const loop = data.loop;
    if (!loop) return falha('LOOP_AUSENTE', 'O relógio exige um loop definido.');
    if (!ehQuadroValido(loop.startFrame) || !ehQuadroValido(loop.endFrame) || loop.endFrame <= loop.startFrame) return falha('INTERVALO_INVALIDO', 'loop deve ser [startFrame, endFrame) inteiro com endFrame > startFrame.');
    const g = data.grid;
    if (g) {
        const potencia = (/** @type {number} */ v) => ehInteiroSeguro(v) && v >= 1 && v <= 64 && (v & (v - 1)) === 0;
        if (typeof g.bpm !== 'number' || !Number.isFinite(g.bpm) || g.bpm <= 0 || !ehQuadroValido(g.firstBeatFrame) || !potencia(g.denominator) || !potencia(g.pulseUnit) || !ehInteiroSeguro(g.numerator) || g.numerator < 1) {
            return falha('GRADE_INVALIDA', 'Grade inválida (bpm, compasso, unidade de pulso ou firstBeatFrame).');
        }
    }
    return Object.freeze({
        ok: /** @type {const} */ (true), sampleRate, loop: Object.freeze({ ...loop }), grid: g ? Object.freeze({ ...g }) : null,
        quadrosPorPulso: g ? (sampleRate * 60) / g.bpm : 0,
        pulsosPorCompasso: g ? (g.numerator * g.pulseUnit) / g.denominator : 0,
    });
}

/**
 * Posição de execução → material e ciclo (1 na primeira volta, incluindo a introdução `[0, loop.startFrame)`).
 * O fim do loop é exclusivo: `quadroExecucao === loop.endFrame` já é o ciclo 2.
 * @param {Readonly<Relogio>} relogio
 * @param {number} quadroExecucao
 * @returns {{ quadroMaterial: number, ciclo: number }}
 */
export function materialDaExecucao(relogio, quadroExecucao) {
    if (!ehQuadroValido(quadroExecucao)) throw new RangeError(`quadroExecucao inválido: ${quadroExecucao}`);
    const { startFrame, endFrame } = relogio.loop;
    if (quadroExecucao < endFrame) return { quadroMaterial: quadroExecucao, ciclo: 1 };
    const L = endFrame - startFrame;
    const depois = quadroExecucao - endFrame;
    return { quadroMaterial: startFrame + (depois % L), ciclo: 2 + Math.floor(depois / L) };
}

/**
 * Inverso de `materialDaExecucao`. Falha se o material não existe naquele ciclo (introdução no ciclo >= 2,
 * ou qualquer material >= `loop.endFrame`).
 * @param {Readonly<Relogio>} relogio
 * @param {number} quadroMaterial
 * @param {number} ciclo Inteiro >= 1.
 * @returns {{ ok: true, quadroExecucao: number } | Falha}
 */
export function execucaoDoMaterial(relogio, quadroMaterial, ciclo) {
    if (!ehQuadroValido(quadroMaterial) || !ehInteiroSeguro(ciclo) || ciclo < 1) return falha('ARGUMENTO_INVALIDO', 'quadroMaterial deve ser inteiro >= 0 e ciclo inteiro >= 1.');
    const { startFrame, endFrame } = relogio.loop;
    if (quadroMaterial >= endFrame) return falha('MATERIAL_INEXISTENTE', 'O material termina em loop.endFrame (exclusivo).');
    if (ciclo === 1) return { ok: true, quadroExecucao: quadroMaterial };
    if (quadroMaterial < startFrame) return falha('MATERIAL_INEXISTENTE', 'A introdução só soa no ciclo 1.');
    const quadro = endFrame + (ciclo - 2) * (endFrame - startFrame) + (quadroMaterial - startFrame);
    return Number.isSafeInteger(quadro) ? { ok: true, quadroExecucao: quadro } : falha('OVERFLOW_QUADRO', 'Posição fora do intervalo seguro.');
}

/** @param {Readonly<Relogio>} r @returns {import('./documento.mjs').GradeAdaptativa} */
function grade(r) {
    if (!r.grid) throw new RangeError('A operação exige grade.');
    return r.grid;
}

/** Sem validação de sinal: serve à busca do índice na anacruse. */
const pulsoBruto = (/** @type {Readonly<Relogio>} */ r, /** @type {number} */ p) => grade(r).firstBeatFrame + Math.round((p * r.sampleRate * 60) / grade(r).bpm);

/**
 * Quadro do material do pulso `indicePulso` (negativo = anacruse). Lança `RangeError` se não houver grade ou se o
 * resultado for negativo.
 * @param {Readonly<Relogio>} relogio
 * @param {number} indicePulso Inteiro.
 */
export function quadroDoPulso(relogio, indicePulso) {
    if (!ehInteiroSeguro(indicePulso)) throw new RangeError(`indicePulso inválido: ${indicePulso}`);
    const q = pulsoBruto(relogio, indicePulso);
    if (!Number.isSafeInteger(q) || q < 0) throw new RangeError(`O pulso ${indicePulso} cai antes do quadro 0 do material.`);
    return q;
}

const compassoBruto = (/** @type {Readonly<Relogio>} */ r, /** @type {number} */ c) => grade(r).firstBeatFrame + Math.round((c * r.pulsosPorCompasso * r.sampleRate * 60) / grade(r).bpm);

/**
 * Quadro do material do início do compasso `indiceCompasso` (0 = em `firstBeatFrame`; negativo = antes).
 * @param {Readonly<Relogio>} relogio
 * @param {number} indiceCompasso Inteiro.
 */
export function quadroDoCompasso(relogio, indiceCompasso) {
    if (!ehInteiroSeguro(indiceCompasso)) throw new RangeError(`indiceCompasso inválido: ${indiceCompasso}`);
    const q = compassoBruto(relogio, indiceCompasso);
    if (!Number.isSafeInteger(q) || q < 0) throw new RangeError(`O compasso ${indiceCompasso} cai antes do quadro 0 do material.`);
    return q;
}

/** Maior inteiro `i` com `quadroDe(i) <= quadro`, corrigindo ±1 contra o arredondamento. */
function indiceAte(/** @type {number} */ quadro, /** @type {number} */ estimativa, /** @type {(i: number) => number} */ quadroDe) {
    let i = Math.floor(estimativa);
    while (quadroDe(i + 1) <= quadro) i++;
    while (quadroDe(i) > quadro) i--;
    return i;
}

/**
 * Posição musical completa, com unidades explícitas. `pulso` e `compasso` são `null` sem grade. Antes de
 * `firstBeatFrame` (`anacruse: true`) os índices são negativos.
 * @param {Readonly<Relogio>} relogio
 * @param {number} quadroExecucao
 */
export function posicaoMusical(relogio, quadroExecucao) {
    const { quadroMaterial, ciclo } = materialDaExecucao(relogio, quadroExecucao);
    const base = { quadroExecucao, quadroMaterial, ciclo, segundosExecucao: quadroExecucao / relogio.sampleRate };
    if (!relogio.grid) return { ...base, pulso: null, compasso: null, anacruse: false };
    const g = relogio.grid;
    const qpp = relogio.quadrosPorPulso;
    const ip = indiceAte(quadroMaterial, (quadroMaterial - g.firstBeatFrame) / qpp, (i) => pulsoBruto(relogio, i));
    const inicioP = pulsoBruto(relogio, ip);
    const fimP = pulsoBruto(relogio, ip + 1);
    const ic = indiceAte(quadroMaterial, (quadroMaterial - g.firstBeatFrame) / (qpp * relogio.pulsosPorCompasso), (i) => compassoBruto(relogio, i));
    const inicioC = compassoBruto(relogio, ic);
    const desdeCompasso = (quadroMaterial - inicioC) / qpp;
    const tempo = Math.min(Math.floor(desdeCompasso), Math.max(0, Math.ceil(relogio.pulsosPorCompasso) - 1));
    return {
        ...base,
        pulso: { indice: ip, fracao: (quadroMaterial - inicioP) / (fimP - inicioP) },
        compasso: { indice: ic, tempoNoCompasso: tempo, fracao: Math.min(Math.max(desdeCompasso - tempo, 0), 1 - Number.EPSILON) },
        anacruse: quadroMaterial < g.firstBeatFrame,
    };
}

/**
 * Menor quadro do material, `>= quadroMaterial`, que cai num pulso (`'beat'`) ou início de compasso (`'bar'`) da grade.
 * A grade vale também antes de `firstBeatFrame` (anacruse), enquanto o quadro for >= 0. Sem grade lança `RangeError`.
 * @param {Readonly<Relogio>} relogio
 * @param {number} quadroMaterial Inteiro >= 0.
 * @param {'beat' | 'bar'} tipo
 */
export function primeiroDaGradeDesde(relogio, quadroMaterial, tipo) {
    const g = grade(relogio);
    const quadroDe = tipo === 'bar' ? (/** @type {number} */ i) => compassoBruto(relogio, i) : (/** @type {number} */ i) => pulsoBruto(relogio, i);
    const periodo = relogio.quadrosPorPulso * (tipo === 'bar' ? relogio.pulsosPorCompasso : 1);
    let i = Math.ceil((quadroMaterial - g.firstBeatFrame) / periodo);
    while (quadroDe(i - 1) >= quadroMaterial) i--;
    while (quadroDe(i) < quadroMaterial) i++;
    return quadroDe(i);
}
