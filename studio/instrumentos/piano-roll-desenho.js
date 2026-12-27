// @ts-check
// Desenho em canvas do piano roll (IN11b): régua, teclado lateral e área de notas.
// Não lê o documento nem guarda estado de edição: recebe uma `CenaPianoRoll` pronta (notas a desenhar, vista,
// seleção, gesto, paleta) e só pinta. O único estado guardado é o padrão de hachura, por DPR, no pintor.
//
// Leitura visual:
// - Teclado: faixas pretas/brancas, nome de C em toda oitava e das brancas quando há espaço; altura sob o
//   ponteiro e alturas selecionadas realçadas.
// - Notas: preenchimento mais forte com a velocidade (pp perto do fundo, ff na cor cheia) e traço proporcional
//   à velocidade na base; inferidas em âmbar com borda tracejada; confiança < 60% com hachura (o texto da
//   confiança vai no rótulo); seleção com borda e brilho; prévia recusada com borda de erro.
// - Waveform da pista de referência ao fundo; playhead da timeline (tracejado) e da escuta (sólido).
// - Prévia de interpretação: posição original das notas que mudam em contorno fantasma tracejado, as notas
//   novas com borda na cor de seleção, removidas riscadas em vermelho, acordes do perfil monofônico em
//   caixas âmbar numeradas e notas recusadas (ex. velocidade fora da faixa) com contorno de erro.
// - Pedal (CC64): faixa na base da área, um bloco por intervalo pressionado ("Ped." + canal).

import { janelaVisivel, marcasDaRegua, quadroParaPixel } from '../geometria.mjs';
import { resumirColunas } from '../picos.mjs';
import { alturaNoY, alturasVisiveis, ehTeclaPreta, nomeDaAltura, passosDaGrade, retanguloDaNota, rotuloCurtoNota, yDaAltura } from './piano-roll-geometria.mjs';

/**
 * @typedef {import('./documento.mjs').Nota} Nota
 * @typedef {[number, number, number, number]} Rgba
 * @typedef {{
 *   fundo: Rgba, superficie: Rgba, texto: Rgba, borda: Rgba, nota: Rgba, inferida: Rgba, selecao: Rgba,
 *   playhead: Rgba, onda: Rgba, erro: Rgba, linhaBranca: Rgba, linhaPreta: Rgba, gradeFina: Rgba,
 *   gradeGrossa: Rgba, oitava: Rgba, teclaBranca: Rgba, teclaPreta: Rgba, escuro: boolean,
 * }} PaletaPianoRoll
 * @typedef {{
 *   inicioFrame: number, quadrosPorPixel: number,
 * }} VistaTempo
 * @typedef {{
 *   paleta: PaletaPianoRoll,
 *   dpr: number,
 *   largura: number,
 *   altura: number,
 *   va: import('./piano-roll-geometria.mjs').VistaAlturas,
 *   vista: VistaTempo,
 *   larguraPx: number,
 *   sampleRate: number,
 *   playhead: number,
 *   selecaoRegua: { inicioFrame: number, fimFrame: number } | null,
 *   quadroFrase: number | null,
 *   notas: Nota[],
 *   destacadas: Set<string>,
 *   alturasDestacadas: Set<number>,
 *   recusado: boolean,
 *   emGesto: boolean,
 *   retangulo: { x0: number, y0: number, x1: number, y1: number } | null,
 *   ponteiroY: number | null,
 *   linhaDoPonteiro: boolean,
 *   onda: { picos: import('../picos.js').ServicoPicos, projeto: import('../projeto.mjs').ProjetoStudioV1, trackId: string } | null,
 *   alteradas: Set<string>,
 *   previa: null | {
 *     fantasmas: Nota[], removidas: Nota[], problemas: Set<string>,
 *     acordes: Array<{ startFrame: number, endFrame: number, pitchMin: number, pitchMax: number, ids: string[] }>,
 *   },
 *   pedal: Array<{ channel: number, down: number, up: number | null }>,
 *   mensagemVazia: string | null,
 * }} CenaPianoRoll
 */

export const ALTURA_REGUA = 34;

// ---------- Cores (lidas das variáveis do Studio) ----------

/** @param {string} texto @returns {Rgba | null} */
function lerCor(texto) {
    // `color-mix` (os tokens derivados do tema) chega calculado como `color(srgb r g b / a)`, com canais de 0 a 1.
    const s = /color\(srgb\s+([\d.e+-]+)\s+([\d.e+-]+)\s+([\d.e+-]+)(?:\s*\/\s*([\d.]+))?\s*\)/.exec(texto);
    if (s) return [Number(s[1]) * 255, Number(s[2]) * 255, Number(s[3]) * 255, s[4] === undefined ? 1 : Number(s[4])];
    const m = /rgba?\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)(?:\s*[,/]\s*([\d.]+%?))?\s*\)/.exec(texto);
    if (!m) return null;
    const a = m[4] === undefined ? 1 : m[4].endsWith('%') ? Number(m[4].slice(0, -1)) / 100 : Number(m[4]);
    return [Number(m[1]), Number(m[2]), Number(m[3]), a];
}
/** @param {Rgba} c @param {number} [alfa] */
export const css = (c, alfa = c[3]) => `rgba(${Math.round(c[0])}, ${Math.round(c[1])}, ${Math.round(c[2])}, ${Math.max(0, Math.min(1, alfa)).toFixed(3)})`;
/** Mistura opaca `a`→`b` em `t`. @param {Rgba} a @param {Rgba} b @param {number} t @returns {Rgba} */
export const misturar = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t, 1];
/** @param {Rgba} c */
const luminancia = (c) => (0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2]) / 255;
/** Compõe uma cor translúcida sobre um fundo opaco. @param {Rgba} c @param {Rgba} fundo @returns {Rgba} */
const compor = (c, fundo) => misturar(fundo, [c[0], c[1], c[2], 1], c[3]);

/**
 * Paleta a partir das variáveis `--pr-*` (que derivam dos tokens do tema), lidas por um elemento sonda
 * dentro do painel. Linhas, grade e teclas saem de misturas conforme o fundo seja claro ou escuro.
 * @param {HTMLElement} sonda @returns {PaletaPianoRoll}
 */
export function lerPaleta(sonda) {
    /** @param {string} nome @param {Rgba} padrao @returns {Rgba} */
    const ler = (nome, padrao) => {
        sonda.style.color = '';
        sonda.style.color = `var(${nome})`;
        return lerCor(getComputedStyle(sonda).color) ?? padrao;
    };
    const fundo = ler('--pr-fundo', [18, 20, 26, 1]);
    const superficie = ler('--pr-superficie', [24, 27, 34, 1]);
    const texto = ler('--pr-texto', [238, 241, 247, 1]);
    const escuro = luminancia(fundo) < 0.5;
    const fundoOpaco = fundo[3] < 1 ? compor(fundo, escuro ? [0, 0, 0, 1] : [255, 255, 255, 1]) : fundo;
    const superficieOpaca = compor(superficie, fundoOpaco);
    return {
        fundo: fundoOpaco,
        superficie: superficieOpaca,
        texto,
        borda: compor(ler('--pr-borda', [255, 255, 255, 0.12]), fundoOpaco),
        nota: ler('--pr-nota', [110, 193, 228, 1]),
        inferida: ler('--pr-nota-inferida', [224, 160, 48, 1]),
        selecao: ler('--pr-selecao', [122, 183, 255, 1]),
        playhead: ler('--pr-playhead', [255, 122, 89, 1]),
        onda: ler('--pr-onda', texto),
        erro: ler('--pr-erro', [255, 110, 96, 1]),
        linhaBranca: escuro ? misturar(fundoOpaco, texto, 0.055) : fundoOpaco,
        linhaPreta: escuro ? fundoOpaco : misturar(fundoOpaco, texto, 0.06),
        gradeFina: misturar(fundoOpaco, texto, escuro ? 0.07 : 0.08),
        gradeGrossa: misturar(fundoOpaco, texto, escuro ? 0.16 : 0.2),
        oitava: misturar(fundoOpaco, texto, escuro ? 0.22 : 0.28),
        teclaBranca: escuro ? [222, 226, 234, 1] : [252, 252, 253, 1],
        teclaPreta: escuro ? [28, 31, 38, 1] : [40, 43, 50, 1],
        escuro,
    };
}

/** Dimensiona o canvas em pixels do dispositivo e devolve o contexto em pixels CSS. @param {HTMLCanvasElement} cv @param {number} w @param {number} h @param {number} dpr */
function ajustarCanvas(cv, w, h, dpr) {
    const W = Math.max(1, Math.round(w * dpr));
    const H = Math.max(1, Math.round(h * dpr));
    if (cv.width !== W) cv.width = W;
    if (cv.height !== H) cv.height = H;
    const ctx = cv.getContext('2d');
    if (ctx) ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    return ctx;
}

/** @param {CanvasRenderingContext2D} ctx @param {CenaPianoRoll} cena @param {number} h @param {boolean} regua */
function desenharPlayheads(ctx, cena, h, regua) {
    const P = cena.paleta;
    const xTl = quadroParaPixel(cena.playhead, cena.vista);
    if (xTl >= -1 && xTl <= cena.largura + 1) {
        ctx.strokeStyle = css(P.playhead, regua ? 0.9 : 0.55);
        ctx.lineWidth = 1;
        ctx.setLineDash(regua ? [] : [4, 4]);
        ctx.beginPath();
        ctx.moveTo(Math.round(xTl) + 0.5, 0);
        ctx.lineTo(Math.round(xTl) + 0.5, h);
        ctx.stroke();
        ctx.setLineDash([]);
    }
    const qf = cena.quadroFrase;
    if (qf !== null) {
        const x = quadroParaPixel(qf, cena.vista);
        if (x >= -2 && x <= cena.largura + 2) {
            ctx.fillStyle = css(P.selecao);
            ctx.fillRect(Math.round(x) - 1, 0, 2, h);
            if (regua) {
                ctx.beginPath();
                ctx.moveTo(x - 6, 0);
                ctx.lineTo(x + 6, 0);
                ctx.lineTo(x, 8);
                ctx.closePath();
                ctx.fill();
            }
        }
    }
}

/** @param {CanvasRenderingContext2D} ctx @param {CenaPianoRoll} cena */
function desenharOnda(ctx, cena) {
    if (!cena.onda) return;
    const { picos, projeto, trackId } = cena.onda;
    const P = cena.paleta;
    const { vista } = cena;
    const j = janelaVisivel(vista, cena.larguraPx);
    const fontes = new Map(projeto.sources.map((f) => [f.id, f]));
    const meio = cena.altura / 2;
    const amp = cena.altura * 0.42;
    ctx.fillStyle = css(P.onda, P.escuro ? 0.13 : 0.16);
    for (const c of projeto.clips) {
        if (c.trackId !== trackId) continue;
        const fim = c.startFrame + c.durationFrames;
        if (fim <= j.inicioFrame || c.startFrame >= j.fimFrame) continue;
        const f = fontes.get(c.sourceId);
        if (!f || f.availability !== 'disponivel') continue;
        const est = picos.obterEstado({ hash: f.hash, sampleRate: projeto.sampleRate, originalFrames: f.originalFrames, originalSampleRate: f.originalSampleRate, channels: f.channels, projectFrames: f.projectFrames });
        if (est.estado !== 'pronto' || !est.piramide) continue;
        const x0 = Math.max(0, Math.floor(quadroParaPixel(c.startFrame, vista)));
        const x1 = Math.min(cena.largura, Math.ceil(quadroParaPixel(fim, vista)));
        const colunas = x1 - x0;
        if (colunas <= 0) continue;
        const q0 = vista.inicioFrame + x0 * vista.quadrosPorPixel;
        const r = resumirColunas(est.piramide, c.sourceOffsetFrame + (q0 - c.startFrame), vista.quadrosPorPixel, colunas);
        for (let i = 0; i < colunas; i += 1) {
            const mx = r.max[i];
            const mn = r.min[i];
            if (Number.isNaN(mx)) continue;
            const topo = meio - Math.min(1, Math.max(-1, mx)) * amp;
            const base = meio - Math.min(1, Math.max(-1, mn)) * amp;
            ctx.fillRect(x0 + i, topo, 1, Math.max(1, base - topo));
        }
    }
}

/**
 * Pintor do piano roll. Guarda só o padrão de hachura (por DPR).
 */
export function criarPintorPianoRoll() {
    /** @type {CanvasPattern | null} */
    let hachuraCache = null;
    let hachuraDpr = 0;

    /** Listras diagonais para notas de confiança baixa. @param {CanvasRenderingContext2D} ctx @param {number} dpr */
    function padraoHachura(ctx, dpr) {
        if (hachuraCache && hachuraDpr === dpr) return hachuraCache;
        const c = document.createElement('canvas');
        const t = Math.round(6 * dpr);
        c.width = t;
        c.height = t;
        const g = c.getContext('2d');
        if (!g) return null;
        g.strokeStyle = 'rgba(0, 0, 0, 0.28)';
        g.lineWidth = Math.max(1, dpr * 1.2);
        g.beginPath();
        g.moveTo(-1, t + 1);
        g.lineTo(t + 1, -1);
        g.stroke();
        hachuraCache = ctx.createPattern(c, 'repeat');
        hachuraCache?.setTransform(new DOMMatrix([1 / dpr, 0, 0, 1 / dpr, 0, 0]));
        hachuraDpr = dpr;
        return hachuraCache;
    }

    /** Régua de tempo (segundos e quadros), seleção da régua e playheads. @param {HTMLCanvasElement} cv @param {CenaPianoRoll} cena */
    function desenharRegua(cv, cena) {
        const w = cena.largura;
        const ctx = ajustarCanvas(cv, w, ALTURA_REGUA, cena.dpr);
        if (!ctx) return;
        const P = cena.paleta;
        const { vista } = cena;
        const sr = cena.sampleRate;
        ctx.fillStyle = css(P.superficie);
        ctx.fillRect(0, 0, w, ALTURA_REGUA);
        const sel = cena.selecaoRegua;
        if (sel) {
            const x0 = Math.max(0, quadroParaPixel(sel.inicioFrame, vista));
            const x1 = Math.min(w, quadroParaPixel(sel.fimFrame, vista));
            if (x1 > x0) {
                ctx.fillStyle = css(P.selecao, 0.25);
                ctx.fillRect(x0, 0, x1 - x0, ALTURA_REGUA);
            }
        }
        const { fino } = passosDaGrade(vista.quadrosPorPixel, sr);
        const j = janelaVisivel(vista, cena.larguraPx);
        ctx.strokeStyle = css(P.gradeGrossa);
        ctx.lineWidth = 1;
        ctx.beginPath();
        for (let q = Math.ceil(j.inicioFrame / fino) * fino, n = 0; q < j.fimFrame && n < 2000; q += fino, n += 1) {
            const x = Math.round(quadroParaPixel(q, vista)) + 0.5;
            ctx.moveTo(x, ALTURA_REGUA - 5);
            ctx.lineTo(x, ALTURA_REGUA);
        }
        ctx.stroke();
        ctx.strokeStyle = css(P.oitava);
        ctx.beginPath();
        const marcas = marcasDaRegua(vista, cena.larguraPx, sr);
        for (const m of marcas) {
            const x = Math.round(m.x) + 0.5;
            ctx.moveTo(x, 0);
            ctx.lineTo(x, ALTURA_REGUA);
        }
        ctx.stroke();
        ctx.textBaseline = 'top';
        for (const m of marcas) {
            ctx.fillStyle = css(P.texto, 0.92);
            ctx.font = '600 11px Barlow, system-ui, sans-serif';
            ctx.fillText(m.rotulo, m.x + 4, 4);
            ctx.fillStyle = css(P.texto, 0.55);
            ctx.font = '10px Barlow, system-ui, sans-serif';
            ctx.fillText(`q ${m.frame.toLocaleString('pt-BR')}`, m.x + 4, 18);
        }
        desenharPlayheads(ctx, cena, ALTURA_REGUA, true);
        ctx.fillStyle = css(P.borda);
        ctx.fillRect(0, ALTURA_REGUA - 1, w, 1);
    }

    /** Teclado lateral. @param {HTMLCanvasElement} cv @param {number} w @param {CenaPianoRoll} cena */
    function desenharTeclado(cv, w, cena) {
        const { va } = cena;
        const h = cena.altura;
        const ctx = ajustarCanvas(cv, w, h, cena.dpr);
        if (!ctx) return;
        const P = cena.paleta;
        const { min, max } = alturasVisiveis(va, h);
        const destaque = cena.alturasDestacadas;
        const sobre = cena.ponteiroY !== null ? alturaNoY(cena.ponteiroY, va) : null;
        ctx.fillStyle = css(P.teclaBranca);
        ctx.fillRect(0, 0, w, h);
        const largPreta = Math.round(w * 0.6);
        const fonte = Math.min(11, Math.max(8, va.linhaPx - 3));
        ctx.font = `${fonte}px Barlow, system-ui, sans-serif`;
        ctx.textBaseline = 'middle';
        for (let p = min; p <= max; p += 1) {
            const y = yDaAltura(p, va);
            const preta = ehTeclaPreta(p);
            const realce = destaque.has(p) ? 0.55 : p === sobre ? 0.28 : 0;
            if (preta) {
                ctx.fillStyle = css(realce ? misturar(P.teclaPreta, P.selecao, realce) : P.teclaPreta);
                ctx.fillRect(0, y + 1, largPreta, va.linhaPx - 2);
            } else if (realce) {
                ctx.fillStyle = css(misturar(P.teclaBranca, P.selecao, realce * 0.7));
                ctx.fillRect(0, y, w, va.linhaPx);
            }
            const cls = p % 12;
            // Divisória: inteira entre E/F e B/C; só na parte branca nas demais.
            ctx.fillStyle = 'rgba(0, 0, 0, 0.16)';
            if (cls === 0 || cls === 5) ctx.fillRect(0, y + va.linhaPx - 1, w, 1);
            else if (!preta) ctx.fillRect(largPreta, y + va.linhaPx - 1, w - largPreta, 1);
            const mostrarNome = cls === 0 || (va.linhaPx >= 13 && !preta) || destaque.has(p) || p === sobre;
            if (mostrarNome && va.linhaPx >= 8) {
                ctx.fillStyle = preta ? 'rgba(255, 255, 255, 0.9)' : cls === 0 ? 'rgba(20, 22, 28, 0.92)' : 'rgba(20, 22, 28, 0.55)';
                if (cls === 0) ctx.font = `600 ${fonte}px Barlow, system-ui, sans-serif`;
                ctx.textAlign = preta ? 'left' : 'right';
                ctx.fillText(nomeDaAltura(p, { ascii: true }), preta ? 4 : w - 6, y + va.linhaPx / 2 + 0.5);
                ctx.font = `${fonte}px Barlow, system-ui, sans-serif`;
            }
        }
        ctx.textAlign = 'left';
        ctx.fillStyle = css(P.borda);
        ctx.fillRect(w - 1, 0, 1, h);
    }

    /** Área de notas: linhas das alturas, onda, grade, seleção da régua, notas, retângulo e playheads. @param {HTMLCanvasElement} cv @param {CenaPianoRoll} cena */
    function desenharNotas(cv, cena) {
        const w = cena.largura;
        const h = cena.altura;
        const ctx = ajustarCanvas(cv, w, h, cena.dpr);
        if (!ctx) return;
        const P = cena.paleta;
        const { vista, va } = cena;
        const sr = cena.sampleRate;
        const { min, max } = alturasVisiveis(va, h);
        ctx.fillStyle = css(P.linhaBranca);
        ctx.fillRect(0, 0, w, h);
        // Linhas das alturas: faixas das teclas pretas, divisórias e oitavas (entre B e C).
        for (let p = min; p <= max; p += 1) {
            const y = yDaAltura(p, va);
            if (ehTeclaPreta(p)) {
                ctx.fillStyle = css(P.linhaPreta);
                ctx.fillRect(0, y, w, va.linhaPx);
            }
            if (p % 12 === 0) {
                ctx.fillStyle = css(P.oitava);
                ctx.fillRect(0, Math.round(y + va.linhaPx) - 1, w, 1);
            } else if (va.linhaPx >= 9 && (p % 12 === 5)) {
                ctx.fillStyle = css(P.gradeFina);
                ctx.fillRect(0, Math.round(y + va.linhaPx) - 1, w, 1);
            }
        }
        if (cena.linhaDoPonteiro && cena.ponteiroY !== null) {
            ctx.fillStyle = css(P.selecao, 0.07);
            ctx.fillRect(0, yDaAltura(alturaNoY(cena.ponteiroY, va), va), w, va.linhaPx);
        }
        desenharOnda(ctx, cena);
        // Grade de tempo: passo fino (leve) e passo da régua (forte).
        const { fino } = passosDaGrade(vista.quadrosPorPixel, sr);
        const j = janelaVisivel(vista, cena.larguraPx);
        ctx.fillStyle = css(P.gradeFina);
        for (let q = Math.ceil(j.inicioFrame / fino) * fino, n = 0; q < j.fimFrame && n < 2000; q += fino, n += 1) {
            ctx.fillRect(Math.round(quadroParaPixel(q, vista)), 0, 1, h);
        }
        ctx.fillStyle = css(P.gradeGrossa);
        for (const m of marcasDaRegua(vista, cena.larguraPx, sr)) ctx.fillRect(Math.round(m.x), 0, 1, h);
        const sel = cena.selecaoRegua;
        if (sel) {
            const x0 = quadroParaPixel(sel.inicioFrame, vista);
            const x1 = quadroParaPixel(sel.fimFrame, vista);
            ctx.fillStyle = css(P.selecao, 0.08);
            ctx.fillRect(x0, 0, x1 - x0, h);
            ctx.fillStyle = css(P.selecao, 0.5);
            ctx.fillRect(Math.round(x0), 0, 1, h);
            ctx.fillRect(Math.round(x1) - 1, 0, 1, h);
        }

        const previa = cena.previa;
        /** Retângulo arredondado. @param {number} x @param {number} y @param {number} wR @param {number} hR @param {number} r */
        const caminho = (x, y, wR, hR, r) => { ctx.beginPath(); ctx.roundRect(x, y, wR, hR, r); };
        if (previa) {
            // Acordes: caixa âmbar cobrindo do grave ao agudo, numerada.
            ctx.font = '600 10px Barlow, system-ui, sans-serif';
            ctx.textBaseline = 'bottom';
            previa.acordes.forEach((a, i) => {
                const x0 = quadroParaPixel(a.startFrame, vista);
                const x1 = quadroParaPixel(a.endFrame, vista);
                if (x1 < -2 || x0 > w + 2) return;
                const y0 = yDaAltura(a.pitchMax, va) - 3;
                const y1 = yDaAltura(a.pitchMin, va) + va.linhaPx + 3;
                ctx.fillStyle = css(P.inferida, 0.1);
                caminho(x0 - 3, y0, x1 - x0 + 6, y1 - y0, 4);
                ctx.fill();
                ctx.strokeStyle = css(P.inferida, 0.85);
                ctx.lineWidth = 1.5;
                ctx.setLineDash([5, 3]);
                ctx.stroke();
                ctx.setLineDash([]);
                ctx.fillStyle = css(P.inferida);
                ctx.fillText(`acorde ${i + 1}`, x0 - 2, y0 - 1);
            });
            // Fantasmas: onde as notas que mudam estão hoje.
            ctx.lineWidth = 1;
            ctx.setLineDash([3, 3]);
            ctx.strokeStyle = css(P.texto, 0.55);
            ctx.fillStyle = css(P.texto, 0.06);
            for (const n of previa.fantasmas) {
                const r = retanguloDaNota(n, vista, va);
                if (r.x > w || r.x + r.w < 0) continue;
                caminho(r.x + 0.5, r.y + 1.5, Math.max(2, r.w - 1), Math.max(2, r.h - 3), 3);
                ctx.fill();
                ctx.stroke();
            }
            ctx.setLineDash([]);
        }

        // Notas: não selecionadas primeiro; seleção (e prévia) por cima.
        const { notas, destacadas, recusado, emGesto, alteradas } = cena;
        const visiveis = notas.filter((n) => n.pitch >= min && n.pitch <= max && n.startFrame < j.fimFrame && n.startFrame + n.durationFrames > j.inicioFrame);
        const ordem = [...visiveis.filter((n) => !destacadas.has(n.id)), ...visiveis.filter((n) => destacadas.has(n.id))];
        const escuro = P.escuro;
        const hachura = padraoHachura(ctx, cena.dpr);
        const tamFonte = Math.min(11, Math.max(8, va.linhaPx - 4));
        ctx.textBaseline = 'middle';
        for (const n of ordem) {
            const r = retanguloDaNota(n, vista, va);
            const x = Math.max(-4, r.x);
            const wN = Math.max(2, Math.min(w + 4, r.x + r.w) - x);
            const y = r.y + 1;
            const hN = Math.max(2, r.h - 2);
            const inferida = n.origin === 'inferida';
            const base = inferida ? P.inferida : P.nota;
            const marcada = destacadas.has(n.id);
            // Intensidade pela velocidade: pp fica perto do fundo, ff na cor cheia.
            const forca = 0.38 + 0.62 * (n.velocity / 127);
            let fill = misturar(P.fundo, base, forca);
            if (marcada) fill = misturar(fill, escuro ? [255, 255, 255, 1] : base, 0.22);
            const raio = Math.min(3, hN / 3, wN / 3);
            if (marcada) {
                ctx.save();
                ctx.shadowColor = css(P.selecao, 0.75);
                ctx.shadowBlur = 8;
            }
            ctx.fillStyle = css(fill, emGesto && marcada ? 0.9 : 1);
            ctx.beginPath();
            ctx.roundRect(x, y, wN, hN, raio);
            ctx.fill();
            if (marcada) ctx.restore();
            // Confiança baixa (< 60%): hachura, além do texto.
            if (n.confidence !== undefined && n.confidence < 0.6 && hachura) {
                ctx.fillStyle = hachura;
                ctx.beginPath();
                ctx.roundRect(x, y, wN, hN, raio);
                ctx.fill();
            }
            // Brilho no topo e traço de velocidade na base, proporcional.
            if (hN >= 6 && wN >= 6) {
                ctx.fillStyle = 'rgba(255, 255, 255, 0.22)';
                ctx.fillRect(x + raio, y + 1, wN - 2 * raio, 1);
                ctx.fillStyle = css(misturar(base, [0, 0, 0, 1], 0.55), 0.6);
                ctx.fillRect(x + 1, y + hN - 2, Math.max(1, (wN - 2) * (n.velocity / 127)), 2);
            }
            const alterada = alteradas.has(n.id);
            const problema = previa?.problemas.has(n.id) ?? false;
            ctx.lineWidth = marcada || alterada || problema ? 2 : 1;
            ctx.strokeStyle = problema || (recusado && marcada) ? css(P.erro) : marcada || alterada ? css(P.selecao) : css(misturar(base, [0, 0, 0, 1], escuro ? 0.5 : 0.35));
            if (inferida && !marcada && !alterada && !problema) ctx.setLineDash([4, 2]);
            ctx.beginPath();
            const grossa = marcada || alterada || problema;
            ctx.roundRect(x + (grossa ? 1 : 0.5), y + (grossa ? 1 : 0.5), wN - (grossa ? 2 : 1), hN - (grossa ? 2 : 1), raio);
            ctx.stroke();
            ctx.setLineDash([]);
            // Rótulo: nome e confiança (texto, além da cor).
            if (hN >= 9 && wN >= 22) {
                const rotulo = rotuloCurtoNota(n);
                ctx.font = `600 ${tamFonte}px Barlow, system-ui, sans-serif`;
                ctx.save();
                ctx.beginPath();
                ctx.rect(x + 3, y, wN - 6, hN);
                ctx.clip();
                ctx.fillStyle = luminancia(fill) > 0.5 ? 'rgba(10, 14, 22, 0.88)' : 'rgba(255, 255, 255, 0.95)';
                ctx.fillText(rotulo, Math.max(x, 0) + 4, y + hN / 2 + 0.5);
                ctx.restore();
            }
        }
        if (previa && previa.removidas.length) {
            // Removidas: contorno vermelho tracejado e risco diagonal.
            for (const n of previa.removidas) {
                const r = retanguloDaNota(n, vista, va);
                if (r.x > w || r.x + r.w < 0) continue;
                const y = r.y + 1;
                const hN = Math.max(2, r.h - 2);
                const wN = Math.max(3, r.w);
                ctx.fillStyle = css(P.erro, 0.14);
                caminho(r.x, y, wN, hN, 3);
                ctx.fill();
                ctx.strokeStyle = css(P.erro, 0.95);
                ctx.lineWidth = 1.5;
                ctx.setLineDash([3, 2]);
                caminho(r.x + 0.75, y + 0.75, wN - 1.5, hN - 1.5, 3);
                ctx.stroke();
                ctx.setLineDash([]);
                ctx.beginPath();
                ctx.moveTo(r.x + 2, y + hN - 2);
                ctx.lineTo(r.x + wN - 2, y + 2);
                ctx.stroke();
            }
        }
        if (cena.pedal.length) {
            // Pedal (CC64): faixa na base.
            const alturaFaixa = 12;
            const yF = h - alturaFaixa;
            ctx.fillStyle = css(P.superficie, 0.85);
            ctx.fillRect(0, yF, w, alturaFaixa);
            ctx.fillStyle = css(P.borda);
            ctx.fillRect(0, yF, w, 1);
            ctx.font = '600 9px Barlow, system-ui, sans-serif';
            ctx.textBaseline = 'middle';
            for (const iv of cena.pedal) {
                const x0 = Math.max(0, quadroParaPixel(iv.down, vista));
                const x1 = iv.up === null ? w : Math.min(w, quadroParaPixel(iv.up, vista));
                if (x1 <= 0 || x0 >= w || x1 - x0 < 1) continue;
                ctx.fillStyle = css(P.nota, 0.55);
                caminho(x0, yF + 3, Math.max(1, x1 - x0), alturaFaixa - 5, 2);
                ctx.fill();
                if (x1 - x0 > 46) {
                    ctx.fillStyle = css(P.texto, 0.9);
                    ctx.fillText(`Ped. c${iv.channel}${iv.up === null ? ' (sem soltar)' : ''}`, x0 + 4, yF + alturaFaixa / 2 + 1);
                }
            }
        }
        const ret = cena.retangulo;
        if (ret) {
            const x0 = Math.min(ret.x0, ret.x1);
            const y0 = Math.min(ret.y0, ret.y1);
            const rw = Math.abs(ret.x1 - ret.x0);
            const rh = Math.abs(ret.y1 - ret.y0);
            ctx.fillStyle = css(P.selecao, 0.12);
            ctx.fillRect(x0, y0, rw, rh);
            ctx.strokeStyle = css(P.selecao, 0.9);
            ctx.lineWidth = 1;
            ctx.setLineDash([4, 3]);
            ctx.strokeRect(x0 + 0.5, y0 + 0.5, rw, rh);
            ctx.setLineDash([]);
        }
        desenharPlayheads(ctx, cena, h, false);
        if (cena.mensagemVazia) {
            ctx.fillStyle = css(P.texto, 0.7);
            ctx.font = '13px Barlow, system-ui, sans-serif';
            ctx.textAlign = 'center';
            ctx.fillText(cena.mensagemVazia, w / 2, h / 2);
            ctx.textAlign = 'left';
        }
    }

    return { desenharRegua, desenharTeclado, desenharNotas };
}
