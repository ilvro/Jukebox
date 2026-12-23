/**
 * Percurso determinístico de um fluxo (FG14): avalia sem aplicar.
 *
 * `percorrerFluxo` é puro e síncrono. Não executa ações nem espera: valida o documento e as capacidades
 * declaradas do catálogo, avalia as condições com o avaliador do adaptador e devolve as intenções das ações
 * na ordem do caminho. O adaptador decide se, quando e como aplicá-las (confirmação atômica, transporte etc.).
 * Qualquer recusa, erro ou resultado desconhecido devolve zero intenções: nunca há resultado parcial.
 */
import { LIMITES_PADRAO_FLUXO, indexarCatalogo, lerDocumentoFluxo, } from './formato.js';
import { validarFluxo } from './validacao.js';
import { ehNoDividir, ehNoReunir } from './paralelismo.js';
import { ehNoConfirmacao, encontrarConexaoPorSaidas, extrairDuracaoEsperaMs, extrairOpcoesSorteio, } from './motor.js';
function recusa(motivos, estado = 'recusado') {
    return { estado, caminho: [], decisoes: [], intencoes: [], motivos };
}
/**
 * Confere, no documento inteiro, os nós contra as capacidades declaradas do catálogo.
 * Capacidade ausente conta como não oferecida.
 */
export function validarCapacidadesFluxo(doc, catalogo) {
    const defs = indexarCatalogo(catalogo);
    const cap = catalogo.capacidades ?? {};
    const motivos = [];
    for (const no of doc.nos) {
        const def = defs.get(no.tipo);
        if (!def)
            continue;
        const prefixo = `Nó "${no.id}" (${no.tipo})`;
        if (ehNoDividir(no, def) || ehNoReunir(no, def)) {
            if (cap.paralelismo !== true)
                motivos.push(`${prefixo}: o catálogo não permite paralelismo.`);
        }
        else if (def.categoria === 'controle') {
            if (extrairOpcoesSorteio(no, def) !== null && cap.sorteio !== true) {
                motivos.push(`${prefixo}: o catálogo não permite sorteio.`);
            }
            else if (ehNoConfirmacao(no, def)) {
                if (cap.confirmacao !== true)
                    motivos.push(`${prefixo}: o catálogo não permite decisão ou confirmação.`);
            }
            else if (extrairDuracaoEsperaMs(no, def) !== null && cap.esperas !== true) {
                motivos.push(`${prefixo}: o catálogo não permite esperas.`);
            }
        }
        if (def.categoria === 'variavel' && cap.variaveisLocais !== true) {
            motivos.push(`${prefixo}: o catálogo não permite variáveis locais.`);
        }
        if (def.mutaciona === true && cap.mutacoes !== true) {
            motivos.push(`${prefixo}: o catálogo não permite mutações.`);
        }
    }
    return { ok: motivos.length === 0, motivos };
}
/**
 * Valida (versão, catálogo, capacidades) e percorre o fluxo a partir do evento de entrada.
 * `documento` aceita valor bruto: versões futuras e documentos inválidos são recusados sem tocar no conteúdo.
 */
export function percorrerFluxo(documento, catalogo, contexto, opcoes) {
    const lido = lerDocumentoFluxo(documento);
    if (lido.tipo === 'versao-futura') {
        return recusa([`Versão ${lido.versao} do formato de fluxo é mais nova que a suportada; regra preservada sem executar.`]);
    }
    if (lido.tipo === 'invalido')
        return recusa([lido.motivo]);
    const doc = lido.documento;
    const validacao = validarFluxo(doc, catalogo);
    if (!validacao.valido)
        return recusa(validacao.erros.map((e) => e.mensagem));
    const cap = validarCapacidadesFluxo(doc, catalogo);
    if (!cap.ok)
        return recusa(cap.motivos);
    const defs = indexarCatalogo(catalogo);
    const porId = new Map(doc.nos.map((n) => [n.id, n]));
    const entradas = doc.nos.filter((n) => defs.get(n.tipo)?.categoria === 'evento');
    const inicio = entradas[0];
    if (!inicio)
        return recusa(['O fluxo não tem evento de entrada.']);
    const limite = opcoes.limitePassos ?? catalogo.limites?.maxPassosExecucao ?? LIMITES_PADRAO_FLUXO.maxPassosExecucao;
    const caminho = [];
    const decisoes = [];
    const intencoes = [];
    const falha = (estado, motivo) => ({
        estado,
        caminho,
        decisoes,
        intencoes: [],
        motivos: [motivo],
    });
    let atual = inicio;
    while (atual) {
        if (caminho.length >= limite)
            return falha('erro', `Limite de ${limite} passos excedido.`);
        caminho.push(atual.id);
        const def = defs.get(atual.tipo);
        const saidas = doc.conexoes.filter((c) => c.origemNo === atual.id);
        if (def.categoria === 'fim' || def.terminal === true)
            break;
        if (def.categoria === 'condicao') {
            let r;
            try {
                r = opcoes.avaliarCondicao(atual, contexto);
            }
            catch (e) {
                return falha('erro', `Falha ao avaliar "${atual.id}": ${e instanceof Error ? e.message : String(e)}`);
            }
            if (r.estado === 'erro') {
                decisoes.push({ noId: atual.id, estado: 'erro', ...(r.motivo !== undefined ? { motivo: r.motivo } : {}) });
                return falha('erro', r.motivo ?? `Erro na condição "${atual.id}".`);
            }
            if (r.estado === 'desconhecido') {
                const con = encontrarConexaoPorSaidas(saidas, ['desconhecido']);
                decisoes.push({
                    noId: atual.id,
                    estado: 'desconhecido',
                    ...(con ? { saidaEscolhida: con.origemSaida } : {}),
                    ...(r.motivo !== undefined ? { motivo: r.motivo } : {}),
                });
                if (!con)
                    return falha('desconhecido', r.motivo ?? `Condição "${atual.id}" retornou desconhecido.`);
                atual = porId.get(con.destinoNo);
                continue;
            }
            const verdadeiro = r.estado === 'verdadeiro';
            const con = encontrarConexaoPorSaidas(saidas, verdadeiro ? ['sim', 'verdadeiro', 'true', 'proximo'] : ['nao', 'falso', 'false']);
            decisoes.push({
                noId: atual.id,
                estado: r.estado,
                ...(con ? { saidaEscolhida: con.origemSaida } : {}),
                ...(r.motivo !== undefined ? { motivo: r.motivo } : {}),
            });
            atual = con ? porId.get(con.destinoNo) : undefined;
            continue;
        }
        if (def.categoria === 'acao' || def.categoria === 'integracao') {
            intencoes.push({ noId: atual.id, tipo: atual.tipo, parametros: structuredClone(atual.parametros) });
        }
        else if (def.categoria === 'controle' && ehNoConfirmacao(atual, def)) {
            // `validarCapacidadesFluxo` já garantiu `capacidades.confirmacao`; sem a capacidade a recusa veio antes.
            const resposta = opcoes.respostas?.[atual.id];
            const nomes = def.saidas.map((x) => x.id);
            if (resposta === undefined) {
                const mensagem = typeof atual.parametros.mensagem === 'string' && atual.parametros.mensagem ? atual.parametros.mensagem : (atual.rotulo ?? def.rotulo);
                return {
                    estado: 'aguardando',
                    caminho,
                    decisoes,
                    intencoes: [],
                    intencoesParciais: intencoes.slice(),
                    motivos: [`Aguardando a decisão do nó "${atual.id}".`],
                    pendente: { noId: atual.id, mensagem, saidas: nomes },
                };
            }
            const con = saidas.find((c) => c.origemSaida === resposta);
            if (!nomes.includes(resposta))
                return falha('erro', `Resposta "${resposta}" inválida para o nó "${atual.id}" (aceitas: ${nomes.join(', ')}).`);
            decisoes.push({ noId: atual.id, estado: resposta === 'sim' ? 'verdadeiro' : 'falso', saidaEscolhida: resposta });
            atual = con ? porId.get(con.destinoNo) : undefined;
            continue;
        }
        else if (def.categoria !== 'evento') {
            return recusa([`Nó "${atual.id}" (${atual.tipo}): categoria "${def.categoria}" não é percorrida sem executor.`]);
        }
        const prox = saidas.find((c) => c.origemSaida === 'proximo') ?? saidas[0];
        atual = prox ? porId.get(prox.destinoNo) : undefined;
    }
    return { estado: 'ok', caminho, decisoes, intencoes, motivos: [] };
}
