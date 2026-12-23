/**
 * Núcleo puro do Editor de Fluxos — Formato de dados e catálogos (FG01).
 *
 * Sem dependências de DOM, Preact ou código específico de aplicativos.
 * Roda em Node, testes unitários e Worker da Mesa.
 */
export const VERSAO_FORMATO_FLUXO = 1;
export const LIMITES_PADRAO_FLUXO = Object.freeze({
    maxNos: 100,
    maxConexoes: 200,
    maxPassosExecucao: 200,
    maxProfundidade: 64,
});
function ehObjeto(valor) {
    return typeof valor === 'object' && valor !== null && !Array.isArray(valor);
}
function ehValorParametro(valor) {
    if (valor === null ||
        typeof valor === 'string' ||
        typeof valor === 'boolean') {
        return true;
    }
    if (typeof valor === 'number') {
        return Number.isFinite(valor);
    }
    if (Array.isArray(valor)) {
        return valor.every(ehValorParametro);
    }
    if (ehObjeto(valor)) {
        return Object.values(valor).every(ehValorParametro);
    }
    return false;
}
function clonarValorDesconhecido(valor) {
    if (valor === null || typeof valor !== 'object') {
        return valor;
    }
    if (Array.isArray(valor)) {
        return valor.map(clonarValorDesconhecido);
    }
    const copia = {};
    for (const [k, v] of Object.entries(valor)) {
        copia[k] = clonarValorDesconhecido(v);
    }
    return copia;
}
export function clonarValorParametro(valor) {
    return clonarValorDesconhecido(valor);
}
function lerNo(valor, indice) {
    if (!ehObjeto(valor)) {
        return `Nó na posição ${indice} não é um objeto.`;
    }
    if (typeof valor.id !== 'string' || valor.id.trim().length === 0) {
        return `Nó na posição ${indice} precisa de "id" textual não vazio.`;
    }
    if (typeof valor.tipo !== 'string' || valor.tipo.trim().length === 0) {
        return `Nó "${valor.id}" precisa de "tipo" textual não vazio.`;
    }
    const parametrosBrutos = valor.parametros === undefined ? {} : valor.parametros;
    if (!ehObjeto(parametrosBrutos)) {
        return `Nó "${valor.id}" precisa de "parametros" como objeto.`;
    }
    const parametros = {};
    for (const [chave, val] of Object.entries(parametrosBrutos)) {
        if (!ehValorParametro(val)) {
            return `Parâmetro "${chave}" do nó "${valor.id}" possui valor não serializável.`;
        }
        parametros[chave] = clonarValorParametro(val);
    }
    if (valor.rotulo !== undefined && typeof valor.rotulo !== 'string') {
        return `Rótulo do nó "${valor.id}" precisa ser texto.`;
    }
    return valor.rotulo !== undefined
        ? { id: valor.id, tipo: valor.tipo, parametros, rotulo: valor.rotulo }
        : { id: valor.id, tipo: valor.tipo, parametros };
}
function lerConexao(valor, indice) {
    if (!ehObjeto(valor)) {
        return `Conexão na posição ${indice} não é um objeto.`;
    }
    const campos = ['id', 'origemNo', 'origemSaida', 'destinoNo', 'destinoEntrada'];
    for (const campo of campos) {
        const v = valor[campo];
        if (typeof v !== 'string' || v.trim().length === 0) {
            return `Conexão na posição ${indice} precisa de "${campo}" textual não vazio.`;
        }
    }
    return {
        id: valor.id,
        origemNo: valor.origemNo,
        origemSaida: valor.origemSaida,
        destinoNo: valor.destinoNo,
        destinoEntrada: valor.destinoEntrada,
    };
}
function lerLayout(valor) {
    if (!ehObjeto(valor)) {
        return 'Campo "layout" precisa ser um objeto.';
    }
    if (!ehObjeto(valor.posicoes)) {
        return 'Campo "layout.posicoes" precisa ser um objeto.';
    }
    const posicoes = {};
    for (const [noId, pos] of Object.entries(valor.posicoes)) {
        if (!ehObjeto(pos) ||
            typeof pos.x !== 'number' ||
            !Number.isFinite(pos.x) ||
            typeof pos.y !== 'number' ||
            !Number.isFinite(pos.y)) {
            return `Posição inválida para o nó "${noId}" em "layout.posicoes".`;
        }
        posicoes[noId] = { x: pos.x, y: pos.y };
    }
    let comentarios;
    if (valor.comentarios !== undefined) {
        if (!Array.isArray(valor.comentarios)) {
            return 'Campo "layout.comentarios" precisa ser uma lista.';
        }
        comentarios = [];
        for (let i = 0; i < valor.comentarios.length; i++) {
            const c = valor.comentarios[i];
            if (!ehObjeto(c) ||
                typeof c.id !== 'string' ||
                typeof c.texto !== 'string' ||
                typeof c.x !== 'number' ||
                !Number.isFinite(c.x) ||
                typeof c.y !== 'number' ||
                !Number.isFinite(c.y) ||
                (c.noId !== undefined && typeof c.noId !== 'string')) {
                return `Comentário inválido na posição ${i} em "layout.comentarios".`;
            }
            comentarios.push(c.noId !== undefined
                ? { id: c.id, texto: c.texto, x: c.x, y: c.y, noId: c.noId }
                : { id: c.id, texto: c.texto, x: c.x, y: c.y });
        }
    }
    return comentarios !== undefined ? { posicoes, comentarios } : { posicoes };
}
function lerGrupos(valor) {
    if (!Array.isArray(valor)) {
        return 'Campo "grupos" precisa ser uma lista.';
    }
    const grupos = [];
    for (let i = 0; i < valor.length; i++) {
        const g = valor[i];
        if (!ehObjeto(g) ||
            typeof g.id !== 'string' ||
            typeof g.rotulo !== 'string' ||
            !Array.isArray(g.noIds) ||
            !g.noIds.every((id) => typeof id === 'string')) {
            return `Grupo inválido na posição ${i}.`;
        }
        if (g.recolhido !== undefined && typeof g.recolhido !== 'boolean') {
            return `Campo "recolhido" do grupo "${g.id}" precisa ser booleano.`;
        }
        if (g.cor !== undefined && typeof g.cor !== 'string') {
            return `Campo "cor" do grupo "${g.id}" precisa ser texto.`;
        }
        grupos.push({
            id: g.id,
            rotulo: g.rotulo,
            noIds: [...g.noIds],
            ...(g.recolhido !== undefined ? { recolhido: g.recolhido } : {}),
            ...(g.cor !== undefined ? { cor: g.cor } : {}),
        });
    }
    return grupos;
}
function lerPolitica(valor) {
    if (!ehObjeto(valor)) {
        return 'Campo "politica" precisa ser um objeto.';
    }
    if (valor.repeticao !== undefined && typeof valor.repeticao !== 'string') {
        return 'Campo "politica.repeticao" precisa ser texto.';
    }
    if (valor.confirmacao !== undefined && typeof valor.confirmacao !== 'boolean') {
        return 'Campo "politica.confirmacao" precisa ser booleano.';
    }
    let extra;
    if (valor.extra !== undefined) {
        if (!ehObjeto(valor.extra)) {
            return 'Campo "politica.extra" precisa ser um objeto.';
        }
        extra = {};
        for (const [k, v] of Object.entries(valor.extra)) {
            if (!ehValorParametro(v)) {
                return `Campo "politica.extra.${k}" possui valor inválido.`;
            }
            extra[k] = clonarValorParametro(v);
        }
    }
    return {
        ...(valor.repeticao !== undefined ? { repeticao: valor.repeticao } : {}),
        ...(valor.confirmacao !== undefined ? { confirmacao: valor.confirmacao } : {}),
        ...(extra !== undefined ? { extra } : {}),
    };
}
function lerRascunhoInvalido(valor) {
    if (!ehObjeto(valor)) {
        return 'Campo "rascunhoInvalido" precisa ser um objeto.';
    }
    if (typeof valor.salvoEm !== 'string') {
        return 'Campo "rascunhoInvalido.salvoEm" precisa ser texto.';
    }
    if (typeof valor.revisaoBase !== 'number' || !Number.isInteger(valor.revisaoBase) || valor.revisaoBase < 0) {
        return 'Campo "rascunhoInvalido.revisaoBase" precisa ser inteiro não negativo.';
    }
    if (!Array.isArray(valor.nos)) {
        return 'Campo "rascunhoInvalido.nos" precisa ser uma lista.';
    }
    if (!Array.isArray(valor.conexoes)) {
        return 'Campo "rascunhoInvalido.conexoes" precisa ser uma lista.';
    }
    const nos = [];
    for (let i = 0; i < valor.nos.length; i++) {
        const r = lerNo(valor.nos[i], i);
        if (typeof r === 'string')
            return `Rascunho inválido: ${r}`;
        nos.push(r);
    }
    const conexoes = [];
    for (let i = 0; i < valor.conexoes.length; i++) {
        const r = lerConexao(valor.conexoes[i], i);
        if (typeof r === 'string')
            return `Rascunho inválido: ${r}`;
        conexoes.push(r);
    }
    let layout;
    if (valor.layout !== undefined) {
        const r = lerLayout(valor.layout);
        if (typeof r === 'string')
            return `Rascunho inválido: ${r}`;
        layout = r;
    }
    let grupos;
    if (valor.grupos !== undefined) {
        const r = lerGrupos(valor.grupos);
        if (typeof r === 'string')
            return `Rascunho inválido: ${r}`;
        grupos = r;
    }
    if (valor.motivo !== undefined && typeof valor.motivo !== 'string') {
        return 'Campo "rascunhoInvalido.motivo" precisa ser texto.';
    }
    return {
        salvoEm: valor.salvoEm,
        revisaoBase: valor.revisaoBase,
        nos,
        conexoes,
        ...(layout !== undefined ? { layout } : {}),
        ...(grupos !== undefined ? { grupos } : {}),
        ...(valor.motivo !== undefined ? { motivo: valor.motivo } : {}),
    };
}
/**
 * Lê um documento de fluxo desconhecido sem mutar a entrada.
 * Versões futuras (`versao > VERSAO_FORMATO_FLUXO`) são preservadas em leitura protegida
 * para evitar perda de dados em aplicativos desatualizados.
 */
export function lerDocumentoFluxo(valor) {
    if (!ehObjeto(valor)) {
        return { tipo: 'invalido', motivo: 'Documento de fluxo precisa ser um objeto.' };
    }
    const versao = valor.versao;
    if (typeof versao !== 'number' || !Number.isInteger(versao) || versao < 1) {
        return { tipo: 'invalido', motivo: 'Campo "versao" precisa ser um inteiro positivo.' };
    }
    if (versao > VERSAO_FORMATO_FLUXO) {
        return {
            tipo: 'versao-futura',
            versao,
            bruto: clonarValorDesconhecido(valor),
        };
    }
    if (typeof valor.catalogoApp !== 'string' || valor.catalogoApp.trim().length === 0) {
        return { tipo: 'invalido', motivo: 'Campo "catalogoApp" precisa ser texto não vazio.' };
    }
    if (typeof valor.versaoCatalogo !== 'number' ||
        !Number.isInteger(valor.versaoCatalogo) ||
        valor.versaoCatalogo < 1) {
        return { tipo: 'invalido', motivo: 'Campo "versaoCatalogo" precisa ser um inteiro positivo.' };
    }
    if (typeof valor.revisao !== 'number' ||
        !Number.isInteger(valor.revisao) ||
        valor.revisao < 0) {
        return { tipo: 'invalido', motivo: 'Campo "revisao" precisa ser um inteiro não negativo.' };
    }
    if (valor.idRegra !== undefined && typeof valor.idRegra !== 'string') {
        return { tipo: 'invalido', motivo: 'Campo "idRegra" precisa ser texto.' };
    }
    if (!Array.isArray(valor.nos)) {
        return { tipo: 'invalido', motivo: 'Campo "nos" precisa ser uma lista.' };
    }
    if (!Array.isArray(valor.conexoes)) {
        return { tipo: 'invalido', motivo: 'Campo "conexoes" precisa ser uma lista.' };
    }
    const nos = [];
    for (let i = 0; i < valor.nos.length; i++) {
        const r = lerNo(valor.nos[i], i);
        if (typeof r === 'string')
            return { tipo: 'invalido', motivo: r };
        nos.push(r);
    }
    const conexoes = [];
    for (let i = 0; i < valor.conexoes.length; i++) {
        const r = lerConexao(valor.conexoes[i], i);
        if (typeof r === 'string')
            return { tipo: 'invalido', motivo: r };
        conexoes.push(r);
    }
    let layout;
    if (valor.layout !== undefined) {
        const r = lerLayout(valor.layout);
        if (typeof r === 'string')
            return { tipo: 'invalido', motivo: r };
        layout = r;
    }
    let grupos;
    if (valor.grupos !== undefined) {
        const r = lerGrupos(valor.grupos);
        if (typeof r === 'string')
            return { tipo: 'invalido', motivo: r };
        grupos = r;
    }
    let politica;
    if (valor.politica !== undefined) {
        const r = lerPolitica(valor.politica);
        if (typeof r === 'string')
            return { tipo: 'invalido', motivo: r };
        politica = r;
    }
    let rascunhoInvalido;
    if (valor.rascunhoInvalido !== undefined) {
        const r = lerRascunhoInvalido(valor.rascunhoInvalido);
        if (typeof r === 'string')
            return { tipo: 'invalido', motivo: r };
        rascunhoInvalido = r;
    }
    const documento = {
        versao,
        catalogoApp: valor.catalogoApp,
        versaoCatalogo: valor.versaoCatalogo,
        revisao: valor.revisao,
        ...(valor.idRegra !== undefined ? { idRegra: valor.idRegra } : {}),
        ...(politica !== undefined ? { politica } : {}),
        nos,
        conexoes,
        ...(layout !== undefined ? { layout } : {}),
        ...(grupos !== undefined ? { grupos } : {}),
        ...(rascunhoInvalido !== undefined ? { rascunhoInvalido } : {}),
    };
    return { tipo: 'ok', documento };
}
/** Cria uma cópia profunda e independente de um `DocumentoFluxo`. */
export function clonarDocumentoFluxo(doc) {
    return clonarValorDesconhecido(doc);
}
/** Indexa as definições de nós de um catálogo por `tipo`. */
export function indexarCatalogo(catalogo) {
    const mapa = new Map();
    for (const no of catalogo.nos) {
        mapa.set(no.tipo, no);
    }
    return mapa;
}
/**
 * Nós mínimos de referência (evento, condição, ação e fim) que podem compor
 * catálogos base para testes, exemplos e prototipagem entre aplicativos.
 */
export const NOS_BASE_REFERENCIA = Object.freeze([
    {
        tipo: 'comum.evento',
        categoria: 'evento',
        rotulo: 'Evento',
        entradas: [],
        saidas: [{ id: 'proximo', rotulo: 'Próximo', tipo: 'fluxo', obrigatoria: true }],
        parametros: [
            { chave: 'nome', rotulo: 'Nome do evento', tipo: 'texto', obrigatorio: true },
        ],
        suportadoNoSimples: true,
    },
    {
        tipo: 'comum.condicao',
        categoria: 'condicao',
        rotulo: 'Condição',
        entradas: [{ id: 'entrada', rotulo: 'Entrada', tipo: 'fluxo', multipla: true }],
        saidas: [
            { id: 'sim', rotulo: 'Sim', tipo: 'fluxo', obrigatoria: true },
            { id: 'nao', rotulo: 'Não', tipo: 'fluxo', obrigatoria: true },
        ],
        parametros: [
            { chave: 'alvo', rotulo: 'Alvo', tipo: 'alvo', obrigatorio: true },
            { chave: 'esperado', rotulo: 'Esperado', tipo: 'booleano', padrao: true },
        ],
        suportadoNoSimples: true,
    },
    {
        tipo: 'comum.acao',
        categoria: 'acao',
        rotulo: 'Ação',
        entradas: [{ id: 'entrada', rotulo: 'Entrada', tipo: 'fluxo', multipla: true }],
        saidas: [{ id: 'proximo', rotulo: 'Próximo', tipo: 'fluxo', obrigatoria: true }],
        parametros: [
            { chave: 'comando', rotulo: 'Comando', tipo: 'texto', obrigatorio: true },
        ],
        suportadoNoSimples: true,
    },
    {
        tipo: 'comum.fim',
        categoria: 'fim',
        rotulo: 'Encerrar',
        entradas: [{ id: 'entrada', rotulo: 'Entrada', tipo: 'fluxo', multipla: true }],
        saidas: [],
        parametros: [],
        suportadoNoSimples: true,
        terminal: true,
    },
]);
/**
 * Monta um catálogo mínimo para um aplicativo, incluindo os nós base de referência
 * mais quaisquer nós específicos declarados pelo aplicativo.
 */
export function criarCatalogoBaseMinimo(appId, versaoCatalogo = 1, nosExtras = [], opcoes) {
    return {
        appId,
        versaoCatalogo,
        nos: [...NOS_BASE_REFERENCIA, ...nosExtras],
        ...(opcoes?.capacidades !== undefined ? { capacidades: opcoes.capacidades } : {}),
        ...(opcoes?.limites !== undefined ? { limites: opcoes.limites } : {}),
    };
}
