// @ts-check
// Transformações opcionais de interpretação (IN12). Domínio puro, sem I/O, sem DOM.
//
// Cada transformação LÊ uma lista de notas (e controles, quando preciso) e devolve, sem aplicar nada:
//   { ok: true, comandos, afetadas, removidas, avisos, ... } | { ok: false, erro }
// `comandos` são comandos de `notas-comandos.mjs`: use `aplicarComandosAsNotas(notas, comandos, { controles })`
// como prévia e `aplicarInterpretacao(documento, scoreId, resultado)` (-> `aplicarComandosNotas`) para gravar,
// uma entrada de histórico por transformação. Nenhuma transformação roda na importação.
//
// Princípios:
// - Seleção: `ids` restringe a transformação às notas listadas (ID desconhecido é erro); notas fora dela ficam
//   intactas. Sem `ids`, vale para todas as notas da partitura.
// - Neutro é identidade: força 0, limiar 0, escala 1 + offset 0 etc. não geram comandos (`comandos: []`) e os
//   quadros ficam exatamente iguais. `aplicarInterpretacao` com lista vazia devolve o documento sem alteração
//   e sem entrada de histórico (`vazio: true`).
// - Nada é ocultado nem limitado em silêncio: remoções saem em `removidas` (com motivo) e limites de velocidade
//   ou ajustes de duração mínima são reportados (`limitadas`/`avisos`) ou recusados.
// - Controles (CC64 etc.) só mudam por comandos explícitos de pedal.
// - Arredondamento: "metade para cima" (`Math.floor(x + 0.5)`) em todas as contas fracionárias.

import { quadroParaTick, tickParaQuadro } from './tempo-midi.mjs';
import { CODIGOS_COMANDO_NOTAS, aplicarComandosNotas, cmd } from './notas-comandos.mjs';
import { criarRevisaoManual } from './revisoes.mjs';
import { CC_PEDAL_SUSTAIN } from './midi.mjs';

/**
 * @typedef {import('./documento.mjs').Nota} Nota
 * @typedef {import('./documento.mjs').ControleTemporal} Controle
 * @typedef {import('./notas-comandos.mjs').ComandoNotas} ComandoNotas
 * @typedef {{ codigo: string, caminho: string, mensagem: string }} ErroInterpretacao
 * @typedef {{ codigo: string, id?: string, mensagem: string }} AvisoInterpretacao
 * @typedef {{ id: string, motivo: string }} NotaRemovida
 */

/**
 * @typedef {Object} ResultadoTransformacao
 * @property {true} ok
 * @property {ComandoNotas[]} comandos Vazio = a transformação é neutra neste caso.
 * @property {string[]} afetadas IDs de notas que mudam (ou, para pedal, notas consideradas).
 * @property {NotaRemovida[]} removidas Notas que serão apagadas, com o motivo.
 * @property {AvisoInterpretacao[]} avisos
 */

export const CODIGOS_INTERPRETACAO = Object.freeze({
    OPCAO_INVALIDA: 'OPCAO_INVALIDA',
    NOTA_INEXISTENTE: 'NOTA_INEXISTENTE',
    GRADE_INVALIDA: 'GRADE_INVALIDA',
    DURACAO_MINIMA: 'DURACAO_MINIMA',
    PEDAL_SEM_LIBERACAO: 'PEDAL_SEM_LIBERACAO',
    FORA_DA_FAIXA: 'FORA_DA_FAIXA',
    LIMITADA: 'LIMITADA',
    ANTES_DA_ORIGEM: 'ANTES_DA_ORIGEM',
});

const K = CODIGOS_INTERPRETACAO;

/** @param {string} codigo @param {string} caminho @param {string} mensagem @returns {{ ok: false, erro: ErroInterpretacao }} */
const falha = (codigo, caminho, mensagem) => ({ ok: false, erro: { codigo, caminho, mensagem } });
/** @param {number} x */
const arredondar = (x) => Math.floor(x + 0.5);
/** @param {unknown} v */
const inteiro = (v) => typeof v === 'number' && Number.isSafeInteger(v);

/**
 * @param {ReadonlyArray<Nota>} notas
 * @param {string[] | undefined} ids
 * @returns {{ ok: true, alvos: Nota[] } | { ok: false, erro: ErroInterpretacao }}
 */
function escopo(notas, ids) {
    if (ids === undefined) return { ok: true, alvos: [...notas] };
    if (!Array.isArray(ids)) return falha(K.OPCAO_INVALIDA, 'ids', 'ids deve ser uma lista de IDs de nota.');
    const porId = new Map(notas.map((n) => [n.id, n]));
    /** @type {Nota[]} */
    const alvos = [];
    for (const id of new Set(ids)) {
        const n = porId.get(id);
        if (!n) return falha(K.NOTA_INEXISTENTE, 'ids', `Nota inexistente na seleção: "${id}".`);
        alvos.push(n);
    }
    return { ok: true, alvos };
}

/**
 * Agrupa IDs por delta (ignora 0) preservando a ordem de primeira aparição.
 * @param {Array<{ id: string, delta: number }>} itens
 * @returns {Array<{ delta: number, ids: string[] }>}
 */
function agruparPorDelta(itens) {
    /** @type {Map<number, string[]>} */
    const m = new Map();
    for (const { id, delta } of itens) {
        if (delta === 0) continue;
        const l = m.get(delta);
        if (l) l.push(id); else m.set(delta, [id]);
    }
    return [...m].map(([delta, ids]) => ({ delta, ids }));
}

/** @param {string[]} afetadas @param {ComandoNotas[]} comandos @param {NotaRemovida[]} [removidas] @param {AvisoInterpretacao[]} [avisos] @returns {ResultadoTransformacao} */
const resultado = (afetadas, comandos, removidas = [], avisos = []) => ({ ok: true, comandos, afetadas, removidas, avisos });

// ---------- Quantização ----------

/**
 * Grade de quantização: uniforme em quadros, ou derivada de um mapa de tempo MIDI.
 * @typedef {{ frames: number, origemFrames?: number }
 *   | { mapa: import('./tempo-midi.mjs').MapaTempo, sampleRate: number, subdivisao: number, deslocamentoFrames?: number }} GradeQuantizacao
 */

/**
 * Função "quadro -> ponto de grade mais próximo" (empate vai para o ponto posterior). Lança `RangeError`.
 * - Uniforme: `origem + k × frames`.
 * - Mapa: pontos de `PPQ / subdivisao` ticks a partir do tick 0 (precisa dividir o PPQ), convertidos pelo mapa
 *   com `tickParaQuadro`; vale em andamento variável. `subdivisao` 4 = semicolcheia (1/16 em 4/4), 3 = tercina
 *   de colcheia, etc. `deslocamentoFrames` é o quadro do tick 0.
 * @param {GradeQuantizacao} grade
 * @returns {(frame: number) => number}
 */
export function criarGrade(grade) {
    if ('frames' in grade) {
        const passo = grade.frames;
        const origem = grade.origemFrames ?? 0;
        if (!inteiro(passo) || passo < 1 || !inteiro(origem)) throw new RangeError('Grade uniforme: frames deve ser um inteiro >= 1 e origemFrames um inteiro.');
        return (frame) => {
            let alvo = origem + arredondar((frame - origem) / passo) * passo;
            if (alvo < 0) alvo += passo * Math.ceil(-alvo / passo);
            return alvo;
        };
    }
    const { mapa, sampleRate } = grade;
    const desloc = grade.deslocamentoFrames ?? 0;
    if (!inteiro(grade.subdivisao) || grade.subdivisao < 1 || mapa.ppq % grade.subdivisao !== 0) throw new RangeError(`Grade por mapa: subdivisao deve ser um inteiro que divide o PPQ (${mapa.ppq}).`);
    if (!inteiro(desloc)) throw new RangeError('deslocamentoFrames deve ser inteiro.');
    const passo = mapa.ppq / grade.subdivisao;
    /** @param {number} k */
    const quadroDe = (k) => tickParaQuadro(mapa, k * passo, sampleRate, { deslocamentoFrames: desloc });
    return (frame) => {
        if (frame <= desloc) return quadroDe(0);
        const tick = quadroParaTick(mapa, frame, sampleRate, { deslocamentoFrames: desloc, arredondamento: 'floor' });
        const k0 = Math.floor(tick / passo);
        const a = quadroDe(k0);
        const b = quadroDe(k0 + 1);
        return frame - a < b - frame ? a : b;
    };
}

/**
 * Quantiza início e/ou fim com força 0..1: `novo = arredondar(original + força × (grade − original))`.
 * Força 0 é identidade exata (nenhum comando); força 1 cai na grade.
 * `quantizar`: `inicio` (padrão: move a nota inteira, duração mantida), `fim` (só o fim vai à grade) ou `ambos`.
 * Se o fim quantizado deixaria a nota com menos de 1 quadro, ela fica com 1 quadro e há aviso `DURACAO_MINIMA`.
 * @param {ReadonlyArray<Nota>} notas
 * @param {{ ids?: string[], grade: GradeQuantizacao, forca?: number, quantizar?: 'inicio' | 'fim' | 'ambos' }} opcoes
 * @returns {ResultadoTransformacao | { ok: false, erro: ErroInterpretacao }}
 */
export function quantizar(notas, opcoes) {
    const forca = opcoes.forca ?? 1;
    if (typeof forca !== 'number' || !(forca >= 0 && forca <= 1)) return falha(K.OPCAO_INVALIDA, 'forca', 'forca deve estar entre 0 e 1.');
    const modo = opcoes.quantizar ?? 'inicio';
    if (!['inicio', 'fim', 'ambos'].includes(modo)) return falha(K.OPCAO_INVALIDA, 'quantizar', "quantizar deve ser 'inicio', 'fim' ou 'ambos'.");
    const esc = escopo(notas, opcoes.ids);
    if (!esc.ok) return esc;
    /** @type {(f: number) => number} */
    let alvoDe;
    try { alvoDe = criarGrade(opcoes.grade); } catch (e) {
        if (e instanceof RangeError) return falha(K.GRADE_INVALIDA, 'grade', e.message);
        throw e;
    }
    /** @param {number} f */
    const mover = (f) => arredondar(f + forca * (alvoDe(f) - f));
    /** @type {Array<{ id: string, delta: number }>} */ const dInicio = [];
    /** @type {Array<{ id: string, delta: number }>} */ const dDur = [];
    /** @type {Set<string>} */ const afetadas = new Set();
    /** @type {AvisoInterpretacao[]} */ const avisos = [];
    if (forca > 0) {
        for (const n of esc.alvos) {
            const fim = n.startFrame + n.durationFrames;
            let s = n.startFrame;
            let e = fim;
            if (modo === 'inicio') { s = mover(n.startFrame); e = s + n.durationFrames; }
            else if (modo === 'fim') e = mover(fim);
            else { s = mover(n.startFrame); e = mover(fim); }
            if (s < 0) return falha(K.ANTES_DA_ORIGEM, `notas[${n.id}]`, `A grade levaria a nota "${n.id}" para o quadro ${s}, antes de 0; escolha outra origem de grade.`);
            if (e <= s) {
                avisos.push({ codigo: K.DURACAO_MINIMA, id: n.id, mensagem: `A nota "${n.id}" ficaria com duração < 1 quadro; mantida com 1 quadro.` });
                e = s + 1;
            }
            if (s !== n.startFrame) { dInicio.push({ id: n.id, delta: s - n.startFrame }); afetadas.add(n.id); }
            if (e - s !== n.durationFrames) { dDur.push({ id: n.id, delta: e - s - n.durationFrames }); afetadas.add(n.id); }
        }
    }
    /** @type {ComandoNotas[]} */
    const comandos = [
        ...agruparPorDelta(dInicio).map((g) => cmd.mover(g.ids, { deltaFrames: g.delta })),
        ...agruparPorDelta(dDur).map((g) => cmd.editar(g.ids, { deltaDurationFrames: g.delta })),
    ];
    return resultado([...afetadas], comandos, [], avisos);
}

// ---------- Notas curtas ----------

/**
 * Remove notas com duração MENOR que `limiarFrames`. As removidas são listadas (não ficam ocultas).
 * Limiar 0 (ou omitido) não remove nada.
 * @param {ReadonlyArray<Nota>} notas
 * @param {{ ids?: string[], limiarFrames?: number }} [opcoes]
 */
export function filtrarNotasCurtas(notas, opcoes = {}) {
    const limiar = opcoes.limiarFrames ?? 0;
    if (!inteiro(limiar) || limiar < 0) return falha(K.OPCAO_INVALIDA, 'limiarFrames', 'limiarFrames deve ser um inteiro >= 0.');
    const esc = escopo(notas, opcoes.ids);
    if (!esc.ok) return esc;
    const curtas = esc.alvos.filter((n) => n.durationFrames < limiar);
    const removidas = curtas.map((n) => ({ id: n.id, motivo: `duração ${n.durationFrames} < limiar ${limiar} quadros` }));
    return resultado(curtas.map((n) => n.id), curtas.length ? [cmd.apagar(curtas.map((n) => n.id))] : [], removidas);
}

// ---------- Legato ----------

/**
 * Estende cada nota selecionada até a próxima nota da mesma voz menos `gapFrames`. A voz é o canal (padrão) ou
 * canal+altura. A "próxima" é o próximo início ESTRITAMENTE posterior entre todas as notas da voz (selecionadas ou
 * não), então acordes se estendem juntos até o próximo ataque. Só estende: notas que já alcançam o ponto, notas
 * sem próxima e notas cujo gap zeraria a duração ficam como estão. `maxExtensaoFrames` poupa pausas longas (as
 * poupadas saem em `avisos`).
 * @param {ReadonlyArray<Nota>} notas
 * @param {{ ids?: string[], gapFrames?: number, voz?: 'canal' | 'canal-altura', maxExtensaoFrames?: number }} [opcoes]
 */
export function legato(notas, opcoes = {}) {
    const gap = opcoes.gapFrames ?? 0;
    if (!inteiro(gap) || gap < 0) return falha(K.OPCAO_INVALIDA, 'gapFrames', 'gapFrames deve ser um inteiro >= 0.');
    const max = opcoes.maxExtensaoFrames;
    if (max !== undefined && (!inteiro(max) || max < 0)) return falha(K.OPCAO_INVALIDA, 'maxExtensaoFrames', 'maxExtensaoFrames deve ser um inteiro >= 0.');
    const esc = escopo(notas, opcoes.ids);
    if (!esc.ok) return esc;
    /** @param {Nota} n */
    const chave = (n) => (opcoes.voz === 'canal-altura' ? `${n.channel}:${n.pitch}` : `${n.channel}`);
    /** @type {Map<string, number[]>} */
    const inicios = new Map();
    for (const n of notas) {
        const l = inicios.get(chave(n));
        if (l) l.push(n.startFrame); else inicios.set(chave(n), [n.startFrame]);
    }
    for (const l of inicios.values()) l.sort((a, b) => a - b);
    /** @type {Array<{ id: string, delta: number }>} */ const deltas = [];
    /** @type {AvisoInterpretacao[]} */ const avisos = [];
    for (const n of esc.alvos) {
        const lista = /** @type {number[]} */ (inicios.get(chave(n)));
        const proximo = lista.find((s) => s > n.startFrame);
        if (proximo === undefined) continue;
        const novoFim = proximo - gap;
        const fim = n.startFrame + n.durationFrames;
        if (novoFim <= fim || novoFim <= n.startFrame) continue;
        if (max !== undefined && novoFim - fim > max) {
            avisos.push({ codigo: K.FORA_DA_FAIXA, id: n.id, mensagem: `A nota "${n.id}" não foi estendida: a pausa de ${novoFim - fim} quadros excede o máximo (${max}).` });
            continue;
        }
        deltas.push({ id: n.id, delta: novoFim - fim });
    }
    return resultado(deltas.map((d) => d.id), agruparPorDelta(deltas).map((g) => cmd.editar(g.ids, { deltaDurationFrames: g.delta })), [], avisos);
}

// ---------- Pedal (CC64) ----------

/** @param {Controle} c */
const ehPedal = (c) => c.type === 'controle' && c.controller === CC_PEDAL_SUSTAIN;

/**
 * Gera pedal por janelas fixas: para cada janela `[origem + k×periodo, +periodo)` do canal com pelo menos um
 * ataque selecionado, cria CC64=127 no início e CC64=0 em `fim da janela − liberarAntesFrames`. Só adiciona;
 * não remove pedal existente (use `removerPedal`). Ataques antes de `origemFrames` geram aviso e são ignorados.
 * @param {ReadonlyArray<Nota>} notas
 * @param {{ ids?: string[], channel: number, periodoFrames: number, origemFrames?: number, liberarAntesFrames?: number }} opcoes
 */
export function gerarPedal(notas, opcoes) {
    const { channel, periodoFrames: p } = opcoes;
    const origem = opcoes.origemFrames ?? 0;
    const lib = opcoes.liberarAntesFrames ?? 1;
    if (!inteiro(channel) || channel < 0 || channel > 15) return falha(K.OPCAO_INVALIDA, 'channel', 'channel deve ser 0-15.');
    if (!inteiro(p) || p < 2 || !inteiro(origem) || origem < 0 || !inteiro(lib) || lib < 0 || lib >= p) return falha(K.OPCAO_INVALIDA, 'periodoFrames', 'periodoFrames >= 2, origemFrames >= 0 e 0 <= liberarAntesFrames < periodoFrames.');
    const esc = escopo(notas, opcoes.ids);
    if (!esc.ok) return esc;
    /** @type {AvisoInterpretacao[]} */ const avisos = [];
    /** @type {Set<number>} */ const janelas = new Set();
    for (const n of esc.alvos) {
        if (n.channel !== channel) continue;
        if (n.startFrame < origem) { avisos.push({ codigo: K.ANTES_DA_ORIGEM, id: n.id, mensagem: `A nota "${n.id}" começa antes da origem do pedal (${origem}); ignorada.` }); continue; }
        janelas.add(Math.floor((n.startFrame - origem) / p));
    }
    /** @type {Array<Omit<Controle, 'id'>>} */
    const novos = [];
    for (const w of [...janelas].sort((a, b) => a - b)) {
        const ini = origem + w * p;
        novos.push({ type: 'controle', controller: CC_PEDAL_SUSTAIN, frame: ini, channel, value: 127 });
        novos.push({ type: 'controle', controller: CC_PEDAL_SUSTAIN, frame: ini + p - lib, channel, value: 0 });
    }
    return resultado([], novos.length ? [cmd.adicionarControles(novos)] : [], [], avisos);
}

/**
 * Remove controles CC64 (opcionalmente de um canal e de `[startFrame, endFrame)`), listando-os.
 * @param {ReadonlyArray<Controle>} controles
 * @param {{ channel?: number, startFrame?: number, endFrame?: number }} [opcoes]
 * @returns {ResultadoTransformacao & { controlesRemovidos: string[] }}
 */
export function removerPedal(controles, opcoes = {}) {
    const ini = opcoes.startFrame ?? -Infinity;
    const fim = opcoes.endFrame ?? Infinity;
    const ids = controles.filter((c) => ehPedal(c) && (opcoes.channel === undefined || c.channel === opcoes.channel) && c.frame >= ini && c.frame < fim).map((c) => c.id);
    return { ...resultado([], ids.length ? [cmd.removerControles(ids)] : []), controlesRemovidos: ids };
}

/**
 * "Achata" o pedal em durações: cada nota cujo fim cai com o pedal pressionado (CC64 >= 64) vai até o momento em
 * que o pedal sobe. Pedal que nunca sobe não estende nada (aviso `PEDAL_SEM_LIBERACAO`). Com `removerPedal: true`
 * (só sem `ids`, para não mudar o som das notas fora da seleção), também remove os CC64 dos canais considerados.
 * @param {ReadonlyArray<Nota>} notas
 * @param {ReadonlyArray<Controle>} controles
 * @param {{ ids?: string[], channel?: number, removerPedal?: boolean }} [opcoes]
 */
export function achatarPedal(notas, controles, opcoes = {}) {
    if (opcoes.removerPedal && opcoes.ids !== undefined) return falha(K.OPCAO_INVALIDA, 'removerPedal', 'removerPedal só vale sem seleção; para uma faixa use removerPedal() com startFrame/endFrame.');
    const esc = escopo(notas, opcoes.ids);
    if (!esc.ok) return esc;
    /** @type {Map<number, Array<{ down: number, up: number }>>} */
    const intervalos = new Map();
    /** @type {AvisoInterpretacao[]} */ const avisos = [];
    const pedais = controles.filter((c) => ehPedal(c) && (opcoes.channel === undefined || c.channel === opcoes.channel))
        .map((c, i) => ({ c, i })).sort((a, b) => a.c.frame - b.c.frame || a.i - b.i).map((x) => x.c);
    /** @type {Map<number, number>} */ const aberto = new Map();
    for (const c of pedais) {
        const lista = intervalos.get(c.channel) ?? [];
        intervalos.set(c.channel, lista);
        if (c.value >= 64) { if (!aberto.has(c.channel)) aberto.set(c.channel, c.frame); }
        else if (aberto.has(c.channel)) { lista.push({ down: /** @type {number} */ (aberto.get(c.channel)), up: c.frame }); aberto.delete(c.channel); }
    }
    for (const [ch, down] of aberto) {
        (intervalos.get(ch) ?? []).push({ down, up: Infinity });
        avisos.push({ codigo: K.PEDAL_SEM_LIBERACAO, mensagem: `O pedal do canal ${ch} desce no quadro ${down} e nunca sobe; nada foi estendido por ele.` });
    }
    /** @type {Array<{ id: string, delta: number }>} */ const deltas = [];
    for (const n of esc.alvos) {
        const fim = n.startFrame + n.durationFrames;
        const iv = (intervalos.get(n.channel) ?? []).find((x) => x.down <= fim && fim < x.up && x.up !== Infinity);
        if (iv) deltas.push({ id: n.id, delta: iv.up - fim });
    }
    /** @type {ComandoNotas[]} */
    const comandos = agruparPorDelta(deltas).map((g) => cmd.editar(g.ids, { deltaDurationFrames: g.delta }));
    /** @type {string[]} */ let removidos = [];
    if (opcoes.removerPedal) {
        removidos = pedais.map((c) => c.id);
        if (removidos.length) comandos.push(cmd.removerControles(removidos));
    }
    return { ...resultado(deltas.map((d) => d.id), comandos, [], avisos), controlesRemovidos: removidos };
}

// ---------- Dinâmica ----------

/**
 * Transforma velocidades: `v1 = centro + (v − centro) × razao` (compressão/expansão em torno de `centro`),
 * depois `v2 = v1 × escala + offset`, arredondado. Resultado fora de 1-127: com `limite: 'recusar'` (padrão) a
 * transformação falha listando as notas (`erro.mensagem` e `ids`); com `limite: 'clamp'` o valor é limitado e as
 * notas vão em `limitadas` (`desejado` e `aplicado`) e em `avisos`. Parâmetros neutros não geram comandos.
 * @param {ReadonlyArray<Nota>} notas
 * @param {{ ids?: string[], escala?: number, offset?: number, compressao?: { centro: number, razao: number }, limite?: 'recusar' | 'clamp' }} [opcoes]
 * @returns {(ResultadoTransformacao & { limitadas: Array<{ id: string, desejado: number, aplicado: number }> }) | { ok: false, erro: ErroInterpretacao, ids?: string[] }}
 */
export function transformarDinamica(notas, opcoes = {}) {
    const escala = opcoes.escala ?? 1;
    const offset = opcoes.offset ?? 0;
    const comp = opcoes.compressao;
    if (typeof escala !== 'number' || !Number.isFinite(escala) || escala < 0 || typeof offset !== 'number' || !Number.isFinite(offset)) return falha(K.OPCAO_INVALIDA, 'escala', 'escala deve ser um número >= 0 e offset um número finito.');
    if (comp && (!Number.isFinite(comp.centro) || !Number.isFinite(comp.razao) || comp.razao < 0)) return falha(K.OPCAO_INVALIDA, 'compressao', 'compressao exige centro e razao >= 0 finitos.');
    const limite = opcoes.limite ?? 'recusar';
    if (limite !== 'recusar' && limite !== 'clamp') return falha(K.OPCAO_INVALIDA, 'limite', "limite deve ser 'recusar' ou 'clamp'.");
    const esc = escopo(notas, opcoes.ids);
    if (!esc.ok) return esc;
    /** @type {Map<number, string[]>} */ const porValor = new Map();
    /** @type {Array<{ id: string, desejado: number, aplicado: number }>} */ const limitadas = [];
    /** @type {string[]} */ const afetadas = [];
    for (const n of esc.alvos) {
        const v1 = comp ? comp.centro + (n.velocity - comp.centro) * comp.razao : n.velocity;
        const desejado = arredondar(v1 * escala + offset);
        const aplicado = Math.min(127, Math.max(1, desejado));
        if (aplicado !== desejado) limitadas.push({ id: n.id, desejado, aplicado });
        if (aplicado === n.velocity) continue;
        afetadas.push(n.id);
        const l = porValor.get(aplicado);
        if (l) l.push(n.id); else porValor.set(aplicado, [n.id]);
    }
    if (limitadas.length && limite === 'recusar') {
        const ids = limitadas.map((l) => l.id);
        return { ok: false, erro: { codigo: K.LIMITADA, caminho: 'velocity', mensagem: `${ids.length} nota(s) sairiam de 1-127 (${limitadas.map((l) => `${l.id}: ${l.desejado}`).join(', ')}); ajuste os parâmetros ou use limite: 'clamp'.` }, ids };
    }
    const avisos = limitadas.map((l) => ({ codigo: K.LIMITADA, id: l.id, mensagem: `Velocidade de "${l.id}" limitada de ${l.desejado} para ${l.aplicado}.` }));
    const comandos = [...porValor].map(([velocity, ids]) => cmd.editar(ids, { velocity }));
    return { ...resultado(afetadas, comandos, [], avisos), limitadas };
}

// ---------- Perfil monofônico ----------

/**
 * Grupos de notas que soam juntas (acordes/sobreposições) entre as selecionadas. Dentro de cada canal (padrão) ou
 * globalmente, notas cujos intervalos se sobrepõem em mais de `toleranciaFrames` ficam no mesmo grupo
 * (encadeamento: uma nota que cruza duas outras junta as três). Só grupos com 2+ notas são devolvidos.
 * @param {ReadonlyArray<Nota>} notas
 * @param {{ ids?: string[], voz?: 'canal' | 'global', toleranciaFrames?: number }} [opcoes]
 * @returns {{ ok: true, acordes: Array<{ ids: string[], startFrame: number, endFrame: number, channel: number | null }> } | { ok: false, erro: ErroInterpretacao }}
 */
export function analisarMonofonia(notas, opcoes = {}) {
    const tol = opcoes.toleranciaFrames ?? 0;
    if (!inteiro(tol) || tol < 0) return falha(K.OPCAO_INVALIDA, 'toleranciaFrames', 'toleranciaFrames deve ser um inteiro >= 0.');
    const esc = escopo(notas, opcoes.ids);
    if (!esc.ok) return esc;
    /** @type {Map<number, Nota[]>} */ const vozes = new Map();
    for (const n of esc.alvos) {
        const k = opcoes.voz === 'global' ? -1 : n.channel;
        const l = vozes.get(k);
        if (l) l.push(n); else vozes.set(k, [n]);
    }
    /** @type {Array<{ ids: string[], startFrame: number, endFrame: number, channel: number | null }>} */
    const acordes = [];
    for (const [k, lista] of [...vozes].sort((a, b) => a[0] - b[0])) {
        const ord = lista.map((n, i) => ({ n, i })).sort((a, b) => a.n.startFrame - b.n.startFrame || a.n.pitch - b.n.pitch || a.i - b.i).map((x) => x.n);
        /** @type {Nota[]} */ let atual = [];
        let fim = -Infinity;
        const fechar = () => {
            if (atual.length > 1) acordes.push({ ids: atual.map((n) => n.id), startFrame: atual[0].startFrame, endFrame: fim, channel: k === -1 ? null : k });
        };
        for (const n of ord) {
            if (atual.length && n.startFrame < fim - tol) { atual.push(n); fim = Math.max(fim, n.startFrame + n.durationFrames); }
            else { fechar(); atual = [n]; fim = n.startFrame + n.durationFrames; }
        }
        fechar();
    }
    return { ok: true, acordes: acordes.sort((a, b) => a.startFrame - b.startFrame) };
}

/**
 * Escolhe a voz principal de cada acorde (`aguda`, `grave` ou `forte`) e apaga as demais, listando-as em
 * `removidas` com o ID da nota mantida. Desempates: aguda = altura maior, depois velocidade maior; grave = altura
 * menor, depois velocidade maior; forte = velocidade maior, depois altura maior; por fim a ordem da lista.
 * Para preservar a original, use `criarCopiaMonofonica` (aplica numa cópia revisada).
 * @param {ReadonlyArray<Nota>} notas
 * @param {{ ids?: string[], criterio: 'aguda' | 'grave' | 'forte', voz?: 'canal' | 'global', toleranciaFrames?: number }} opcoes
 * @returns {(ResultadoTransformacao & { mantidas: string[] }) | { ok: false, erro: ErroInterpretacao }}
 */
export function escolherVozPrincipal(notas, opcoes) {
    if (!['aguda', 'grave', 'forte'].includes(opcoes.criterio)) return falha(K.OPCAO_INVALIDA, 'criterio', "criterio deve ser 'aguda', 'grave' ou 'forte'.");
    const a = analisarMonofonia(notas, opcoes);
    if (!a.ok) return a;
    const ordem = new Map(notas.map((n, i) => [n.id, i]));
    const porId = new Map(notas.map((n) => [n.id, n]));
    /** @type {NotaRemovida[]} */ const removidas = [];
    /** @type {string[]} */ const mantidas = [];
    for (const ac of a.acordes) {
        const membros = ac.ids.map((id) => /** @type {Nota} */ (porId.get(id)));
        membros.sort((x, y) => {
            const cmpP = opcoes.criterio === 'grave' ? x.pitch - y.pitch : y.pitch - x.pitch;
            const cmpV = y.velocity - x.velocity;
            const primeiro = opcoes.criterio === 'forte' ? cmpV || cmpP : cmpP || cmpV;
            return primeiro || /** @type {number} */ (ordem.get(x.id)) - /** @type {number} */ (ordem.get(y.id));
        });
        mantidas.push(membros[0].id);
        for (const m of membros.slice(1)) removidas.push({ id: m.id, motivo: `acorde: mantida "${membros[0].id}" (voz ${opcoes.criterio})` });
    }
    return { ...resultado(removidas.map((r) => r.id), removidas.length ? [cmd.apagar(removidas.map((r) => r.id))] : [], removidas), mantidas };
}

// ---------- Aplicação ----------

/**
 * Grava o resultado de uma transformação como UMA entrada de histórico (`direta`/`inversa`). Comandos vazios
 * (transformação neutra) devolvem o documento original com `vazio: true` e sem comandos. Partitura inferida bruta
 * é recusada (crie uma revisão manual).
 * @param {any} documento
 * @param {string} scoreId
 * @param {ResultadoTransformacao} transformacao
 * @param {import('./notas-comandos.mjs').OpcoesComandoNotas} [opcoes]
 */
export function aplicarInterpretacao(documento, scoreId, transformacao, opcoes = {}) {
    if (transformacao.comandos.length === 0) return /** @type {const} */ ({ ok: true, vazio: true, documento });
    const r = aplicarComandosNotas(documento, scoreId, transformacao.comandos, opcoes);
    return r.ok ? { ...r, vazio: false } : r;
}

/**
 * Cria uma cópia (revisão manual) da partitura e reduz os acordes a uma voz nela, preservando a original.
 * Devolve `direta`/`inversa` que cobrem os dois passos (uma só entrada de histórico).
 * @param {any} documento
 * @param {string} scoreId
 * @param {{ criterio: 'aguda' | 'grave' | 'forte', ids?: string[], voz?: 'canal' | 'global', toleranciaFrames?: number, id?: string, gerarId?: (prefixo?: string) => string }} opcoes
 */
export function criarCopiaMonofonica(documento, scoreId, opcoes) {
    const base = documento?.extensions?.instrumentos?.data?.scores?.find((/** @type {any} */ p) => p.id === scoreId);
    if (!base) return falha(CODIGOS_COMANDO_NOTAS.NOTA_INEXISTENTE, 'scoreId', `Partitura inexistente: "${scoreId}".`);
    const escolha = escolherVozPrincipal(base.notes, opcoes);
    if (!escolha.ok) return escolha;
    const copia = criarRevisaoManual(documento, scoreId, { id: opcoes.id, gerarId: opcoes.gerarId });
    if (!copia.ok) return copia;
    if (escolha.comandos.length === 0) return { ...copia, removidas: [], mantidas: escolha.mantidas, avisos: escolha.avisos };
    const r = aplicarComandosNotas(copia.documento, copia.scoreId, escolha.comandos, { gerarId: opcoes.gerarId });
    if (!r.ok) return r;
    return { ...r, inversa: copia.inversa, scoreId: copia.scoreId, removidas: escolha.removidas, mantidas: escolha.mantidas, avisos: escolha.avisos };
}
