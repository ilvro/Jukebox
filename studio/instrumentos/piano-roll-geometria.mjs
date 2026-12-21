// @ts-check
// Geometria e tradução de gestos do piano roll (IN11b). Puro: sem DOM, sem áudio, sem documento.
//
// Eixos: o horizontal é a MESMA vista da timeline (`geometria.mjs`: `{ inicioFrame, quadrosPorPixel }`), então
// zoom e rolagem horizontais são os da timeline. O vertical é próprio: `{ topo, linhaPx }`, em que `topo` é a
// coordenada contínua de altura na borda de cima (a linha da altura `p` ocupa `[p, p + 1)`), e `linhaPx` é a
// altura de uma linha (zoom vertical).
//
// Gestos de mouse e teclas viram os MESMOS comandos de `notas-comandos.mjs` (`cmd.mover`, `cmd.editar`,
// `cmd.adicionar`, `cmd.apagar`): o piano roll trava o gesto nos limites do domínio (quadro >= 0, altura 0-127,
// duração >= 1, velocidade 1-127) em vez de pedir um comando que seria recusado.

import { lerQuadroOuTempo } from '../automacao-gestos.mjs';
import { formatarQuadroComoTempo, passoDaRegua, pixelParaQuadro, quadroParaPixel } from '../geometria.mjs';
import { cmd } from './notas-comandos.mjs';

/**
 * @typedef {import('./documento.mjs').Nota} Nota
 * @typedef {import('./notas-comandos.mjs').ComandoNotas} ComandoNotas
 * @typedef {import('../geometria.mjs').VistaTimeline} VistaTimeline
 * @typedef {{ topo: number, linhaPx: number }} VistaAlturas
 * @typedef {{ x: number, y: number, w: number, h: number }} Retangulo
 */

export const ALTURA_MIN = 0;
export const ALTURA_MAX = 127;
export const LINHA_PX_MIN = 6;
export const LINHA_PX_MAX = 28;
export const LINHA_PX_PADRAO = 14;
/** Faixa sensível da borda direita (redimensionar), em px. */
export const BORDA_REDIMENSIONAR_PX = 6;
/** Deslocamento mínimo do ponteiro para um clique virar arrasto. */
export const LIMIAR_ARRASTO_PX = 3;
/** Passos de velocidade do teclado. */
export const PASSO_VELOCIDADE = 8;
export const VELOCIDADE_PADRAO = 96;

const NOMES = ['C', 'C♯', 'D', 'D♯', 'E', 'F', 'F♯', 'G', 'G♯', 'A', 'A♯', 'B'];
const NOMES_ASCII = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
const PRETAS = new Set([1, 3, 6, 8, 10]);
const SEMITOM_DA_LETRA = /** @type {Record<string, number>} */ ({ C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 });

/** @param {number} v @param {number} min @param {number} max */
const limitar = (v, min, max) => Math.min(max, Math.max(min, v));

// ---------- Alturas ----------

/**
 * Nome científico da altura (C4 = 60). `ascii` troca ♯ por # (útil para leitores de tela e campos).
 * @param {number} pitch
 * @param {{ ascii?: boolean }} [opcoes]
 */
export function nomeDaAltura(pitch, opcoes = {}) {
    if (!Number.isSafeInteger(pitch)) return '?';
    const nomes = opcoes.ascii ? NOMES_ASCII : NOMES;
    return `${nomes[((pitch % 12) + 12) % 12]}${Math.floor(pitch / 12) - 1}`;
}

/** @param {number} pitch */
export const ehTeclaPreta = (pitch) => PRETAS.has(((pitch % 12) + 12) % 12);

/**
 * Lê uma altura digitada: número MIDI (`60`) ou nome (`C4`, `C#4`, `Db4`, `c♯4`). `null` se inválida ou fora de 0-127.
 * @param {unknown} texto
 * @returns {number | null}
 */
export function lerAltura(texto) {
    const t = String(texto ?? '').trim();
    if (/^\d{1,3}$/.test(t)) {
        const n = Number(t);
        return n >= ALTURA_MIN && n <= ALTURA_MAX ? n : null;
    }
    const m = /^([A-Ga-g])([#♯b♭]?)(-?\d{1,2})$/.exec(t);
    if (!m) return null;
    const acidente = m[2] === '#' || m[2] === '♯' ? 1 : m[2] === 'b' || m[2] === '♭' ? -1 : 0;
    const p = (Number(m[3]) + 1) * 12 + SEMITOM_DA_LETRA[m[1].toUpperCase()] + acidente;
    return p >= ALTURA_MIN && p <= ALTURA_MAX ? p : null;
}

// ---------- Vista vertical ----------

/**
 * Normaliza a vista vertical para a altura visível: `linhaPx` em [MIN, MAX] e `topo` sem passar de 128 nem
 * deixar a faixa visível descer abaixo de 0 (quando tudo cabe, o topo fica em 128).
 * @param {Partial<VistaAlturas> | null | undefined} va
 * @param {number} alturaPx
 * @returns {VistaAlturas}
 */
export function normalizarVistaAlturas(va, alturaPx) {
    const linhaPx = limitar(Number.isFinite(va?.linhaPx) ? /** @type {number} */ (va?.linhaPx) : LINHA_PX_PADRAO, LINHA_PX_MIN, LINHA_PX_MAX);
    const linhasVisiveis = Math.max(1, alturaPx) / linhaPx;
    const minTopo = Math.min(ALTURA_MAX + 1, linhasVisiveis);
    const topo = limitar(Number.isFinite(va?.topo) ? /** @type {number} */ (va?.topo) : 84, minTopo, ALTURA_MAX + 1);
    return { topo, linhaPx };
}

/** Y (px) da borda de cima da linha da altura `pitch`. @param {number} pitch @param {VistaAlturas} va */
export const yDaAltura = (pitch, va) => (va.topo - (pitch + 1)) * va.linhaPx;

/** Altura sob um y (px), limitada a 0-127. @param {number} y @param {VistaAlturas} va */
export const alturaNoY = (y, va) => limitar(Math.ceil(va.topo - y / va.linhaPx) - 1, ALTURA_MIN, ALTURA_MAX);

/** Alturas visíveis (inclusivas), da mais grave à mais aguda. @param {VistaAlturas} va @param {number} alturaPx */
export function alturasVisiveis(va, alturaPx) {
    return {
        min: limitar(Math.floor(va.topo - alturaPx / va.linhaPx), ALTURA_MIN, ALTURA_MAX),
        max: limitar(Math.ceil(va.topo) - 1, ALTURA_MIN, ALTURA_MAX),
    };
}

/**
 * Zoom vertical ancorado: a altura sob `ancoraY` fica no mesmo lugar.
 * @param {VistaAlturas} va @param {number} novaLinhaPx @param {number} ancoraY @param {number} alturaPx
 */
export function zoomVertical(va, novaLinhaPx, ancoraY, alturaPx) {
    const linhaPx = limitar(novaLinhaPx, LINHA_PX_MIN, LINHA_PX_MAX);
    const c = va.topo - ancoraY / va.linhaPx;
    return normalizarVistaAlturas({ linhaPx, topo: c + ancoraY / linhaPx }, alturaPx);
}

/**
 * Centraliza verticalmente uma faixa de alturas (ex. as notas da partitura), com folga de 2 linhas.
 * @param {VistaAlturas} va @param {number} pMin @param {number} pMax @param {number} alturaPx
 */
export function enquadrarAlturas(va, pMin, pMax, alturaPx) {
    const linhas = alturaPx / va.linhaPx;
    const meio = (pMin + pMax + 1) / 2;
    return normalizarVistaAlturas({ linhaPx: va.linhaPx, topo: meio + linhas / 2 }, alturaPx);
}

// ---------- Grade de tempo ----------

/**
 * Passos da grade: `fino` (linhas leves, encaixe e setas) e `grosso` (o passo da régua da timeline, Shift+setas).
 * @param {number} quadrosPorPixel @param {number} sampleRate
 */
export function passosDaGrade(quadrosPorPixel, sampleRate) {
    return { fino: passoDaRegua(quadrosPorPixel, sampleRate, 20), grosso: passoDaRegua(quadrosPorPixel, sampleRate) };
}

/** @param {number} quadro @param {number} passo */
export const encaixar = (quadro, passo) => (passo >= 1 ? Math.round(quadro / passo) * passo : Math.round(quadro));

// ---------- Retângulos e hit-test ----------

/**
 * @param {Pick<Nota, 'startFrame' | 'durationFrames' | 'pitch'>} n
 * @param {VistaTimeline} vista
 * @param {VistaAlturas} va
 * @returns {Retangulo}
 */
export function retanguloDaNota(n, vista, va) {
    const x = quadroParaPixel(n.startFrame, vista);
    return { x, y: yDaAltura(n.pitch, va), w: n.durationFrames / vista.quadrosPorPixel, h: va.linhaPx };
}

/**
 * Nota sob o ponto. Percorre de trás para frente (a última desenhada ganha); `prioridade` (a seleção, que é
 * desenhada por cima) vem antes. Notas estreitas ganham área mínima de 4 px; a zona `borda` é a faixa direita.
 * @param {ReadonlyArray<Nota>} notas
 * @param {number} x @param {number} y
 * @param {VistaTimeline} vista @param {VistaAlturas} va
 * @param {{ prioridade?: ReadonlySet<string> }} [opcoes]
 * @returns {{ id: string, zona: 'corpo' | 'borda' } | null}
 */
export function notaSobPonto(notas, x, y, vista, va, opcoes = {}) {
    const prio = opcoes.prioridade ?? new Set();
    const ordem = [...notas.filter((n) => !prio.has(n.id)), ...notas.filter((n) => prio.has(n.id))];
    for (let i = ordem.length - 1; i >= 0; i -= 1) {
        const n = ordem[i];
        const r = retanguloDaNota(n, vista, va);
        const w = Math.max(4, r.w);
        if (y < r.y || y >= r.y + r.h || x < r.x || x >= r.x + w) continue;
        const borda = Math.min(BORDA_REDIMENSIONAR_PX, w / 3);
        return { id: n.id, zona: w >= 8 && x >= r.x + w - borda ? 'borda' : 'corpo' };
    }
    return null;
}

/**
 * IDs das notas que tocam o retângulo (seleção por retângulo), em qualquer ordem de cantos.
 * @param {ReadonlyArray<Nota>} notas
 * @param {{ x0: number, y0: number, x1: number, y1: number }} ret
 * @param {VistaTimeline} vista @param {VistaAlturas} va
 */
export function idsNoRetangulo(notas, ret, vista, va) {
    const x0 = Math.min(ret.x0, ret.x1);
    const x1 = Math.max(ret.x0, ret.x1);
    const y0 = Math.min(ret.y0, ret.y1);
    const y1 = Math.max(ret.y0, ret.y1);
    return notas.filter((n) => {
        const r = retanguloDaNota(n, vista, va);
        return r.x < x1 && r.x + Math.max(1, r.w) > x0 && r.y < y1 && r.y + r.h > y0;
    }).map((n) => n.id);
}

// ---------- Limites (travar o gesto) ----------

/**
 * Trava deltas de mover para que todas as notas fiquem em quadro >= 0 e altura 0-127.
 * @param {ReadonlyArray<Nota>} alvos @param {number} deltaFrames @param {number} deltaPitch
 */
export function limitarMover(alvos, deltaFrames, deltaPitch) {
    if (alvos.length === 0) return { deltaFrames: 0, deltaPitch: 0 };
    const menorInicio = Math.min(...alvos.map((n) => n.startFrame));
    const menorAltura = Math.min(...alvos.map((n) => n.pitch));
    const maiorAltura = Math.max(...alvos.map((n) => n.pitch));
    return {
        deltaFrames: Math.max(-menorInicio, Math.round(deltaFrames)) || 0,
        deltaPitch: limitar(Math.round(deltaPitch), ALTURA_MIN - menorAltura, ALTURA_MAX - maiorAltura) || 0,
    };
}

/** Trava o delta de duração para manter todas >= 1 quadro. @param {ReadonlyArray<Nota>} alvos @param {number} delta */
export function limitarDuracao(alvos, delta) {
    if (alvos.length === 0) return 0;
    return Math.max(1 - Math.min(...alvos.map((n) => n.durationFrames)), Math.round(delta));
}

/** Trava o delta de velocidade em 1-127 para todas. @param {ReadonlyArray<Nota>} alvos @param {number} delta */
export function limitarVelocidade(alvos, delta) {
    if (alvos.length === 0) return 0;
    return limitar(Math.round(delta), 1 - Math.min(...alvos.map((n) => n.velocity)), 127 - Math.max(...alvos.map((n) => n.velocity)));
}

// ---------- Gestos de mouse -> comandos ----------

/**
 * @typedef {{ comandos: ComandoNotas[], rotulo: string }} PlanoGesto
 */

/**
 * Arrasto de notas: `dx`/`dy` em px desde o início do gesto. Com `grade`, o início da nota agarrada encaixa.
 * Devolve `null` quando o gesto não muda nada.
 * @param {ReadonlyArray<Nota>} alvos Notas arrastadas.
 * @param {Nota} ancora Nota agarrada (uma das `alvos`).
 * @param {number} dx @param {number} dy
 * @param {VistaTimeline} vista @param {VistaAlturas} va
 * @param {{ grade?: number }} [opcoes]
 * @returns {(PlanoGesto & { deltaFrames: number, deltaPitch: number }) | null}
 */
export function planejarMover(alvos, ancora, dx, dy, vista, va, opcoes = {}) {
    let df = Math.round(dx * vista.quadrosPorPixel);
    if (opcoes.grade) df = encaixar(ancora.startFrame + df, opcoes.grade) - ancora.startFrame;
    const lim = limitarMover(alvos, df, -dy / va.linhaPx);
    if (lim.deltaFrames === 0 && lim.deltaPitch === 0) return null;
    return { ...lim, comandos: [cmd.mover(alvos.map((n) => n.id), moverDelta(lim))], rotulo: 'Mover notas' };
}

/** @param {{ deltaFrames: number, deltaPitch: number }} d */
function moverDelta(d) {
    /** @type {{ deltaFrames?: number, deltaPitch?: number }} */
    const o = {};
    if (d.deltaFrames !== 0) o.deltaFrames = d.deltaFrames;
    if (d.deltaPitch !== 0) o.deltaPitch = d.deltaPitch;
    return o;
}

/**
 * Arrasto da borda direita: muda a duração de todas as `alvos` pelo mesmo delta (encaixando o fim da âncora).
 * @param {ReadonlyArray<Nota>} alvos @param {Nota} ancora @param {number} dx
 * @param {VistaTimeline} vista
 * @param {{ grade?: number }} [opcoes]
 * @returns {(PlanoGesto & { deltaDurationFrames: number }) | null}
 */
export function planejarRedimensionar(alvos, ancora, dx, vista, opcoes = {}) {
    let d = Math.round(dx * vista.quadrosPorPixel);
    if (opcoes.grade) {
        const fim = ancora.startFrame + ancora.durationFrames;
        d = Math.max(ancora.startFrame + opcoes.grade, encaixar(fim + d, opcoes.grade)) - fim;
    }
    const delta = limitarDuracao(alvos, d);
    if (delta === 0) return null;
    return { deltaDurationFrames: delta, comandos: [cmd.editar(alvos.map((n) => n.id), { deltaDurationFrames: delta })], rotulo: 'Duração das notas' };
}

/**
 * Desenho: clique (sem arrasto) cria a nota com `duracaoPadrao`; arrasto define o intervalo. A altura é a da
 * linha do ponto inicial.
 * @param {{ x0: number, y0: number, x1: number }} p
 * @param {VistaTimeline} vista @param {VistaAlturas} va
 * @param {{ grade?: number, duracaoPadrao: number, velocity?: number, channel?: number }} opcoes
 * @returns {PlanoGesto & { nota: Omit<Nota, 'id' | 'origin'> }}
 */
export function planejarDesenho(p, vista, va, opcoes) {
    const arrastou = Math.abs(p.x1 - p.x0) >= LIMIAR_ARRASTO_PX;
    const xa = arrastou ? Math.min(p.x0, p.x1) : p.x0;
    let inicio = pixelParaQuadro(xa, vista);
    if (opcoes.grade) inicio = Math.floor(inicio / opcoes.grade) * opcoes.grade;
    let duracao = Math.max(1, Math.round(opcoes.duracaoPadrao));
    if (arrastou) {
        let fim = pixelParaQuadro(Math.max(p.x0, p.x1), vista);
        if (opcoes.grade) fim = Math.max(inicio + opcoes.grade, encaixar(fim, opcoes.grade));
        duracao = Math.max(1, fim - inicio);
    }
    const nota = {
        startFrame: inicio,
        durationFrames: duracao,
        pitch: alturaNoY(p.y0, va),
        velocity: limitar(Math.round(opcoes.velocity ?? VELOCIDADE_PADRAO), 1, 127),
        channel: limitar(Math.round(opcoes.channel ?? 0), 0, 15),
    };
    return { nota, comandos: [cmd.adicionar([nota])], rotulo: 'Desenhar nota' };
}

// ---------- Teclado -> comandos ----------

/**
 * @typedef {{ key: string, shiftKey?: boolean, altKey?: boolean, ctrlKey?: boolean, metaKey?: boolean }} Tecla
 * @typedef {{ tipo: 'comandos', comandos: ComandoNotas[], rotulo: string, selecionarCriadas?: boolean }
 *   | { tipo: 'selecionar', ids: string[], foco: string | null }
 *   | { tipo: 'aviso', mensagem: string }} AcaoTecla
 */

/**
 * Ordem de navegação: início, altura e id.
 * @param {ReadonlyArray<Nota>} notas
 */
export function ordenarNotas(notas) {
    return [...notas].sort((a, b) => a.startFrame - b.startFrame || a.pitch - b.pitch || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

/**
 * Traduz uma tecla do piano roll em ação. As edições usam os mesmos construtores do mouse. Mapa:
 * - ←/→: move a seleção um passo fino da grade; Shift: um passo da régua.
 * - ↑/↓: um semitom; Shift: uma oitava.
 * - Alt+←/→: encurta/alonga um passo fino; Alt+Shift: um passo da régua.
 * - + (ou =) / -: velocidade ±8. ] / [: velocidade ±1.
 * - Delete/Backspace: apaga. Ctrl/Cmd+D: duplica logo depois da seleção.
 * - Ctrl/Cmd+←/→: seleciona a nota anterior/seguinte (Shift amplia). Ctrl/Cmd+A: seleciona todas.
 * @param {Tecla} e
 * @param {{ notas: ReadonlyArray<Nota>, selecao: ReadonlySet<string>, foco?: string | null, passos: { fino: number, grosso: number } }} ctx
 * @returns {AcaoTecla | null} `null`: tecla não tratada.
 */
export function acaoDaTecla(e, ctx) {
    const mod = Boolean(e.ctrlKey || e.metaKey);
    const alvos = ctx.notas.filter((n) => ctx.selecao.has(n.id));
    const ids = alvos.map((n) => n.id);
    const semSelecao = /** @type {AcaoTecla} */ ({ tipo: 'aviso', mensagem: 'Nenhuma nota selecionada.' });
    const k = e.key;

    if (mod && !e.altKey) {
        if (k === 'ArrowLeft' || k === 'ArrowRight') {
            const ordem = ordenarNotas(ctx.notas);
            if (ordem.length === 0) return { tipo: 'aviso', mensagem: 'A partitura não tem notas.' };
            const foco = ctx.foco && ctx.selecao.has(ctx.foco) ? ctx.foco : null;
            const i = foco ? ordem.findIndex((n) => n.id === foco) : -1;
            const j = i < 0 ? (k === 'ArrowRight' ? 0 : ordem.length - 1) : limitar(i + (k === 'ArrowRight' ? 1 : -1), 0, ordem.length - 1);
            const alvo = ordem[j].id;
            return { tipo: 'selecionar', ids: e.shiftKey ? [...new Set([...ctx.selecao, alvo])] : [alvo], foco: alvo };
        }
        if (k.toLowerCase() === 'a' && !e.shiftKey) return { tipo: 'selecionar', ids: ordenarNotas(ctx.notas).map((n) => n.id), foco: ctx.foco ?? null };
        if (k.toLowerCase() === 'd' && !e.shiftKey) {
            if (alvos.length === 0) return semSelecao;
            const inicio = Math.min(...alvos.map((n) => n.startFrame));
            const fim = Math.max(...alvos.map((n) => n.startFrame + n.durationFrames));
            const desloc = fim - inicio;
            const copias = ordenarNotas(alvos).map((n) => ({
                startFrame: n.startFrame + desloc, durationFrames: n.durationFrames, pitch: n.pitch, velocity: n.velocity, channel: n.channel,
            }));
            return { tipo: 'comandos', comandos: [cmd.adicionar(copias)], rotulo: 'Duplicar notas', selecionarCriadas: true };
        }
        return null;
    }
    if (mod) return null;

    if (k === 'ArrowLeft' || k === 'ArrowRight' || k === 'ArrowUp' || k === 'ArrowDown') {
        if (alvos.length === 0) return semSelecao;
        const sinal = k === 'ArrowRight' || k === 'ArrowUp' ? 1 : -1;
        const passo = e.shiftKey ? ctx.passos.grosso : ctx.passos.fino;
        if (e.altKey) {
            if (k === 'ArrowUp' || k === 'ArrowDown') return null;
            const d = limitarDuracao(alvos, sinal * passo);
            if (d === 0) return { tipo: 'aviso', mensagem: 'A duração já está no mínimo de 1 quadro.' };
            return { tipo: 'comandos', comandos: [cmd.editar(ids, { deltaDurationFrames: d })], rotulo: 'Duração das notas' };
        }
        const pedido = k === 'ArrowLeft' || k === 'ArrowRight'
            ? { deltaFrames: sinal * passo, deltaPitch: 0 }
            : { deltaFrames: 0, deltaPitch: sinal * (e.shiftKey ? 12 : 1) };
        const lim = limitarMover(alvos, pedido.deltaFrames, pedido.deltaPitch);
        if (lim.deltaFrames === 0 && lim.deltaPitch === 0) return { tipo: 'aviso', mensagem: 'A seleção já está no limite (quadro 0 ou altura 0-127).' };
        return { tipo: 'comandos', comandos: [cmd.mover(ids, moverDelta(lim))], rotulo: 'Mover notas' };
    }
    if (e.altKey) return null;
    if (k === 'Delete' || k === 'Backspace') {
        if (alvos.length === 0) return semSelecao;
        return { tipo: 'comandos', comandos: [cmd.apagar(ids)], rotulo: 'Apagar notas' };
    }
    /** @type {Record<string, number>} */
    const vel = { '+': PASSO_VELOCIDADE, '=': PASSO_VELOCIDADE, '-': -PASSO_VELOCIDADE, _: -PASSO_VELOCIDADE, ']': 1, '[': -1 };
    if (k in vel) {
        if (alvos.length === 0) return semSelecao;
        const d = limitarVelocidade(alvos, vel[k]);
        if (d === 0) return { tipo: 'aviso', mensagem: 'A velocidade já está no limite (1-127).' };
        return { tipo: 'comandos', comandos: [cmd.editar(ids, { deltaVelocity: d })], rotulo: 'Velocidade das notas' };
    }
    return null;
}

// ---------- Edição numérica ----------

/**
 * @typedef {{ inicio?: string, duracao?: string, altura?: string, velocidade?: string, canal?: string }} CamposNota
 * @typedef {'inicio' | 'duracao' | 'altura' | 'velocidade' | 'canal'} CampoNota
 */

/**
 * Comandos da edição numérica de UMA nota (um lote = uma entrada de histórico). Campos vazios ou iguais não
 * geram comando. Início e duração aceitam quadros, `1.5s`, `250ms` ou `m:ss.mmm`; altura, número ou nome.
 * O canal não tem comando próprio no domínio: é trocado por `apagar` + `adicionar` com o MESMO id, no mesmo lote.
 * Valores fora da faixa passam adiante para o domínio recusar com a mensagem dele.
 * @param {Nota} nota @param {CamposNota} campos @param {number} sampleRate
 * @returns {{ ok: true, comandos: ComandoNotas[] } | { ok: false, campo: CampoNota, mensagem: string }}
 */
export function comandosDaEdicaoNumerica(nota, campos, sampleRate) {
    /** @param {string | undefined} t */
    const vazio = (t) => t === undefined || t.trim() === '';
    /** @param {string | undefined} t */
    const inteiro = (t) => (/^-?\d{1,16}$/.test(String(t).trim()) ? Number(String(t).trim()) : null);
    let inicio = nota.startFrame;
    let duracao = nota.durationFrames;
    let altura = nota.pitch;
    let velocidade = nota.velocity;
    let canal = nota.channel;
    if (!vazio(campos.inicio)) {
        const v = /^-\d/.test(String(campos.inicio).trim()) ? inteiro(campos.inicio) : lerQuadroOuTempo(campos.inicio, sampleRate);
        if (v === null) return { ok: false, campo: 'inicio', mensagem: 'Início: use quadros inteiros, segundos (1.5s), ms (250ms) ou m:ss.mmm.' };
        inicio = v;
    }
    if (!vazio(campos.duracao)) {
        const v = /^-\d/.test(String(campos.duracao).trim()) ? inteiro(campos.duracao) : lerQuadroOuTempo(campos.duracao, sampleRate);
        if (v === null) return { ok: false, campo: 'duracao', mensagem: 'Duração: use quadros inteiros, segundos (0.5s), ms (250ms) ou m:ss.mmm.' };
        duracao = v;
    }
    if (!vazio(campos.altura)) {
        const n = inteiro(campos.altura);
        const v = n !== null ? n : lerAltura(campos.altura);
        if (v === null) return { ok: false, campo: 'altura', mensagem: 'Altura: use o número MIDI (0-127) ou o nome, como C4, F#3 ou Bb2.' };
        altura = v;
    }
    if (!vazio(campos.velocidade)) {
        const v = inteiro(campos.velocidade);
        if (v === null) return { ok: false, campo: 'velocidade', mensagem: 'Velocidade: use um número inteiro de 1 a 127.' };
        velocidade = v;
    }
    if (!vazio(campos.canal)) {
        const v = inteiro(campos.canal);
        if (v === null) return { ok: false, campo: 'canal', mensagem: 'Canal: use um número inteiro de 0 a 15.' };
        canal = v;
    }
    /** @type {ComandoNotas[]} */
    const comandos = [];
    if (canal !== nota.channel) {
        /** @type {Omit<Nota, 'origin'>} */
        const nova = { id: nota.id, startFrame: inicio, durationFrames: duracao, pitch: altura, velocity: velocidade, channel: canal };
        if (nota.confidence !== undefined) nova.confidence = nota.confidence;
        comandos.push(cmd.apagar([nota.id]), cmd.adicionar([nova]));
        return { ok: true, comandos };
    }
    if (inicio !== nota.startFrame || altura !== nota.pitch) comandos.push(cmd.mover([nota.id], moverDelta({ deltaFrames: inicio - nota.startFrame, deltaPitch: altura - nota.pitch })));
    /** @type {{ durationFrames?: number, velocity?: number }} */
    const ed = {};
    if (duracao !== nota.durationFrames) ed.durationFrames = duracao;
    if (velocidade !== nota.velocity) ed.velocity = velocidade;
    if (Object.keys(ed).length > 0) comandos.push(cmd.editar([nota.id], ed));
    return { ok: true, comandos };
}

/** Campo do formulário ligado a um código de erro do domínio. @param {string} codigo @returns {CampoNota | null} */
export function campoDoErro(codigo) {
    return /** @type {Record<string, CampoNota>} */ ({
        QUADRO_INVALIDO: 'inicio',
        DURACAO_INVALIDA: 'duracao',
        ALTURA_FORA_DA_FAIXA: 'altura',
        VELOCIDADE_FORA_DA_FAIXA: 'velocidade',
        CANAL_INVALIDO: 'canal',
    })[codigo] ?? null;
}

// ---------- Texto (confiança e descrição) ----------

/**
 * Confiança como texto: a ausência não é certeza.
 * @param {Pick<Nota, 'origin' | 'confidence'>} n
 */
export function textoConfianca(n) {
    if (n.confidence !== undefined) return `confiança ${Math.round(n.confidence * 100)}%`;
    return n.origin === 'inferida' ? 'confiança não informada' : 'manual';
}

/**
 * Rótulo curto dentro da nota (nome e, se inferida, a confiança).
 * @param {Nota} n
 */
export function rotuloCurtoNota(n) {
    const nome = nomeDaAltura(n.pitch, { ascii: true });
    if (n.confidence !== undefined) return `${nome} · ${Math.round(n.confidence * 100)}%`;
    return n.origin === 'inferida' ? `${nome} · ?` : nome;
}

/**
 * Descrição completa (tooltip e leitores de tela).
 * @param {Nota} n @param {number} sampleRate
 */
export function descreverNota(n, sampleRate) {
    const origem = n.origin === 'inferida' ? `inferida, ${textoConfianca(n)}` : (n.confidence !== undefined ? `manual (era inferida, ${textoConfianca(n)})` : 'manual');
    return `${nomeDaAltura(n.pitch, { ascii: true })} (${n.pitch}) · início ${formatarQuadroComoTempo(n.startFrame, sampleRate)} (quadro ${n.startFrame}) · ` +
        `duração ${formatarQuadroComoTempo(n.durationFrames, sampleRate)} (${n.durationFrames} quadros) · velocidade ${n.velocity} · canal ${n.channel} · ${origem}`;
}

// ---------- Persistência da vista (fora do documento) ----------

const VERSAO_ESTADO = 1;

/** @param {string} projectId */
export const chaveEstadoPianoRoll = (projectId) => `jukebox-studio-piano-roll:${projectId}`;

/**
 * @typedef {{ scoreId: string | null, linhaPx: number, topo: number, aberto: boolean, timbre: string, ondaTrackId: string | null, grade: boolean, ferramenta: 'lapis' | 'selecao' }} EstadoPianoRoll
 */

/** @param {Partial<EstadoPianoRoll>} e */
export function serializarEstadoPianoRoll(e) {
    return JSON.stringify({
        v: VERSAO_ESTADO,
        scoreId: typeof e.scoreId === 'string' ? e.scoreId : null,
        linhaPx: limitar(Number(e.linhaPx) || LINHA_PX_PADRAO, LINHA_PX_MIN, LINHA_PX_MAX),
        topo: Number.isFinite(e.topo) ? e.topo : 84,
        aberto: e.aberto === true,
        timbre: typeof e.timbre === 'string' ? e.timbre : '',
        ondaTrackId: typeof e.ondaTrackId === 'string' ? e.ondaTrackId : null,
        grade: e.grade === true,
        ferramenta: e.ferramenta === 'selecao' ? 'selecao' : 'lapis',
    });
}

/**
 * Leitura tolerante: inválido vira `null`; partitura/pista inexistentes viram `null`.
 * @param {unknown} texto
 * @param {{ scoreIds?: Iterable<string>, trackIds?: Iterable<string> }} [ctx]
 * @returns {EstadoPianoRoll | null}
 */
export function lerEstadoPianoRoll(texto, ctx = {}) {
    if (typeof texto !== 'string') return null;
    /** @type {any} */
    let o;
    try { o = JSON.parse(texto); } catch { return null; }
    if (!o || typeof o !== 'object' || o.v !== VERSAO_ESTADO) return null;
    const scores = ctx.scoreIds ? new Set(ctx.scoreIds) : null;
    const tracks = ctx.trackIds ? new Set(ctx.trackIds) : null;
    return {
        scoreId: typeof o.scoreId === 'string' && (!scores || scores.has(o.scoreId)) ? o.scoreId : null,
        linhaPx: limitar(Number(o.linhaPx) || LINHA_PX_PADRAO, LINHA_PX_MIN, LINHA_PX_MAX),
        topo: Number.isFinite(o.topo) ? o.topo : 84,
        aberto: o.aberto === true,
        timbre: typeof o.timbre === 'string' ? o.timbre : '',
        ondaTrackId: typeof o.ondaTrackId === 'string' && (!tracks || tracks.has(o.ondaTrackId)) ? o.ondaTrackId : null,
        grade: o.grade === true,
        ferramenta: o.ferramenta === 'selecao' ? 'selecao' : 'lapis',
    };
}
