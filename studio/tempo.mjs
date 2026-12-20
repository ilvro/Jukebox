// @ts-check
// Unidades temporais do Studio: quadros inteiros seguros e intervalos semiabertos [inicio, fim).

/** Taxa padrão dos projetos V1 (imutável após criação). */
export const TAXA_AMOSTRAGEM_PADRAO = 48000;

/**
 * Intervalo `[inicioFrame, fimFrame)` em quadros do projeto.
 * @typedef {{ inicioFrame: number, fimFrame: number }} IntervaloQuadros
 */

/**
 * @param {unknown} valor
 * @returns {valor is number}
 */
export function ehInteiroSeguro(valor) {
    return typeof valor === 'number' && Number.isSafeInteger(valor);
}

/**
 * Posição válida em quadros (inteiro seguro >= 0).
 * @param {unknown} valor
 * @returns {valor is number}
 */
export function ehQuadroValido(valor) {
    return ehInteiroSeguro(valor) && valor >= 0;
}

/**
 * Duração válida em quadros (inteiro seguro > 0).
 * @param {unknown} valor
 * @returns {valor is number}
 */
export function ehDuracaoQuadrosValida(valor) {
    return ehInteiroSeguro(valor) && valor > 0;
}

/** Taxa de amostragem válida: inteiro seguro positivo. */
export const ehTaxaAmostragemValida = ehDuracaoQuadrosValida;

/**
 * Soma de inteiros seguros; `null` se algum operando for inválido ou houver overflow.
 * @param {number} a
 * @param {number} b
 * @returns {number | null}
 */
export function somarQuadrosSeguros(a, b) {
    if (!ehInteiroSeguro(a) || !ehInteiroSeguro(b)) return null;
    if (b > 0 && a > Number.MAX_SAFE_INTEGER - b) return null;
    if (b < 0 && a < Number.MIN_SAFE_INTEGER - b) return null;
    const soma = a + b;
    return Number.isSafeInteger(soma) ? soma : null;
}

/**
 * Quadro final exclusivo `inicioFrame + duracaoFrames`; `null` se inválido ou com overflow.
 * @param {number} inicioFrame
 * @param {number} duracaoFrames
 * @returns {number | null}
 */
export function fimDoIntervalo(inicioFrame, duracaoFrames) {
    if (!ehQuadroValido(inicioFrame) || !ehDuracaoQuadrosValida(duracaoFrames)) {
        return null;
    }
    return somarQuadrosSeguros(inicioFrame, duracaoFrames);
}

/**
 * Intervalo `[inicioFrame, fimFrame)` não vazio e válido.
 * @param {unknown} inicioFrame
 * @param {unknown} fimFrame
 * @returns {boolean}
 */
export function ehIntervaloValido(inicioFrame, fimFrame) {
    return ehQuadroValido(inicioFrame) && ehQuadroValido(fimFrame) && inicioFrame < fimFrame;
}

/**
 * Intervalo a partir de início e duração; lança `RangeError` se inválido ou com overflow.
 * @param {number} inicioFrame
 * @param {number} duracaoFrames
 * @returns {IntervaloQuadros}
 */
export function intervaloDeDuracao(inicioFrame, duracaoFrames) {
    const fimFrame = fimDoIntervalo(inicioFrame, duracaoFrames);
    if (fimFrame === null) {
        throw new RangeError(
            `Intervalo inválido ou com overflow: inicioFrame=${inicioFrame}, duracaoFrames=${duracaoFrames}`
        );
    }
    return { inicioFrame, fimFrame };
}

/**
 * `quadro` pertence a `[inicioFrame, fimFrame)` (início inclusivo, fim exclusivo).
 * @param {number} inicioFrame
 * @param {number} fimFrame
 * @param {number} quadro
 * @returns {boolean}
 */
export function contemQuadro(inicioFrame, fimFrame, quadro) {
    if (!ehIntervaloValido(inicioFrame, fimFrame) || !ehQuadroValido(quadro)) {
        return false;
    }
    return quadro >= inicioFrame && quadro < fimFrame;
}

/**
 * Dois intervalos semiabertos se sobrepõem; adjacentes (`aFim === bInicio`) não.
 * @param {number} aInicio
 * @param {number} aFim
 * @param {number} bInicio
 * @param {number} bFim
 * @returns {boolean}
 */
export function intervalosSobrepoem(aInicio, aFim, bInicio, bFim) {
    if (!ehIntervaloValido(aInicio, aFim) || !ehIntervaloValido(bInicio, bFim)) {
        return false;
    }
    return aInicio < bFim && bInicio < aFim;
}

/**
 * Interseção de dois intervalos semiabertos; `null` se disjuntos ou adjacentes.
 * @param {number} aInicio
 * @param {number} aFim
 * @param {number} bInicio
 * @param {number} bFim
 * @returns {IntervaloQuadros | null}
 */
export function intersecaoIntervalos(aInicio, aFim, bInicio, bFim) {
    if (!intervalosSobrepoem(aInicio, aFim, bInicio, bFim)) {
        return null;
    }
    return {
        inicioFrame: Math.max(aInicio, bInicio),
        fimFrame: Math.min(aFim, bFim),
    };
}

/**
 * Segundos (borda de interface) para quadros inteiros seguros.
 * @param {number} segundos
 * @param {number} [sampleRate=TAXA_AMOSTRAGEM_PADRAO]
 * @returns {number}
 */
export function segundosParaQuadros(segundos, sampleRate = TAXA_AMOSTRAGEM_PADRAO) {
    if (typeof segundos !== 'number' || !Number.isFinite(segundos) || segundos < 0) {
        throw new RangeError(`Segundos inválidos: ${segundos}`);
    }
    if (!ehTaxaAmostragemValida(sampleRate)) {
        throw new RangeError(`Taxa de amostragem inválida: ${sampleRate}`);
    }
    const quadros = Math.round(segundos * sampleRate);
    if (!Number.isSafeInteger(quadros) || quadros < 0) {
        throw new RangeError(`Conversão de segundos para quadros excede inteiro seguro: ${segundos}s @ ${sampleRate}Hz`);
    }
    return quadros;
}

/**
 * Quadros para segundos (só em bordas e interfaces).
 * @param {number} quadros
 * @param {number} [sampleRate=TAXA_AMOSTRAGEM_PADRAO]
 * @returns {number}
 */
export function quadrosParaSegundos(quadros, sampleRate = TAXA_AMOSTRAGEM_PADRAO) {
    if (!ehQuadroValido(quadros)) {
        throw new RangeError(`Quadros inválidos: ${quadros}`);
    }
    if (!ehTaxaAmostragemValida(sampleRate)) {
        throw new RangeError(`Taxa de amostragem inválida: ${sampleRate}`);
    }
    return quadros / sampleRate;
}

/**
 * Converte quadros entre taxas com aritmética inteira exata (meio para cima), sem erro de ponto flutuante.
 * @param {number} quadrosOrigem
 * @param {number} taxaOrigem
 * @param {number} [taxaProjeto=TAXA_AMOSTRAGEM_PADRAO]
 * @returns {number}
 */
export function converterQuadrosEntreTaxas(quadrosOrigem, taxaOrigem, taxaProjeto = TAXA_AMOSTRAGEM_PADRAO) {
    if (!ehQuadroValido(quadrosOrigem)) {
        throw new RangeError(`Quadros de origem inválidos: ${quadrosOrigem}`);
    }
    if (!ehTaxaAmostragemValida(taxaOrigem)) {
        throw new RangeError(`Taxa de origem inválida: ${taxaOrigem}`);
    }
    if (!ehTaxaAmostragemValida(taxaProjeto)) {
        throw new RangeError(`Taxa do projeto inválida: ${taxaProjeto}`);
    }
    if (taxaOrigem === taxaProjeto || quadrosOrigem === 0) {
        return quadrosOrigem;
    }

    const origem = BigInt(quadrosOrigem);
    const num = origem * BigInt(taxaProjeto);
    const den = BigInt(taxaOrigem);
    // Meio-para-cima: floor((2*num + den) / (2*den)).
    const convertido = (2n * num + den) / (2n * den);
    if (convertido > BigInt(Number.MAX_SAFE_INTEGER)) {
        throw new RangeError(
            `Conversão entre taxas excede inteiro seguro: ${quadrosOrigem} @ ${taxaOrigem}Hz -> ${taxaProjeto}Hz`
        );
    }
    return Number(convertido);
}

/**
 * Converte um comprimento positivo entre taxas; o resultado é sempre >= 1.
 * @param {number} quadrosOrigem
 * @param {number} taxaOrigem
 * @param {number} [taxaProjeto=TAXA_AMOSTRAGEM_PADRAO]
 * @returns {number}
 */
export function converterComprimentoEntreTaxas(quadrosOrigem, taxaOrigem, taxaProjeto = TAXA_AMOSTRAGEM_PADRAO) {
    if (!ehDuracaoQuadrosValida(quadrosOrigem)) {
        throw new RangeError(`Comprimento de origem inválido: ${quadrosOrigem}`);
    }
    const convertido = converterQuadrosEntreTaxas(quadrosOrigem, taxaOrigem, taxaProjeto);
    return Math.max(1, convertido);
}

/**
 * Quadros de uma duração em compassos.
 * @param {number} compassos
 * @param {number} bpm
 * @param {number} [sampleRate=TAXA_AMOSTRAGEM_PADRAO]
 * @param {number} [temposPorCompasso=4]
 * @returns {number}
 */
export function compassosParaQuadros(
    compassos,
    bpm,
    sampleRate = TAXA_AMOSTRAGEM_PADRAO,
    temposPorCompasso = 4
) {
    const finito = (/** @type {unknown} */ v) => typeof v === 'number' && Number.isFinite(v);
    if (!finito(compassos) || compassos < 0) throw new RangeError(`Compassos inválidos: ${compassos}`);
    if (!finito(bpm) || bpm <= 0) throw new RangeError(`BPM inválido: ${bpm}`);
    if (!finito(temposPorCompasso) || temposPorCompasso <= 0) {
        throw new RangeError(`Tempos por compasso inválidos: ${temposPorCompasso}`);
    }
    const segundos = (compassos * temposPorCompasso * 60) / bpm;
    return segundosParaQuadros(segundos, sampleRate);
}
