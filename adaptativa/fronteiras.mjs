// @ts-check
// Escolha da próxima fronteira válida (agora, pulso, compasso, marcador, ciclo) em quadros de EXECUÇÃO.
// Domínio puro. Cálculo fechado, sem laços sem limite. A antecedência é margem técnica, não promessa de latência (MA15 mede).

import { materialDaExecucao, primeiroDaGradeDesde } from './tempo.mjs';
import { ehQuadroValido } from '../studio/tempo.mjs';

export const ANTECEDENCIA_PADRAO_SEGUNDOS = 0.1;

/**
 * `Math.ceil(segundos * sampleRate)`, descontando o ruído de ponto flutuante (0,1 s a 44,1 kHz = 4410, não 4411).
 * @param {number} segundos
 * @param {number} sampleRate
 */
export function antecedenciaEmQuadros(segundos, sampleRate) {
    if (typeof segundos !== 'number' || !Number.isFinite(segundos) || segundos < 0) throw new RangeError(`Segundos inválidos: ${segundos}`);
    return Math.ceil(Number((segundos * sampleRate).toPrecision(12)));
}

/** @typedef {{ ok: true, quadroExecucao: number, ciclo: number, quadroMaterial: number, motivo: string, adiada: boolean }} Fronteira */
/** @typedef {{ ok: false, codigo: string, mensagem: string }} FalhaFronteira */

/** @param {string} codigo @param {string} mensagem @returns {FalhaFronteira} */
const falha = (codigo, mensagem) => ({ ok: false, codigo, mensagem });

/**
 * Primeira fronteira de execução `>= minimo`, ou `null`. `proximo(X)` = menor quadro de material de fronteira `>= X`
 * (ou `null`); só vale material em `[start, end)` nos ciclos >= 2 e em `[0, end)` no ciclo 1.
 * @param {import('./tempo.mjs').Relogio} r
 * @param {number} minimo
 * @param {(material: number) => number | null} proximo
 */
function primeiraExecucao(r, minimo, proximo) {
    const { startFrame: s, endFrame: e } = r.loop;
    const L = e - s;
    if (minimo < e) {
        const f = proximo(minimo);
        if (f !== null && f < e) return f;
    }
    const depois = Math.max(minimo, e) - e;
    const k = Math.floor(depois / L);
    const f = proximo(s + (depois - k * L));
    if (f !== null && f < e) return e + k * L + (f - s);
    const f2 = proximo(s);
    return f2 !== null && f2 < e ? e + (k + 1) * L + (f2 - s) : null;
}

/**
 * @param {Readonly<import('./tempo.mjs').Relogio>} relogio
 * @param {{
 *   quadroAtual: number, quadroPedido?: number, antecedenciaFrames: number,
 *   boundary: 'now' | 'beat' | 'bar' | 'marker' | 'cycle', markerFrame?: number, markerFallback?: 'cycle' | 'error',
 * }} p Todos os quadros são de execução, exceto `markerFrame` (material).
 * @returns {Fronteira | FalhaFronteira}
 */
export function escolherFronteira(relogio, { quadroAtual, quadroPedido = quadroAtual, antecedenciaFrames, boundary, markerFrame, markerFallback }) {
    if (!ehQuadroValido(quadroAtual) || !ehQuadroValido(quadroPedido) || quadroPedido > quadroAtual || !ehQuadroValido(antecedenciaFrames)) {
        return falha('ARGUMENTO_INVALIDO', 'quadroAtual, quadroPedido (<= atual) e antecedenciaFrames devem ser inteiros >= 0.');
    }
    const { startFrame: s, endFrame: e } = relogio.loop;
    const L = e - s;
    const minimo = quadroAtual + antecedenciaFrames;
    const resultado = (/** @type {number} */ q, /** @type {string} */ motivo, adiada = false) => ({ ok: /** @type {const} */ (true), quadroExecucao: q, ...materialDaExecucao(relogio, q), motivo, adiada });
    if (boundary === 'now') return resultado(minimo, 'imediata-possivel');

    /** @type {(m: number) => number | null} */
    let proximo;
    let fallback = false;
    const cicloDe = (/** @type {number} */ m) => Math.max(0, Math.ceil((m - e) / L));
    /** @type {(m: number) => number | null} */
    const proximoCiclo = (m) => e + cicloDe(m) * L;
    if (boundary === 'beat' || boundary === 'bar') {
        if (!relogio.grid) return falha('GRADE_AUSENTE', `A fronteira "${boundary}" exige grade.`);
        proximo = (m) => primeiroDaGradeDesde(relogio, m, boundary);
    } else if (boundary === 'marker') {
        if (!ehQuadroValido(markerFrame)) return falha('MARCADOR_AUSENTE', 'A fronteira marker exige markerFrame (quadro do material).');
        const mf = /** @type {number} */ (markerFrame);
        proximo = (m) => (mf >= m ? mf : null);
        if (primeiraExecucao(relogio, minimo, proximo) === null) {
            if (markerFallback !== 'cycle') return falha('SEM_PROXIMA_VISITA', 'O marcador não tem próxima visita (fora do loop ou só na introdução) e não há fallback.');
            fallback = true;
        }
    } else if (boundary === 'cycle') {
        proximo = () => null;
        fallback = false;
    } else return falha('FRONTEIRA_INVALIDA', `Fronteira desconhecida: ${boundary}`);

    /** @param {number} m */
    const primeira = (m) => {
        if (boundary === 'cycle' || fallback) return /** @type {number} */ (proximoCiclo(m));
        return primeiraExecucao(relogio, m, proximo);
    };
    const alvo = primeira(minimo);
    if (alvo === null) return falha('SEM_PROXIMA_VISITA', 'Não há fronteira futura nesse loop.');
    const dePedido = primeira(quadroPedido + antecedenciaFrames);
    const deAtual = primeira(quadroAtual);
    if (dePedido !== null && dePedido < minimo) return resultado(alvo, 'atraso-agendador', true);
    if (deAtual !== null && deAtual < minimo) return resultado(alvo, 'antecedencia-insuficiente', true);
    if (fallback) return resultado(alvo, 'fallback-ciclo');
    if (boundary === 'marker' && materialDaExecucao(relogio, alvo).ciclo > materialDaExecucao(relogio, quadroAtual).ciclo) return resultado(alvo, 'marcador-proximo-ciclo');
    return resultado(alvo, 'proxima');
}

/**
 * Resolve o marcador da transição e escolhe a fronteira (para o agendador de pedidos, MA08).
 * @param {Readonly<import('./tempo.mjs').Relogio>} relogio
 * @param {Pick<import('./documento.mjs').DadosAdaptativa, 'markers'>} data
 * @param {Pick<import('./documento.mjs').TransicaoAdaptativa, 'boundary' | 'markerId' | 'markerFallback'>} transicao
 * @param {{ quadroAtual: number, quadroPedido?: number, antecedenciaFrames: number }} opcoes
 */
export function fronteiraDaTransicao(relogio, data, transicao, opcoes) {
    let markerFrame;
    if (transicao.boundary === 'marker') {
        const m = data.markers.find((x) => x.id === transicao.markerId);
        if (!m) return falha('REFERENCIA_MARCADOR_INEXISTENTE', `Marcador "${transicao.markerId}" não existe.`);
        markerFrame = m.frame;
    }
    return escolherFronteira(relogio, { ...opcoes, boundary: transicao.boundary, markerFrame, markerFallback: transicao.markerFallback ?? 'error' });
}
