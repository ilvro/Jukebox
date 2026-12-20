// @ts-check
// Geometria pura da timeline do Studio: conversão pixel↔quadro, zoom, janela visível, régua,
// navegação por teclado e (de)serialização da vista. Sem DOM, sem Web Audio e sem decode.
// Tempos são quadros inteiros seguros na taxa do projeto, intervalos `[início, fim)`.

import { ehQuadroValido, fimDoIntervalo, intervalosSobrepoem } from './tempo.mjs';

/** Zoom mínimo: 1/16 de quadro por pixel (16 px por quadro). */
export const QUADROS_POR_PIXEL_MIN = 1 / 16;
/** Zoom máximo: 2^22 quadros por pixel (cobre quadros próximos de 2^53 em larguras comuns). */
export const QUADROS_POR_PIXEL_MAX = 2 ** 22;
/** Zoom inicial: 100 quadros por pixel (≈ 2,1 ms/px a 48 kHz). */
export const QUADROS_POR_PIXEL_PADRAO = 100;
/** Largura mínima assumida quando o contêiner ainda não tem medida. */
export const LARGURA_MINIMA_PX = 1;
/** Limite de marcas da régua por janela, para nunca gerar milhares de nós. */
export const MAX_MARCAS_REGUA = 200;
/** Versão do formato da vista persistida. */
export const VERSAO_VISTA_PERSISTIDA = 1;

/**
 * Vista horizontal: primeiro quadro visível (inclusivo) e escala em quadros por pixel.
 * @typedef {{ inicioFrame: number, quadrosPorPixel: number }} VistaTimeline
 */

/**
 * @typedef {{ inicioFrame: number, fimFrame: number }} JanelaQuadros
 */

/**
 * @param {unknown} valor
 * @returns {valor is number}
 */
function ehFinito(valor) {
    return typeof valor === 'number' && Number.isFinite(valor);
}

/**
 * @param {number} largura
 * @returns {number}
 */
function larguraSegura(largura) {
    return ehFinito(largura) && largura >= LARGURA_MINIMA_PX ? largura : LARGURA_MINIMA_PX;
}

/**
 * Limita o zoom ao intervalo permitido; valor inválido volta ao padrão.
 * @param {number} quadrosPorPixel
 * @returns {number}
 */
export function limitarZoom(quadrosPorPixel) {
    if (!ehFinito(quadrosPorPixel) || quadrosPorPixel <= 0) return QUADROS_POR_PIXEL_PADRAO;
    return Math.min(QUADROS_POR_PIXEL_MAX, Math.max(QUADROS_POR_PIXEL_MIN, quadrosPorPixel));
}

/**
 * Maior `inicioFrame` permitido: a janela visível nunca ultrapassa o último inteiro seguro.
 * @param {number} larguraPx
 * @param {number} quadrosPorPixel
 * @returns {number}
 */
export function inicioMaximo(larguraPx, quadrosPorPixel) {
    const span = Math.ceil(larguraSegura(larguraPx) * limitarZoom(quadrosPorPixel));
    return Math.max(0, Number.MAX_SAFE_INTEGER - span);
}

/**
 * Limita o primeiro quadro visível a um inteiro seguro >= 0 cuja janela cabe no domínio seguro.
 * @param {number} inicioFrame
 * @param {number} larguraPx
 * @param {number} quadrosPorPixel
 * @returns {number}
 */
export function limitarInicio(inicioFrame, larguraPx, quadrosPorPixel) {
    if (!ehFinito(inicioFrame)) return 0;
    const max = inicioMaximo(larguraPx, quadrosPorPixel);
    return Math.min(max, Math.max(0, Math.floor(inicioFrame)));
}

/**
 * Normaliza uma vista (zoom e início dentro dos limites).
 * @param {Partial<VistaTimeline> | null | undefined} vista
 * @param {number} larguraPx
 * @returns {VistaTimeline}
 */
export function normalizarVista(vista, larguraPx) {
    const quadrosPorPixel = limitarZoom(vista?.quadrosPorPixel ?? QUADROS_POR_PIXEL_PADRAO);
    return {
        quadrosPorPixel,
        inicioFrame: limitarInicio(vista?.inicioFrame ?? 0, larguraPx, quadrosPorPixel),
    };
}

/**
 * Posição horizontal (px, relativa ao início da faixa) de um quadro. Pode ser negativa ou maior
 * que a largura quando o quadro está fora da janela.
 * @param {number} quadro
 * @param {VistaTimeline} vista
 * @returns {number}
 */
export function quadroParaPixel(quadro, vista) {
    return (quadro - vista.inicioFrame) / limitarZoom(vista.quadrosPorPixel);
}

/**
 * Quadro sob um pixel. Resultado inteiro seguro >= 0 (arredonda para baixo e limita).
 * @param {number} pixel
 * @param {VistaTimeline} vista
 * @returns {number}
 */
export function pixelParaQuadro(pixel, vista) {
    if (!ehFinito(pixel)) return limitarInicio(vista.inicioFrame, LARGURA_MINIMA_PX, vista.quadrosPorPixel);
    const bruto = Math.floor(vista.inicioFrame + pixel * limitarZoom(vista.quadrosPorPixel));
    return Math.min(Number.MAX_SAFE_INTEGER, Math.max(0, bruto));
}

/**
 * Janela de quadros visível `[inicioFrame, fimFrame)`; `fimFrame` é limitado ao domínio seguro.
 * @param {VistaTimeline} vista
 * @param {number} larguraPx
 * @returns {JanelaQuadros}
 */
export function janelaVisivel(vista, larguraPx) {
    const span = Math.ceil(larguraSegura(larguraPx) * limitarZoom(vista.quadrosPorPixel));
    const inicioFrame = Math.max(0, Math.floor(vista.inicioFrame));
    return {
        inicioFrame,
        fimFrame: Math.min(Number.MAX_SAFE_INTEGER, inicioFrame + span),
    };
}

/**
 * Desloca a vista por `deltaPx` pixels (positivo = avança no tempo), com limites.
 * @param {VistaTimeline} vista
 * @param {number} deltaPx
 * @param {number} larguraPx
 * @returns {VistaTimeline}
 */
export function deslocarVista(vista, deltaPx, larguraPx) {
    if (!ehFinito(deltaPx)) return normalizarVista(vista, larguraPx);
    const zoom = limitarZoom(vista.quadrosPorPixel);
    return normalizarVista({
        quadrosPorPixel: zoom,
        inicioFrame: vista.inicioFrame + Math.round(deltaPx * zoom),
    }, larguraPx);
}

/**
 * Zoom ancorado: o quadro sob `ancoraPx` permanece (a menos de arredondamento inteiro) no mesmo pixel.
 * `fator` > 1 afasta (mais quadros por pixel); < 1 aproxima.
 * @param {VistaTimeline} vista
 * @param {number} fator
 * @param {number} ancoraPx
 * @param {number} larguraPx
 * @returns {VistaTimeline}
 */
export function aplicarZoomAncorado(vista, fator, ancoraPx, larguraPx) {
    if (!ehFinito(fator) || fator <= 0) return normalizarVista(vista, larguraPx);
    return definirZoomAncorado(vista, limitarZoom(limitarZoom(vista.quadrosPorPixel) * fator), ancoraPx, larguraPx);
}

/**
 * Define o zoom absoluto mantendo o quadro sob `ancoraPx` fixo.
 * @param {VistaTimeline} vista
 * @param {number} novoZoom
 * @param {number} ancoraPx
 * @param {number} larguraPx
 * @returns {VistaTimeline}
 */
export function definirZoomAncorado(vista, novoZoom, ancoraPx, larguraPx) {
    const largura = larguraSegura(larguraPx);
    const zoomAtual = limitarZoom(vista.quadrosPorPixel);
    const zoom = limitarZoom(novoZoom);
    const ancora = ehFinito(ancoraPx) ? Math.min(largura, Math.max(0, ancoraPx)) : largura / 2;
    const quadroAncora = vista.inicioFrame + ancora * zoomAtual;
    return normalizarVista({
        quadrosPorPixel: zoom,
        inicioFrame: Math.round(quadroAncora - ancora * zoom),
    }, largura);
}

/**
 * Centraliza um quadro na janela.
 * @param {VistaTimeline} vista
 * @param {number} quadro
 * @param {number} larguraPx
 * @returns {VistaTimeline}
 */
export function centralizarEmQuadro(vista, quadro, larguraPx) {
    const zoom = limitarZoom(vista.quadrosPorPixel);
    const largura = larguraSegura(larguraPx);
    return normalizarVista({
        quadrosPorPixel: zoom,
        inicioFrame: Math.round((ehFinito(quadro) ? quadro : 0) - (largura * zoom) / 2),
    }, largura);
}

/**
 * Ajusta o zoom para que `[inicioFrame, fimFrame)` caiba na largura, com margem proporcional.
 * @param {number} inicioFrame
 * @param {number} fimFrame
 * @param {number} larguraPx
 * @param {number} [margemPx=16]
 * @returns {VistaTimeline}
 */
export function ajustarVistaAoIntervalo(inicioFrame, fimFrame, larguraPx, margemPx = 16) {
    const largura = larguraSegura(larguraPx);
    const util = Math.max(1, largura - 2 * Math.min(margemPx, largura / 4));
    const duracao = Math.max(1, fimFrame - inicioFrame);
    const zoom = limitarZoom(duracao / util);
    const margemFrames = Math.round(((largura - duracao / zoom) / 2) * zoom);
    return normalizarVista({
        quadrosPorPixel: zoom,
        inicioFrame: inicioFrame - Math.max(0, margemFrames),
    }, largura);
}

/**
 * Retângulo horizontal de um intervalo na janela, recortado às bordas para nunca gerar larguras
 * gigantes em zoom alto. `null` quando o intervalo não intersecta a janela.
 * @param {number} inicioFrame
 * @param {number} fimFrame exclusivo
 * @param {VistaTimeline} vista
 * @param {number} larguraPx
 * @returns {{ x: number, largura: number, cortadoEsquerda: boolean, cortadoDireita: boolean } | null}
 */
export function retanguloDoIntervalo(inicioFrame, fimFrame, vista, larguraPx) {
    const janela = janelaVisivel(vista, larguraPx);
    if (!intervalosSobrepoem(inicioFrame, fimFrame, janela.inicioFrame, janela.fimFrame)) return null;
    const largura = larguraSegura(larguraPx);
    const xBruto = quadroParaPixel(inicioFrame, vista);
    const fimBruto = quadroParaPixel(fimFrame, vista);
    const x = Math.max(0, xBruto);
    const fim = Math.min(largura, fimBruto);
    return {
        x,
        largura: Math.max(0, fim - x),
        cortadoEsquerda: xBruto < 0,
        cortadoDireita: fimBruto > largura,
    };
}

/**
 * Clipes que intersectam a janela, em ordem de início. Só lê metadados do documento.
 * @template {{ startFrame: number, durationFrames: number }} C
 * @param {C[]} clipes
 * @param {JanelaQuadros} janela
 * @returns {C[]}
 */
export function clipesVisiveis(clipes, janela) {
    /** @type {C[]} */
    const saida = [];
    for (const clipe of clipes) {
        const fim = fimDoIntervalo(clipe.startFrame, clipe.durationFrames);
        if (fim === null) continue;
        if (intervalosSobrepoem(clipe.startFrame, fim, janela.inicioFrame, janela.fimFrame)) saida.push(clipe);
    }
    return saida.sort((a, b) => a.startFrame - b.startFrame);
}

/**
 * Último quadro exclusivo ocupado por clipes (0 sem clipes).
 * @param {{ startFrame: number, durationFrames: number }[]} clipes
 * @returns {number}
 */
export function fimDosClipes(clipes) {
    let fim = 0;
    for (const clipe of clipes) {
        const f = fimDoIntervalo(clipe.startFrame, clipe.durationFrames);
        if (f !== null && f > fim) fim = f;
    }
    return fim;
}

/**
 * Formata um quadro como `h:mm:ss.mmm` (ou `m:ss.mmm`) usando aritmética inteira.
 * @param {number} quadro
 * @param {number} sampleRate
 * @returns {string}
 */
export function formatarQuadroComoTempo(quadro, sampleRate) {
    if (!ehQuadroValido(quadro) || !Number.isSafeInteger(sampleRate) || sampleRate <= 0) return '—';
    const totalSegundos = Math.floor(quadro / sampleRate);
    const resto = quadro - totalSegundos * sampleRate;
    const ms = Math.floor((resto * 1000) / sampleRate);
    const horas = Math.floor(totalSegundos / 3600);
    const minutos = Math.floor((totalSegundos % 3600) / 60);
    const segundos = totalSegundos % 60;
    const mmm = String(ms).padStart(3, '0');
    const ss = String(segundos).padStart(2, '0');
    if (horas > 0) return `${horas}:${String(minutos).padStart(2, '0')}:${ss}.${mmm}`;
    return `${minutos}:${ss}.${mmm}`;
}

const PASSOS_REGUA_SEGUNDOS = [
    0.001, 0.002, 0.005, 0.01, 0.02, 0.05, 0.1, 0.2, 0.5,
    1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 900, 1800, 3600, 7200, 18000, 36000, 86400,
];

/**
 * Escolhe o passo (em quadros) das marcas da régua para um espaçamento mínimo em pixels.
 * Abaixo de 1 ms usa passos de 1, 2, 5… quadros.
 * @param {number} quadrosPorPixel
 * @param {number} sampleRate
 * @param {number} [espacamentoMinimoPx=80]
 * @returns {number} inteiro >= 1
 */
export function passoDaRegua(quadrosPorPixel, sampleRate, espacamentoMinimoPx = 80) {
    const alvo = limitarZoom(quadrosPorPixel) * espacamentoMinimoPx;
    if (!Number.isSafeInteger(sampleRate) || sampleRate <= 0) return Math.max(1, Math.ceil(alvo));
    for (const s of PASSOS_REGUA_SEGUNDOS) {
        const passo = Math.round(s * sampleRate);
        if (passo >= 1 && passo >= alvo) return passo;
    }
    // Acima de 1 dia: múltiplos de dias.
    const dia = 86400 * sampleRate;
    return Math.max(dia, Math.ceil(alvo / dia) * dia);
}

/**
 * Marcas da régua visíveis. O passo cresce se a janela gerar mais de {@link MAX_MARCAS_REGUA} marcas.
 * @param {VistaTimeline} vista
 * @param {number} larguraPx
 * @param {number} sampleRate
 * @returns {{ frame: number, x: number, rotulo: string }[]}
 */
export function marcasDaRegua(vista, larguraPx, sampleRate) {
    const janela = janelaVisivel(vista, larguraPx);
    let passo = passoDaRegua(vista.quadrosPorPixel, sampleRate);
    const largura = janela.fimFrame - janela.inicioFrame;
    if (largura / passo > MAX_MARCAS_REGUA) passo = Math.ceil(largura / MAX_MARCAS_REGUA);
    /** @type {{ frame: number, x: number, rotulo: string }[]} */
    const marcas = [];
    let frame = Math.ceil(janela.inicioFrame / passo) * passo;
    while (frame < janela.fimFrame && marcas.length < MAX_MARCAS_REGUA + 1) {
        if (!Number.isSafeInteger(frame)) break;
        marcas.push({ frame, x: quadroParaPixel(frame, vista), rotulo: formatarQuadroComoTempo(frame, sampleRate) });
        frame += passo;
    }
    return marcas;
}

/**
 * @typedef {'anterior' | 'proximo' | 'acima' | 'abaixo'} DirecaoNavegacao
 */

/**
 * Próximo clipe a selecionar pelo teclado. `anterior`/`proximo` andam na mesma pista por início;
 * `acima`/`abaixo` pulam de pista e escolhem o clipe mais próximo do início atual.
 * Sem seleção, devolve o primeiro clipe (por pista, depois início). Sem clipes, `null`.
 * @param {{ tracks: { id: string }[], clips: { id: string, trackId: string, startFrame: number, durationFrames: number }[] }} projeto
 * @param {string | null} clipeId
 * @param {DirecaoNavegacao} direcao
 * @returns {string | null}
 */
export function proximoClipeNavegacao(projeto, clipeId, direcao) {
    const ordemPistas = new Map(projeto.tracks.map((p, i) => [p.id, i]));
    const ordenados = projeto.clips
        .filter((c) => ordemPistas.has(c.trackId))
        .sort((a, b) =>
            /** @type {number} */ (ordemPistas.get(a.trackId)) - /** @type {number} */ (ordemPistas.get(b.trackId)) ||
            a.startFrame - b.startFrame ||
            (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    if (ordenados.length === 0) return null;
    const atual = clipeId === null ? undefined : ordenados.find((c) => c.id === clipeId);
    if (!atual) return ordenados[0].id;

    if (direcao === 'anterior' || direcao === 'proximo') {
        const daPista = ordenados.filter((c) => c.trackId === atual.trackId);
        const i = daPista.findIndex((c) => c.id === atual.id);
        const j = Math.min(daPista.length - 1, Math.max(0, i + (direcao === 'proximo' ? 1 : -1)));
        return daPista[j].id;
    }

    const indicePista = /** @type {number} */ (ordemPistas.get(atual.trackId));
    const passo = direcao === 'abaixo' ? 1 : -1;
    for (let p = indicePista + passo; p >= 0 && p < projeto.tracks.length; p += passo) {
        const candidatos = ordenados.filter((c) => c.trackId === projeto.tracks[p].id);
        if (candidatos.length === 0) continue;
        let melhor = candidatos[0];
        for (const c of candidatos) {
            if (Math.abs(c.startFrame - atual.startFrame) < Math.abs(melhor.startFrame - atual.startFrame)) melhor = c;
        }
        return melhor.id;
    }
    return atual.id;
}

/**
 * Valida o texto de um campo numérico de quadro (inteiro seguro >= 0). `null` se inválido.
 * @param {unknown} texto
 * @returns {number | null}
 */
export function lerQuadroDigitado(texto) {
    if (typeof texto === 'number') return ehQuadroValido(texto) ? texto : null;
    if (typeof texto !== 'string') return null;
    const limpo = texto.trim();
    if (!/^\d{1,16}$/.test(limpo)) return null;
    const n = Number(limpo);
    return ehQuadroValido(n) ? n : null;
}

/**
 * @typedef {Object} VistaPersistida
 * @property {number} v
 * @property {number} quadrosPorPixel
 * @property {number} inicioFrame
 * @property {number} scrollPistas
 * @property {string | null} clipeSelecionado
 * @property {boolean} propriedadesAbertas
 * @property {boolean} mixerAberto
 */

/**
 * Chave de armazenamento da vista de um projeto (fora do documento musical).
 * @param {string} projectId
 * @returns {string}
 */
export function chaveVistaProjeto(projectId) {
    return `jukebox-studio-vista:${projectId}`;
}

/**
 * Serializa a vista para JSON.
 * @param {VistaTimeline} vista
 * @param {{ scrollPistas?: number, clipeSelecionado?: string | null, propriedadesAbertas?: boolean, mixerAberto?: boolean }} [extra]
 * @returns {string}
 */
export function serializarVistaPersistida(vista, extra = {}) {
    /** @type {VistaPersistida} */
    const obj = {
        v: VERSAO_VISTA_PERSISTIDA,
        quadrosPorPixel: limitarZoom(vista.quadrosPorPixel),
        inicioFrame: Math.max(0, Math.floor(vista.inicioFrame)),
        scrollPistas: ehFinito(extra.scrollPistas) ? Math.max(0, Math.round(extra.scrollPistas)) : 0,
        clipeSelecionado: extra.clipeSelecionado ?? null,
        propriedadesAbertas: extra.propriedadesAbertas ?? true,
        mixerAberto: extra.mixerAberto ?? false,
    };
    return JSON.stringify(obj);
}

/**
 * Lê uma vista persistida de forma tolerante: JSON inválido, versão desconhecida ou campos
 * fora do domínio viram `null`/padrões. Seleção que não existe mais no projeto é descartada.
 * @param {unknown} texto
 * @param {{ clipIds?: Iterable<string>, larguraPx?: number }} [contexto]
 * @returns {{ vista: VistaTimeline, scrollPistas: number, clipeSelecionado: string | null, propriedadesAbertas: boolean, mixerAberto: boolean } | null}
 */
export function lerVistaPersistida(texto, contexto = {}) {
    if (typeof texto !== 'string') return null;
    /** @type {any} */
    let obj;
    try {
        obj = JSON.parse(texto);
    } catch {
        return null;
    }
    if (!obj || typeof obj !== 'object' || obj.v !== VERSAO_VISTA_PERSISTIDA) return null;
    if (!ehFinito(obj.quadrosPorPixel) || !ehFinito(obj.inicioFrame)) return null;
    const largura = contexto.larguraPx ?? 1000;
    const ids = contexto.clipIds ? new Set(contexto.clipIds) : null;
    const selecionado = typeof obj.clipeSelecionado === 'string' && (!ids || ids.has(obj.clipeSelecionado))
        ? obj.clipeSelecionado
        : null;
    return {
        vista: normalizarVista({ quadrosPorPixel: obj.quadrosPorPixel, inicioFrame: obj.inicioFrame }, largura),
        scrollPistas: ehFinito(obj.scrollPistas) ? Math.max(0, obj.scrollPistas) : 0,
        clipeSelecionado: selecionado,
        propriedadesAbertas: obj.propriedadesAbertas !== false,
        mixerAberto: obj.mixerAberto === true,
    };
}
