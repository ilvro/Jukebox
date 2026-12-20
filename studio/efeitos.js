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
 * Filtro de 4 polos como no player: dois biquads iguais em cascata (`FilterEffect`).
 * @param {{ contexto: any, tipo: 'lowpass' | 'highpass', entrada: any, saida: any, parametros: Record<string, number> }} p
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
    return nos;
}

/** @type {Readonly<Record<string, (p: any) => any[]>>} */
const FABRICAS = Object.freeze({
    lowpass: (p) => criarFiltro({ ...p, tipo: 'lowpass' }),
    highpass: (p) => criarFiltro({ ...p, tipo: 'highpass' }),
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
    const nos = FABRICAS[tipo]({ contexto, entrada, saida, parametros: resolverParametros(tipo, parametros) });
    return { ok: true, nos, desconectar: () => { entrada.disconnect?.(nos[0]); nos.forEach(desconectarNo); } };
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
 * Ainda sem uso: o reverb segue bloqueado no catálogo até haver prova de equivalência (ST10b).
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
