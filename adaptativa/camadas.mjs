// @ts-check
// Alinhamento das camadas e medição pura de PCM (sem DOM, Web Audio nem I/O). Nada é reamostrado, esticado nem normalizado.

import { CODIGOS_ADAPTATIVA as C } from './documento.mjs';
import { ehObjetoSimples as ehObjetoEstrito } from '../studio/validacao.mjs';
import { lerExtensaoInstrumentos } from '../studio/instrumentos/documento.mjs';

const ehObjetoSimples = /** @type {(v: unknown) => v is Record<string, any>} */ (ehObjetoEstrito);
const BASE = 'extensions.adaptativa.data';

/**
 * Verifica origem, deslocamento e comprimento das camadas. Problemas de bloqueio da publicação; os de
 * `aviso: true` não bloqueiam. Não muta nada.
 * @param {any} composicao `extensions.adaptativa.data` já estruturalmente válido.
 * @param {any} projeto Documento do projeto (fontes e `extensions.instrumentos`).
 * @param {{ toleranciaFrames?: number }} [opcoes]
 * @returns {import('./documento.mjs').ProblemaAdaptativa[]}
 */
export function verificarAlinhamento(composicao, projeto, { toleranciaFrames = 0 } = {}) {
    /** @type {import('./documento.mjs').ProblemaAdaptativa[]} */
    const p = [];
    const camadas = /** @type {any[]} */ (composicao.layers).map((c, i) => ({ c, k: `${BASE}.layers[${i}]` })).filter(({ c }) => c.sourceId !== null);
    const fontes = new Map((Array.isArray(projeto?.sources) ? projeto.sources : []).filter(ehObjetoSimples).map((/** @type {any} */ f) => [f.id, f]));
    const deslocamento = (/** @type {any} */ c) => c.offsetFrames ?? 0;
    const comprimento = (/** @type {any} */ c) => {
        const frames = c.analysis?.frames ?? fontes.get(c.sourceId)?.projectFrames;
        return typeof frames === 'number' ? frames + deslocamento(c) : null;
    };

    /** @type {any} */
    let grupo = null;
    if (composicao.groupId !== null && ehObjetoSimples(projeto)) {
        const ext = lerExtensaoInstrumentos(projeto);
        if (ext.estado === 'suportada') grupo = ext.dados.groups.find((g) => g.id === composicao.groupId) ?? null;
    }

    if (grupo) {
        const origem = grupo.members.find((/** @type {any} */ m) => m.sourceId === grupo.originSourceId);
        const base = origem?.offsetFrames ?? 0;
        for (const { c, k } of camadas) {
            const membro = grupo.members.find((/** @type {any} */ m) => m.sourceId === c.sourceId);
            if (!membro) {
                p.push({ codigo: C.FONTE_FORA_DO_GRUPO, caminho: `${k}.sourceId`, mensagem: `A fonte da camada "${c.name}" não é membro do grupo "${grupo.id}".` });
                continue;
            }
            const esperado = membro.offsetFrames - base;
            if (esperado !== 0 && !grupo.acceptance) {
                p.push({ codigo: C.GRUPO_NAO_ACEITO, caminho: `${BASE}.groupId`, mensagem: `O grupo "${grupo.id}" tem membros deslocados e sua sincronia não foi aceita.` });
            }
            if (Math.abs(deslocamento(c) - esperado) > toleranciaFrames) {
                p.push({ codigo: C.CAMADA_DESALINHADA, caminho: `${k}.offsetFrames`, mensagem: `A camada "${c.name}" tem deslocamento ${deslocamento(c)}, mas o grupo exige ${esperado}.` });
            }
        }
    } else if (camadas.length > 1) {
        const ref = deslocamento(camadas[0].c);
        for (const { c, k } of camadas.slice(1)) {
            if (Math.abs(deslocamento(c) - ref) > toleranciaFrames) {
                p.push({ codigo: C.CAMADA_DESALINHADA, caminho: `${k}.offsetFrames`, mensagem: `A camada "${c.name}" está deslocada ${deslocamento(c) - ref} quadros das demais e não há grupo aceito.` });
            }
        }
    }

    const comprimentos = camadas.map(({ c, k }) => ({ c, k, n: comprimento(c) }));
    if (composicao.loop) {
        for (const { c, k, n } of comprimentos) {
            if (n !== null && n < composicao.loop.endFrame) p.push({ codigo: C.LOOP_FORA_DAS_FONTES, caminho: `${k}.sourceId`, mensagem: `O loop termina em ${composicao.loop.endFrame}, depois do fim da camada "${c.name}" (${n}).` });
        }
    }
    const conhecidos = comprimentos.map(({ n }) => n).filter((n) => n !== null);
    if (conhecidos.length > 1 && Math.max(...conhecidos) - Math.min(...conhecidos) > toleranciaFrames) {
        p.push({ codigo: C.COMPRIMENTOS_DIVERGENTES, caminho: `${BASE}.layers`, aviso: true, mensagem: 'As camadas têm comprimentos diferentes (cobrem o loop, mas confira a origem).' });
    }
    return p;
}

/**
 * Pico amostral, comprimento e número de canais. Amostra não finita faz o pico ser `Infinity` (a análise a recusa).
 * @param {Float32Array[]} canais
 * @returns {{ peak: number, frames: number, channels: number }}
 */
export function medirCanais(canais) {
    let peak = 0;
    for (const canal of canais) {
        for (let i = 0; i < canal.length; i++) {
            const v = Math.abs(canal[i]);
            if (!(v <= peak)) peak = Number.isFinite(v) ? v : Infinity;
            if (peak === Infinity) break;
        }
    }
    return { peak, frames: canais[0]?.length ?? 0, channels: canais.length };
}

/**
 * Soma ponderada dos stems contra a mistura de referência. Stem mono é duplicado em todos os canais da referência;
 * formatos ou comprimentos incompatíveis falham (`erroMaximo: Infinity`).
 * @param {Float32Array[][]} stems
 * @param {number[]} ganhos
 * @param {Float32Array[]} referencia
 * @param {number} [tolerancia]
 * @returns {{ ok: boolean, erroMaximo: number, quadroPior: number }}
 */
export function verificarSomaReferencia(stems, ganhos, referencia, tolerancia = 1e-6) {
    const frames = referencia[0]?.length ?? 0;
    const compativel = stems.length === ganhos.length && referencia.every((r) => r.length === frames)
        && stems.every((s) => (s.length === 1 || s.length === referencia.length) && s.every((c) => c.length === frames));
    if (!compativel) return { ok: false, erroMaximo: Infinity, quadroPior: 0 };
    let erroMaximo = 0;
    let quadroPior = 0;
    referencia.forEach((ref, canal) => {
        for (let i = 0; i < frames; i++) {
            let soma = 0;
            for (let s = 0; s < stems.length; s++) soma += ganhos[s] * stems[s][stems[s].length === 1 ? 0 : canal][i];
            const erro = Math.abs(soma - ref[i]);
            if (erro > erroMaximo || Number.isNaN(erro)) { erroMaximo = Number.isNaN(erro) ? Infinity : erro; quadroPior = i; }
        }
    });
    return { ok: erroMaximo <= tolerancia, erroMaximo, quadroPior };
}
