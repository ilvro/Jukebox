/**
 * Núcleo puro do Editor de Fluxos — Grupos visuais e modelos reutilizáveis (FG10).
 *
 * Sem dependências de DOM, Preact ou código específico de aplicativos.
 */
import { clonarDocumentoFluxo, clonarValorParametro, indexarCatalogo, } from './formato.js';
/** Cria um novo grupo visual em um `DocumentoFluxo` sem mutar o original. */
export function criarGrupoNoFluxo(fluxo, grupo) {
    const copia = clonarDocumentoFluxo(fluxo);
    const nosExistentes = new Set(copia.nos.map((n) => n.id));
    const noIdsFiltrados = [...new Set(grupo.noIds.filter((id) => nosExistentes.has(id)))];
    const gruposAtuais = copia.grupos ?? [];
    const novoGrupo = {
        id: grupo.id,
        rotulo: grupo.rotulo,
        noIds: noIdsFiltrados,
        recolhido: false,
        ...(grupo.cor !== undefined ? { cor: grupo.cor } : {}),
    };
    return {
        ...copia,
        grupos: [...gruposAtuais.filter((g) => g.id !== grupo.id), novoGrupo],
    };
}
/** Alterna o estado `recolhido` de um grupo visual sem mutar o documento. */
export function alternarRecolhidoGrupo(fluxo, grupoId, recolhido) {
    const copia = clonarDocumentoFluxo(fluxo);
    const grupos = (copia.grupos ?? []).map((g) => g.id === grupoId
        ? { ...g, recolhido: recolhido !== undefined ? recolhido : !g.recolhido }
        : g);
    return { ...copia, grupos };
}
function ehParametroDeAlvo(chave, tipoParamCatalogo) {
    if (tipoParamCatalogo === 'alvo')
        return true;
    if (tipoParamCatalogo !== undefined)
        return false;
    return chave === 'alvo' || chave.endsWith('Id');
}
/**
 * Salva um grupo existente do fluxo como modelo local reutilizável.
 * Limpa referências privadas (alvos de mapa/campanha) e registra `alvosParaAssociar`
 * para que o uso em outro mapa nunca reutilize referências privadas por acidente.
 */
export function salvarModeloDeGrupo(fluxo, grupoId, catalogo, metadados) {
    const grupo = (fluxo.grupos ?? []).find((g) => g.id === grupoId);
    if (!grupo) {
        throw new Error(`Grupo "${grupoId}" não encontrado no fluxo.`);
    }
    const defs = indexarCatalogo(catalogo);
    const conjuntoNos = new Set(grupo.noIds);
    const nosGrupoOriginais = fluxo.nos.filter((n) => conjuntoNos.has(n.id));
    const alvosParaAssociar = [];
    const nosLimpos = nosGrupoOriginais.map((no) => {
        const def = defs.get(no.tipo);
        const parametrosLimpos = {};
        for (const [chave, val] of Object.entries(no.parametros)) {
            const defParam = def?.parametros.find((p) => p.chave === chave);
            if (ehParametroDeAlvo(chave, defParam?.tipo)) {
                parametrosLimpos[chave] = '';
                alvosParaAssociar.push({
                    noId: no.id,
                    parametro: chave,
                    rotulo: defParam?.rotulo ?? chave,
                    ...(defParam?.tipoAlvo !== undefined ? { tipoAlvo: defParam.tipoAlvo } : {}),
                });
            }
            else {
                parametrosLimpos[chave] = clonarValorParametro(val);
            }
        }
        return {
            id: no.id,
            tipo: no.tipo,
            parametros: parametrosLimpos,
            ...(no.rotulo !== undefined ? { rotulo: no.rotulo } : {}),
        };
    });
    // Conexões puramente internas ao grupo
    const conexoesInternas = fluxo.conexoes
        .filter((c) => conjuntoNos.has(c.origemNo) && conjuntoNos.has(c.destinoNo))
        .map((c) => ({ ...c }));
    // Entradas e saídas na fronteira do grupo
    const entradas = [];
    const saidas = [];
    const entradasVistas = new Set();
    const saidasVistas = new Set();
    for (const con of fluxo.conexoes) {
        if (!conjuntoNos.has(con.origemNo) && conjuntoNos.has(con.destinoNo)) {
            const chave = `${con.destinoNo}:${con.destinoEntrada}`;
            if (!entradasVistas.has(chave)) {
                entradasVistas.add(chave);
                const noDest = nosGrupoOriginais.find((n) => n.id === con.destinoNo);
                const portaDef = noDest
                    ? defs.get(noDest.tipo)?.entradas.find((p) => p.id === con.destinoEntrada)
                    : undefined;
                entradas.push({
                    id: `ent_${entradas.length + 1}`,
                    rotulo: portaDef?.rotulo ?? con.destinoEntrada,
                    noInternoId: con.destinoNo,
                    portaInternaId: con.destinoEntrada,
                    tipo: portaDef?.tipo ?? 'fluxo',
                });
            }
        }
        else if (conjuntoNos.has(con.origemNo) && !conjuntoNos.has(con.destinoNo)) {
            const chave = `${con.origemNo}:${con.origemSaida}`;
            if (!saidasVistas.has(chave)) {
                saidasVistas.add(chave);
                const noOrig = nosGrupoOriginais.find((n) => n.id === con.origemNo);
                const portaDef = noOrig
                    ? defs.get(noOrig.tipo)?.saidas.find((p) => p.id === con.origemSaida)
                    : undefined;
                saidas.push({
                    id: `sai_${saidas.length + 1}`,
                    rotulo: portaDef?.rotulo ?? con.origemSaida,
                    noInternoId: con.origemNo,
                    portaInternaId: con.origemSaida,
                    tipo: portaDef?.tipo ?? 'fluxo',
                });
            }
        }
    }
    // Posições relativas normalizadas a partir do canto superior esquerdo do grupo
    let posicoesRelativas;
    if (fluxo.layout?.posicoes) {
        const coords = nosGrupoOriginais
            .map((n) => ({ id: n.id, pos: fluxo.layout?.posicoes[n.id] }))
            .filter((x) => x.pos !== undefined);
        if (coords.length > 0) {
            const minX = Math.min(...coords.map((c) => c.pos.x));
            const minY = Math.min(...coords.map((c) => c.pos.y));
            posicoesRelativas = {};
            for (const c of coords) {
                posicoesRelativas[c.id] = { x: c.pos.x - minX, y: c.pos.y - minY };
            }
        }
    }
    return {
        id: metadados.id,
        nome: metadados.nome,
        ...(metadados.descricao !== undefined ? { descricao: metadados.descricao } : {}),
        catalogoApp: fluxo.catalogoApp,
        nos: nosLimpos,
        conexoes: conexoesInternas,
        entradas,
        saidas,
        alvosParaAssociar,
        ...(posicoesRelativas !== undefined ? { posicoesRelativas } : {}),
    };
}
function gerarIdUnico(base, existentes) {
    let n = 1;
    let candidato = `${base}_${n}`;
    while (existentes.has(candidato)) {
        n++;
        candidato = `${base}_${n}`;
    }
    existentes.add(candidato);
    return candidato;
}
/**
 * Insere um modelo de grupo no fluxo como cópia independente com novos IDs únicos.
 * Editar a cópia nunca altera o modelo original, e alvos sem associação retornam
 * em `alvosPendentes` para o mestre vincular ao mapa/campanha atual.
 */
export function inserirModeloDeGrupo(fluxo, modelo, opcoes) {
    const copia = clonarDocumentoFluxo(fluxo);
    const idsNosExistentes = new Set(copia.nos.map((n) => n.id));
    const idsConexoesExistentes = new Set(copia.conexoes.map((c) => c.id));
    const idsGruposExistentes = new Set((copia.grupos ?? []).map((g) => g.id));
    const prefixo = opcoes?.prefixoId ?? modelo.id;
    const mapaIds = {};
    const novosNos = [];
    const alvosPendentes = [];
    for (const noOrig of modelo.nos) {
        const novoId = gerarIdUnico(`${prefixo}_${noOrig.id}`, idsNosExistentes);
        mapaIds[noOrig.id] = novoId;
        const parametros = {};
        for (const [chave, val] of Object.entries(noOrig.parametros)) {
            parametros[chave] = clonarValorParametro(val);
        }
        // Aplica associações de alvo ou registra pendência
        for (const alvoMeta of modelo.alvosParaAssociar) {
            if (alvoMeta.noId !== noOrig.id)
                continue;
            const chaveAssociacao = `${noOrig.id}.${alvoMeta.parametro}`;
            const associado = opcoes?.associacoesAlvos?.[chaveAssociacao];
            if (typeof associado === 'string' && associado.trim().length > 0) {
                parametros[alvoMeta.parametro] = associado;
            }
            else {
                parametros[alvoMeta.parametro] = '';
                alvosPendentes.push({
                    noId: novoId,
                    parametro: alvoMeta.parametro,
                    rotulo: alvoMeta.rotulo,
                    ...(alvoMeta.tipoAlvo !== undefined ? { tipoAlvo: alvoMeta.tipoAlvo } : {}),
                });
            }
        }
        novosNos.push({
            id: novoId,
            tipo: noOrig.tipo,
            parametros,
            ...(noOrig.rotulo !== undefined ? { rotulo: noOrig.rotulo } : {}),
        });
    }
    const novasConexoes = modelo.conexoes.map((conOrig) => ({
        id: gerarIdUnico(`${prefixo}_${conOrig.id}`, idsConexoesExistentes),
        origemNo: mapaIds[conOrig.origemNo] ?? conOrig.origemNo,
        origemSaida: conOrig.origemSaida,
        destinoNo: mapaIds[conOrig.destinoNo] ?? conOrig.destinoNo,
        destinoEntrada: conOrig.destinoEntrada,
    }));
    const posicoes = { ...(copia.layout?.posicoes ?? {}) };
    if (modelo.posicoesRelativas) {
        const ox = opcoes?.offset?.x ?? 0;
        const oy = opcoes?.offset?.y ?? 0;
        for (const [idOrig, rel] of Object.entries(modelo.posicoesRelativas)) {
            const novoId = mapaIds[idOrig];
            if (novoId) {
                posicoes[novoId] = { x: rel.x + ox, y: rel.y + oy };
            }
        }
    }
    let grupos = copia.grupos ? [...copia.grupos] : [];
    let grupoId;
    if (opcoes?.criarGrupoVisual !== false) {
        grupoId = gerarIdUnico(`grupo_${prefixo}`, idsGruposExistentes);
        grupos = [
            ...grupos,
            {
                id: grupoId,
                rotulo: opcoes?.rotuloGrupo ?? modelo.nome,
                noIds: novosNos.map((n) => n.id),
                recolhido: false,
            },
        ];
    }
    const documento = {
        ...copia,
        nos: [...copia.nos, ...novosNos],
        conexoes: [...copia.conexoes, ...novasConexoes],
        layout: {
            ...(copia.layout ?? { posicoes: {} }),
            posicoes,
        },
        ...(grupos.length > 0 ? { grupos } : {}),
    };
    return {
        documento,
        mapaIds,
        alvosPendentes,
        ...(grupoId !== undefined ? { grupoId } : {}),
    };
}
/**
 * Modelos locais prontos previstos em FG10:
 * "Primeira visita", "Última saída" e "Decisão do mestre".
 */
export const MODELOS_DE_GRUPO_PADRAO = Object.freeze({
    'primeira-visita': {
        id: 'primeira-visita',
        nome: 'Primeira visita',
        descricao: 'Executa apenas na primeira vez que o grupo entra na região alvo.',
        nos: [
            {
                id: 'cond_visita',
                tipo: 'comum.condicao',
                rotulo: 'Ainda não visitada?',
                parametros: { alvo: '', esperado: true },
            },
            {
                id: 'marcar_visita',
                tipo: 'comum.acao',
                rotulo: 'Marcar como visitada',
                parametros: { comando: 'marcar_primeira_visita' },
            },
        ],
        conexoes: [
            {
                id: 'c_visita',
                origemNo: 'cond_visita',
                origemSaida: 'sim',
                destinoNo: 'marcar_visita',
                destinoEntrada: 'entrada',
            },
        ],
        entradas: [
            {
                id: 'ent_1',
                rotulo: 'Entrada',
                noInternoId: 'cond_visita',
                portaInternaId: 'entrada',
                tipo: 'fluxo',
            },
        ],
        saidas: [
            {
                id: 'sai_sim',
                rotulo: 'Na primeira visita',
                noInternoId: 'marcar_visita',
                portaInternaId: 'proximo',
                tipo: 'fluxo',
            },
            {
                id: 'sai_nao',
                rotulo: 'Já visitada',
                noInternoId: 'cond_visita',
                portaInternaId: 'nao',
                tipo: 'fluxo',
            },
        ],
        alvosParaAssociar: [
            { noId: 'cond_visita', parametro: 'alvo', rotulo: 'Região', tipoAlvo: 'regiao' },
        ],
        posicoesRelativas: {
            cond_visita: { x: 0, y: 0 },
            marcar_visita: { x: 240, y: 0 },
        },
    },
    'ultima-saida': {
        id: 'ultima-saida',
        nome: 'Última saída',
        descricao: 'Dispara somente quando o último personagem deixa a região vazia.',
        nos: [
            {
                id: 'cond_vazia',
                tipo: 'comum.condicao',
                rotulo: 'Região ficou vazia?',
                parametros: { alvo: '', esperado: true },
            },
        ],
        conexoes: [],
        entradas: [
            {
                id: 'ent_1',
                rotulo: 'Entrada',
                noInternoId: 'cond_vazia',
                portaInternaId: 'entrada',
                tipo: 'fluxo',
            },
        ],
        saidas: [
            {
                id: 'sai_vazia',
                rotulo: 'Sala vazia',
                noInternoId: 'cond_vazia',
                portaInternaId: 'sim',
                tipo: 'fluxo',
            },
            {
                id: 'sai_ocupada',
                rotulo: 'Ainda há alguém',
                noInternoId: 'cond_vazia',
                portaInternaId: 'nao',
                tipo: 'fluxo',
            },
        ],
        alvosParaAssociar: [
            { noId: 'cond_vazia', parametro: 'alvo', rotulo: 'Região', tipoAlvo: 'regiao' },
        ],
        posicoesRelativas: {
            cond_vazia: { x: 0, y: 0 },
        },
    },
    'decisao-mestre': {
        id: 'decisao-mestre',
        nome: 'Decisão do mestre',
        descricao: 'Pausa o fluxo e pede confirmação privada ao mestre antes de continuar.',
        nos: [
            {
                id: 'confirmar',
                tipo: 'controle.confirmar',
                rotulo: 'Mestre confirma?',
                parametros: { mensagem: 'Confirmar continuação do fluxo?' },
            },
        ],
        conexoes: [],
        entradas: [
            {
                id: 'ent_1',
                rotulo: 'Entrada',
                noInternoId: 'confirmar',
                portaInternaId: 'entrada',
                tipo: 'fluxo',
            },
        ],
        saidas: [
            {
                id: 'sai_sim',
                rotulo: 'Confirmado',
                noInternoId: 'confirmar',
                portaInternaId: 'sim',
                tipo: 'fluxo',
            },
            {
                id: 'sai_cancelar',
                rotulo: 'Cancelado',
                noInternoId: 'confirmar',
                portaInternaId: 'cancelar',
                tipo: 'fluxo',
            },
        ],
        alvosParaAssociar: [],
        posicoesRelativas: {
            confirmar: { x: 0, y: 0 },
        },
    },
});
