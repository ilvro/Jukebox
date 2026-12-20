// @ts-check
// Fábrica de nós dos efeitos de pista do Studio (ST10a). Recebe o contexto (real ou offline), entrada, saída
// e parâmetros; devolve os nós e `desconectar`. Não importa `mixing/`, singleton de áudio nem `HTMLAudioElement`:
// prévia e render montam exatamente os mesmos nós. Só cria o que o catálogo marca como `habilitado`.

import { CATALOGO_EFEITOS, efeitoHabilitado, resolverParametros } from './efeitos-catalogo.mjs';

/**
 * @typedef {{ ok: true, nos: any[], desconectar: () => void } | { ok: false, codigo: 'EFEITO_BLOQUEADO', mensagem: string }} ResultadoEfeito
 */

/** @param {any} no */
function desconectarNo(no) {
    try { no.disconnect(); } catch { /* já desconectado */ }
}

/**
 * @typedef {{ nos: any[], primeiros: any[] }} NosCriados `primeiros`: nós ligados direto à entrada.
 * @typedef {{ contexto: any, entrada: any, saida: any, parametros: Record<string, number> }} DadosEfeito
 */

/**
 * Filtro de 4 polos como no player: dois biquads iguais em cascata (`FilterEffect`).
 * @param {DadosEfeito & { tipo: 'lowpass' | 'highpass' }} p
 * @returns {NosCriados}
 */
function criarFiltro({ contexto, tipo, entrada, saida, parametros }) {
    const nos = [contexto.createBiquadFilter(), contexto.createBiquadFilter()];
    for (const f of nos) {
        f.type = tipo;
        f.frequency.value = parametros.frequency;
        f.Q.value = parametros.Q;
    }
    entrada.connect(nos[0]);
    nos[0].connect(nos[1]);
    nos[1].connect(saida);
    return { nos, primeiros: [nos[0]] };
}

/**
 * Eco como `createEchoChain` do player (dois delays com retorno cruzado, tom e pan), em paralelo com o sinal seco.
 * O atraso é arredondado a quadros inteiros da taxa do contexto para não depender da interpolação do navegador.
 * @param {DadosEfeito} p
 * @returns {NosCriados}
 */
function criarEco({ contexto, entrada, saida, parametros }) {
    const atraso = Math.max(1, Math.round(parametros.delayTime * contexto.sampleRate)) / contexto.sampleRate;
    const lado = (/** @type {number} */ pan) => {
        const delay = contexto.createDelay(2);
        const tom = contexto.createBiquadFilter();
        const retorno = contexto.createGain();
        const panner = contexto.createStereoPanner();
        delay.delayTime.value = atraso;
        tom.type = 'lowpass';
        tom.frequency.value = parametros.lowpass;
        tom.Q.value = 0.3;
        retorno.gain.value = parametros.feedback;
        panner.pan.value = pan;
        delay.connect(tom);
        tom.connect(panner);
        tom.connect(retorno);
        return { delay, tom, retorno, panner };
    };
    const esq = lado(-parametros.stereoWidth);
    const dir = lado(parametros.stereoWidth);
    const umido = contexto.createGain();
    const seco = contexto.createGain();
    umido.gain.value = parametros.wet;
    seco.gain.value = parametros.dry;
    esq.retorno.connect(dir.delay);
    dir.retorno.connect(esq.delay);
    esq.panner.connect(umido);
    dir.panner.connect(umido);
    entrada.connect(esq.delay);
    entrada.connect(seco);
    umido.connect(saida);
    seco.connect(saida);
    return { nos: [esq.delay, esq.tom, esq.retorno, esq.panner, dir.delay, dir.tom, dir.retorno, dir.panner, umido, seco], primeiros: [esq.delay, seco] };
}

/** @type {Readonly<Record<string, (p: DadosEfeito & { tipo: string }) => NosCriados>>} */
const FABRICAS = Object.freeze({
    lowpass: (p) => criarFiltro(/** @type {any} */ (p)),
    highpass: (p) => criarFiltro(/** @type {any} */ (p)),
    echo: criarEco,
});

/**
 * Cria os nós de um efeito entre `entrada` e `saida`. Efeito bloqueado ou desconhecido não cria nó algum.
 * @param {{ contexto: any, tipo: string, entrada: any, saida: any, parametros?: Record<string, number> }} p
 * @returns {ResultadoEfeito}
 */
export function criarNosEfeito({ contexto, tipo, entrada, saida, parametros }) {
    if (!efeitoHabilitado(tipo)) {
        const c = CATALOGO_EFEITOS[tipo];
        return { ok: false, codigo: 'EFEITO_BLOQUEADO', mensagem: c ? `${c.nome} está bloqueado: ${c.motivoBloqueio}` : `Efeito desconhecido: ${tipo}.` };
    }
    const { nos, primeiros } = FABRICAS[tipo]({ contexto, tipo, entrada, saida, parametros: resolverParametros(tipo, parametros) });
    return { ok: true, nos, desconectar: () => { primeiros.forEach((n) => entrada.disconnect?.(n)); nos.forEach(desconectarNo); } };
}

/**
 * Encadeia os efeitos em ordem: `entrada -> e1 -> e2 -> ... -> saida`, com um ganho unitário entre eles. O último
 * ganho (`fim`) é o ponto de saída da cadeia (medição). Qualquer efeito recusado desfaz o que foi criado.
 * @param {{ contexto: any, entrada: any, saida: any, efeitos: { tipo: string, parametros?: Record<string, number> }[] }} p
 * @returns {ResultadoEfeito & { fim?: any }}
 */
export function criarCadeiaEfeitos({ contexto, entrada, saida, efeitos }) {
    /** @type {any[]} */
    const nos = [];
    /** @type {(() => void)[]} */
    const desfazer = [];
    const desconectar = () => { desfazer.splice(0).reverse().forEach((f) => f()); nos.splice(0).forEach(desconectarNo); };
    let anterior = entrada;
    for (const e of efeitos) {
        const juncao = contexto.createGain();
        const r = criarNosEfeito({ contexto, tipo: e.tipo, entrada: anterior, saida: juncao, parametros: e.parametros });
        if (!r.ok) { desconectar(); return r; }
        nos.push(...r.nos, juncao);
        desfazer.push(r.desconectar);
        anterior = juncao;
    }
    anterior.connect(saida);
    return { ok: true, nos, desconectar, fim: anterior };
}

/**
 * Impulso do reverb: determinístico e identificado (mesmos parâmetros, mesmos bytes), ao contrário do player,
 * que sorteia com `Math.random`. Ruído de gerador mulberry32 semeado pelo id, com envelope `(1 - t)^decay`.
 * Sem uso por enquanto: o reverb segue bloqueado no catálogo (a convolução do navegador não foi comparada).
 * @param {{ sampleRate: number, duracao: number, decay: number }} p
 * @returns {{ id: string, canais: Float32Array[] }}
 */
export function gerarImpulsoReverb({ sampleRate, duracao, decay }) {
    const id = `reverb-impulso-v1:${sampleRate}:${duracao}:${decay}`;
    const quadros = Math.max(1, Math.floor(sampleRate * duracao));
    let semente = 2166136261;
    for (let i = 0; i < id.length; i += 1) semente = Math.imul(semente ^ id.charCodeAt(i), 16777619) >>> 0;
    const proximo = () => {
        semente = (semente + 0x6d2b79f5) >>> 0;
        let t = semente;
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
    const canais = [0, 1].map(() => Float32Array.from({ length: quadros }, (_, i) => (proximo() * 2 - 1) * (1 - i / quadros) ** decay));
    return { id, canais };
}
