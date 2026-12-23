/**
 * Núcleo puro do Editor de Fluxos — Motor de execução (FG06, FG07, FG08, FG09).
 *
 * Sem dependências de DOM, Preact ou código específico de aplicativos.
 * Roda em Node, testes unitários e Worker da Mesa.
 */
import { clonarDocumentoFluxo, indexarCatalogo, } from './formato.js';
import { detectarConflitosParalelos, ehNoDividir, ehNoReunir, } from './paralelismo.js';
import { criarEscopoVariaveisLocais, escolherPonderado, } from './variaveis.js';
export function criarRelogioReal() {
    return {
        agora: () => Date.now(),
        agendar(ms, aoDisparar) {
            const id = setTimeout(aoDisparar, Math.max(0, ms));
            return () => clearTimeout(id);
        },
    };
}
export function criarRelogioSimulado(tempoInicialMs = 0) {
    let tempoAtual = tempoInicialMs;
    let proximoId = 1;
    const agendamentos = [];
    const dispararVencidos = () => {
        while (true) {
            let indiceProximo = -1;
            for (let i = 0; i < agendamentos.length; i++) {
                const item = agendamentos[i];
                if (item.cancelado)
                    continue;
                if (item.disparaEm <= tempoAtual) {
                    if (indiceProximo === -1 ||
                        item.disparaEm < agendamentos[indiceProximo].disparaEm ||
                        (item.disparaEm === agendamentos[indiceProximo].disparaEm &&
                            item.id < agendamentos[indiceProximo].id)) {
                        indiceProximo = i;
                    }
                }
            }
            if (indiceProximo === -1)
                break;
            const [disparado] = agendamentos.splice(indiceProximo, 1);
            if (disparado && !disparado.cancelado) {
                disparado.aoDisparar();
            }
        }
    };
    return {
        agora: () => tempoAtual,
        agendar(ms, aoDisparar) {
            const item = {
                id: proximoId++,
                disparaEm: tempoAtual + Math.max(0, ms),
                aoDisparar,
                cancelado: false,
            };
            agendamentos.push(item);
            return () => {
                item.cancelado = true;
            };
        },
        avancar(ms) {
            if (ms < 0)
                return;
            tempoAtual += ms;
            dispararVencidos();
        },
        pularProximaEspera() {
            let proximoTempo;
            for (const item of agendamentos) {
                if (item.cancelado)
                    continue;
                if (proximoTempo === undefined || item.disparaEm < proximoTempo) {
                    proximoTempo = item.disparaEm;
                }
            }
            if (proximoTempo === undefined)
                return false;
            tempoAtual = Math.max(tempoAtual, proximoTempo);
            dispararVencidos();
            return true;
        },
        pendentes() {
            return agendamentos.filter((a) => !a.cancelado).length;
        },
        limpar() {
            for (const item of agendamentos) {
                item.cancelado = true;
            }
            agendamentos.length = 0;
        },
    };
}
// ---------------------------------------------------------------------------
// Detecção de tipos de nó de controle
// ---------------------------------------------------------------------------
export function extrairDuracaoEsperaMs(no, def) {
    if (def.categoria !== 'controle')
        return null;
    if (typeof no.parametros.duracaoMs === 'number' && Number.isFinite(no.parametros.duracaoMs)) {
        return Math.max(0, no.parametros.duracaoMs);
    }
    if (typeof no.parametros.segundos === 'number' && Number.isFinite(no.parametros.segundos)) {
        return Math.max(0, no.parametros.segundos * 1000);
    }
    if (no.tipo.includes('esperar')) {
        return 0;
    }
    return null;
}
export function ehNoConfirmacao(no, def) {
    if (def.categoria !== 'controle')
        return false;
    return (no.tipo.includes('confirmar') ||
        no.tipo.includes('decisao') ||
        def.saidas.some((s) => s.id === 'cancelar'));
}
export function extrairOpcoesSorteio(no, def) {
    if (def.categoria !== 'controle')
        return null;
    const bruto = no.parametros.opcoes ?? no.parametros.pesos;
    if (!Array.isArray(bruto) && !no.tipo.includes('sorteio'))
        return null;
    if (!Array.isArray(bruto))
        return [];
    const opcoes = [];
    for (const item of bruto) {
        if (typeof item === 'object' && item !== null && !Array.isArray(item)) {
            const obj = item;
            opcoes.push({
                saida: typeof obj.saida === 'string' ? obj.saida : '',
                peso: typeof obj.peso === 'number' ? obj.peso : Number.NaN,
                ...(typeof obj.rotulo === 'string' ? { rotulo: obj.rotulo } : {}),
            });
        }
    }
    return opcoes;
}
export function encontrarConexaoPorSaidas(conexoes, saidasPreferenciais) {
    for (const saida of saidasPreferenciais) {
        const achada = conexoes.find((c) => c.origemSaida === saida);
        if (achada)
            return achada;
    }
    return undefined;
}
// ---------------------------------------------------------------------------
// Executor principal
// ---------------------------------------------------------------------------
/**
 * Executa uma ocorrência de um `DocumentoFluxo`, fixando sua `revisao` no disparo.
 * Nunca muta o `fluxo` de entrada.
 */
export function executarFluxo(fluxo, catalogo, adaptador, opcoes) {
    const docFixado = clonarDocumentoFluxo(fluxo);
    const revisaoFixada = docFixado.revisao;
    const relogio = opcoes.relogio ?? criarRelogioReal();
    const modo = opcoes.modo ?? 'ao-vivo';
    const maxPassos = opcoes.maxPassos ?? catalogo.limites?.maxPassosExecucao ?? 200;
    const fotografiaInicial = {
        ...(opcoes.fotografiaInicial ?? {}),
    };
    const defs = indexarCatalogo(catalogo);
    const nosPorId = new Map(docFixado.nos.map((n) => [n.id, n]));
    const conexoesPorOrigem = new Map();
    for (const con of docFixado.conexoes) {
        const lista = conexoesPorOrigem.get(con.origemNo) ?? [];
        lista.push(con);
        conexoesPorOrigem.set(con.origemNo, lista);
    }
    const escopoVariaveis = criarEscopoVariaveisLocais();
    const passos = [];
    const acoesRealizadas = [];
    const iniciadoEm = relogio.agora();
    let estado = 'em-andamento';
    let noAtual;
    let motivoFinal;
    let erroNoId;
    let concluidoEm;
    let decisaoPendente;
    let esperaPendente;
    let cancelado = false;
    let passosExecutadosCount = 0;
    let contadorSorteios = 0;
    // Idempotência por ocorrência + nó para confirmações
    const confirmacoesProcessadas = new Set();
    const resolversConfirmacao = new Map();
    const canceladoresAtivos = new Set();
    const construirInstantaneo = () => ({
        ocorrenciaId: opcoes.ocorrenciaId,
        ...(docFixado.idRegra !== undefined ? { idRegra: docFixado.idRegra } : {}),
        revisao: revisaoFixada,
        modo,
        estado,
        ...(noAtual !== undefined ? { noAtual } : {}),
        passos: [...passos],
        acoesRealizadas: [...acoesRealizadas],
        variaveisLocais: escopoVariaveis.listar(),
        ...(decisaoPendente !== undefined ? { decisaoPendente: { ...decisaoPendente } } : {}),
        ...(esperaPendente !== undefined ? { esperaPendente: { ...esperaPendente } } : {}),
        ...(motivoFinal !== undefined ? { motivoFinal } : {}),
        ...(erroNoId !== undefined ? { erroNoId } : {}),
        iniciadoEm,
        ...(concluidoEm !== undefined ? { concluidoEm } : {}),
    });
    const notificar = () => {
        opcoes.aoAtualizar?.(construirInstantaneo());
    };
    const limparPendentes = () => {
        for (const cancelarFn of canceladoresAtivos) {
            cancelarFn();
        }
        canceladoresAtivos.clear();
        esperaPendente = undefined;
        if (decisaoPendente && !decisaoPendente.resolvida) {
            decisaoPendente = { ...decisaoPendente, resolvida: true };
        }
    };
    const interromper = (novoEstado, motivo, noFalha) => {
        if (estado === 'concluido' ||
            estado === 'interrompido-erro' ||
            estado === 'interrompido-desconhecido' ||
            estado === 'cancelado') {
            return;
        }
        cancelado = true;
        estado = novoEstado;
        motivoFinal = motivo;
        if (noFalha !== undefined)
            erroNoId = noFalha;
        concluidoEm = relogio.agora();
        limparPendentes();
        notificar();
    };
    const obterContexto = async (usarFotografiaInicial) => {
        const base = usarFotografiaInicial
            ? fotografiaInicial
            : adaptador.lerContextoAtual
                ? await adaptador.lerContextoAtual()
                : fotografiaInicial;
        return {
            ...base,
            $variaveis: escopoVariaveis.listar(),
        };
    };
    const avaliarCondicaoCompleta = async (no, usarFotografiaInicial) => {
        const contexto = await obterContexto(usarFotografiaInicial);
        const info = {
            ocorrenciaId: opcoes.ocorrenciaId,
            usouFotografiaInicial: usarFotografiaInicial,
        };
        let resultado;
        const regras = no.parametros.regras;
        if (Array.isArray(regras) && regras.length > 0) {
            const operador = no.parametros.operador === 'qualquer' ? 'qualquer' : 'todas';
            let viuDesconhecido = false;
            let motivoDesconhecido;
            let resolvido;
            for (let i = 0; i < regras.length; i++) {
                const sub = regras[i];
                const subParams = typeof sub === 'object' && sub !== null && !Array.isArray(sub)
                    ? sub
                    : { regra: sub ?? null };
                const subNo = {
                    id: `${no.id}#${i}`,
                    tipo: no.tipo,
                    parametros: subParams,
                };
                const r = await adaptador.avaliarCondicao(subNo, contexto, info);
                if (r.estado === 'erro') {
                    resolvido = r;
                    break;
                }
                if (operador === 'todas') {
                    if (r.estado === 'falso') {
                        resolvido = r;
                        break;
                    }
                    if (r.estado === 'desconhecido') {
                        viuDesconhecido = true;
                        motivoDesconhecido ??= r.motivo;
                    }
                }
                else {
                    if (r.estado === 'verdadeiro') {
                        resolvido = r;
                        break;
                    }
                    if (r.estado === 'desconhecido') {
                        viuDesconhecido = true;
                        motivoDesconhecido ??= r.motivo;
                    }
                }
            }
            if (resolvido) {
                resultado = resolvido;
            }
            else if (viuDesconhecido) {
                resultado = {
                    estado: 'desconhecido',
                    motivo: motivoDesconhecido ?? 'Condição composta possui item desconhecido.',
                };
            }
            else {
                resultado = {
                    estado: operador === 'todas' ? 'verdadeiro' : 'falso',
                };
            }
        }
        else {
            resultado = await adaptador.avaliarCondicao(no, contexto, info);
        }
        if (no.parametros.negar === true) {
            if (resultado.estado === 'verdadeiro') {
                return {
                    ...resultado,
                    estado: 'falso',
                    motivo: resultado.motivo ? `Negação de: ${resultado.motivo}` : 'Condição negada (falso).',
                };
            }
            if (resultado.estado === 'falso') {
                return {
                    ...resultado,
                    estado: 'verdadeiro',
                    motivo: resultado.motivo ? `Negação de: ${resultado.motivo}` : 'Condição negada (verdadeiro).',
                };
            }
            // 'desconhecido' e 'erro' permanecem inalterados sob negação
        }
        return resultado;
    };
    const percorrer = async (noInicialId, usarFotografiaInicialInicial, pararEmReunir) => {
        let atualId = noInicialId;
        let usarFotografiaInicial = usarFotografiaInicialInicial;
        while (atualId !== undefined && !cancelado) {
            if (passosExecutadosCount >= maxPassos) {
                interromper('interrompido-erro', `Limite máximo de ${maxPassos} passos por execução atingido.`, atualId);
                return {};
            }
            const no = nosPorId.get(atualId);
            if (!no) {
                interromper('interrompido-erro', `Nó "${atualId}" não encontrado no documento.`, atualId);
                return {};
            }
            const def = defs.get(no.tipo);
            if (!def) {
                interromper('interrompido-erro', `Tipo "${no.tipo}" do nó "${no.id}" não existe no catálogo de "${catalogo.appId}".`, no.id);
                return {};
            }
            if (pararEmReunir && ehNoReunir(no, def)) {
                return { reuniaoId: no.id };
            }
            if (opcoes.aguardarPermissaoPasso) {
                await opcoes.aguardarPermissaoPasso(no.id);
                if (cancelado)
                    return {};
            }
            passosExecutadosCount++;
            noAtual = no.id;
            const passoInicio = relogio.agora();
            const conexoesSaida = conexoesPorOrigem.get(no.id) ?? [];
            // 1. Evento (entrada)
            if (def.categoria === 'evento') {
                const prox = encontrarConexaoPorSaidas(conexoesSaida, ['proximo']) ?? conexoesSaida[0];
                passos.push({
                    ordem: passos.length + 1,
                    noId: no.id,
                    tipo: no.tipo,
                    categoria: def.categoria,
                    estado: 'ok',
                    ...(prox !== undefined ? { saidaEscolhida: prox.origemSaida } : {}),
                    iniciadoEm: passoInicio,
                    concluidoEm: relogio.agora(),
                });
                notificar();
                atualId = prox?.destinoNo;
                continue;
            }
            // 2. Fim
            if (def.categoria === 'fim' || def.terminal === true) {
                passos.push({
                    ordem: passos.length + 1,
                    noId: no.id,
                    tipo: no.tipo,
                    categoria: def.categoria,
                    estado: 'ok',
                    iniciadoEm: passoInicio,
                    concluidoEm: relogio.agora(),
                });
                notificar();
                return {};
            }
            // 3. Condição
            if (def.categoria === 'condicao') {
                const res = await avaliarCondicaoCompleta(no, usarFotografiaInicial);
                if (cancelado)
                    return {};
                if (res.estado === 'erro') {
                    passos.push({
                        ordem: passos.length + 1,
                        noId: no.id,
                        tipo: no.tipo,
                        categoria: def.categoria,
                        estado: 'erro',
                        motivo: res.motivo ?? 'Erro ao avaliar condição.',
                        usouFotografiaInicial: usarFotografiaInicial,
                        iniciadoEm: passoInicio,
                        concluidoEm: relogio.agora(),
                    });
                    interromper('interrompido-erro', res.motivo ?? `Erro na condição "${no.id}".`, no.id);
                    return {};
                }
                if (res.estado === 'desconhecido') {
                    const conDesconhecido = encontrarConexaoPorSaidas(conexoesSaida, ['desconhecido']);
                    passos.push({
                        ordem: passos.length + 1,
                        noId: no.id,
                        tipo: no.tipo,
                        categoria: def.categoria,
                        estado: 'desconhecido',
                        ...(conDesconhecido !== undefined ? { saidaEscolhida: conDesconhecido.origemSaida } : {}),
                        motivo: res.motivo ?? 'Condição retornou resultado desconhecido.',
                        usouFotografiaInicial: usarFotografiaInicial,
                        iniciadoEm: passoInicio,
                        concluidoEm: relogio.agora(),
                    });
                    if (conDesconhecido) {
                        notificar();
                        atualId = conDesconhecido.destinoNo;
                        continue;
                    }
                    // Nunca escolhe o caminho 'nao' quando o resultado é 'desconhecido'!
                    interromper('interrompido-desconhecido', res.motivo ?? `Condição "${no.id}" retornou desconhecido e interrompeu a avaliação.`, no.id);
                    return {};
                }
                const saidas = res.estado === 'verdadeiro'
                    ? ['sim', 'verdadeiro', 'true', 'proximo']
                    : ['nao', 'falso', 'false'];
                const prox = encontrarConexaoPorSaidas(conexoesSaida, saidas);
                passos.push({
                    ordem: passos.length + 1,
                    noId: no.id,
                    tipo: no.tipo,
                    categoria: def.categoria,
                    estado: res.estado,
                    ...(prox !== undefined ? { saidaEscolhida: prox.origemSaida } : {}),
                    ...(res.motivo !== undefined ? { motivo: res.motivo } : {}),
                    usouFotografiaInicial: usarFotografiaInicial,
                    iniciadoEm: passoInicio,
                    concluidoEm: relogio.agora(),
                });
                notificar();
                atualId = prox?.destinoNo;
                continue;
            }
            // 4. Ação ou Integração
            if (def.categoria === 'acao' || def.categoria === 'integracao') {
                const contexto = await obterContexto(false);
                if (cancelado)
                    return {};
                const res = await adaptador.executarAcao(no, contexto, {
                    ocorrenciaId: opcoes.ocorrenciaId,
                });
                if (cancelado)
                    return {};
                usarFotografiaInicial = false;
                if (res.estado === 'erro') {
                    passos.push({
                        ordem: passos.length + 1,
                        noId: no.id,
                        tipo: no.tipo,
                        categoria: def.categoria,
                        estado: 'erro',
                        motivo: res.motivo ?? `Erro ao executar ação "${no.id}".`,
                        iniciadoEm: passoInicio,
                        concluidoEm: relogio.agora(),
                    });
                    interromper('interrompido-erro', res.motivo ?? `Ação "${no.id}" falhou após ${acoesRealizadas.length} ação(ões) já concluída(s).`, no.id);
                    return {};
                }
                if (res.estado === 'cancelado') {
                    passos.push({
                        ordem: passos.length + 1,
                        noId: no.id,
                        tipo: no.tipo,
                        categoria: def.categoria,
                        estado: 'cancelado',
                        motivo: res.motivo ?? `Ação "${no.id}" cancelada.`,
                        iniciadoEm: passoInicio,
                        concluidoEm: relogio.agora(),
                    });
                    interromper('cancelado', res.motivo ?? `Execução cancelada na ação "${no.id}".`, no.id);
                    return {};
                }
                acoesRealizadas.push(no.id);
                const prox = encontrarConexaoPorSaidas(conexoesSaida, ['proximo']) ?? conexoesSaida[0];
                passos.push({
                    ordem: passos.length + 1,
                    noId: no.id,
                    tipo: no.tipo,
                    categoria: def.categoria,
                    estado: 'ok',
                    ...(prox !== undefined ? { saidaEscolhida: prox.origemSaida } : {}),
                    ...(res.motivo !== undefined ? { motivo: res.motivo } : {}),
                    ...(res.efeito !== undefined ? { efeito: res.efeito } : {}),
                    iniciadoEm: passoInicio,
                    concluidoEm: relogio.agora(),
                });
                notificar();
                atualId = prox?.destinoNo;
                continue;
            }
            // 5. Variável local / Contador (FG08)
            if (def.categoria === 'variavel') {
                usarFotografiaInicial = false;
                const nome = typeof no.parametros.nome === 'string' ? no.parametros.nome : '';
                const operacao = typeof no.parametros.operacao === 'string'
                    ? no.parametros.operacao
                    : no.tipo.includes('contador')
                        ? 'incrementar'
                        : 'definir';
                if (operacao === 'incrementar') {
                    const incremento = typeof no.parametros.incremento === 'number' ? no.parametros.incremento : 1;
                    const limiteMaximo = typeof no.parametros.limiteMaximo === 'number'
                        ? no.parametros.limiteMaximo
                        : undefined;
                    const resInc = escopoVariaveis.incrementarContador(nome, incremento, limiteMaximo);
                    if (!resInc.ok) {
                        passos.push({
                            ordem: passos.length + 1,
                            noId: no.id,
                            tipo: no.tipo,
                            categoria: def.categoria,
                            estado: 'erro',
                            motivo: resInc.motivo,
                            iniciadoEm: passoInicio,
                            concluidoEm: relogio.agora(),
                        });
                        interromper('interrompido-erro', resInc.motivo, no.id);
                        return {};
                    }
                    const prox = encontrarConexaoPorSaidas(conexoesSaida, ['proximo']) ?? conexoesSaida[0];
                    passos.push({
                        ordem: passos.length + 1,
                        noId: no.id,
                        tipo: no.tipo,
                        categoria: def.categoria,
                        estado: 'ok',
                        ...(prox !== undefined ? { saidaEscolhida: prox.origemSaida } : {}),
                        efeito: { variavel: nome, valor: resInc.valor, atingiuLimite: resInc.atingiuLimite },
                        iniciadoEm: passoInicio,
                        concluidoEm: relogio.agora(),
                    });
                    notificar();
                    atualId = prox?.destinoNo;
                    continue;
                }
                else {
                    const tipoVar = (no.parametros.tipo ?? 'texto');
                    const valorVar = no.parametros.valor;
                    const resDef = escopoVariaveis.definir(nome, tipoVar, valorVar);
                    if (!resDef.ok) {
                        passos.push({
                            ordem: passos.length + 1,
                            noId: no.id,
                            tipo: no.tipo,
                            categoria: def.categoria,
                            estado: 'erro',
                            motivo: resDef.motivo,
                            iniciadoEm: passoInicio,
                            concluidoEm: relogio.agora(),
                        });
                        interromper('interrompido-erro', resDef.motivo, no.id);
                        return {};
                    }
                    const prox = encontrarConexaoPorSaidas(conexoesSaida, ['proximo']) ?? conexoesSaida[0];
                    passos.push({
                        ordem: passos.length + 1,
                        noId: no.id,
                        tipo: no.tipo,
                        categoria: def.categoria,
                        estado: 'ok',
                        ...(prox !== undefined ? { saidaEscolhida: prox.origemSaida } : {}),
                        efeito: { variavel: nome, tipo: tipoVar, valor: valorVar },
                        iniciadoEm: passoInicio,
                        concluidoEm: relogio.agora(),
                    });
                    notificar();
                    atualId = prox?.destinoNo;
                    continue;
                }
            }
            // 6. Controle: Dividir (paralelismo FG09)
            if (ehNoDividir(no, def)) {
                usarFotografiaInicial = false;
                passos.push({
                    ordem: passos.length + 1,
                    noId: no.id,
                    tipo: no.tipo,
                    categoria: def.categoria,
                    estado: 'ok',
                    motivo: `Dividindo em ${conexoesSaida.length} ramo(s) paralelo(s).`,
                    iniciadoEm: passoInicio,
                    concluidoEm: relogio.agora(),
                });
                notificar();
                const resultadosRamos = await Promise.all(conexoesSaida.map((con) => percorrer(con.destinoNo, false, true)));
                if (cancelado)
                    return {};
                const reuniaoId = resultadosRamos.find((r) => r.reuniaoId !== undefined)?.reuniaoId;
                if (reuniaoId) {
                    // Executa o nó reunir uma única vez e continua após ele
                    const noReunir = nosPorId.get(reuniaoId);
                    const saidasReunir = conexoesPorOrigem.get(reuniaoId) ?? [];
                    const proxReunir = encontrarConexaoPorSaidas(saidasReunir, ['proximo']) ?? saidasReunir[0];
                    passos.push({
                        ordem: passos.length + 1,
                        noId: noReunir.id,
                        tipo: noReunir.tipo,
                        categoria: 'controle',
                        estado: 'ok',
                        ...(proxReunir !== undefined ? { saidaEscolhida: proxReunir.origemSaida } : {}),
                        motivo: 'Todos os ramos paralelos concluídos.',
                        iniciadoEm: relogio.agora(),
                        concluidoEm: relogio.agora(),
                    });
                    notificar();
                    atualId = proxReunir?.destinoNo;
                    continue;
                }
                return {};
            }
            // 7. Controle: Reunir (fora de ramo paralelo -> apenas repassa)
            if (ehNoReunir(no, def)) {
                const prox = encontrarConexaoPorSaidas(conexoesSaida, ['proximo']) ?? conexoesSaida[0];
                passos.push({
                    ordem: passos.length + 1,
                    noId: no.id,
                    tipo: no.tipo,
                    categoria: def.categoria,
                    estado: 'ok',
                    ...(prox !== undefined ? { saidaEscolhida: prox.origemSaida } : {}),
                    iniciadoEm: passoInicio,
                    concluidoEm: relogio.agora(),
                });
                notificar();
                atualId = prox?.destinoNo;
                continue;
            }
            // 8. Controle: Sorteio ponderado (FG08)
            const opcoesSorteio = extrairOpcoesSorteio(no, def);
            if (opcoesSorteio !== null) {
                usarFotografiaInicial = false;
                const sementeBase = opcoes.semente;
                const sementeSorteio = sementeBase !== undefined ? (sementeBase + contadorSorteios++) >>> 0 : undefined;
                const resSorteio = escolherPonderado(opcoesSorteio, sementeSorteio);
                if (!resSorteio.ok) {
                    passos.push({
                        ordem: passos.length + 1,
                        noId: no.id,
                        tipo: no.tipo,
                        categoria: def.categoria,
                        estado: 'erro',
                        motivo: resSorteio.motivo,
                        iniciadoEm: passoInicio,
                        concluidoEm: relogio.agora(),
                    });
                    interromper('interrompido-erro', resSorteio.motivo, no.id);
                    return {};
                }
                const prox = encontrarConexaoPorSaidas(conexoesSaida, [resSorteio.saida]);
                passos.push({
                    ordem: passos.length + 1,
                    noId: no.id,
                    tipo: no.tipo,
                    categoria: def.categoria,
                    estado: 'ok',
                    saidaEscolhida: resSorteio.saida,
                    sementeUsada: resSorteio.sementeUsada,
                    motivo: `Sorteio escolheu "${resSorteio.saida}" (semente ${resSorteio.sementeUsada}).`,
                    iniciadoEm: passoInicio,
                    concluidoEm: relogio.agora(),
                });
                notificar();
                atualId = prox?.destinoNo;
                continue;
            }
            // 9. Controle: Confirmação do mestre (FG07)
            if (ehNoConfirmacao(no, def)) {
                usarFotografiaInicial = false;
                const mensagem = typeof no.parametros.mensagem === 'string' && no.parametros.mensagem.length > 0
                    ? no.parametros.mensagem
                    : `Confirmar passo "${no.rotulo ?? no.id}"?`;
                decisaoPendente = {
                    ocorrenciaId: opcoes.ocorrenciaId,
                    noId: no.id,
                    mensagem,
                    solicitadaEm: relogio.agora(),
                    resolvida: false,
                };
                estado = 'aguardando-confirmacao';
                notificar();
                adaptador.solicitarConfirmacao?.(decisaoPendente);
                const resposta = await new Promise((resolve) => {
                    const resolver = (r) => {
                        resolversConfirmacao.delete(no.id);
                        canceladoresAtivos.delete(cancelarConfirmacao);
                        resolve(r);
                    };
                    const cancelarConfirmacao = () => {
                        resolversConfirmacao.delete(no.id);
                        resolve({ aprovar: false, abortado: true });
                    };
                    resolversConfirmacao.set(no.id, resolver);
                    canceladoresAtivos.add(cancelarConfirmacao);
                });
                if (cancelado || resposta.abortado)
                    return {};
                decisaoPendente = { ...decisaoPendente, resolvida: true };
                estado = 'em-andamento';
                if (adaptador.revalidarContexto) {
                    const reval = await adaptador.revalidarContexto({
                        ocorrenciaId: opcoes.ocorrenciaId,
                        noId: no.id,
                        motivo: 'confirmacao',
                    });
                    if (cancelado)
                        return {};
                    if (!reval.valido) {
                        passos.push({
                            ordem: passos.length + 1,
                            noId: no.id,
                            tipo: no.tipo,
                            categoria: def.categoria,
                            estado: 'cancelado',
                            motivo: reval.motivo ?? 'Contexto mudou antes da confirmação.',
                            iniciadoEm: passoInicio,
                            concluidoEm: relogio.agora(),
                        });
                        interromper('cancelado', reval.motivo ?? 'Contexto inválido ao retomar confirmação.', no.id);
                        return {};
                    }
                }
                if (resposta.aprovar) {
                    const prox = encontrarConexaoPorSaidas(conexoesSaida, ['sim', 'proximo']);
                    passos.push({
                        ordem: passos.length + 1,
                        noId: no.id,
                        tipo: no.tipo,
                        categoria: def.categoria,
                        estado: 'verdadeiro',
                        ...(prox !== undefined ? { saidaEscolhida: prox.origemSaida } : {}),
                        motivo: resposta.motivo ?? 'Confirmado pelo mestre.',
                        iniciadoEm: passoInicio,
                        concluidoEm: relogio.agora(),
                    });
                    notificar();
                    atualId = prox?.destinoNo;
                    continue;
                }
                else {
                    const proxCancelar = encontrarConexaoPorSaidas(conexoesSaida, ['cancelar', 'nao']);
                    passos.push({
                        ordem: passos.length + 1,
                        noId: no.id,
                        tipo: no.tipo,
                        categoria: def.categoria,
                        estado: 'cancelado',
                        ...(proxCancelar !== undefined ? { saidaEscolhida: proxCancelar.origemSaida } : {}),
                        motivo: resposta.motivo ?? 'Cancelado pelo mestre.',
                        iniciadoEm: passoInicio,
                        concluidoEm: relogio.agora(),
                    });
                    if (proxCancelar) {
                        notificar();
                        atualId = proxCancelar.destinoNo;
                        continue;
                    }
                    interromper('cancelado', resposta.motivo ?? 'Decisão cancelada pelo mestre.', no.id);
                    return {};
                }
            }
            // 10. Controle: Espera cancelável (FG07)
            const duracaoEsperaMs = extrairDuracaoEsperaMs(no, def);
            if (duracaoEsperaMs !== null) {
                usarFotografiaInicial = false;
                esperaPendente = {
                    noId: no.id,
                    duracaoMs: duracaoEsperaMs,
                    agendadaEm: relogio.agora(),
                };
                estado = 'aguardando-espera';
                notificar();
                const completou = await new Promise((resolve) => {
                    let encerrado = false;
                    const cancelarTimer = relogio.agendar(duracaoEsperaMs, () => {
                        if (encerrado)
                            return;
                        encerrado = true;
                        canceladoresAtivos.delete(abortar);
                        resolve(true);
                    });
                    const abortar = () => {
                        if (encerrado)
                            return;
                        encerrado = true;
                        cancelarTimer();
                        resolve(false);
                    };
                    canceladoresAtivos.add(abortar);
                });
                esperaPendente = undefined;
                if (!completou || cancelado)
                    return {};
                estado = 'em-andamento';
                if (adaptador.revalidarContexto) {
                    const reval = await adaptador.revalidarContexto({
                        ocorrenciaId: opcoes.ocorrenciaId,
                        noId: no.id,
                        motivo: 'espera',
                    });
                    if (cancelado)
                        return {};
                    if (!reval.valido) {
                        passos.push({
                            ordem: passos.length + 1,
                            noId: no.id,
                            tipo: no.tipo,
                            categoria: def.categoria,
                            estado: 'cancelado',
                            motivo: reval.motivo ?? 'Contexto mudou durante a espera.',
                            iniciadoEm: passoInicio,
                            concluidoEm: relogio.agora(),
                        });
                        interromper('cancelado', reval.motivo ?? 'Contexto inválido após espera.', no.id);
                        return {};
                    }
                }
                const prox = encontrarConexaoPorSaidas(conexoesSaida, ['proximo']) ?? conexoesSaida[0];
                passos.push({
                    ordem: passos.length + 1,
                    noId: no.id,
                    tipo: no.tipo,
                    categoria: def.categoria,
                    estado: 'ok',
                    ...(prox !== undefined ? { saidaEscolhida: prox.origemSaida } : {}),
                    motivo: `Aguardou ${duracaoEsperaMs}ms.`,
                    iniciadoEm: passoInicio,
                    concluidoEm: relogio.agora(),
                });
                notificar();
                atualId = prox?.destinoNo;
                continue;
            }
            // Controle genérico: segue próxima conexão
            const prox = encontrarConexaoPorSaidas(conexoesSaida, ['proximo']) ?? conexoesSaida[0];
            passos.push({
                ordem: passos.length + 1,
                noId: no.id,
                tipo: no.tipo,
                categoria: def.categoria,
                estado: 'ok',
                ...(prox !== undefined ? { saidaEscolhida: prox.origemSaida } : {}),
                iniciadoEm: passoInicio,
                concluidoEm: relogio.agora(),
            });
            notificar();
            atualId = prox?.destinoNo;
        }
        return {};
    };
    const promessa = (async () => {
        try {
            // Verificação estática de conflitos paralelos antes de executar qualquer passo (FG09)
            const conflitos = detectarConflitosParalelos(docFixado, catalogo);
            if (conflitos.length > 0) {
                interromper('interrompido-erro', conflitos[0].mensagem, conflitos[0].noDividirId);
                return construirInstantaneo();
            }
            const entradas = docFixado.nos.filter((n) => defs.get(n.tipo)?.categoria === 'evento');
            if (entradas.length !== 1) {
                interromper('interrompido-erro', entradas.length === 0
                    ? 'Fluxo não possui nó de entrada.'
                    : 'Fluxo possui múltiplas entradas.');
                return construirInstantaneo();
            }
            await percorrer(entradas[0].id, true, false);
            if (!cancelado && estado === 'em-andamento') {
                estado = 'concluido';
                concluidoEm = relogio.agora();
                notificar();
            }
            return construirInstantaneo();
        }
        catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            interromper('interrompido-erro', `Erro inesperado durante execução: ${msg}`, noAtual);
            return construirInstantaneo();
        }
    })();
    return {
        ocorrenciaId: opcoes.ocorrenciaId,
        revisaoFixada,
        promessa,
        estadoAtual: construirInstantaneo,
        confirmarDecisao(noId, aprovar, motivo) {
            if (cancelado)
                return false;
            const chaveIdempotencia = `${opcoes.ocorrenciaId}:${noId}`;
            if (confirmacoesProcessadas.has(chaveIdempotencia)) {
                return false;
            }
            const resolver = resolversConfirmacao.get(noId);
            if (!resolver)
                return false;
            confirmacoesProcessadas.add(chaveIdempotencia);
            resolver(motivo !== undefined ? { aprovar, motivo } : { aprovar });
            return true;
        },
        cancelar(motivo = 'Execução cancelada.') {
            interromper('cancelado', motivo, noAtual);
        },
    };
}
/**
 * Marca uma execução que estava ativa no momento de uma recarga da página/app
 * como `'incerto'` para revisão manual, sem retomada automática (FG07).
 */
export function marcarIncertoAposRecarga(instantaneo, agoraMs = Date.now()) {
    if (instantaneo.estado === 'concluido' ||
        instantaneo.estado === 'interrompido-erro' ||
        instantaneo.estado === 'interrompido-desconhecido' ||
        instantaneo.estado === 'cancelado' ||
        instantaneo.estado === 'incerto') {
        return { ...instantaneo };
    }
    return {
        ...instantaneo,
        estado: 'incerto',
        requerRevisaoManual: true,
        motivoFinal: 'Recarga detectada com execução em andamento; resultado marcado como incerto para revisão manual.',
        concluidoEm: agoraMs,
    };
}
