// @ts-check
// Comandos de edição de notas (IN11a). Domínio puro, sem I/O, sem DOM.
//
// API para o piano roll (IN11b):
//   selecionarNotas(notas, criterio)            -> ids ordenados por (início, altura, id)   [puro, sem efeito]
//   encontrarDuplicatas(notas)                  -> grupos de ids de notas idênticas          [puro]
//   aplicarComandosAsNotas(notas, comandos, o)  -> { ok, notas, criadas, removidas, alteradas } | { ok:false, erro }
//                                                  Prévia pura (não mexe em documento nem em `notas`).
//   aplicarComandosNotas(documento, scoreId, comandos, o)
//                                               -> ResultadoRevisao de `revisoes.mjs`: `{ documento, direta, inversa,
//                                                  criadas, removidas, alteradas }`. UM lote = UMA transação = UMA
//                                                  entrada de histórico: passe `direta` a `historico.executar(...)`.
//   Atalhos de comando: cmd.adicionar/mover/transpor/apagar/dividir/unir/editar e, só para controles,
//   cmd.adicionarControles/removerControles (usados por interpretacao.mjs; controles só mudam com comando explícito).
//   Os controles da partitura entram na prévia por `opcoes.controles` e saem em `controles`.
//
// Regras:
// - O lote é validado inteiro antes de aplicar: o primeiro erro devolve `{ ok:false, erro }` com o caminho
//   `comandos[i]` e nada é aplicado (a entrada não é mutada). Cada comando enxerga o resultado dos anteriores.
// - NÃO há clamp silencioso: altura fora de 0-127, velocidade fora de 1-127, duração < 1 quadro, início < 0 ou
//   overflow de quadros são erros. Quem chama decide o limite (ex. o piano roll trava o gesto).
// - Controles só mudam pelos comandos `controle-*`. Partitura inferida bruta é imutável (erro `PARTITURA_BRUTA_IMUTAVEL`: crie uma revisão manual com
//   `criarRevisaoManual`). Notas tocadas por qualquer comando ficam `origin: 'manual'`; os IDs são preservados.
//   `confidence` (dado do modelo) é mantida em mover/transpor/editar/dividir e removida em `unir`, cuja nota
//   resultante não é uma estimativa do modelo. Controles só mudam pelos comandos `controle-*`.
// - Dividir: a metade esquerda mantém o ID original; a direita recebe um ID novo (`gerarId('nota')` se houver,
//   senão `<id>-d<k>` com o menor k livre). Unir: o resultado mantém o ID da nota mais cedo, a velocidade dela
//   e vai do menor início ao maior fim; só une mesma altura e canal, contíguas (`início <= fim corrente`) ou
//   sobrepostas. Alturas/canais diferentes são erro, salvo conversão explícita `converter: { pitch?, channel? }`
//   (aplicada a todas antes de unir). Unir precisa de pelo menos 2 notas.
// - Editar: valores absolutos (`velocity`, `durationFrames`, `channel`) ou relativos (`deltaVelocity`,
//   `deltaDurationFrames`), nunca os dois para o mesmo campo. O canal só tem forma absoluta (0-15).

import { clonarProjeto } from '../projeto.mjs';
import { CODIGOS_REVISAO, novoId, transacao } from './revisoes.mjs';

/**
 * @typedef {import('./documento.mjs').Nota} Nota
 * @typedef {{ codigo: string, caminho: string, mensagem: string }} ErroComandoNotas
 * @typedef {import('./documento.mjs').ControleTemporal} Controle
 * @typedef {{ gerarId?: (prefixo?: string) => string, controles?: ReadonlyArray<Controle> }} OpcoesComandoNotas
 */

/**
 * @typedef {{ tipo: 'adicionar', notas: Array<Omit<Nota, 'id' | 'origin'> & { id?: string }> }
 *   | { tipo: 'mover', ids: string[], deltaFrames?: number, deltaPitch?: number }
 *   | { tipo: 'transpor', ids: string[], semitons: number }
 *   | { tipo: 'apagar', ids: string[] }
 *   | { tipo: 'dividir', id: string, frame: number }
 *   | { tipo: 'unir', ids: string[], converter?: { pitch?: number, channel?: number } }
 *   | { tipo: 'editar', ids: string[], velocity?: number, durationFrames?: number, channel?: number, deltaVelocity?: number, deltaDurationFrames?: number }
 *   | { tipo: 'controle-adicionar', controles: Array<Omit<Controle, 'id'> & { id?: string }> }
 *   | { tipo: 'controle-remover', ids: string[] }} ComandoNotas
 */

export const CODIGOS_COMANDO_NOTAS = Object.freeze({
    COMANDO_INVALIDO: 'COMANDO_INVALIDO',
    SELECAO_VAZIA: 'SELECAO_VAZIA',
    NOTA_INEXISTENTE: 'NOTA_INEXISTENTE',
    ID_DUPLICADO: 'ID_DUPLICADO',
    QUADRO_INVALIDO: 'QUADRO_INVALIDO',
    DURACAO_INVALIDA: 'DURACAO_INVALIDA',
    ALTURA_FORA_DA_FAIXA: 'ALTURA_FORA_DA_FAIXA',
    VELOCIDADE_FORA_DA_FAIXA: 'VELOCIDADE_FORA_DA_FAIXA',
    CANAL_INVALIDO: 'CANAL_INVALIDO',
    DIVISAO_FORA_DA_NOTA: 'DIVISAO_FORA_DA_NOTA',
    UNIAO_INCOMPATIVEL: 'UNIAO_INCOMPATIVEL',
    UNIAO_COM_LACUNA: 'UNIAO_COM_LACUNA',
    CONTROLE_INVALIDO: 'CONTROLE_INVALIDO',
    CONTROLE_INEXISTENTE: 'CONTROLE_INEXISTENTE',
});

const C = CODIGOS_COMANDO_NOTAS;

/** Construtores de comando (conveniência; os comandos são objetos simples e serializáveis). */
export const cmd = Object.freeze({
    /** @param {Array<Omit<Nota, 'id' | 'origin'> & { id?: string }>} notas @returns {ComandoNotas} */
    adicionar: (notas) => ({ tipo: 'adicionar', notas }),
    /** @param {string[]} ids @param {{ deltaFrames?: number, deltaPitch?: number }} delta @returns {ComandoNotas} */
    mover: (ids, delta) => ({ tipo: 'mover', ids, ...delta }),
    /** @param {string[]} ids @param {number} semitons @returns {ComandoNotas} */
    transpor: (ids, semitons) => ({ tipo: 'transpor', ids, semitons }),
    /** @param {string[]} ids @returns {ComandoNotas} */
    apagar: (ids) => ({ tipo: 'apagar', ids }),
    /** @param {string} id @param {number} frame @returns {ComandoNotas} */
    dividir: (id, frame) => ({ tipo: 'dividir', id, frame }),
    /** @param {string[]} ids @param {{ pitch?: number, channel?: number }} [converter] @returns {ComandoNotas} */
    unir: (ids, converter) => ({ tipo: 'unir', ids, ...(converter ? { converter } : {}) }),
    /** @param {string[]} ids @param {Omit<Extract<ComandoNotas, { tipo: 'editar' }>, 'tipo' | 'ids'>} campos @returns {ComandoNotas} */
    editar: (ids, campos) => ({ tipo: 'editar', ids, ...campos }),
    /** @param {Array<Omit<Controle, 'id'> & { id?: string }>} controles @returns {ComandoNotas} */
    adicionarControles: (controles) => ({ tipo: 'controle-adicionar', controles }),
    /** @param {string[]} ids @returns {ComandoNotas} */
    removerControles: (ids) => ({ tipo: 'controle-remover', ids }),
});

const TIPOS_CONTROLE = ['pitch-bend', 'controle', 'pressao-canal', 'programa'];

/**
 * @param {Controle} k
 * @returns {{ codigo: string, mensagem: string } | null}
 */
function validarControle(k) {
    if (!TIPOS_CONTROLE.includes(k.type)) return { codigo: C.CONTROLE_INVALIDO, mensagem: `Tipo de controle inválido: "${k.type}".` };
    if (!inteiroEm(k.frame, 0, Number.MAX_SAFE_INTEGER)) return { codigo: C.QUADRO_INVALIDO, mensagem: `Quadro inválido (${k.frame}) no controle "${k.id}".` };
    if (!inteiroEm(k.channel, 0, 15)) return { codigo: C.CANAL_INVALIDO, mensagem: `Canal ${k.channel} do controle "${k.id}" fora de 0-15.` };
    const [min, max] = k.type === 'pitch-bend' ? [-8192, 8191] : [0, 127];
    if (!inteiroEm(k.value, min, max)) return { codigo: C.CONTROLE_INVALIDO, mensagem: `Valor ${k.value} do controle "${k.id}" fora de ${min}..${max}.` };
    if (k.type === 'controle' && !inteiroEm(k.controller, 0, 127)) return { codigo: C.CONTROLE_INVALIDO, mensagem: `controller do controle "${k.id}" deve ser 0-127.` };
    return null;
}

/** @param {unknown} v @param {number} min @param {number} max */
const inteiroEm = (v, min, max) => typeof v === 'number' && Number.isSafeInteger(v) && v >= min && v <= max;

// ---------- Seleção e duplicatas (puras) ----------

/**
 * Seleciona notas por critério (todos os critérios presentes valem em conjunto). Devolve IDs ordenados por
 * (início, altura, id). Não altera nada.
 * - `ids`: restringe a esses IDs. `pitchMin`/`pitchMax`: faixa de altura inclusiva. `channel`: canal.
 * - `velocityMin`/`velocityMax`: faixa de velocidade inclusiva.
 * - `startFrame`/`endFrame`: intervalo `[start, end)` de tempo; `modo`: `sobrepoe` (padrão), `dentro` (nota
 *   inteira no intervalo) ou `inicio` (o ataque cai no intervalo).
 * @param {ReadonlyArray<Nota>} notas
 * @param {{ ids?: string[], pitchMin?: number, pitchMax?: number, channel?: number, velocityMin?: number, velocityMax?: number, startFrame?: number, endFrame?: number, modo?: 'sobrepoe' | 'dentro' | 'inicio' }} [criterio]
 * @returns {string[]}
 */
export function selecionarNotas(notas, criterio = {}) {
    const ids = criterio.ids ? new Set(criterio.ids) : null;
    const ini = criterio.startFrame ?? -Infinity;
    const fim = criterio.endFrame ?? Infinity;
    const modo = criterio.modo ?? 'sobrepoe';
    return notas
        .filter((n) => {
            if (ids && !ids.has(n.id)) return false;
            if (criterio.pitchMin !== undefined && n.pitch < criterio.pitchMin) return false;
            if (criterio.pitchMax !== undefined && n.pitch > criterio.pitchMax) return false;
            if (criterio.channel !== undefined && n.channel !== criterio.channel) return false;
            if (criterio.velocityMin !== undefined && n.velocity < criterio.velocityMin) return false;
            if (criterio.velocityMax !== undefined && n.velocity > criterio.velocityMax) return false;
            const fimNota = n.startFrame + n.durationFrames;
            if (modo === 'dentro') return n.startFrame >= ini && fimNota <= fim;
            if (modo === 'inicio') return n.startFrame >= ini && n.startFrame < fim;
            return n.startFrame < fim && fimNota > ini;
        })
        .sort((a, b) => a.startFrame - b.startFrame || a.pitch - b.pitch || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
        .map((n) => n.id);
}

/**
 * Grupos de notas idênticas (mesmo início, duração, altura e canal). Cada grupo traz os IDs na ordem da lista.
 * @param {ReadonlyArray<Nota>} notas
 * @returns {string[][]}
 */
export function encontrarDuplicatas(notas) {
    /** @type {Map<string, string[]>} */
    const grupos = new Map();
    for (const n of notas) {
        const k = `${n.startFrame}:${n.durationFrames}:${n.pitch}:${n.channel}`;
        const g = grupos.get(k);
        if (g) g.push(n.id); else grupos.set(k, [n.id]);
    }
    return [...grupos.values()].filter((g) => g.length > 1);
}

// ---------- Núcleo puro ----------

/**
 * Valida os campos de uma nota; devolve a mensagem de erro ou null.
 * @param {Nota} n
 * @returns {{ codigo: string, mensagem: string } | null}
 */
function validarNota(n) {
    if (!inteiroEm(n.startFrame, 0, Number.MAX_SAFE_INTEGER)) return { codigo: C.QUADRO_INVALIDO, mensagem: `Início inválido (${n.startFrame}) na nota "${n.id}": deve ser um inteiro >= 0.` };
    if (!inteiroEm(n.durationFrames, 1, Number.MAX_SAFE_INTEGER)) return { codigo: C.DURACAO_INVALIDA, mensagem: `Duração inválida (${n.durationFrames}) na nota "${n.id}": deve ser um inteiro >= 1 quadro.` };
    if (!Number.isSafeInteger(n.startFrame + n.durationFrames)) return { codigo: C.QUADRO_INVALIDO, mensagem: `A nota "${n.id}" excede o maior inteiro seguro em quadros.` };
    if (!inteiroEm(n.pitch, 0, 127)) return { codigo: C.ALTURA_FORA_DA_FAIXA, mensagem: `Altura ${n.pitch} da nota "${n.id}" fora de 0-127.` };
    if (!inteiroEm(n.velocity, 1, 127)) return { codigo: C.VELOCIDADE_FORA_DA_FAIXA, mensagem: `Velocidade ${n.velocity} da nota "${n.id}" fora de 1-127.` };
    if (!inteiroEm(n.channel, 0, 15)) return { codigo: C.CANAL_INVALIDO, mensagem: `Canal ${n.channel} da nota "${n.id}" fora de 0-15.` };
    return null;
}

/**
 * Aplica um lote de comandos a uma lista de notas, sem mutar a entrada.
 * @param {ReadonlyArray<Nota>} notasEntrada
 * @param {ComandoNotas[]} comandos
 * @param {OpcoesComandoNotas} [opcoes]
 * @returns {{ ok: true, notas: Nota[], controles: Controle[], criadas: string[], removidas: string[], alteradas: string[], controlesCriados: string[], controlesRemovidos: string[] } | { ok: false, erro: ErroComandoNotas }}
 */
export function aplicarComandosAsNotas(notasEntrada, comandos, opcoes = {}) {
    if (!Array.isArray(comandos) || comandos.length === 0) return { ok: false, erro: { codigo: C.COMANDO_INVALIDO, caminho: 'comandos', mensagem: 'O lote deve ter pelo menos um comando.' } };
    /** @type {Nota[]} */
    let notas = clonarProjeto([...notasEntrada]);
    /** @type {Controle[]} */
    let controles = clonarProjeto([...(opcoes.controles ?? [])]);

    for (const [i, c] of comandos.entries()) {
        const caminho = `comandos[${i}]`;
        /** @param {string} codigo @param {string} mensagem @returns {{ ok: false, erro: ErroComandoNotas }} */
        const erro = (codigo, mensagem) => ({ ok: false, erro: { codigo, caminho, mensagem } });
        const porId = new Map(notas.map((n) => [n.id, n]));
        /** @param {unknown} ids @returns {Nota[] | { ok: false, erro: ErroComandoNotas }} */
        const resolver = (ids) => {
            if (!Array.isArray(ids) || ids.length === 0) return erro(C.SELECAO_VAZIA, 'O comando precisa de pelo menos um ID de nota.');
            const vistos = [...new Set(ids)];
            const alvos = [];
            for (const id of vistos) {
                const n = porId.get(id);
                if (!n) return erro(C.NOTA_INEXISTENTE, `Nota inexistente: "${id}".`);
                alvos.push(n);
            }
            return alvos;
        };
        /** @param {Nota[]} alvos @returns {{ ok: false, erro: ErroComandoNotas } | null} */
        const validarAlvos = (alvos) => {
            for (const n of alvos) {
                const v = validarNota(n);
                if (v) return erro(v.codigo, v.mensagem);
            }
            return null;
        };
        const usados = () => new Set(notas.map((n) => n.id));
        /** @param {string} base */
        const idDerivado = (base) => {
            const u = usados();
            if (opcoes.gerarId) return novoId(opcoes, 'nota', u);
            for (let k = 1; ; k += 1) if (!u.has(`${base}-d${k}`)) return `${base}-d${k}`;
        };

        switch (c?.tipo) {
            case 'adicionar': {
                if (!Array.isArray(c.notas) || c.notas.length === 0) return erro(C.SELECAO_VAZIA, 'adicionar precisa de pelo menos uma nota.');
                const u = usados();
                for (const [k, n] of c.notas.entries()) {
                    if (n.id !== undefined && u.has(n.id)) return erro(C.ID_DUPLICADO, `Já existe a nota "${n.id}".`);
                    let id = n.id;
                    if (id === undefined) {
                        if (opcoes.gerarId) id = novoId(opcoes, 'nota', u);
                        else { let j = u.size + 1; while (u.has(`nota-${j}`)) j += 1; id = `nota-${j}`; }
                    }
                    u.add(id);
                    /** @type {Nota} */
                    const nova = { ...clonarProjeto(n), id, origin: 'manual' };
                    const v = validarNota(nova);
                    if (v) return erro(v.codigo, `notas[${k}]: ${v.mensagem}`);
                    notas.push(nova);
                }
                break;
            }
            case 'mover':
            case 'transpor': {
                const alvos = resolver(c.ids);
                if (!Array.isArray(alvos)) return alvos;
                const df = c.tipo === 'mover' ? (c.deltaFrames ?? 0) : 0;
                const dp = c.tipo === 'mover' ? (c.deltaPitch ?? 0) : c.semitons;
                if (!Number.isSafeInteger(df) || !Number.isSafeInteger(dp)) return erro(C.COMANDO_INVALIDO, 'Os deltas de mover/transpor devem ser inteiros.');
                for (const n of alvos) {
                    n.startFrame += df;
                    n.pitch += dp;
                    n.origin = 'manual';
                }
                const e = validarAlvos(alvos);
                if (e) return e;
                break;
            }
            case 'apagar': {
                const alvos = resolver(c.ids);
                if (!Array.isArray(alvos)) return alvos;
                const fora = new Set(alvos.map((n) => n.id));
                notas = notas.filter((n) => !fora.has(n.id));
                break;
            }
            case 'dividir': {
                const alvos = resolver([c.id]);
                if (!Array.isArray(alvos)) return alvos;
                const n = alvos[0];
                if (!Number.isSafeInteger(c.frame) || c.frame <= n.startFrame || c.frame >= n.startFrame + n.durationFrames) {
                    return erro(C.DIVISAO_FORA_DA_NOTA, `O quadro ${c.frame} não está estritamente dentro da nota "${n.id}" [${n.startFrame}, ${n.startFrame + n.durationFrames}).`);
                }
                const fim = n.startFrame + n.durationFrames;
                const direita = { ...clonarProjeto(n), id: idDerivado(n.id), startFrame: c.frame, durationFrames: fim - c.frame, origin: /** @type {const} */ ('manual') };
                n.durationFrames = c.frame - n.startFrame;
                n.origin = 'manual';
                notas.splice(notas.indexOf(n) + 1, 0, direita);
                break;
            }
            case 'unir': {
                const alvos = resolver(c.ids);
                if (!Array.isArray(alvos)) return alvos;
                if (alvos.length < 2) return erro(C.SELECAO_VAZIA, 'unir precisa de pelo menos 2 notas.');
                const conv = c.converter ?? {};
                for (const n of alvos) {
                    if (conv.pitch !== undefined) n.pitch = conv.pitch;
                    if (conv.channel !== undefined) n.channel = conv.channel;
                }
                const e = validarAlvos(alvos);
                if (e) return e;
                const ref = alvos[0];
                const diferente = alvos.find((n) => n.pitch !== ref.pitch || n.channel !== ref.channel);
                if (diferente) {
                    return erro(C.UNIAO_INCOMPATIVEL, `As notas "${ref.id}" (altura ${ref.pitch}, canal ${ref.channel}) e "${diferente.id}" (altura ${diferente.pitch}, canal ${diferente.channel}) não são compatíveis; use converter: { pitch, channel } para unir de forma explícita.`);
                }
                const ordem = [...alvos].sort((a, b) => a.startFrame - b.startFrame || notas.indexOf(a) - notas.indexOf(b));
                let fim = ordem[0].startFrame + ordem[0].durationFrames;
                for (const n of ordem.slice(1)) {
                    if (n.startFrame > fim) return erro(C.UNIAO_COM_LACUNA, `Há uma lacuna de ${n.startFrame - fim} quadros antes da nota "${n.id}"; só se unem notas contíguas ou sobrepostas.`);
                    fim = Math.max(fim, n.startFrame + n.durationFrames);
                }
                const primeira = ordem[0];
                primeira.durationFrames = fim - primeira.startFrame;
                primeira.origin = 'manual';
                delete primeira.confidence;
                const fora = new Set(ordem.slice(1).map((n) => n.id));
                notas = notas.filter((n) => !fora.has(n.id));
                break;
            }
            case 'editar': {
                const alvos = resolver(c.ids);
                if (!Array.isArray(alvos)) return alvos;
                if ((c.velocity !== undefined && c.deltaVelocity !== undefined) || (c.durationFrames !== undefined && c.deltaDurationFrames !== undefined)) {
                    return erro(C.COMANDO_INVALIDO, 'Use valor absoluto ou relativo para o mesmo campo, não os dois.');
                }
                if (c.velocity === undefined && c.deltaVelocity === undefined && c.durationFrames === undefined && c.deltaDurationFrames === undefined && c.channel === undefined) {
                    return erro(C.COMANDO_INVALIDO, 'editar precisa de velocity, durationFrames, channel ou um delta.');
                }
                for (const n of alvos) {
                    if (c.velocity !== undefined) n.velocity = c.velocity;
                    if (c.deltaVelocity !== undefined) n.velocity += c.deltaVelocity;
                    if (c.durationFrames !== undefined) n.durationFrames = c.durationFrames;
                    if (c.deltaDurationFrames !== undefined) n.durationFrames += c.deltaDurationFrames;
                    if (c.channel !== undefined) n.channel = c.channel;
                    n.origin = 'manual';
                }
                const e = validarAlvos(alvos);
                if (e) return e;
                break;
            }
            case 'controle-adicionar': {
                if (!Array.isArray(c.controles) || c.controles.length === 0) return erro(C.SELECAO_VAZIA, 'controle-adicionar precisa de pelo menos um controle.');
                const u = new Set(controles.map((k) => k.id));
                for (const [k, ctl] of c.controles.entries()) {
                    if (ctl.id !== undefined && u.has(ctl.id)) return erro(C.ID_DUPLICADO, `Já existe o controle "${ctl.id}".`);
                    let id = ctl.id;
                    if (id === undefined) {
                        if (opcoes.gerarId) id = novoId(opcoes, 'controle', u);
                        else { let j = u.size + 1; while (u.has(`ctl-${j}`)) j += 1; id = `ctl-${j}`; }
                    }
                    u.add(id);
                    const novo = { ...clonarProjeto(ctl), id };
                    const v = validarControle(novo);
                    if (v) return erro(v.codigo, `controles[${k}]: ${v.mensagem}`);
                    controles.push(novo);
                }
                break;
            }
            case 'controle-remover': {
                if (!Array.isArray(c.ids) || c.ids.length === 0) return erro(C.SELECAO_VAZIA, 'controle-remover precisa de pelo menos um ID.');
                const existentes = new Set(controles.map((k) => k.id));
                for (const id of c.ids) if (!existentes.has(id)) return erro(C.CONTROLE_INEXISTENTE, `Controle inexistente: "${id}".`);
                const fora = new Set(c.ids);
                controles = controles.filter((k) => !fora.has(k.id));
                break;
            }
            default:
                return erro(C.COMANDO_INVALIDO, `Comando de notas desconhecido: "${/** @type {any} */ (c)?.tipo}".`);
        }
    }

    const antes = new Map(notasEntrada.map((n) => [n.id, n]));
    const depois = new Map(notas.map((n) => [n.id, n]));
    const controlesAntes = new Set((opcoes.controles ?? []).map((k) => k.id));
    const controlesDepois = new Set(controles.map((k) => k.id));
    return {
        ok: true,
        notas,
        controles,
        controlesCriados: controles.filter((k) => !controlesAntes.has(k.id)).map((k) => k.id),
        controlesRemovidos: [...controlesAntes].filter((id) => !controlesDepois.has(id)),
        criadas: notas.filter((n) => !antes.has(n.id)).map((n) => n.id),
        removidas: notasEntrada.filter((n) => !depois.has(n.id)).map((n) => n.id),
        alteradas: notas.filter((n) => antes.has(n.id) && JSON.stringify(antes.get(n.id)) !== JSON.stringify(n)).map((n) => n.id),
    };
}

// ---------- Aplicação ao documento ----------

/**
 * Aplica um lote de comandos de notas a uma partitura do documento como UMA transação reversível.
 * Partitura inferida bruta é recusada; o documento de entrada não é mutado.
 * @param {any} documento
 * @param {string} scoreId
 * @param {ComandoNotas[]} comandos
 * @param {OpcoesComandoNotas} [opcoes]
 * @returns {import('./revisoes.mjs').ResultadoRevisao<{ criadas: string[], removidas: string[], alteradas: string[], controlesCriados: string[], controlesRemovidos: string[] }>}
 */
export function aplicarComandosNotas(documento, scoreId, comandos, opcoes = {}) {
    return transacao(documento, (dados) => {
        const partitura = dados.scores.find((p) => p.id === scoreId);
        if (!partitura) return { erro: { codigo: CODIGOS_REVISAO.INEXISTENTE, caminho: '$.scoreId', mensagem: `Partitura inexistente: "${scoreId}".` } };
        if (partitura.origin === 'inferida') {
            return { erro: { codigo: CODIGOS_REVISAO.PARTITURA_BRUTA_IMUTAVEL, caminho: '$.scoreId', mensagem: `A partitura "${scoreId}" é a inferência bruta e não pode ser editada; crie uma revisão manual (criarRevisaoManual) e edite-a.` } };
        }
        const r = aplicarComandosAsNotas(partitura.notes, comandos, { ...opcoes, controles: partitura.controls });
        if (!r.ok) return { erro: r.erro };
        partitura.notes = r.notas;
        partitura.controls = r.controles;
        return { criadas: r.criadas, removidas: r.removidas, alteradas: r.alteradas, controlesCriados: r.controlesCriados, controlesRemovidos: r.controlesRemovidos };
    });
}
