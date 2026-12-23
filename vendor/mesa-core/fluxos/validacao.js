/**
 * Núcleo puro do Editor de Fluxos — Validação estrutural e rascunhos (FG03).
 *
 * Sem dependências de DOM, Preact ou código específico de aplicativos.
 */
import { LIMITES_PADRAO_FLUXO, VERSAO_FORMATO_FLUXO, clonarDocumentoFluxo, indexarCatalogo, } from './formato.js';
function resolverLimites(catalogo, override) {
    return {
        maxNos: override?.maxNos ?? catalogo.limites?.maxNos ?? LIMITES_PADRAO_FLUXO.maxNos,
        maxConexoes: override?.maxConexoes ?? catalogo.limites?.maxConexoes ?? LIMITES_PADRAO_FLUXO.maxConexoes,
        maxPassosExecucao: override?.maxPassosExecucao ??
            catalogo.limites?.maxPassosExecucao ??
            LIMITES_PADRAO_FLUXO.maxPassosExecucao,
        maxProfundidade: override?.maxProfundidade ??
            catalogo.limites?.maxProfundidade ??
            LIMITES_PADRAO_FLUXO.maxProfundidade,
    };
}
function validarValorParametro(noId, def, valor, diagnosticos) {
    if (valor === undefined || valor === null) {
        if (def.obrigatorio) {
            diagnosticos.push({
                codigo: 'parametro-obrigatorio-ausente',
                severidade: 'erro',
                mensagem: `Nó "${noId}": parâmetro obrigatório "${def.chave}" não informado.`,
                noId,
            });
        }
        return;
    }
    switch (def.tipo) {
        case 'texto': {
            if (typeof valor !== 'string') {
                diagnosticos.push({
                    codigo: 'parametro-tipo-invalido',
                    severidade: 'erro',
                    mensagem: `Nó "${noId}": parâmetro "${def.chave}" deve ser texto.`,
                    noId,
                });
            }
            else if (def.obrigatorio && valor.trim().length === 0) {
                diagnosticos.push({
                    codigo: 'parametro-obrigatorio-ausente',
                    severidade: 'erro',
                    mensagem: `Nó "${noId}": parâmetro obrigatório "${def.chave}" está vazio.`,
                    noId,
                });
            }
            break;
        }
        case 'alvo': {
            if (typeof valor !== 'string') {
                diagnosticos.push({
                    codigo: 'parametro-tipo-invalido',
                    severidade: 'erro',
                    mensagem: `Nó "${noId}": parâmetro de alvo "${def.chave}" deve ser um identificador textual.`,
                    noId,
                });
            }
            else if (def.obrigatorio && valor.trim().length === 0) {
                diagnosticos.push({
                    codigo: 'parametro-obrigatorio-ausente',
                    severidade: 'erro',
                    mensagem: `Nó "${noId}": alvo obrigatório "${def.chave}" não selecionado.`,
                    noId,
                });
            }
            break;
        }
        case 'numero': {
            if (typeof valor !== 'number' || !Number.isFinite(valor)) {
                diagnosticos.push({
                    codigo: 'parametro-tipo-invalido',
                    severidade: 'erro',
                    mensagem: `Nó "${noId}": parâmetro "${def.chave}" deve ser um número válido.`,
                    noId,
                });
            }
            else {
                if (def.minimo !== undefined && valor < def.minimo) {
                    diagnosticos.push({
                        codigo: 'parametro-fora-do-intervalo',
                        severidade: 'erro',
                        mensagem: `Nó "${noId}": parâmetro "${def.chave}" (${valor}) é menor que o mínimo (${def.minimo}).`,
                        noId,
                    });
                }
                if (def.maximo !== undefined && valor > def.maximo) {
                    diagnosticos.push({
                        codigo: 'parametro-fora-do-intervalo',
                        severidade: 'erro',
                        mensagem: `Nó "${noId}": parâmetro "${def.chave}" (${valor}) é maior que o máximo (${def.maximo}).`,
                        noId,
                    });
                }
            }
            break;
        }
        case 'booleano': {
            if (typeof valor !== 'boolean') {
                diagnosticos.push({
                    codigo: 'parametro-tipo-invalido',
                    severidade: 'erro',
                    mensagem: `Nó "${noId}": parâmetro "${def.chave}" deve ser booleano.`,
                    noId,
                });
            }
            break;
        }
        case 'opcao': {
            if (typeof valor !== 'string') {
                diagnosticos.push({
                    codigo: 'parametro-tipo-invalido',
                    severidade: 'erro',
                    mensagem: `Nó "${noId}": parâmetro "${def.chave}" deve ser texto de opção.`,
                    noId,
                });
            }
            else if (def.opcoes && !def.opcoes.includes(valor)) {
                diagnosticos.push({
                    codigo: 'parametro-opcao-invalida',
                    severidade: 'erro',
                    mensagem: `Nó "${noId}": valor "${valor}" não é uma opção válida para "${def.chave}".`,
                    noId,
                });
            }
            break;
        }
        case 'lista': {
            if (!Array.isArray(valor)) {
                diagnosticos.push({
                    codigo: 'parametro-tipo-invalido',
                    severidade: 'erro',
                    mensagem: `Nó "${noId}": parâmetro "${def.chave}" deve ser uma lista.`,
                    noId,
                });
            }
            break;
        }
        case 'objeto': {
            if (typeof valor !== 'object' || Array.isArray(valor)) {
                diagnosticos.push({
                    codigo: 'parametro-tipo-invalido',
                    severidade: 'erro',
                    mensagem: `Nó "${noId}": parâmetro "${def.chave}" deve ser um objeto.`,
                    noId,
                });
            }
            break;
        }
    }
}
function noEhTerminal(def) {
    if (def.categoria === 'fim' || def.terminal === true) {
        return true;
    }
    return def.saidas.some((s) => s.terminal === true);
}
/**
 * Valida estruturalmente um `DocumentoFluxo` contra um `CatalogoDeFluxo`.
 * Não muta o documento nem o catálogo.
 */
export function validarFluxo(fluxo, catalogo, limitesOverride) {
    const diagnosticos = [];
    const limites = resolverLimites(catalogo, limitesOverride);
    const definicoesPorTipo = indexarCatalogo(catalogo);
    if (!Number.isInteger(fluxo.versao) ||
        fluxo.versao < 1 ||
        fluxo.versao > VERSAO_FORMATO_FLUXO) {
        diagnosticos.push({
            codigo: 'versao-nao-suportada',
            severidade: 'erro',
            mensagem: `Versão de formato ${fluxo.versao} não é suportada (máxima: ${VERSAO_FORMATO_FLUXO}).`,
        });
    }
    if (fluxo.catalogoApp === catalogo.appId && fluxo.versaoCatalogo > catalogo.versaoCatalogo) {
        diagnosticos.push({
            codigo: 'catalogo-mais-novo',
            severidade: 'erro',
            mensagem: `Fluxo usa a versão ${fluxo.versaoCatalogo} do catálogo "${catalogo.appId}", mas este aplicativo só conhece até a ${catalogo.versaoCatalogo}.`,
        });
    }
    if (fluxo.catalogoApp !== catalogo.appId) {
        diagnosticos.push({
            codigo: 'catalogo-incompativel',
            severidade: 'erro',
            mensagem: `Fluxo pertence ao aplicativo "${fluxo.catalogoApp}", mas o catálogo ativo é "${catalogo.appId}".`,
        });
    }
    if (fluxo.nos.length > limites.maxNos) {
        diagnosticos.push({
            codigo: 'limite-nos-excedido',
            severidade: 'erro',
            mensagem: `O fluxo tem ${fluxo.nos.length} nós, acima do limite de ${limites.maxNos}.`,
        });
    }
    if (fluxo.conexoes.length > limites.maxConexoes) {
        diagnosticos.push({
            codigo: 'limite-conexoes-excedido',
            severidade: 'erro',
            mensagem: `O fluxo tem ${fluxo.conexoes.length} conexões, acima do limite de ${limites.maxConexoes}.`,
        });
    }
    // 1. Validar nós: IDs únicos, catálogo, parâmetros e contagem de entradas
    const nosPorId = new Map();
    const defsPorNoId = new Map();
    const entradasEncontradas = [];
    for (const no of fluxo.nos) {
        if (nosPorId.has(no.id)) {
            diagnosticos.push({
                codigo: 'no-id-duplicado',
                severidade: 'erro',
                mensagem: `ID de nó duplicado: "${no.id}".`,
                noId: no.id,
            });
            continue;
        }
        nosPorId.set(no.id, no);
        const def = definicoesPorTipo.get(no.tipo);
        if (!def) {
            diagnosticos.push({
                codigo: 'no-tipo-desconhecido',
                severidade: 'erro',
                mensagem: `Nó "${no.id}" usa tipo "${no.tipo}", que não está declarado no catálogo de "${catalogo.appId}".`,
                noId: no.id,
            });
            continue;
        }
        defsPorNoId.set(no.id, def);
        if (def.categoria === 'evento') {
            entradasEncontradas.push(no);
        }
        const chavesDeclaradas = new Set();
        for (const defParam of def.parametros) {
            chavesDeclaradas.add(defParam.chave);
            validarValorParametro(no.id, defParam, no.parametros[defParam.chave], diagnosticos);
        }
        for (const chave of Object.keys(no.parametros)) {
            if (!chavesDeclaradas.has(chave)) {
                diagnosticos.push({
                    codigo: 'parametro-desconhecido',
                    severidade: 'erro',
                    mensagem: `Nó "${no.id}": parâmetro "${chave}" não está declarado no tipo "${no.tipo}".`,
                    noId: no.id,
                });
            }
        }
    }
    if (entradasEncontradas.length === 0) {
        diagnosticos.push({
            codigo: 'sem-entrada',
            severidade: 'erro',
            mensagem: 'O fluxo precisa de exatamente 1 nó de entrada (categoria "evento").',
        });
    }
    else if (entradasEncontradas.length > 1) {
        for (let i = 1; i < entradasEncontradas.length; i++) {
            const extra = entradasEncontradas[i];
            diagnosticos.push({
                codigo: 'multiplas-entradas',
                severidade: 'erro',
                mensagem: `O fluxo permite apenas 1 nó de entrada; nó extra "${extra.id}".`,
                noId: extra.id,
            });
        }
    }
    // 2. Validar conexões
    const idsConexao = new Set();
    const assinaturasConexao = new Set();
    const conexoesValidas = [];
    const conexoesPorSaida = new Map();
    const conexoesPorEntrada = new Map();
    for (const con of fluxo.conexoes) {
        if (idsConexao.has(con.id)) {
            diagnosticos.push({
                codigo: 'conexao-id-duplicado',
                severidade: 'erro',
                mensagem: `ID de conexão duplicado: "${con.id}".`,
                noId: con.origemNo,
                saida: con.origemSaida,
                conexaoId: con.id,
            });
            continue;
        }
        idsConexao.add(con.id);
        const noOrigem = nosPorId.get(con.origemNo);
        const noDestino = nosPorId.get(con.destinoNo);
        let conexaoOk = true;
        if (!noOrigem) {
            diagnosticos.push({
                codigo: 'conexao-origem-inexistente',
                severidade: 'erro',
                mensagem: `Conexão "${con.id}": nó de origem "${con.origemNo}" não existe.`,
                conexaoId: con.id,
            });
            conexaoOk = false;
        }
        if (!noDestino) {
            diagnosticos.push({
                codigo: 'conexao-destino-inexistente',
                severidade: 'erro',
                mensagem: `Conexão "${con.id}": nó de destino "${con.destinoNo}" não existe.`,
                noId: noOrigem ? con.origemNo : undefined,
                saida: noOrigem ? con.origemSaida : undefined,
                conexaoId: con.id,
            });
            conexaoOk = false;
        }
        if (!conexaoOk)
            continue;
        const defOrigem = defsPorNoId.get(con.origemNo);
        const defDestino = defsPorNoId.get(con.destinoNo);
        if (!defOrigem || !defDestino)
            continue;
        const portaSaida = defOrigem.saidas.find((p) => p.id === con.origemSaida);
        if (!portaSaida) {
            diagnosticos.push({
                codigo: 'conexao-saida-inexistente',
                severidade: 'erro',
                mensagem: `Conexão "${con.id}": saída "${con.origemSaida}" não existe no nó "${con.origemNo}".`,
                noId: con.origemNo,
                saida: con.origemSaida,
                conexaoId: con.id,
            });
            conexaoOk = false;
        }
        const portaEntrada = defDestino.entradas.find((p) => p.id === con.destinoEntrada);
        if (!portaEntrada) {
            diagnosticos.push({
                codigo: 'conexao-entrada-inexistente',
                severidade: 'erro',
                mensagem: `Conexão "${con.id}": entrada "${con.destinoEntrada}" não existe no nó "${con.destinoNo}".`,
                noId: con.destinoNo,
                conexaoId: con.id,
            });
            conexaoOk = false;
        }
        if (!conexaoOk || !portaSaida || !portaEntrada)
            continue;
        if (portaSaida.tipo !== portaEntrada.tipo) {
            diagnosticos.push({
                codigo: 'conexao-tipos-incompativeis',
                severidade: 'erro',
                mensagem: `Conexão "${con.id}": saída "${con.origemSaida}" (${portaSaida.tipo}) incompatível com entrada "${con.destinoEntrada}" (${portaEntrada.tipo}).`,
                noId: con.origemNo,
                saida: con.origemSaida,
                conexaoId: con.id,
            });
            continue;
        }
        const assinatura = `${con.origemNo}:${con.origemSaida}->${con.destinoNo}:${con.destinoEntrada}`;
        if (assinaturasConexao.has(assinatura)) {
            diagnosticos.push({
                codigo: 'conexao-duplicada',
                severidade: 'erro',
                mensagem: `Conexão duplicada entre "${con.origemNo}.${con.origemSaida}" e "${con.destinoNo}.${con.destinoEntrada}".`,
                noId: con.origemNo,
                saida: con.origemSaida,
                conexaoId: con.id,
            });
            continue;
        }
        assinaturasConexao.add(assinatura);
        const chaveSaida = `${con.origemNo}:${con.origemSaida}`;
        const listaSaida = conexoesPorSaida.get(chaveSaida) ?? [];
        listaSaida.push(con);
        conexoesPorSaida.set(chaveSaida, listaSaida);
        const chaveEntrada = `${con.destinoNo}:${con.destinoEntrada}`;
        const listaEntrada = conexoesPorEntrada.get(chaveEntrada) ?? [];
        listaEntrada.push(con);
        conexoesPorEntrada.set(chaveEntrada, listaEntrada);
        conexoesValidas.push(con);
    }
    // Verificar multiplicidade de saídas e portas obrigatórias
    for (const [noId, def] of defsPorNoId.entries()) {
        for (const porta of def.saidas) {
            const chave = `${noId}:${porta.id}`;
            const conectadas = conexoesPorSaida.get(chave) ?? [];
            const permiteMultipla = porta.multipla === true;
            if (porta.obrigatoria && conectadas.length === 0) {
                diagnosticos.push({
                    codigo: 'saida-obrigatoria-desconectada',
                    severidade: 'erro',
                    mensagem: `Nó "${noId}": saída obrigatória "${porta.rotulo}" (${porta.id}) está desconectada.`,
                    noId,
                    saida: porta.id,
                });
            }
            if (!permiteMultipla && conectadas.length > 1) {
                for (let i = 1; i < conectadas.length; i++) {
                    const extra = conectadas[i];
                    diagnosticos.push({
                        codigo: 'saida-multipla-nao-permitida',
                        severidade: 'erro',
                        mensagem: `Nó "${noId}": saída "${porta.id}" não permite múltiplas conexões.`,
                        noId,
                        saida: porta.id,
                        conexaoId: extra.id,
                    });
                }
            }
        }
        for (const porta of def.entradas) {
            if (porta.obrigatoria) {
                const chave = `${noId}:${porta.id}`;
                const conectadas = conexoesPorEntrada.get(chave) ?? [];
                if (conectadas.length === 0) {
                    diagnosticos.push({
                        codigo: 'entrada-obrigatoria-desconectada',
                        severidade: 'erro',
                        mensagem: `Nó "${noId}": entrada obrigatória "${porta.rotulo}" (${porta.id}) está desconectada.`,
                        noId,
                    });
                }
            }
        }
    }
    // 3. Grafo de adjacência para ciclos, alcançabilidade, término e profundidade
    const adjacencia = new Map();
    for (const con of conexoesValidas) {
        const lista = adjacencia.get(con.origemNo) ?? [];
        lista.push(con);
        adjacencia.set(con.origemNo, lista);
    }
    // 3a. Detecção de ciclos livres (DFS 3-cores em todo o grafo)
    const cor = new Map(); // 0=branco, 1=cinza, 2=preto
    let temCiclo = false;
    const visitarCiclo = (noId) => {
        cor.set(noId, 1);
        const arestas = adjacencia.get(noId) ?? [];
        for (const aresta of arestas) {
            const estadoDestino = cor.get(aresta.destinoNo) ?? 0;
            if (estadoDestino === 1) {
                temCiclo = true;
                diagnosticos.push({
                    codigo: 'ciclo-detectado',
                    severidade: 'erro',
                    mensagem: `Ciclo detectado na conexão "${aresta.id}" (${aresta.origemNo}.${aresta.origemSaida} -> ${aresta.destinoNo}).`,
                    noId: aresta.origemNo,
                    saida: aresta.origemSaida,
                    conexaoId: aresta.id,
                });
            }
            else if (estadoDestino === 0) {
                visitarCiclo(aresta.destinoNo);
            }
        }
        cor.set(noId, 2);
    };
    for (const noId of nosPorId.keys()) {
        if ((cor.get(noId) ?? 0) === 0) {
            visitarCiclo(noId);
        }
    }
    // 3b. Alcançabilidade, nós soltos, término alcançável e limites de caminho
    if (entradasEncontradas.length === 1) {
        const entrada = entradasEncontradas[0];
        const alcancaveis = new Set();
        const fila = [entrada.id];
        alcancaveis.add(entrada.id);
        while (fila.length > 0) {
            const atual = fila.shift();
            const arestas = adjacencia.get(atual) ?? [];
            for (const aresta of arestas) {
                if (!alcancaveis.has(aresta.destinoNo)) {
                    alcancaveis.add(aresta.destinoNo);
                    fila.push(aresta.destinoNo);
                }
            }
        }
        // Nós soltos (inalcançáveis a partir da entrada) -> aviso
        for (const noId of nosPorId.keys()) {
            if (!alcancaveis.has(noId)) {
                diagnosticos.push({
                    codigo: 'no-solto',
                    severidade: 'aviso',
                    mensagem: `Nó "${noId}" não é alcançável a partir da entrada e nunca será executado.`,
                    noId,
                });
            }
        }
        // Término alcançável
        let encontrouTermino = false;
        for (const noId of alcancaveis) {
            const def = defsPorNoId.get(noId);
            if (def && noEhTerminal(def)) {
                encontrouTermino = true;
                break;
            }
        }
        if (!encontrouTermino) {
            diagnosticos.push({
                codigo: 'termino-inalcancavel',
                severidade: 'erro',
                mensagem: 'Nenhum término alcançável (nó "fim" ou saída terminal) a partir da entrada.',
                noId: entrada.id,
            });
        }
        // Profundidade máxima e estimativa de passos (somente se acíclico)
        if (!temCiclo) {
            const memoProfundidade = new Map();
            const calcularProfundidade = (noId) => {
                const cached = memoProfundidade.get(noId);
                if (cached !== undefined)
                    return cached;
                const arestas = adjacencia.get(noId) ?? [];
                let maxFilho = 0;
                for (const a of arestas) {
                    const d = calcularProfundidade(a.destinoNo);
                    if (d > maxFilho)
                        maxFilho = d;
                }
                const total = 1 + maxFilho;
                memoProfundidade.set(noId, total);
                return total;
            };
            const profundidadeMaxima = calcularProfundidade(entrada.id);
            if (profundidadeMaxima > limites.maxProfundidade) {
                diagnosticos.push({
                    codigo: 'limite-profundidade-excedido',
                    severidade: 'erro',
                    mensagem: `Profundidade do fluxo (${profundidadeMaxima}) excede o limite de ${limites.maxProfundidade}.`,
                    noId: entrada.id,
                });
            }
            if (alcancaveis.size > limites.maxPassosExecucao) {
                diagnosticos.push({
                    codigo: 'limite-passos-excedido',
                    severidade: 'erro',
                    mensagem: `O fluxo alcança ${alcancaveis.size} passos potenciais, acima do limite de ${limites.maxPassosExecucao}.`,
                    noId: entrada.id,
                });
            }
        }
    }
    const erros = diagnosticos.filter((d) => d.severidade === 'erro');
    const avisos = diagnosticos.filter((d) => d.severidade === 'aviso');
    return {
        valido: erros.length === 0,
        erros,
        avisos,
        diagnosticos,
    };
}
/**
 * Indica se um documento de fluxo pode ser ativado/publicado para execução.
 * Bloqueia ativação sempre que houver qualquer erro estrutural.
 */
export function podeAtivarFluxo(fluxo, catalogo, limitesOverride) {
    return validarFluxo(fluxo, catalogo, limitesOverride).valido;
}
/**
 * Salva um rascunho de fluxo:
 * - Se for válido, promove o rascunho para a revisão ativa (`ativo.revisao + 1`) e remove `rascunhoInvalido`.
 * - Se tiver erros, preserva integralmente a revisão ativa publicada (`ativo`) e guarda o rascunho
 *   em `rascunhoInvalido` para retomada posterior.
 * Nunca muta `ativo` nem `rascunho`.
 */
export function salvarRascunhoFluxo(ativo, rascunho, catalogo, opcoes) {
    const validacao = validarFluxo(rascunho, catalogo, opcoes?.limites);
    if (validacao.valido) {
        const promovido = clonarDocumentoFluxo(rascunho);
        const { rascunhoInvalido: _descartado, ...semRascunho } = promovido;
        return {
            documento: {
                ...semRascunho,
                revisao: ativo.revisao + 1,
            },
            validacao,
            ativado: true,
        };
    }
    const copiaAtivo = clonarDocumentoFluxo(ativo);
    const copiaRascunho = clonarDocumentoFluxo(rascunho);
    const salvoEm = opcoes?.agora ?? new Date().toISOString();
    const motivo = opcoes?.motivo ??
        validacao.erros[0]?.mensagem ??
        'Rascunho salvo com pendências de validação.';
    return {
        documento: {
            ...copiaAtivo,
            rascunhoInvalido: {
                salvoEm,
                revisaoBase: copiaAtivo.revisao,
                nos: copiaRascunho.nos,
                conexoes: copiaRascunho.conexoes,
                ...(copiaRascunho.layout !== undefined ? { layout: copiaRascunho.layout } : {}),
                ...(copiaRascunho.grupos !== undefined ? { grupos: copiaRascunho.grupos } : {}),
                motivo,
            },
        },
        validacao,
        ativado: false,
    };
}
