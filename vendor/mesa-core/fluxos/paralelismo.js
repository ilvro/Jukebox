/**
 * Núcleo puro do Editor de Fluxos — Paralelismo explícito e detecção de conflitos (FG09).
 *
 * Sem dependências de DOM, Preact ou código específico de aplicativos.
 */
import { indexarCatalogo, } from './formato.js';
export const TIPO_NO_DIVIDIR = 'controle.dividir';
export const TIPO_NO_REUNIR = 'controle.reunir';
export function ehNoDividir(no, def) {
    if (no.tipo === TIPO_NO_DIVIDIR || no.tipo.endsWith('.dividir')) {
        return def === undefined || def.categoria === 'controle';
    }
    return false;
}
export function ehNoReunir(no, def) {
    if (no.tipo === TIPO_NO_REUNIR || no.tipo.endsWith('.reunir')) {
        return def === undefined || def.categoria === 'controle';
    }
    return false;
}
/**
 * Extrator padrão de alvos de escrita:
 * para nós de `'acao'` ou `'integracao'`, coleta valores de parâmetros declarados como
 * `tipo === 'alvo'` no catálogo (ou chave `'alvo'` / terminada em `'Id'` se o catálogo
 * não declarar tipo específico).
 */
export function extrairAlvosEscritaPadrao(no, def) {
    if (def && def.categoria !== 'acao' && def.categoria !== 'integracao') {
        return [];
    }
    const alvos = new Set();
    if (def) {
        for (const p of def.parametros) {
            if (p.tipo === 'alvo') {
                const val = no.parametros[p.chave];
                if (typeof val === 'string' && val.trim().length > 0) {
                    alvos.add(`${p.tipoAlvo ?? 'alvo'}:${val}`);
                }
            }
        }
    }
    else {
        for (const [k, val] of Object.entries(no.parametros)) {
            if ((k === 'alvo' || k.endsWith('Id')) &&
                typeof val === 'string' &&
                val.trim().length > 0) {
                alvos.add(`alvo:${val}`);
            }
        }
    }
    return [...alvos];
}
/**
 * Analisa estaticamente todos os pares `dividir` -> `reunir` (ou ramos paralelos abertos)
 * e aponta escritas concorrentes no mesmo alvo sem ordem definida antes de ativar o fluxo.
 */
export function detectarConflitosParalelos(fluxo, catalogo, extrairAlvos = extrairAlvosEscritaPadrao) {
    const conflitos = [];
    const defs = indexarCatalogo(catalogo);
    const nosPorId = new Map(fluxo.nos.map((n) => [n.id, n]));
    const adjacencia = new Map();
    for (const con of fluxo.conexoes) {
        const lista = adjacencia.get(con.origemNo) ?? [];
        lista.push(con);
        adjacencia.set(con.origemNo, lista);
    }
    const chavesReportadas = new Set();
    for (const no of fluxo.nos) {
        const def = defs.get(no.tipo);
        if (!ehNoDividir(no, def))
            continue;
        const conexoesSaida = adjacencia.get(no.id) ?? [];
        if (conexoesSaida.length < 2)
            continue;
        const ramos = [];
        for (const conInicial of conexoesSaida) {
            const escritas = new Map();
            const reunioes = new Set();
            const visitados = new Set();
            const fila = [conInicial.destinoNo];
            while (fila.length > 0) {
                const atualId = fila.shift();
                if (visitados.has(atualId))
                    continue;
                visitados.add(atualId);
                const noAtual = nosPorId.get(atualId);
                if (!noAtual)
                    continue;
                const defAtual = defs.get(noAtual.tipo);
                if (ehNoReunir(noAtual, defAtual)) {
                    reunioes.add(noAtual.id);
                    continue; // não avança além do ponto de reunião
                }
                const alvos = extrairAlvos(noAtual, defAtual);
                for (const alvo of alvos) {
                    const lista = escritas.get(alvo) ?? [];
                    lista.push(noAtual.id);
                    escritas.set(alvo, lista);
                }
                const proximos = adjacencia.get(atualId) ?? [];
                for (const prox of proximos) {
                    if (!visitados.has(prox.destinoNo)) {
                        fila.push(prox.destinoNo);
                    }
                }
            }
            ramos.push({ escritas, reunioes });
        }
        // Compara pares de ramos distintos procurando escrita no mesmo alvo
        for (let i = 0; i < ramos.length; i++) {
            for (let j = i + 1; j < ramos.length; j++) {
                const ramoA = ramos[i];
                const ramoB = ramos[j];
                let reuniaoComum;
                for (const r of ramoA.reunioes) {
                    if (ramoB.reunioes.has(r)) {
                        reuniaoComum = r;
                        break;
                    }
                }
                for (const [alvo, nosA] of ramoA.escritas.entries()) {
                    const nosB = ramoB.escritas.get(alvo);
                    if (!nosB || nosB.length === 0)
                        continue;
                    for (const noA of nosA) {
                        for (const noB of nosB) {
                            if (noA === noB)
                                continue;
                            const par = noA < noB ? `${noA}|${noB}` : `${noB}|${noA}`;
                            const chave = `${no.id}|${alvo}|${par}`;
                            if (chavesReportadas.has(chave))
                                continue;
                            chavesReportadas.add(chave);
                            conflitos.push({
                                alvo,
                                noDividirId: no.id,
                                ...(reuniaoComum !== undefined ? { noReunirId: reuniaoComum } : {}),
                                noA,
                                noB,
                                mensagem: `Conflito paralelo no alvo "${alvo}": nós "${noA}" e "${noB}" executam em paralelo a partir de "${no.id}" sem ordem definida.`,
                            });
                        }
                    }
                }
            }
        }
    }
    return conflitos;
}
