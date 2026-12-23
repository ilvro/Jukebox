/**
 * Núcleo puro do Editor de Fluxos — Conversão bidirecional e equivalência semântica (FG02).
 *
 * Sem dependências de DOM, Preact ou código específico de aplicativos.
 */
import { clonarDocumentoFluxo, indexarCatalogo, } from './formato.js';
function serializarValorCanonico(valor) {
    if (valor === undefined)
        return 'undefined';
    if (valor === null)
        return 'null';
    if (typeof valor === 'string' || typeof valor === 'number' || typeof valor === 'boolean') {
        return JSON.stringify(valor);
    }
    if (Array.isArray(valor)) {
        return `[${valor.map((v) => serializarValorCanonico(v)).join(',')}]`;
    }
    const obj = valor;
    const chaves = Object.keys(obj).sort();
    const pares = chaves
        .filter((k) => obj[k] !== undefined)
        .map((k) => `${JSON.stringify(k)}:${serializarValorCanonico(obj[k])}`);
    return `{${pares.join(',')}}`;
}
function serializarPoliticaCanonica(politica) {
    if (!politica)
        return '{}';
    const normalizada = {};
    if (politica.repeticao !== undefined)
        normalizada.repeticao = politica.repeticao;
    if (politica.confirmacao !== undefined)
        normalizada.confirmacao = politica.confirmacao;
    if (politica.extra !== undefined)
        normalizada.extra = politica.extra;
    return serializarValorCanonico(normalizada);
}
function encontrarRaizes(fluxo) {
    const destinos = new Set(fluxo.conexoes.map((c) => c.destinoNo));
    const raizes = fluxo.nos.filter((n) => !destinos.has(n.id));
    if (raizes.length > 0)
        return raizes;
    return fluxo.nos.length > 0 ? [fluxo.nos[0]] : [];
}
function canonicalizarGrafo(fluxo) {
    const nosPorId = new Map();
    for (const no of fluxo.nos) {
        nosPorId.set(no.id, no);
    }
    const conexoesPorOrigem = new Map();
    for (const con of fluxo.conexoes) {
        const lista = conexoesPorOrigem.get(con.origemNo) ?? [];
        lista.push(con);
        conexoesPorOrigem.set(con.origemNo, lista);
    }
    const chaveLocalNo = (no) => {
        if (!no)
            return '';
        return `${no.tipo}|${serializarValorCanonico(no.parametros)}`;
    };
    const raizes = [...encontrarRaizes(fluxo)].sort((a, b) => chaveLocalNo(a).localeCompare(chaveLocalNo(b)));
    const refPorNoId = new Map();
    const ordemVisita = [];
    const visitar = (noId) => {
        if (refPorNoId.has(noId))
            return;
        const ref = `n${ordemVisita.length}`;
        refPorNoId.set(noId, ref);
        ordemVisita.push(noId);
        const saidas = [...(conexoesPorOrigem.get(noId) ?? [])].sort((a, b) => {
            const cmpSaida = a.origemSaida.localeCompare(b.origemSaida);
            if (cmpSaida !== 0)
                return cmpSaida;
            const cmpEntrada = a.destinoEntrada.localeCompare(b.destinoEntrada);
            if (cmpEntrada !== 0)
                return cmpEntrada;
            return chaveLocalNo(nosPorId.get(a.destinoNo)).localeCompare(chaveLocalNo(nosPorId.get(b.destinoNo)));
        });
        for (const con of saidas) {
            if (nosPorId.has(con.destinoNo)) {
                visitar(con.destinoNo);
            }
        }
    };
    for (const raiz of raizes) {
        visitar(raiz.id);
    }
    const nosCanonicos = ordemVisita.map((noId) => {
        const no = nosPorId.get(noId);
        const saidas = [...(conexoesPorOrigem.get(noId) ?? [])]
            .filter((c) => refPorNoId.has(c.destinoNo))
            .map((c) => ({
            origemSaida: c.origemSaida,
            destinoEntrada: c.destinoEntrada,
            destinoRef: refPorNoId.get(c.destinoNo),
        }))
            .sort((a, b) => {
            const cmpSaida = a.origemSaida.localeCompare(b.origemSaida);
            if (cmpSaida !== 0)
                return cmpSaida;
            const cmpEntrada = a.destinoEntrada.localeCompare(b.destinoEntrada);
            if (cmpEntrada !== 0)
                return cmpEntrada;
            return a.destinoRef.localeCompare(b.destinoRef);
        });
        return {
            ref: refPorNoId.get(noId),
            tipo: no.tipo,
            parametros: serializarValorCanonico(no.parametros),
            saidas,
        };
    });
    return { nos: nosCanonicos, totalAlcancavel: ordemVisita.length };
}
/**
 * Compara a semântica de dois documentos de fluxo, ignorando layout (`posicoes`,
 * `comentarios`), grupos visuais, revisões, rascunhos e ordem irrelevante nos arrays.
 * Verifica equivalência de aplicativo, política, entrada, nós, parâmetros e conexões por saída.
 */
export function compararSemanticaFluxo(a, b) {
    const diferencas = [];
    if (a.catalogoApp !== b.catalogoApp) {
        diferencas.push(`Aplicativo diferente: "${a.catalogoApp}" vs "${b.catalogoApp}".`);
    }
    if (a.versaoCatalogo !== b.versaoCatalogo) {
        diferencas.push(`Versão do catálogo diferente: ${a.versaoCatalogo} vs ${b.versaoCatalogo}.`);
    }
    const polA = serializarPoliticaCanonica(a.politica);
    const polB = serializarPoliticaCanonica(b.politica);
    if (polA !== polB) {
        diferencas.push(`Política de execução diferente: ${polA} vs ${polB}.`);
    }
    const canonA = canonicalizarGrafo(a);
    const canonB = canonicalizarGrafo(b);
    if (canonA.nos.length !== canonB.nos.length) {
        diferencas.push(`Quantidade de nós alcançáveis diferente: ${canonA.nos.length} vs ${canonB.nos.length}.`);
    }
    const limite = Math.min(canonA.nos.length, canonB.nos.length);
    for (let i = 0; i < limite; i++) {
        const na = canonA.nos[i];
        const nb = canonB.nos[i];
        if (na.tipo !== nb.tipo) {
            diferencas.push(`Nó ${na.ref}: tipo diferente ("${na.tipo}" vs "${nb.tipo}").`);
        }
        if (na.parametros !== nb.parametros) {
            diferencas.push(`Nó ${na.ref} (${na.tipo}): parâmetros diferentes (${na.parametros} vs ${nb.parametros}).`);
        }
        const saidasA = JSON.stringify(na.saidas);
        const saidasB = JSON.stringify(nb.saidas);
        if (saidasA !== saidasB) {
            diferencas.push(`Nó ${na.ref} (${na.tipo}): conexões de saída diferentes (${saidasA} vs ${saidasB}).`);
        }
    }
    return {
        equivalente: diferencas.length === 0,
        diferencas,
    };
}
const SAIDAS_CONDICAO_VERDADEIRA = new Set(['sim', 'verdadeiro', 'true', 'proximo']);
const SAIDAS_CONDICAO_FALSA = new Set(['nao', 'falso', 'false', 'cancelar']);
function ehTerminalDef(def) {
    if (!def)
        return false;
    return def.categoria === 'fim' || def.terminal === true;
}
function adicionarImpeditivoUnico(lista, novo) {
    const jaExiste = lista.some((item) => item.noId === novo.noId && item.motivo === novo.motivo);
    if (!jaExiste) {
        lista.push(novo);
    }
}
/**
 * Inspeciona genericamente se o grafo contém elementos incompatíveis com o modo simples:
 * - nós fora do conjunto suportado pelo simples;
 * - paralelismo (múltiplas conexões saindo da mesma porta);
 * - ramo alternativo útil em condições (saída falsa levando a nó não-terminal).
 */
export function detectarImpeditivosGenericosSimples(fluxo, catalogo) {
    const impeditivos = [];
    const defs = indexarCatalogo(catalogo);
    const nosPorId = new Map(fluxo.nos.map((n) => [n.id, n]));
    const conexoesPorOrigem = new Map();
    const conexoesPorSaida = new Map();
    for (const con of fluxo.conexoes) {
        const listaOrigem = conexoesPorOrigem.get(con.origemNo) ?? [];
        listaOrigem.push(con);
        conexoesPorOrigem.set(con.origemNo, listaOrigem);
        const chaveSaida = `${con.origemNo}:${con.origemSaida}`;
        const listaSaida = conexoesPorSaida.get(chaveSaida) ?? [];
        listaSaida.push(con);
        conexoesPorSaida.set(chaveSaida, listaSaida);
    }
    for (const no of fluxo.nos) {
        const def = defs.get(no.tipo);
        if (!def) {
            adicionarImpeditivoUnico(impeditivos, {
                noId: no.id,
                codigo: 'tipo-desconhecido',
                motivo: `Tipo "${no.tipo}" não pertence ao catálogo de "${catalogo.appId}".`,
            });
            continue;
        }
        if (def.suportadoNoSimples === false) {
            adicionarImpeditivoUnico(impeditivos, {
                noId: no.id,
                codigo: 'nao-suportado-no-simples',
                motivo: `Nó "${def.rotulo}" (${no.tipo}) não existe no editor simples.`,
            });
        }
        else if ((def.categoria === 'controle' || def.categoria === 'variavel') &&
            def.suportadoNoSimples !== true) {
            adicionarImpeditivoUnico(impeditivos, {
                noId: no.id,
                codigo: 'categoria-avancada',
                motivo: `Nó de ${def.categoria} "${def.rotulo}" requer o editor avançado.`,
            });
        }
        const saidasDoNo = conexoesPorOrigem.get(no.id) ?? [];
        for (const porta of def.saidas) {
            const conectadas = conexoesPorSaida.get(`${no.id}:${porta.id}`) ?? [];
            if (conectadas.length > 1) {
                adicionarImpeditivoUnico(impeditivos, {
                    noId: no.id,
                    codigo: 'paralelismo',
                    motivo: `Saída "${porta.rotulo}" divide o fluxo em múltiplos caminhos paralelos.`,
                });
            }
        }
        if (def.categoria === 'condicao') {
            for (const con of saidasDoNo) {
                const ehFalsa = SAIDAS_CONDICAO_FALSA.has(con.origemSaida) ||
                    !SAIDAS_CONDICAO_VERDADEIRA.has(con.origemSaida);
                if (!ehFalsa)
                    continue;
                const destino = nosPorId.get(con.destinoNo);
                const defDestino = destino ? defs.get(destino.tipo) : undefined;
                if (destino && !ehTerminalDef(defDestino)) {
                    adicionarImpeditivoUnico(impeditivos, {
                        noId: destino.id,
                        codigo: 'ramo-alternativo',
                        motivo: `Ramo alternativo da saída "${con.origemSaida}" de "${no.id}" executa "${defDestino?.rotulo ?? destino.tipo}", sem equivalente no modo simples.`,
                    });
                }
            }
        }
    }
    return impeditivos;
}
/**
 * Extrai uma cadeia linear compatível com editor simples (1 evento -> condições -> ações -> fim),
 * rejeitando ramos alternativos úteis, condições após ações ou bifurcações.
 */
export function extrairCadeiaLinearSimples(fluxo, catalogo) {
    const impeditivos = [
        ...detectarImpeditivosGenericosSimples(fluxo, catalogo),
    ];
    const defs = indexarCatalogo(catalogo);
    const nosPorId = new Map(fluxo.nos.map((n) => [n.id, n]));
    const entradas = fluxo.nos.filter((n) => defs.get(n.tipo)?.categoria === 'evento');
    if (entradas.length !== 1) {
        adicionarImpeditivoUnico(impeditivos, {
            noId: entradas[0]?.id ?? '',
            codigo: 'entrada-invalida',
            motivo: entradas.length === 0
                ? 'Fluxo sem nó de entrada para conversão simples.'
                : 'Fluxo com múltiplas entradas não pode ser convertido para o modo simples.',
        });
        return { ok: false, nosImpeditivos: impeditivos };
    }
    const entrada = entradas[0];
    const conexoesPorOrigem = new Map();
    for (const con of fluxo.conexoes) {
        const lista = conexoesPorOrigem.get(con.origemNo) ?? [];
        lista.push(con);
        conexoesPorOrigem.set(con.origemNo, lista);
    }
    const condicoes = [];
    const acoes = [];
    const passos = [];
    const visitados = new Set([entrada.id]);
    let fim;
    let jaViuAcao = false;
    const conexoesEntrada = conexoesPorOrigem.get(entrada.id) ?? [];
    if (conexoesEntrada.length > 1) {
        adicionarImpeditivoUnico(impeditivos, {
            noId: entrada.id,
            codigo: 'bifurcacao-entrada',
            motivo: 'Entrada possui múltiplas conexões de saída.',
        });
    }
    let atualId = conexoesEntrada[0]?.destinoNo;
    while (atualId !== undefined) {
        const no = nosPorId.get(atualId);
        if (!no)
            break;
        const def = defs.get(no.tipo);
        if (!def)
            break;
        if (ehTerminalDef(def)) {
            fim = no;
            break;
        }
        if (visitados.has(atualId)) {
            adicionarImpeditivoUnico(impeditivos, {
                noId: atualId,
                codigo: 'ciclo',
                motivo: `Ciclo detectado ao percorrer o nó "${atualId}".`,
            });
            break;
        }
        visitados.add(atualId);
        const saidas = conexoesPorOrigem.get(no.id) ?? [];
        if (def.categoria === 'condicao') {
            if (jaViuAcao) {
                adicionarImpeditivoUnico(impeditivos, {
                    noId: no.id,
                    codigo: 'condicao-apos-acao',
                    motivo: `Condição "${no.id}" aparece depois de uma ação, o que não existe no editor simples.`,
                });
            }
            condicoes.push(no);
            passos.push(no);
            const saidaPositiva = saidas.find((c) => SAIDAS_CONDICAO_VERDADEIRA.has(c.origemSaida));
            const saidasAlternativas = saidas.filter((c) => c !== saidaPositiva);
            for (const alt of saidasAlternativas) {
                const dest = nosPorId.get(alt.destinoNo);
                const defDest = dest ? defs.get(dest.tipo) : undefined;
                if (dest && ehTerminalDef(defDest)) {
                    if (!fim)
                        fim = dest;
                }
                else if (dest) {
                    adicionarImpeditivoUnico(impeditivos, {
                        noId: dest.id,
                        codigo: 'ramo-alternativo',
                        motivo: `Ramo alternativo "${alt.origemSaida}" de "${no.id}" leva a "${dest.id}".`,
                    });
                }
            }
            atualId = saidaPositiva?.destinoNo;
        }
        else if (def.categoria === 'acao' || def.categoria === 'integracao') {
            jaViuAcao = true;
            acoes.push(no);
            passos.push(no);
            if (saidas.length > 1) {
                adicionarImpeditivoUnico(impeditivos, {
                    noId: no.id,
                    codigo: 'bifurcacao-acao',
                    motivo: `Ação "${no.id}" bifurca para múltiplos destinos.`,
                });
            }
            atualId = saidas[0]?.destinoNo;
        }
        else {
            adicionarImpeditivoUnico(impeditivos, {
                noId: no.id,
                codigo: 'categoria-nao-linear',
                motivo: `Nó "${no.id}" (${def.categoria}) não pertence à cadeia linear simples.`,
            });
            atualId = saidas[0]?.destinoNo;
        }
    }
    if (impeditivos.length > 0) {
        return { ok: false, nosImpeditivos: impeditivos };
    }
    return {
        ok: true,
        cadeia: {
            entrada,
            condicoes,
            acoes,
            ...(fim !== undefined ? { fim } : {}),
            passos,
        },
    };
}
/**
 * Analisa se um `DocumentoFluxo` pode voltar com segurança ao editor simples de um aplicativo,
 * garantindo preservação de efeitos, ordem, condições e política (via round-trip semântico).
 *
 * Nunca muta o documento de entrada e nunca descarta ramos automaticamente.
 */
export function analisarVoltaParaSimples(fluxo, adaptador, catalogo) {
    const copiaSegura = clonarDocumentoFluxo(fluxo);
    const impeditivos = [
        ...detectarImpeditivosGenericosSimples(copiaSegura, catalogo),
    ];
    const resultadoAdaptador = adaptador.paraSimples(clonarDocumentoFluxo(copiaSegura), catalogo);
    if (!resultadoAdaptador.ok) {
        for (const imp of resultadoAdaptador.nosImpeditivos) {
            adicionarImpeditivoUnico(impeditivos, imp);
        }
        const previa = resultadoAdaptador.previaSimplificada ??
            adaptador.descreverPreviaSimplificada?.(clonarDocumentoFluxo(copiaSegura), catalogo);
        return {
            ok: false,
            nosImpeditivos: impeditivos,
            ...(previa !== undefined ? { previaSimplificada: previa } : {}),
        };
    }
    const reconvertido = adaptador.paraFluxo(resultadoAdaptador.simples, catalogo);
    const comparacao = compararSemanticaFluxo(copiaSegura, reconvertido);
    if (impeditivos.length > 0 || !comparacao.equivalente) {
        if (impeditivos.length === 0) {
            adicionarImpeditivoUnico(impeditivos, {
                noId: copiaSegura.nos[0]?.id ?? '',
                codigo: 'divergencia-semantica',
                motivo: comparacao.diferencas[0] ??
                    'A conversão para o modo simples não preserva a semântica completa do fluxo.',
            });
        }
        const previa = adaptador.descreverPreviaSimplificada?.(clonarDocumentoFluxo(copiaSegura), catalogo) ?? {
            simples: resultadoAdaptador.simples,
            descartados: impeditivos.map((i) => i.noId).filter((id) => id.length > 0),
        };
        return {
            ok: false,
            nosImpeditivos: impeditivos,
            previaSimplificada: previa,
        };
    }
    return {
        ok: true,
        simples: resultadoAdaptador.simples,
        equivalente: true,
    };
}
