/**
 * Estado e operações puras do Editor de Fluxos (FG04 e FG05).
 *
 * Sem dependências de DOM ou Preact — 100% testável em Node puro.
 */
import { clonarDocumentoFluxo, clonarValorParametro, indexarCatalogo, } from '../fluxos/formato.js';
export const LARGURA_NO_PADRAO = 224;
export const ALTURA_NO_PADRAO = 104;
export const ZOOM_MINIMO = 0.25;
export const ZOOM_MAXIMO = 2.5;
export const LIMITE_HISTORICO_EDITOR = 100;
export function criarEstadoEditorFluxo(documento, opcoes) {
    return {
        documento: clonarDocumentoFluxo(documento),
        passado: [],
        futuro: [],
        selecao: [],
        viewport: opcoes?.viewport ?? { x: 40, y: 40, zoom: 1 },
        ...(opcoes?.nosEmDestaque !== undefined ? { nosEmDestaque: { ...opcoes.nosEmDestaque } } : {}),
        modoListaTeclado: opcoes?.modoListaTeclado ?? false,
    };
}
export function podeDesfazer(estado) {
    return estado.passado.length > 0;
}
export function podeRefazer(estado) {
    return estado.futuro.length > 0;
}
export function desfazerNoEditor(estado) {
    if (estado.passado.length === 0)
        return estado;
    const anterior = estado.passado[estado.passado.length - 1];
    const novoPassado = estado.passado.slice(0, -1);
    const novoFuturo = [clonarDocumentoFluxo(estado.documento), ...estado.futuro].slice(0, LIMITE_HISTORICO_EDITOR);
    const idsValidos = new Set(anterior.nos.map((n) => n.id));
    const selecao = estado.selecao.filter((id) => idsValidos.has(id));
    const conexaoValida = estado.selecaoConexaoId !== undefined &&
        anterior.conexoes.some((c) => c.id === estado.selecaoConexaoId);
    return {
        ...estado,
        documento: clonarDocumentoFluxo(anterior),
        passado: novoPassado,
        futuro: novoFuturo,
        selecao,
        ...(conexaoValida ? { selecaoConexaoId: estado.selecaoConexaoId } : { selecaoConexaoId: undefined }),
    };
}
export function refazerNoEditor(estado) {
    if (estado.futuro.length === 0)
        return estado;
    const proximo = estado.futuro[0];
    const novoFuturo = estado.futuro.slice(1);
    const novoPassado = [...estado.passado, clonarDocumentoFluxo(estado.documento)].slice(-LIMITE_HISTORICO_EDITOR);
    const idsValidos = new Set(proximo.nos.map((n) => n.id));
    const selecao = estado.selecao.filter((id) => idsValidos.has(id));
    const conexaoValida = estado.selecaoConexaoId !== undefined &&
        proximo.conexoes.some((c) => c.id === estado.selecaoConexaoId);
    return {
        ...estado,
        documento: clonarDocumentoFluxo(proximo),
        passado: novoPassado,
        futuro: novoFuturo,
        selecao,
        ...(conexaoValida ? { selecaoConexaoId: estado.selecaoConexaoId } : { selecaoConexaoId: undefined }),
    };
}
function registrarMudanca(estado, novoDocumento, extras) {
    const novoPassado = [...estado.passado, clonarDocumentoFluxo(estado.documento)].slice(-LIMITE_HISTORICO_EDITOR);
    return {
        ...estado,
        documento: novoDocumento,
        passado: novoPassado,
        futuro: [],
        ...(extras?.selecao !== undefined ? { selecao: [...extras.selecao] } : {}),
        ...(extras && 'selecaoConexaoId' in extras ? { selecaoConexaoId: extras.selecaoConexaoId } : {}),
        ...(extras && 'destaqueNoId' in extras ? { destaqueNoId: extras.destaqueNoId } : {}),
        ...(extras && 'destaqueSaidaId' in extras ? { destaqueSaidaId: extras.destaqueSaidaId } : {}),
    };
}
function gerarIdUnico(prefixo, existentes) {
    let n = 1;
    while (existentes.has(`${prefixo}-${n}`)) {
        n++;
    }
    return `${prefixo}-${n}`;
}
export function obterPosicaoNo(doc, noId, indiceFallback = 0) {
    const existente = doc.layout?.posicoes[noId];
    if (existente) {
        return { x: existente.x, y: existente.y };
    }
    const idx = indiceFallback >= 0 ? indiceFallback : Math.max(0, doc.nos.findIndex((n) => n.id === noId));
    return {
        x: 60 + (idx % 4) * 280,
        y: 60 + Math.floor(idx / 4) * 160,
    };
}
function obterLayoutEditavel(doc) {
    const posicoes = {};
    if (doc.layout?.posicoes) {
        for (const [id, pos] of Object.entries(doc.layout.posicoes)) {
            posicoes[id] = { x: pos.x, y: pos.y };
        }
    }
    const comentarios = doc.layout?.comentarios
        ? doc.layout.comentarios.map((c) => ({ ...c }))
        : undefined;
    return comentarios !== undefined ? { posicoes, comentarios } : { posicoes };
}
function montarLayout(dados) {
    return dados.comentarios !== undefined
        ? { posicoes: dados.posicoes, comentarios: dados.comentarios }
        : { posicoes: dados.posicoes };
}
function parametrosPadraoParaDefinicao(def) {
    const params = {};
    if (!def)
        return params;
    for (const p of def.parametros) {
        if (p.padrao !== undefined) {
            params[p.chave] = clonarValorParametro(p.padrao);
        }
    }
    return params;
}
export function selecionarNosNoEditor(estado, ids, adicionar = false) {
    const existentes = new Set(estado.documento.nos.map((n) => n.id));
    const validos = ids.filter((id) => existentes.has(id));
    if (!adicionar) {
        return {
            ...estado,
            selecao: Array.from(new Set(validos)),
            selecaoConexaoId: undefined,
        };
    }
    const atual = new Set(estado.selecao);
    for (const id of validos) {
        if (atual.has(id)) {
            atual.delete(id);
        }
        else {
            atual.add(id);
        }
    }
    return {
        ...estado,
        selecao: Array.from(atual),
        selecaoConexaoId: undefined,
    };
}
export function selecionarConexaoNoEditor(estado, conexaoId) {
    if (!conexaoId) {
        return { ...estado, selecaoConexaoId: undefined };
    }
    const existe = estado.documento.conexoes.some((c) => c.id === conexaoId);
    if (!existe)
        return estado;
    return {
        ...estado,
        selecao: [],
        selecaoConexaoId: conexaoId,
    };
}
export function alternarModoListaTeclado(estado, ativo) {
    const proximo = ativo !== undefined ? ativo : !estado.modoListaTeclado;
    if (proximo === estado.modoListaTeclado)
        return estado;
    return { ...estado, modoListaTeclado: proximo };
}
export function atualizarViewportNoEditor(estado, viewport) {
    const zoom = Math.min(ZOOM_MAXIMO, Math.max(ZOOM_MINIMO, viewport.zoom));
    return {
        ...estado,
        viewport: { x: viewport.x, y: viewport.y, zoom },
    };
}
export function atualizarDestaquesNoEditor(estado, nosEmDestaque) {
    return {
        ...estado,
        ...(nosEmDestaque !== undefined ? { nosEmDestaque: { ...nosEmDestaque } } : { nosEmDestaque: undefined }),
    };
}
/**
 * Aplica zoom mantendo o ponto do mundo sob `(cursorX, cursorY)` fixo na tela.
 */
export function aplicarZoomAncorado(viewport, fator, cursorX, cursorY) {
    if (!Number.isFinite(fator) || fator <= 0)
        return viewport;
    const novoZoom = Math.min(ZOOM_MAXIMO, Math.max(ZOOM_MINIMO, viewport.zoom * fator));
    if (novoZoom === viewport.zoom)
        return viewport;
    const mundoX = (cursorX - viewport.x) / viewport.zoom;
    const mundoY = (cursorY - viewport.y) / viewport.zoom;
    return {
        x: cursorX - mundoX * novoZoom,
        y: cursorY - mundoY * novoZoom,
        zoom: novoZoom,
    };
}
/**
 * Ajusta pan e zoom para enquadrar todos os nós ou apenas a seleção atual.
 * Não altera o documento nem o histórico.
 */
export function enquadrarFluxo(estado, larguraViewport, alturaViewport, apenasSelecao = false) {
    if (larguraViewport <= 0 || alturaViewport <= 0)
        return estado;
    const doc = estado.documento;
    const idsAlvo = apenasSelecao && estado.selecao.length > 0
        ? estado.selecao
        : doc.nos.map((n) => n.id);
    if (idsAlvo.length === 0) {
        return {
            ...estado,
            viewport: { x: Math.round(larguraViewport * 0.1), y: Math.round(alturaViewport * 0.1), zoom: 1 },
        };
    }
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    idsAlvo.forEach((id, idx) => {
        const pos = obterPosicaoNo(doc, id, idx);
        if (pos.x < minX)
            minX = pos.x;
        if (pos.y < minY)
            minY = pos.y;
        if (pos.x + LARGURA_NO_PADRAO > maxX)
            maxX = pos.x + LARGURA_NO_PADRAO;
        if (pos.y + ALTURA_NO_PADRAO > maxY)
            maxY = pos.y + ALTURA_NO_PADRAO;
    });
    const padding = 56;
    const larguraConteudo = Math.max(1, maxX - minX);
    const alturaConteudo = Math.max(1, maxY - minY);
    const larguraUtil = Math.max(64, larguraViewport - padding * 2);
    const alturaUtil = Math.max(64, alturaViewport - padding * 2);
    const zoomCalculado = Math.min(larguraUtil / larguraConteudo, alturaUtil / alturaConteudo, 1.15);
    const zoom = Math.min(ZOOM_MAXIMO, Math.max(ZOOM_MINIMO, zoomCalculado));
    const centroX = (minX + maxX) / 2;
    const centroY = (minY + maxY) / 2;
    return {
        ...estado,
        viewport: {
            x: larguraViewport / 2 - centroX * zoom,
            y: alturaViewport / 2 - centroY * zoom,
            zoom,
        },
    };
}
/**
 * Centraliza o viewport em um nó específico e marca destaque visual (usado em "Localizar").
 */
export function localizarNoNoEditor(estado, noId, larguraViewport, alturaViewport, saidaId) {
    const idx = estado.documento.nos.findIndex((n) => n.id === noId);
    if (idx < 0)
        return estado;
    const pos = obterPosicaoNo(estado.documento, noId, idx);
    const zoom = Math.max(estado.viewport.zoom, 0.9);
    const centroX = pos.x + LARGURA_NO_PADRAO / 2;
    const centroY = pos.y + ALTURA_NO_PADRAO / 2;
    return {
        ...estado,
        selecao: [noId],
        selecaoConexaoId: undefined,
        destaqueNoId: noId,
        destaqueSaidaId: saidaId,
        viewport: {
            x: larguraViewport > 0 ? larguraViewport / 2 - centroX * zoom : estado.viewport.x,
            y: alturaViewport > 0 ? alturaViewport / 2 - centroY * zoom : estado.viewport.y,
            zoom,
        },
    };
}
/**
 * Adiciona um nó ao documento e o posiciona no layout.
 */
export function adicionarNoNoEditor(estado, tipo, posicao, catalogo, opcoes) {
    const doc = estado.documento;
    const defs = catalogo ? indexarCatalogo(catalogo) : undefined;
    const def = defs?.get(tipo);
    if (catalogo && !def) {
        return estado;
    }
    const idsExistentes = new Set(doc.nos.map((n) => n.id));
    const novoId = opcoes?.id && !idsExistentes.has(opcoes.id)
        ? opcoes.id
        : gerarIdUnico('no', idsExistentes);
    const parametros = {
        ...parametrosPadraoParaDefinicao(def),
    };
    if (opcoes?.parametros) {
        for (const [k, v] of Object.entries(opcoes.parametros)) {
            parametros[k] = clonarValorParametro(v);
        }
    }
    const novoNo = {
        id: novoId,
        tipo,
        parametros,
        ...(opcoes?.rotulo !== undefined && opcoes.rotulo.trim().length > 0
            ? { rotulo: opcoes.rotulo.trim() }
            : {}),
    };
    const layout = obterLayoutEditavel(doc);
    layout.posicoes[novoId] = { x: Math.round(posicao.x), y: Math.round(posicao.y) };
    const novoDoc = {
        ...clonarDocumentoFluxo(doc),
        nos: [...doc.nos.map((n) => ({ ...n, parametros: { ...n.parametros } })), novoNo],
        layout: montarLayout(layout),
    };
    return registrarMudanca(estado, novoDoc, {
        selecao: [novoId],
        selecaoConexaoId: undefined,
        destaqueNoId: undefined,
        destaqueSaidaId: undefined,
    });
}
/**
 * Move nós alterando exclusivamente `layout.posicoes`, sem modificar `nos` ou `conexoes`
 * (portanto nunca altera a ordem lógica de execução).
 */
export function moverNosNoEditor(estado, posicoes) {
    const doc = estado.documento;
    const idsValidos = new Set(doc.nos.map((n) => n.id));
    const layout = obterLayoutEditavel(doc);
    let mudou = false;
    for (const [noId, novaPos] of Object.entries(posicoes)) {
        if (!idsValidos.has(noId))
            continue;
        if (!Number.isFinite(novaPos.x) || !Number.isFinite(novaPos.y))
            continue;
        const x = Math.round(novaPos.x);
        const y = Math.round(novaPos.y);
        const anterior = layout.posicoes[noId];
        if (!anterior || anterior.x !== x || anterior.y !== y) {
            layout.posicoes[noId] = { x, y };
            mudou = true;
        }
    }
    if (!mudou)
        return estado;
    const novoDoc = {
        ...clonarDocumentoFluxo(doc),
        layout: montarLayout(layout),
    };
    return registrarMudanca(estado, novoDoc);
}
/**
 * Conecta uma porta de saída de `origemNo` a uma porta de entrada de `destinoNo`.
 * Valida compatibilidade contra o catálogo quando informado.
 */
export function conectarPortasNoEditor(estado, origemNo, origemSaida, destinoNo, destinoEntrada, catalogo) {
    if (origemNo === destinoNo)
        return estado;
    const doc = estado.documento;
    const noOrigem = doc.nos.find((n) => n.id === origemNo);
    const noDestino = doc.nos.find((n) => n.id === destinoNo);
    if (!noOrigem || !noDestino)
        return estado;
    let saidaMultipla = false;
    let entradaMultipla = true;
    if (catalogo) {
        const defs = indexarCatalogo(catalogo);
        const defOrigem = defs.get(noOrigem.tipo);
        const defDestino = defs.get(noDestino.tipo);
        if (!defOrigem || !defDestino)
            return estado;
        const portaSaida = defOrigem.saidas.find((p) => p.id === origemSaida);
        const portaEntrada = defDestino.entradas.find((p) => p.id === destinoEntrada);
        if (!portaSaida || !portaEntrada)
            return estado;
        if (portaSaida.tipo !== portaEntrada.tipo)
            return estado;
        saidaMultipla = portaSaida.multipla === true;
        entradaMultipla = portaEntrada.multipla !== false;
    }
    const jaExiste = doc.conexoes.some((c) => c.origemNo === origemNo &&
        c.origemSaida === origemSaida &&
        c.destinoNo === destinoNo &&
        c.destinoEntrada === destinoEntrada);
    if (jaExiste)
        return estado;
    let conexoes = doc.conexoes.map((c) => ({ ...c }));
    if (!saidaMultipla) {
        conexoes = conexoes.filter((c) => !(c.origemNo === origemNo && c.origemSaida === origemSaida));
    }
    if (!entradaMultipla) {
        conexoes = conexoes.filter((c) => !(c.destinoNo === destinoNo && c.destinoEntrada === destinoEntrada));
    }
    const idsConexao = new Set(conexoes.map((c) => c.id));
    const novaConexao = {
        id: gerarIdUnico('con', idsConexao),
        origemNo,
        origemSaida,
        destinoNo,
        destinoEntrada,
    };
    conexoes.push(novaConexao);
    const novoDoc = {
        ...clonarDocumentoFluxo(doc),
        conexoes,
    };
    return registrarMudanca(estado, novoDoc, {
        selecaoConexaoId: undefined,
    });
}
/**
 * Insere um novo nó no meio de uma conexão existente (`origem -> novoNo -> destino`)
 * em uma única entrada de histórico — desfazer restaura a conexão original intacta.
 */
export function inserirNoNaConexao(estado, conexaoId, tipoNo, catalogo, opcoes) {
    const doc = estado.documento;
    const conexao = doc.conexoes.find((c) => c.id === conexaoId);
    if (!conexao)
        return estado;
    const noOrigem = doc.nos.find((n) => n.id === conexao.origemNo);
    const noDestino = doc.nos.find((n) => n.id === conexao.destinoNo);
    if (!noOrigem || !noDestino)
        return estado;
    let entradaId = opcoes?.entradaNovoNo ?? 'entrada';
    let saidaId = opcoes?.saidaNovoNo ?? 'proximo';
    let defNovo;
    if (catalogo) {
        const defs = indexarCatalogo(catalogo);
        defNovo = defs.get(tipoNo);
        const defOrigem = defs.get(noOrigem.tipo);
        const defDestino = defs.get(noDestino.tipo);
        if (!defNovo || !defOrigem || !defDestino)
            return estado;
        const portaOrigem = defOrigem.saidas.find((p) => p.id === conexao.origemSaida);
        const portaDestino = defDestino.entradas.find((p) => p.id === conexao.destinoEntrada);
        if (!portaOrigem || !portaDestino)
            return estado;
        const entradaCompativel = opcoes?.entradaNovoNo
            ? defNovo.entradas.find((e) => e.id === opcoes.entradaNovoNo && e.tipo === portaOrigem.tipo)
            : defNovo.entradas.find((e) => e.tipo === portaOrigem.tipo);
        const saidaCompativel = opcoes?.saidaNovoNo
            ? defNovo.saidas.find((s) => s.id === opcoes.saidaNovoNo && s.tipo === portaDestino.tipo)
            : defNovo.saidas.find((s) => s.tipo === portaDestino.tipo);
        if (!entradaCompativel || !saidaCompativel)
            return estado;
        entradaId = entradaCompativel.id;
        saidaId = saidaCompativel.id;
    }
    const idsNos = new Set(doc.nos.map((n) => n.id));
    const novoNoId = gerarIdUnico('no', idsNos);
    const parametros = {
        ...parametrosPadraoParaDefinicao(defNovo),
    };
    if (opcoes?.parametros) {
        for (const [k, v] of Object.entries(opcoes.parametros)) {
            parametros[k] = clonarValorParametro(v);
        }
    }
    const novoNo = {
        id: novoNoId,
        tipo: tipoNo,
        parametros,
        ...(opcoes?.rotulo !== undefined && opcoes.rotulo.trim().length > 0
            ? { rotulo: opcoes.rotulo.trim() }
            : {}),
    };
    const posOrigem = obterPosicaoNo(doc, noOrigem.id);
    const posDestino = obterPosicaoNo(doc, noDestino.id);
    const layout = obterLayoutEditavel(doc);
    layout.posicoes[novoNoId] = {
        x: Math.round((posOrigem.x + posDestino.x) / 2),
        y: Math.round((posOrigem.y + posDestino.y) / 2),
    };
    const conexoesRestantes = doc.conexoes
        .filter((c) => c.id !== conexaoId)
        .map((c) => ({ ...c }));
    const idsCon = new Set(conexoesRestantes.map((c) => c.id));
    const conEntradaId = gerarIdUnico('con', idsCon);
    idsCon.add(conEntradaId);
    const conSaidaId = gerarIdUnico('con', idsCon);
    conexoesRestantes.push({
        id: conEntradaId,
        origemNo: conexao.origemNo,
        origemSaida: conexao.origemSaida,
        destinoNo: novoNoId,
        destinoEntrada: entradaId,
    }, {
        id: conSaidaId,
        origemNo: novoNoId,
        origemSaida: saidaId,
        destinoNo: conexao.destinoNo,
        destinoEntrada: conexao.destinoEntrada,
    });
    const novoDoc = {
        ...clonarDocumentoFluxo(doc),
        nos: [...doc.nos.map((n) => ({ ...n, parametros: { ...n.parametros } })), novoNo],
        conexoes: conexoesRestantes,
        layout: montarLayout(layout),
    };
    return registrarMudanca(estado, novoDoc, {
        selecao: [novoNoId],
        selecaoConexaoId: undefined,
    });
}
/**
 * Reconecta o destino de uma conexão existente para outro nó/entrada compatível.
 */
export function reconectarNoEditor(estado, conexaoId, novoDestinoNo, novoDestinoEntrada, catalogo) {
    const doc = estado.documento;
    const conexao = doc.conexoes.find((c) => c.id === conexaoId);
    if (!conexao)
        return estado;
    if (conexao.origemNo === novoDestinoNo)
        return estado;
    if (conexao.destinoNo === novoDestinoNo && conexao.destinoEntrada === novoDestinoEntrada) {
        return estado;
    }
    const noOrigem = doc.nos.find((n) => n.id === conexao.origemNo);
    const noDestino = doc.nos.find((n) => n.id === novoDestinoNo);
    if (!noOrigem || !noDestino)
        return estado;
    let entradaMultipla = true;
    if (catalogo) {
        const defs = indexarCatalogo(catalogo);
        const defOrigem = defs.get(noOrigem.tipo);
        const defDestino = defs.get(noDestino.tipo);
        if (!defOrigem || !defDestino)
            return estado;
        const portaSaida = defOrigem.saidas.find((p) => p.id === conexao.origemSaida);
        const portaEntrada = defDestino.entradas.find((p) => p.id === novoDestinoEntrada);
        if (!portaSaida || !portaEntrada || portaSaida.tipo !== portaEntrada.tipo)
            return estado;
        entradaMultipla = portaEntrada.multipla !== false;
    }
    const duplicata = doc.conexoes.some((c) => c.id !== conexaoId &&
        c.origemNo === conexao.origemNo &&
        c.origemSaida === conexao.origemSaida &&
        c.destinoNo === novoDestinoNo &&
        c.destinoEntrada === novoDestinoEntrada);
    if (duplicata)
        return estado;
    let conexoes = doc.conexoes.map((c) => c.id === conexaoId
        ? { ...c, destinoNo: novoDestinoNo, destinoEntrada: novoDestinoEntrada }
        : { ...c });
    if (!entradaMultipla) {
        conexoes = conexoes.filter((c) => c.id === conexaoId ||
            !(c.destinoNo === novoDestinoNo && c.destinoEntrada === novoDestinoEntrada));
    }
    const novoDoc = {
        ...clonarDocumentoFluxo(doc),
        conexoes,
    };
    return registrarMudanca(estado, novoDoc);
}
/**
 * Duplica os nós selecionados e as conexões internas entre eles com novos IDs.
 */
export function duplicarSelecaoNoEditor(estado, deslocamento = { x: 40, y: 40 }) {
    if (estado.selecao.length === 0)
        return estado;
    const doc = estado.documento;
    const selecionadosSet = new Set(estado.selecao);
    const nosSelecionados = doc.nos.filter((n) => selecionadosSet.has(n.id));
    if (nosSelecionados.length === 0)
        return estado;
    const idsNos = new Set(doc.nos.map((n) => n.id));
    const mapaAntigoParaNovo = new Map();
    const layout = obterLayoutEditavel(doc);
    const novosNos = [];
    for (const no of nosSelecionados) {
        const novoId = gerarIdUnico('no', idsNos);
        idsNos.add(novoId);
        mapaAntigoParaNovo.set(no.id, novoId);
        const posOriginal = obterPosicaoNo(doc, no.id);
        layout.posicoes[novoId] = {
            x: Math.round(posOriginal.x + deslocamento.x),
            y: Math.round(posOriginal.y + deslocamento.y),
        };
        const parametrosCopia = {};
        for (const [k, v] of Object.entries(no.parametros)) {
            parametrosCopia[k] = clonarValorParametro(v);
        }
        novosNos.push({
            id: novoId,
            tipo: no.tipo,
            parametros: parametrosCopia,
            ...(no.rotulo !== undefined ? { rotulo: no.rotulo } : {}),
        });
    }
    const idsCon = new Set(doc.conexoes.map((c) => c.id));
    const novasConexoes = [];
    for (const con of doc.conexoes) {
        const novaOrigem = mapaAntigoParaNovo.get(con.origemNo);
        const novoDestino = mapaAntigoParaNovo.get(con.destinoNo);
        if (novaOrigem && novoDestino) {
            const novoConId = gerarIdUnico('con', idsCon);
            idsCon.add(novoConId);
            novasConexoes.push({
                id: novoConId,
                origemNo: novaOrigem,
                origemSaida: con.origemSaida,
                destinoNo: novoDestino,
                destinoEntrada: con.destinoEntrada,
            });
        }
    }
    const novoDoc = {
        ...clonarDocumentoFluxo(doc),
        nos: [...doc.nos.map((n) => ({ ...n, parametros: { ...n.parametros } })), ...novosNos],
        conexoes: [...doc.conexoes.map((c) => ({ ...c })), ...novasConexoes],
        layout: montarLayout(layout),
    };
    return registrarMudanca(estado, novoDoc, {
        selecao: novosNos.map((n) => n.id),
        selecaoConexaoId: undefined,
    });
}
/**
 * Exclui os nós selecionados (e conexões ligadas a eles) ou uma conexão específica.
 */
export function excluirSelecaoNoEditor(estado, conexaoId) {
    const doc = estado.documento;
    const alvoConexao = conexaoId ?? (estado.selecao.length === 0 ? estado.selecaoConexaoId : undefined);
    if (alvoConexao) {
        const existe = doc.conexoes.some((c) => c.id === alvoConexao);
        if (!existe)
            return estado;
        const novoDoc = {
            ...clonarDocumentoFluxo(doc),
            conexoes: doc.conexoes.filter((c) => c.id !== alvoConexao).map((c) => ({ ...c })),
        };
        return registrarMudanca(estado, novoDoc, { selecaoConexaoId: undefined });
    }
    if (estado.selecao.length === 0)
        return estado;
    const removerSet = new Set(estado.selecao);
    const nosRestantes = doc.nos.filter((n) => !removerSet.has(n.id));
    if (nosRestantes.length === doc.nos.length)
        return estado;
    const conexoesRestantes = doc.conexoes.filter((c) => !removerSet.has(c.origemNo) && !removerSet.has(c.destinoNo));
    const layout = obterLayoutEditavel(doc);
    for (const id of removerSet) {
        delete layout.posicoes[id];
    }
    if (layout.comentarios) {
        layout.comentarios = layout.comentarios.map((c) => {
            if (c.noId && removerSet.has(c.noId)) {
                const { noId: _removido, ...semNo } = c;
                return semNo;
            }
            return c;
        });
    }
    const novoDoc = {
        ...clonarDocumentoFluxo(doc),
        nos: nosRestantes.map((n) => ({ ...n, parametros: { ...n.parametros } })),
        conexoes: conexoesRestantes.map((c) => ({ ...c })),
        layout: montarLayout(layout),
    };
    return registrarMudanca(estado, novoDoc, {
        selecao: [],
        selecaoConexaoId: undefined,
        destaqueNoId: estado.destaqueNoId && removerSet.has(estado.destaqueNoId) ? undefined : estado.destaqueNoId,
        destaqueSaidaId: estado.destaqueNoId && removerSet.has(estado.destaqueNoId) ? undefined : estado.destaqueSaidaId,
    });
}
export function atualizarParametroNoEditor(estado, noId, chave, valor) {
    const doc = estado.documento;
    const idx = doc.nos.findIndex((n) => n.id === noId);
    if (idx < 0)
        return estado;
    const nos = doc.nos.map((n, i) => {
        if (i !== idx)
            return { ...n, parametros: { ...n.parametros } };
        return {
            ...n,
            parametros: {
                ...n.parametros,
                [chave]: clonarValorParametro(valor),
            },
        };
    });
    const novoDoc = {
        ...clonarDocumentoFluxo(doc),
        nos,
    };
    return registrarMudanca(estado, novoDoc);
}
export function atualizarRotuloNoEditor(estado, noId, rotulo) {
    const doc = estado.documento;
    const idx = doc.nos.findIndex((n) => n.id === noId);
    if (idx < 0)
        return estado;
    const limpo = rotulo.trim();
    const atual = doc.nos[idx];
    if ((atual.rotulo ?? '') === limpo)
        return estado;
    const nos = doc.nos.map((n, i) => {
        if (i !== idx)
            return { ...n, parametros: { ...n.parametros } };
        const { rotulo: _antigo, ...base } = n;
        return limpo.length > 0
            ? { ...base, parametros: { ...n.parametros }, rotulo: limpo }
            : { ...base, parametros: { ...n.parametros } };
    });
    const novoDoc = {
        ...clonarDocumentoFluxo(doc),
        nos,
    };
    return registrarMudanca(estado, novoDoc);
}
/**
 * Alinha ou distribui os nós selecionados alterando apenas `layout.posicoes`.
 */
export function alinharSelecaoNoEditor(estado, modo) {
    const doc = estado.documento;
    const ids = estado.selecao.filter((id) => doc.nos.some((n) => n.id === id));
    if (modo === 'distribuir' && ids.length < 3)
        return estado;
    if (ids.length < 2)
        return estado;
    const itens = ids.map((id) => ({ id, pos: obterPosicaoNo(doc, id) }));
    const novasPosicoes = {};
    if (modo === 'horizontal') {
        const mediaY = Math.round(itens.reduce((acc, item) => acc + item.pos.y, 0) / itens.length);
        for (const item of itens) {
            novasPosicoes[item.id] = { x: item.pos.x, y: mediaY };
        }
    }
    else if (modo === 'vertical') {
        const mediaX = Math.round(itens.reduce((acc, item) => acc + item.pos.x, 0) / itens.length);
        for (const item of itens) {
            novasPosicoes[item.id] = { x: mediaX, y: item.pos.y };
        }
    }
    else {
        const xs = itens.map((i) => i.pos.x);
        const ys = itens.map((i) => i.pos.y);
        const amplitudeX = Math.max(...xs) - Math.min(...xs);
        const amplitudeY = Math.max(...ys) - Math.min(...ys);
        const eixoX = amplitudeX >= amplitudeY;
        const ordenados = [...itens].sort((a, b) => eixoX ? a.pos.x - b.pos.x : a.pos.y - b.pos.y);
        const primeiro = ordenados[0];
        const ultimo = ordenados[ordenados.length - 1];
        const passo = (eixoX ? ultimo.pos.x - primeiro.pos.x : ultimo.pos.y - primeiro.pos.y) /
            (ordenados.length - 1);
        ordenados.forEach((item, idx) => {
            novasPosicoes[item.id] = eixoX
                ? { x: Math.round(primeiro.pos.x + passo * idx), y: item.pos.y }
                : { x: item.pos.x, y: Math.round(primeiro.pos.y + passo * idx) };
        });
    }
    return moverNosNoEditor(estado, novasPosicoes);
}
export function adicionarComentarioNoEditor(estado, texto, posicao, noId) {
    const doc = estado.documento;
    const layout = obterLayoutEditavel(doc);
    const comentarios = layout.comentarios ?? [];
    const idsExistentes = new Set(comentarios.map((c) => c.id));
    const id = gerarIdUnico('com', idsExistentes);
    const novo = {
        id,
        texto,
        x: Math.round(posicao.x),
        y: Math.round(posicao.y),
        ...(noId !== undefined && doc.nos.some((n) => n.id === noId) ? { noId } : {}),
    };
    layout.comentarios = [...comentarios, novo];
    const novoDoc = {
        ...clonarDocumentoFluxo(doc),
        layout: montarLayout(layout),
    };
    return registrarMudanca(estado, novoDoc);
}
export function atualizarComentarioNoEditor(estado, comentarioId, mudancas) {
    const doc = estado.documento;
    const layout = obterLayoutEditavel(doc);
    const comentarios = layout.comentarios ?? [];
    const idx = comentarios.findIndex((c) => c.id === comentarioId);
    if (idx < 0)
        return estado;
    const atual = comentarios[idx];
    const proximoTexto = mudancas.texto !== undefined ? mudancas.texto : atual.texto;
    const proximoX = mudancas.x !== undefined && Number.isFinite(mudancas.x) ? Math.round(mudancas.x) : atual.x;
    const proximoY = mudancas.y !== undefined && Number.isFinite(mudancas.y) ? Math.round(mudancas.y) : atual.y;
    let proximoNoId = atual.noId;
    if (mudancas.noId === null) {
        proximoNoId = undefined;
    }
    else if (mudancas.noId !== undefined && doc.nos.some((n) => n.id === mudancas.noId)) {
        proximoNoId = mudancas.noId;
    }
    if (proximoTexto === atual.texto &&
        proximoX === atual.x &&
        proximoY === atual.y &&
        proximoNoId === atual.noId) {
        return estado;
    }
    const atualizado = {
        id: atual.id,
        texto: proximoTexto,
        x: proximoX,
        y: proximoY,
        ...(proximoNoId !== undefined ? { noId: proximoNoId } : {}),
    };
    layout.comentarios = comentarios.map((c, i) => (i === idx ? atualizado : c));
    const novoDoc = {
        ...clonarDocumentoFluxo(doc),
        layout: montarLayout(layout),
    };
    return registrarMudanca(estado, novoDoc);
}
export function removerComentarioNoEditor(estado, comentarioId) {
    const doc = estado.documento;
    const layout = obterLayoutEditavel(doc);
    const comentarios = layout.comentarios ?? [];
    const filtrados = comentarios.filter((c) => c.id !== comentarioId);
    if (filtrados.length === comentarios.length)
        return estado;
    layout.comentarios = filtrados;
    const novoDoc = {
        ...clonarDocumentoFluxo(doc),
        layout: montarLayout(layout),
    };
    return registrarMudanca(estado, novoDoc);
}
/**
 * Lista todas as ações compatíveis para conectar a partir de `(origemNo, origemSaida)`:
 * 1) nós existentes no fluxo com porta de entrada compatível;
 * 2) novos nós do catálogo que podem ser criados já conectados a essa saída.
 */
export function acoesCompativeisParaSaida(catalogo, fluxo, origemNo, origemSaida) {
    const noOrigem = fluxo.nos.find((n) => n.id === origemNo);
    if (!noOrigem)
        return [];
    const defs = indexarCatalogo(catalogo);
    const defOrigem = defs.get(noOrigem.tipo);
    if (!defOrigem)
        return [];
    const portaSaida = defOrigem.saidas.find((p) => p.id === origemSaida);
    if (!portaSaida)
        return [];
    const acoes = [];
    for (const noDestino of fluxo.nos) {
        if (noDestino.id === origemNo)
            continue;
        const defDestino = defs.get(noDestino.tipo);
        if (!defDestino)
            continue;
        for (const entrada of defDestino.entradas) {
            if (entrada.tipo !== portaSaida.tipo)
                continue;
            const jaConectado = fluxo.conexoes.some((c) => c.origemNo === origemNo &&
                c.origemSaida === origemSaida &&
                c.destinoNo === noDestino.id &&
                c.destinoEntrada === entrada.id);
            if (jaConectado)
                continue;
            acoes.push({
                tipo: 'no-existente',
                noId: noDestino.id,
                rotulo: noDestino.rotulo ?? defDestino.rotulo,
                categoria: defDestino.categoria,
                entradaId: entrada.id,
                entradaRotulo: entrada.rotulo,
            });
        }
    }
    for (const def of catalogo.nos) {
        const entrada = def.entradas.find((e) => e.tipo === portaSaida.tipo);
        if (!entrada)
            continue;
        acoes.push({
            tipo: 'criar-no',
            tipoNo: def.tipo,
            rotulo: def.rotulo,
            categoria: def.categoria,
            entradaId: entrada.id,
            entradaRotulo: entrada.rotulo,
            ...(def.descricao !== undefined ? { descricao: def.descricao } : {}),
        });
    }
    return acoes;
}
/**
 * Lista tipos do catálogo compatíveis para inserção no meio de uma conexão existente.
 */
export function tiposCompativeisParaInserir(catalogo, fluxo, conexaoId) {
    const conexao = fluxo.conexoes.find((c) => c.id === conexaoId);
    if (!conexao)
        return [];
    const defs = indexarCatalogo(catalogo);
    const noOrigem = fluxo.nos.find((n) => n.id === conexao.origemNo);
    const noDestino = fluxo.nos.find((n) => n.id === conexao.destinoNo);
    if (!noOrigem || !noDestino)
        return [];
    const portaOrigem = defs.get(noOrigem.tipo)?.saidas.find((p) => p.id === conexao.origemSaida);
    const portaDestino = defs.get(noDestino.tipo)?.entradas.find((p) => p.id === conexao.destinoEntrada);
    if (!portaOrigem || !portaDestino)
        return [];
    return catalogo.nos.filter((def) => def.entradas.some((e) => e.tipo === portaOrigem.tipo) &&
        def.saidas.some((s) => s.tipo === portaDestino.tipo));
}
