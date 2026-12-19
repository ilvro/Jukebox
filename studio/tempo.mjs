// @ts-check
// Unidades temporais do Studio: quadros inteiros seguros e intervalos [inicio, fim).
// Domínio puro: não importa DOM, Web Audio nem armazenamento.

/** Taxa de amostragem padrão de projetos V1 (48 kHz, imutável após criação). */
export const TAXA_AMOSTRAGEM_PADRAO = 48000;

/**
 * Intervalo semiaberto `[inicioFrame, fimFrame)` em quadros do projeto.
 * `inicioFrame` é inclusivo e `fimFrame` é exclusivo.
 * @typedef {{ inicioFrame: number, fimFrame: number }} IntervaloQuadros
 */

/**
 * Verifica se o valor é um número inteiro seguro (`Number.isSafeInteger`).
 * @param {unknown} valor
 * @returns {valor is number}
 */
export function ehInteiroSeguro(valor) {
    return typeof valor === 'number' && Number.isSafeInteger(valor);
}

/**
 * Verifica se o valor é uma posição válida em quadros (inteiro seguro >= 0).
 * @param {unknown} valor
 * @returns {valor is number}
 */
export function ehQuadroValido(valor) {
    return ehInteiroSeguro(valor) && valor >= 0;
}

/**
 * Verifica se o valor é uma duração válida em quadros (inteiro seguro > 0).
 * @param {unknown} valor
 * @returns {valor is number}
 */
export function ehDuracaoQuadrosValida(valor) {
    return ehInteiroSeguro(valor) && valor > 0;
}

/**
 * Verifica se a taxa de amostragem é um inteiro seguro positivo.
 * @param {unknown} valor
 * @returns {valor is number}
 */
export function ehTaxaAmostragemValida(valor) {
    return ehInteiroSeguro(valor) && valor > 0;
}

/**
 * Soma segura de inteiros sem estourar `Number.MAX_SAFE_INTEGER`.
 * Retorna `null` se algum operando não for inteiro seguro ou se houver overflow.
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
 * Calcula o quadro final exclusivo `inicioFrame + duracaoFrames`, ou `null` em caso de valor inválido ou overflow.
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
 * Verifica se `[inicioFrame, fimFrame)` é um intervalo não vazio válido em quadros do projeto.
 * @param {unknown} inicioFrame
 * @param {unknown} fimFrame
 * @returns {boolean}
 */
export function ehIntervaloValido(inicioFrame, fimFrame) {
    return ehQuadroValido(inicioFrame) && ehQuadroValido(fimFrame) && inicioFrame < fimFrame;
}

/**
 * Constrói o intervalo semiaberto `[inicioFrame, fimFrame)` a partir de início e duração.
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
 * Verifica se `quadro` pertence ao intervalo semiaberto `[inicioFrame, fimFrame)`.
 * `inicioFrame` é inclusivo e `fimFrame` é exclusivo.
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
 * Verifica se dois intervalos semiabertos `[aInicio, aFim)` e `[bInicio, bFim)` se sobrepõem.
 * Intervalos adjacentes (`aFim === bInicio` ou `bFim === aInicio`) NÃO se sobrepõem.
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
 * Calcula a interseção de dois intervalos semiabertos `[aInicio, aFim)` e `[bInicio, bFim)`.
 * Retorna `null` se forem disjuntos ou adjacentes.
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
 * Converte segundos (fronteira de interface) para quadros inteiros seguros na taxa informada.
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
 * Converte quadros do projeto para segundos (uso exclusivo em bordas e interfaces).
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
 * Converte uma posição/contagem de quadros entre duas taxas de amostragem usando aritmética
 * inteira exata (arredondamento meio para cima), evitando divergência por pista ou erro de ponto flutuante.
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
    // Arredondamento determinístico meio-para-cima: floor((2*num + den) / (2*den)).
    const convertido = (2n * num + den) / (2n * den);
    if (convertido > BigInt(Number.MAX_SAFE_INTEGER)) {
        throw new RangeError(
            `Conversão entre taxas excede inteiro seguro: ${quadrosOrigem} @ ${taxaOrigem}Hz -> ${taxaProjeto}Hz`
        );
    }
    return Number(convertido);
}

/**
 * Converte um comprimento positivo em quadros da taxa de origem para a taxa do projeto.
 * Garante resultado inteiro seguro >= 1 para fontes com pelo menos 1 quadro.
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
 * Calcula quadros para uma duração musical inteira em compassos (utilitário de grade/bordas).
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
    if (typeof compassos !== 'number' || !Number.isFinite(compassos) || compassos < 0) {
        throw new RangeError(`Compassos inválidos: ${compassos}`);
    }
    if (typeof bpm !== 'number' || !Number.isFinite(bpm) || bpm <= 0) {
        throw new RangeError(`BPM inválido: ${bpm}`);
    }
    if (typeof temposPorCompasso !== 'number' || !Number.isFinite(temposPorCompasso) || temposPorCompasso <= 0) {
        throw new RangeError(`Tempos por compasso inválidos: ${temposPorCompasso}`);
    }
    const segundos = (compassos * temposPorCompasso * 60) / bpm;
    return segundosParaQuadros(segundos, sampleRate);
}
