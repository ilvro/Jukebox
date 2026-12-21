// @ts-check
// Interpretação no piano roll (IN12 na UI): parte pura do painel.
// Lê os parâmetros como o usuário os digitou (texto), chama a transformação de `interpretacao.mjs` e devolve o
// resultado, a prévia (`aplicarComandosAsNotas`, sem tocar o documento) e o texto que lista removidas,
// limitadas e avisos. O painel (`piano-roll-interpretacao.js`) só mostra; o piano roll desenha a prévia.
//
// Escopo: com notas selecionadas a transformação vale só para elas (`ids`); sem seleção, para todas.
// Exceções do domínio: "Remover pedal" não tem seleção de notas (usa a seleção da régua como faixa, se houver)
// e "Achatar pedal" só remove o pedal sem seleção.

import { lerQuadroOuTempo } from '../automacao-gestos.mjs';
import { formatarQuadroComoTempo } from '../geometria.mjs';
import {
    achatarPedal,
    analisarMonofonia,
    escolherVozPrincipal,
    filtrarNotasCurtas,
    gerarPedal,
    legato,
    quantizar,
    removerPedal,
    transformarDinamica,
} from './interpretacao.mjs';
import { CC_PEDAL_SUSTAIN } from './midi.mjs';
import { aplicarComandosAsNotas } from './notas-comandos.mjs';
import { nomeDaAltura } from './piano-roll-geometria.mjs';
import { criarMapaTempo } from './tempo-midi.mjs';

/**
 * @typedef {import('./documento.mjs').Nota} Nota
 * @typedef {import('./documento.mjs').ControleTemporal} Controle
 * @typedef {import('./documento.mjs').Partitura} Partitura
 * @typedef {import('./interpretacao.mjs').ResultadoTransformacao} ResultadoTransformacao
 * @typedef {'quantizar' | 'curtas' | 'legato' | 'gerar-pedal' | 'remover-pedal' | 'achatar-pedal' | 'dinamica' | 'monofonia'} TipoInterpretacao
 * @typedef {Record<string, string | boolean>} ParametrosTexto
 * @typedef {{
 *   notas: ReadonlyArray<Nota>, controles: ReadonlyArray<Controle>, ids: string[] | undefined,
 *   sampleRate: number, selecaoRegua: { inicioFrame: number, fimFrame: number } | null,
 *   midiOrigin?: Partitura['midiOrigin'],
 * }} ContextoInterpretacao
 * @typedef {{ startFrame: number, endFrame: number, pitchMin: number, pitchMax: number, ids: string[] }} AcordeDesenho
 * @typedef {{
 *   ok: true,
 *   tipo: TipoInterpretacao,
 *   resultado: ResultadoTransformacao,
 *   previa: { notas: Nota[], controles: Controle[] },
 *   afetadas: Set<string>,
 *   removidas: Nota[],
 *   acordes: AcordeDesenho[],
 *   resumo: string,
 *   linhas: string[],
 *   neutra: boolean,
 *   opcoesCopia: { criterio: 'aguda' | 'grave' | 'forte', voz: 'canal' | 'global', toleranciaFrames: number, ids?: string[] } | null,
 * } | {
 *   ok: false,
 *   tipo: TipoInterpretacao,
 *   campo: string | null,
 *   mensagem: string,
 *   problemas: string[],
 *   acordes: AcordeDesenho[],
 * }} CalculoInterpretacao
 */

/** Transformações oferecidas, na ordem do seletor. */
export const TRANSFORMACOES_INTERPRETACAO = /** @type {const} */ ([
    { id: 'quantizar', rotulo: 'Quantizar', dica: 'Puxa início e/ou fim para a grade, com força de 0 a 1 (0 não muda nada).' },
    { id: 'curtas', rotulo: 'Remover notas curtas', dica: 'Apaga notas com duração menor que o limiar; as removidas são listadas.' },
    { id: 'legato', rotulo: 'Legato', dica: 'Estende cada nota até a próxima da mesma voz, menos o intervalo (gap).' },
    { id: 'gerar-pedal', rotulo: 'Gerar pedal (CC64)', dica: 'Pedal por janelas fixas onde houver ataques; não remove o pedal existente.' },
    { id: 'remover-pedal', rotulo: 'Remover pedal (CC64)', dica: 'Remove os controles de pedal do canal (na seleção da régua, se houver).' },
    { id: 'achatar-pedal', rotulo: 'Achatar pedal em durações', dica: 'Notas que terminam com o pedal abaixado vão até o pedal subir.' },
    { id: 'dinamica', rotulo: 'Dinâmica (velocidades)', dica: 'Comprime/expande em torno do centro, depois escala e soma o offset.' },
    { id: 'monofonia', rotulo: 'Perfil monofônico', dica: 'Aponta acordes e mantém só a voz principal (nesta partitura ou numa cópia).' },
]);

/** Parâmetros iniciais (neutros onde o domínio tem neutro). @returns {ParametrosTexto} */
export function parametrosPadraoInterpretacao() {
    return {
        grade: '0.125s', gradeTipo: 'tempo', subdivisao: '4', forca: '1', modo: 'inicio',
        limiar: '50ms',
        gap: '0', voz: 'canal', maxExtensao: '',
        canal: '0', periodo: '1s', liberar: '10ms',
        canalRemover: '',
        removerPedal: false,
        razao: '1', centro: '64', escala: '1', offset: '0', limite: 'recusar',
        criterio: 'aguda', vozMono: 'canal', tolerancia: '0',
    };
}

/** @param {number} n @param {string} um @param {string} varios */
const plural = (n, um, varios) => `${n} ${n === 1 ? um : varios}`;

/**
 * Lê um campo de tempo (quadros, `1.5s`, `250ms` ou `m:ss.mmm`).
 * @param {string | boolean | undefined} t @param {number} sr @param {string} campo @param {string} nome
 * @returns {{ ok: true, v: number } | { ok: false, campo: string, mensagem: string }}
 */
function tempoDe(t, sr, campo, nome) {
    const v = lerQuadroOuTempo(String(t ?? '').trim(), sr);
    if (v === null) return { ok: false, campo, mensagem: `${nome}: use quadros inteiros, segundos (0.5s), ms (250ms) ou m:ss.mmm.` };
    return { ok: true, v };
}
/** @param {string | boolean | undefined} t @param {string} campo @param {string} nome @returns {{ ok: true, v: number } | { ok: false, campo: string, mensagem: string }} */
function numeroDe(t, campo, nome) {
    const s = String(t ?? '').trim().replace(',', '.');
    const v = s === '' ? NaN : Number(s);
    if (!Number.isFinite(v)) return { ok: false, campo, mensagem: `${nome}: digite um número.` };
    return { ok: true, v };
}
/** @param {string | boolean | undefined} t @param {string} campo @param {string} nome @returns {{ ok: true, v: number } | { ok: false, campo: string, mensagem: string }} */
function inteiroDe(t, campo, nome) {
    const s = String(t ?? '').trim();
    if (!/^-?\d{1,9}$/.test(s)) return { ok: false, campo, mensagem: `${nome}: digite um número inteiro.` };
    return { ok: true, v: Number(s) };
}

/** Grade de quantização pelo mapa de tempo do MIDI original, se a partitura tiver um válido. @param {Partitura['midiOrigin']} origem */
export function mapaDoMidiOriginal(origem) {
    const tm = /** @type {any} */ (origem)?.tempoMap;
    if (!tm || !Number.isSafeInteger(tm.ppq) || !Array.isArray(tm.tempos) || !Array.isArray(tm.compassos)) return null;
    const r = criarMapaTempo({ ppq: tm.ppq, tempos: tm.tempos, compassos: tm.compassos });
    if (!r.ok) return null;
    const anchor = /** @type {any} */ (origem)?.anchorFrames;
    return { mapa: r.mapa, deslocamentoFrames: Number.isSafeInteger(anchor) ? anchor : 0 };
}

/** Intervalos de pedal (CC64 >= 64) por canal; `up: null` = nunca sobe. @param {ReadonlyArray<Controle>} controles */
export function intervalosDePedal(controles) {
    const pedais = controles.filter((c) => c.type === 'controle' && c.controller === CC_PEDAL_SUSTAIN)
        .map((c, i) => ({ c, i })).sort((a, b) => a.c.frame - b.c.frame || a.i - b.i).map((x) => x.c);
    /** @type {Map<number, number>} */
    const aberto = new Map();
    /** @type {Array<{ channel: number, down: number, up: number | null }>} */
    const fora = [];
    for (const c of pedais) {
        if (c.value >= 64) { if (!aberto.has(c.channel)) aberto.set(c.channel, c.frame); }
        else if (aberto.has(c.channel)) { fora.push({ channel: c.channel, down: /** @type {number} */ (aberto.get(c.channel)), up: c.frame }); aberto.delete(c.channel); }
    }
    for (const [channel, down] of aberto) fora.push({ channel, down, up: null });
    return fora.sort((a, b) => a.down - b.down || a.channel - b.channel);
}

/** @param {Nota} n @param {number} sr */
const nomeNota = (n, sr) => `${n.id} (${nomeDaAltura(n.pitch)} em ${formatarQuadroComoTempo(n.startFrame, sr)})`;

/**
 * Acordes para desenho a partir de `analisarMonofonia`.
 * @param {ReadonlyArray<Nota>} notas @param {Array<{ ids: string[], startFrame: number, endFrame: number }>} acordes
 * @returns {AcordeDesenho[]}
 */
function acordesParaDesenho(notas, acordes) {
    const porId = new Map(notas.map((n) => [n.id, n]));
    return acordes.map((a) => {
        const ps = a.ids.map((id) => porId.get(id)?.pitch ?? 0);
        return { startFrame: a.startFrame, endFrame: a.endFrame, pitchMin: Math.min(...ps), pitchMax: Math.max(...ps), ids: a.ids };
    });
}

/**
 * Calcula a transformação escolhida com os parâmetros digitados. Nunca toca o documento.
 * @param {TipoInterpretacao} tipo @param {ParametrosTexto} p @param {ContextoInterpretacao} ctx
 * @returns {CalculoInterpretacao}
 */
export function calcularInterpretacao(tipo, p, ctx) {
    const sr = ctx.sampleRate;
    const { notas, controles, ids } = ctx;
    /** @type {AcordeDesenho[]} */
    let acordes = [];
    /** @type {{ criterio: 'aguda' | 'grave' | 'forte', voz: 'canal' | 'global', toleranciaFrames: number, ids?: string[] } | null} */
    let opcoesCopia = null;
    /** @param {{ campo: string, mensagem: string }} e @returns {CalculoInterpretacao} */
    const erroCampo = (e) => ({ ok: false, tipo, campo: e.campo, mensagem: e.mensagem, problemas: [], acordes });
    /** @type {any} */
    let r;
    switch (tipo) {
        case 'quantizar': {
            const forca = numeroDe(p.forca, 'forca', 'Força');
            if (!forca.ok) return erroCampo(forca);
            /** @type {import('./interpretacao.mjs').GradeQuantizacao} */
            let grade;
            if (p.gradeTipo === 'midi') {
                const m = mapaDoMidiOriginal(ctx.midiOrigin);
                if (!m) return erroCampo({ campo: 'gradeTipo', mensagem: 'Esta partitura não tem mapa de tempo do MIDI original: use uma grade em tempo.' });
                const sub = inteiroDe(p.subdivisao, 'subdivisao', 'Subdivisão');
                if (!sub.ok) return erroCampo(sub);
                grade = { mapa: m.mapa, sampleRate: sr, subdivisao: sub.v, deslocamentoFrames: m.deslocamentoFrames };
            } else {
                const g = tempoDe(p.grade, sr, 'grade', 'Grade');
                if (!g.ok) return erroCampo(g);
                if (g.v < 1) return erroCampo({ campo: 'grade', mensagem: 'Grade: precisa ser maior que zero.' });
                grade = { frames: g.v };
            }
            r = quantizar(notas, { ids, grade, forca: forca.v, quantizar: /** @type {any} */ (p.modo) });
            break;
        }
        case 'curtas': {
            const l = tempoDe(p.limiar, sr, 'limiar', 'Limiar');
            if (!l.ok) return erroCampo(l);
            r = filtrarNotasCurtas(notas, { ids, limiarFrames: l.v });
            break;
        }
        case 'legato': {
            const g = tempoDe(p.gap, sr, 'gap', 'Intervalo (gap)');
            if (!g.ok) return erroCampo(g);
            /** @type {number | undefined} */
            let max;
            if (String(p.maxExtensao ?? '').trim() !== '') {
                const m = tempoDe(p.maxExtensao, sr, 'maxExtensao', 'Extensão máxima');
                if (!m.ok) return erroCampo(m);
                max = m.v;
            }
            r = legato(notas, { ids, gapFrames: g.v, voz: p.voz === 'canal-altura' ? 'canal-altura' : 'canal', maxExtensaoFrames: max });
            break;
        }
        case 'gerar-pedal': {
            const c = inteiroDe(p.canal, 'canal', 'Canal');
            if (!c.ok) return erroCampo(c);
            const per = tempoDe(p.periodo, sr, 'periodo', 'Período');
            if (!per.ok) return erroCampo(per);
            const lib = tempoDe(p.liberar, sr, 'liberar', 'Liberar antes');
            if (!lib.ok) return erroCampo(lib);
            r = gerarPedal(notas, { ids, channel: c.v, periodoFrames: per.v, liberarAntesFrames: lib.v });
            break;
        }
        case 'remover-pedal': {
            /** @type {number | undefined} */
            let canal;
            if (String(p.canalRemover ?? '').trim() !== '') {
                const c = inteiroDe(p.canalRemover, 'canalRemover', 'Canal');
                if (!c.ok) return erroCampo(c);
                canal = c.v;
            }
            const faixa = ctx.selecaoRegua;
            r = removerPedal(controles, { channel: canal, startFrame: faixa?.inicioFrame, endFrame: faixa?.fimFrame });
            break;
        }
        case 'achatar-pedal':
            r = achatarPedal(notas, controles, { ids, removerPedal: Boolean(p.removerPedal) && ids === undefined });
            break;
        case 'dinamica': {
            const razao = numeroDe(p.razao, 'razao', 'Razão');
            if (!razao.ok) return erroCampo(razao);
            const centro = numeroDe(p.centro, 'centro', 'Centro');
            if (!centro.ok) return erroCampo(centro);
            const escala = numeroDe(p.escala, 'escala', 'Escala');
            if (!escala.ok) return erroCampo(escala);
            const offset = numeroDe(p.offset, 'offset', 'Offset');
            if (!offset.ok) return erroCampo(offset);
            r = transformarDinamica(notas, {
                ids, escala: escala.v, offset: offset.v,
                compressao: razao.v === 1 ? undefined : { centro: centro.v, razao: razao.v },
                limite: p.limite === 'clamp' ? 'clamp' : 'recusar',
            });
            break;
        }
        case 'monofonia': {
            const tol = tempoDe(p.tolerancia, sr, 'tolerancia', 'Tolerância');
            if (!tol.ok) return erroCampo(tol);
            const voz = p.vozMono === 'global' ? 'global' : 'canal';
            const a = analisarMonofonia(notas, { ids, voz, toleranciaFrames: tol.v });
            if (!a.ok) return { ok: false, tipo, campo: a.erro.caminho, mensagem: a.erro.mensagem, problemas: [], acordes };
            acordes = acordesParaDesenho(notas, a.acordes);
            const criterio = p.criterio === 'grave' || p.criterio === 'forte' ? p.criterio : 'aguda';
            opcoesCopia = { criterio, voz, toleranciaFrames: tol.v, ...(ids ? { ids } : {}) };
            r = escolherVozPrincipal(notas, { ids, criterio, voz, toleranciaFrames: tol.v });
            break;
        }
        default:
            return { ok: false, tipo, campo: null, mensagem: `Transformação desconhecida: ${String(tipo)}.`, problemas: [], acordes };
    }
    if (!r.ok) {
        const porId = new Map(notas.map((n) => [n.id, n]));
        return { ok: false, tipo, campo: campoDoCaminho(r.erro.caminho), mensagem: r.erro.mensagem, problemas: Array.isArray(r.ids) ? r.ids.filter((/** @type {string} */ id) => porId.has(id)) : [], acordes };
    }
    /** @type {ResultadoTransformacao} */
    const resultado = r;
    const prev = resultado.comandos.length ? aplicarComandosAsNotas(notas, resultado.comandos, { controles }) : { ok: /** @type {const} */ (true), notas: [...notas], controles: [...controles] };
    if (!prev.ok) return { ok: false, tipo, campo: null, mensagem: prev.erro.mensagem, problemas: [], acordes };
    const porId = new Map(notas.map((n) => [n.id, n]));
    const removidas = resultado.removidas.map((x) => porId.get(x.id)).filter((n) => n !== undefined);
    return {
        ok: true,
        tipo,
        resultado,
        previa: { notas: prev.notas, controles: /** @type {Controle[]} */ (prev.controles ?? controles) },
        afetadas: new Set(resultado.afetadas.filter((id) => !resultado.removidas.some((x) => x.id === id))),
        removidas: /** @type {Nota[]} */ (removidas),
        acordes,
        neutra: resultado.comandos.length === 0,
        opcoesCopia,
        ...textoDoResultado(tipo, resultado, notas, controles, prev.controles ?? controles, sr, acordes),
    };
}

/** Campo do formulário ligado ao caminho de erro do domínio. @param {string} caminho @returns {string | null} */
function campoDoCaminho(caminho) {
    /** @type {Record<string, string>} */
    const mapa = {
        forca: 'forca', grade: 'grade', quantizar: 'modo', limiarFrames: 'limiar', gapFrames: 'gap', maxExtensaoFrames: 'maxExtensao',
        channel: 'canal', periodoFrames: 'periodo', escala: 'escala', compressao: 'razao', velocity: 'escala', toleranciaFrames: 'tolerancia', removerPedal: 'removerPedal',
    };
    return mapa[caminho] ?? null;
}

/**
 * Resumo e linhas de texto: removidas (com motivo), limitadas, avisos e controles.
 * @param {TipoInterpretacao} tipo @param {any} r @param {ReadonlyArray<Nota>} notas @param {ReadonlyArray<Controle>} antes
 * @param {ReadonlyArray<Controle>} depois @param {number} sr @param {AcordeDesenho[]} acordes
 */
function textoDoResultado(tipo, r, notas, antes, depois, sr, acordes) {
    const porId = new Map(notas.map((n) => [n.id, n]));
    /** @type {string[]} */
    const linhas = [];
    for (const x of r.removidas) {
        const n = porId.get(x.id);
        linhas.push(`Removida: ${n ? nomeNota(n, sr) : x.id}: ${x.motivo}.`);
    }
    for (const l of r.limitadas ?? []) {
        const n = porId.get(l.id);
        linhas.push(`Limitada: ${n ? nomeNota(n, sr) : l.id}: velocidade ${l.desejado} → ${l.aplicado}.`);
    }
    for (const a of r.avisos) if (a.codigo !== 'LIMITADA') linhas.push(`Aviso: ${a.mensagem}`);
    const idsAntes = new Set(antes.map((c) => c.id));
    const idsDepois = new Set(depois.map((c) => c.id));
    const novos = depois.filter((c) => !idsAntes.has(c.id));
    const tirados = antes.filter((c) => !idsDepois.has(c.id));
    for (const c of novos) linhas.push(`Pedal: canal ${c.channel}, ${c.value >= 64 ? 'abaixa' : 'sobe'} em ${formatarQuadroComoTempo(c.frame, sr)}.`);
    for (const c of tirados) linhas.push(`Pedal removido: canal ${c.channel}, ${c.value >= 64 ? 'abaixava' : 'subia'} em ${formatarQuadroComoTempo(c.frame, sr)}.`);
    const mudadas = r.afetadas.filter((/** @type {string} */ id) => !r.removidas.some((/** @type {{ id: string }} */ x) => x.id === id)).length;
    /** @type {string[]} */
    const partes = [];
    if (tipo === 'monofonia') partes.push(acordes.length ? plural(acordes.length, 'acorde encontrado', 'acordes encontrados') : 'Nenhum acorde: a partitura já é monofônica');
    if (mudadas && tipo !== 'gerar-pedal' && tipo !== 'monofonia') partes.push(plural(mudadas, 'nota muda', 'notas mudam'));
    if (r.removidas.length) partes.push(plural(r.removidas.length, 'nota removida', 'notas removidas'));
    if (r.limitadas?.length) partes.push(plural(r.limitadas.length, 'nota limitada', 'notas limitadas'));
    if (novos.length) partes.push(plural(novos.length, 'controle de pedal novo', 'controles de pedal novos'));
    if (tirados.length) partes.push(plural(tirados.length, 'controle de pedal removido', 'controles de pedal removidos'));
    const avisos = r.avisos.filter((/** @type {{ codigo: string }} */ a) => a.codigo !== 'LIMITADA').length;
    if (avisos) partes.push(plural(avisos, 'aviso', 'avisos'));
    const resumo = r.comandos.length === 0 && tipo !== 'monofonia' ? 'Nada muda com estes parâmetros.' : `${partes.join(' · ') || 'Nada muda'}.`;
    return { resumo, linhas };
}
