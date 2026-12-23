/**
 * Interface gráfica compartilhada do Editor de Fluxos (FG04 e FG05).
 *
 * Implementada em TypeScript + DOM/SVG padrão (zero Preact) para funcionar
 * em Atlas, Mesa, Dossiê e Jukebox sem acoplar framework.
 */
import { clonarDocumentoFluxo, indexarCatalogo, } from '../fluxos/formato.js';
import { validarFluxo } from '../fluxos/validacao.js';
import { ALTURA_NO_PADRAO, LARGURA_NO_PADRAO, acoesCompativeisParaSaida, adicionarComentarioNoEditor, adicionarNoNoEditor, alinharSelecaoNoEditor, alternarModoListaTeclado, aplicarZoomAncorado, atualizarComentarioNoEditor, atualizarDestaquesNoEditor, atualizarParametroNoEditor, atualizarRotuloNoEditor, atualizarViewportNoEditor, conectarPortasNoEditor, criarEstadoEditorFluxo, desfazerNoEditor, duplicarSelecaoNoEditor, enquadrarFluxo, excluirSelecaoNoEditor, inserirNoNaConexao, localizarNoNoEditor, moverNosNoEditor, obterPosicaoNo, podeDesfazer, podeRefazer, reconectarNoEditor, refazerNoEditor, removerComentarioNoEditor, selecionarConexaoNoEditor, selecionarNosNoEditor, tiposCompativeisParaInserir, } from './estado-editor.js';
const SVG_NS = 'http://www.w3.org/2000/svg';
const ORDEM_CATEGORIAS = [
    'evento',
    'condicao',
    'acao',
    'controle',
    'variavel',
    'integracao',
    'fim',
];
const METADADOS_CATEGORIA = {
    evento: {
        nome: 'Evento',
        iconePath: 'M8 2L3 9h4l-1 5 7-8H9l1-4z',
    },
    condicao: {
        nome: 'Condição',
        iconePath: 'M8 1.5L14.5 8 8 14.5 1.5 8 8 1.5zm0 3v4m0 2.5h.01',
    },
    acao: {
        nome: 'Ação',
        iconePath: 'M4 3l9 5-9 5V3z',
    },
    controle: {
        nome: 'Controle',
        iconePath: 'M8 2a6 6 0 100 12A6 6 0 008 2zm0 2.5V8l2.5 1.5',
    },
    variavel: {
        nome: 'Variável',
        iconePath: 'M3 4h10v8H3V4zm2 2v4m4-4l2 4m0-4l-2 4',
    },
    integracao: {
        nome: 'Integração',
        iconePath: 'M6 5H3v6h3m4-6h3v6h-3M5.5 8h5',
    },
    fim: {
        nome: 'Fim',
        iconePath: 'M3 3h10v10H3V3zm2.5 2.5v5h5v-5h-5z',
    },
};
export const TEXTOS_PADRAO_EDITOR_FLUXO = {
    titulo: 'Editor de fluxos',
    blocos: 'Blocos',
    buscarBloco: 'Buscar bloco...',
    desfazer: 'Desfazer',
    refazer: 'Refazer',
    enquadrar: 'Enquadrar',
    enquadrarSelecao: 'Enquadrar seleção',
    alinharH: 'Alinhar H',
    alinharV: 'Alinhar V',
    distribuir: 'Distribuir',
    comentario: '+ Comentário',
    simular: 'Simular',
    voltarSimples: 'Voltar ao simples',
    cancelar: 'Cancelar',
    salvar: 'Salvar',
    rotulo: 'Rótulo',
    duplicar: 'Duplicar',
    excluir: 'Excluir',
    categorias: {
        evento: 'Evento',
        condicao: 'Condição',
        acao: 'Ação',
        controle: 'Controle',
        variavel: 'Variável',
        integracao: 'Integração',
        fim: 'Fim',
    },
    modos: { edicao: 'Edição', simulacao: 'Simulação', 'ao-vivo': 'Ao vivo' },
    destaques: { ativo: 'Em execução', ok: 'Concluído', erro: 'Erro', ignorado: 'Ignorado' },
};
export function resolverTextosEditorFluxo(parcial) {
    const base = TEXTOS_PADRAO_EDITOR_FLUXO;
    if (!parcial)
        return base;
    const { categorias, modos, destaques, ...simples } = parcial;
    const limpos = {};
    for (const [k, v] of Object.entries(simples))
        if (typeof v === 'string')
            limpos[k] = v;
    return {
        ...base,
        ...limpos,
        categorias: { ...base.categorias, ...categorias },
        modos: { ...base.modos, ...modos },
        destaques: { ...base.destaques, ...destaques },
    };
}
function criarSvgIconeBase(categoria, caminho) {
    const svg = document.createElementNS(SVG_NS, 'svg');
    svg.setAttribute('viewBox', '0 0 16 16');
    svg.setAttribute('width', '14');
    svg.setAttribute('height', '14');
    svg.setAttribute('aria-hidden', 'true');
    svg.classList.add('mf-icone');
    const path = document.createElementNS(SVG_NS, 'path');
    path.setAttribute('d', caminho);
    path.setAttribute('fill', 'none');
    path.setAttribute('stroke', 'currentColor');
    path.setAttribute('stroke-width', '1.6');
    path.setAttribute('stroke-linecap', 'round');
    path.setAttribute('stroke-linejoin', 'round');
    svg.appendChild(path);
    return svg;
}
function el(tag, classe, texto) {
    const node = document.createElement(tag);
    if (classe)
        node.className = classe;
    if (texto !== undefined)
        node.textContent = texto;
    return node;
}
function ehCampoEditavel(alvo) {
    if (!(alvo instanceof HTMLElement))
        return false;
    const tag = alvo.tagName;
    return (tag === 'INPUT' ||
        tag === 'TEXTAREA' ||
        tag === 'SELECT' ||
        alvo.isContentEditable);
}
function resumirParametrosNo(no, def) {
    if (!def || def.parametros.length === 0)
        return '';
    const partes = [];
    for (const p of def.parametros) {
        const v = no.parametros[p.chave];
        if (v === undefined || v === null || v === '')
            continue;
        const texto = typeof v === 'object' ? JSON.stringify(v) : String(v);
        partes.push(`${p.rotulo}: ${texto}`);
        if (partes.length >= 2)
            break;
    }
    return partes.join(' · ');
}
/**
 * Monta o Editor de Fluxos completo em `container` e retorna um controlador com
 * limpeza isolada de todos os listeners (`destruir()`).
 */
export function montarEditorDeFluxo(container, opcoes) {
    const ac = new AbortController();
    const { signal } = ac;
    const defs = indexarCatalogo(opcoes.catalogo);
    const tx = resolverTextosEditorFluxo(opcoes.textos);
    const nomeCategoria = (c) => tx.categorias[c];
    const criarSvgIcone = (c) => criarSvgIconeBase(c, opcoes.icones?.[c] ?? METADADOS_CATEGORIA[c].iconePath);
    let modo = opcoes.modo ?? 'edicao';
    let estado = criarEstadoEditorFluxo(opcoes.documento);
    let buscaPaleta = '';
    let menuCompativel = null;
    let menuInserir = null;
    let arrasteConexao = null;
    let arrasteNos = null;
    let arrastePan = null;
    let arrasteComentario = null;
    let destruido = false;
    // Estrutura base do editor
    const raiz = el('div', 'mf-editor');
    raiz.tabIndex = -1;
    raiz.setAttribute('role', 'application');
    raiz.setAttribute('aria-label', opcoes.titulo ? `${tx.titulo}: ${opcoes.titulo}` : tx.titulo);
    raiz.dataset.modo = modo;
    if (opcoes.tema?.classe) {
        for (const c of opcoes.tema.classe.split(/\s+/))
            if (c)
                raiz.classList.add(c);
    }
    for (const [chave, valor] of Object.entries(opcoes.tema?.variaveis ?? {})) {
        raiz.style.setProperty(chave.startsWith('--') ? chave : `--${chave}`, valor);
    }
    const barra = el('header', 'mf-barra');
    const corpo = el('div', 'mf-corpo');
    const paleta = el('aside', 'mf-paleta');
    const palco = el('main', 'mf-palco');
    const propriedades = el('aside', 'mf-propriedades');
    const canvas = el('div', 'mf-canvas');
    canvas.tabIndex = 0;
    canvas.setAttribute('aria-label', 'Área de nós do fluxo');
    const mundo = el('div', 'mf-mundo');
    const svgConexoes = document.createElementNS(SVG_NS, 'svg');
    svgConexoes.classList.add('mf-conexoes');
    svgConexoes.setAttribute('aria-hidden', 'true');
    const camadaNos = el('div', 'mf-camada-nos');
    const camadaComentarios = el('div', 'mf-camada-comentarios');
    const camadaOverlay = el('div', 'mf-camada-overlay');
    mundo.appendChild(svgConexoes);
    mundo.appendChild(camadaNos);
    mundo.appendChild(camadaComentarios);
    canvas.appendChild(mundo);
    canvas.appendChild(camadaOverlay);
    const listaTeclado = el('section', 'mf-lista-teclado');
    listaTeclado.setAttribute('aria-label', 'Lista de nós navegável por teclado');
    palco.appendChild(canvas);
    palco.appendChild(listaTeclado);
    corpo.appendChild(paleta);
    corpo.appendChild(palco);
    corpo.appendChild(propriedades);
    raiz.appendChild(barra);
    raiz.appendChild(corpo);
    container.appendChild(raiz);
    // Paleta — cabeçalho com busca persistente (para não perder foco ao digitar)
    const paletaCab = el('div', 'mf-paleta__cab');
    const paletaTitulo = el('h2', 'mf-secao-titulo', tx.blocos);
    const campoBusca = el('input', 'mf-campo mf-paleta__busca');
    campoBusca.type = 'search';
    campoBusca.placeholder = tx.buscarBloco;
    campoBusca.setAttribute('aria-label', 'Buscar blocos na paleta');
    paletaCab.appendChild(paletaTitulo);
    paletaCab.appendChild(campoBusca);
    const paletaLista = el('div', 'mf-paleta__lista');
    paleta.appendChild(paletaCab);
    paleta.appendChild(paletaLista);
    campoBusca.addEventListener('input', () => {
        buscaPaleta = campoBusca.value.trim().toLowerCase();
        renderizarPaleta();
    }, { signal });
    function obterDimensoesPalco() {
        const rect = canvas.getBoundingClientRect();
        return {
            largura: rect.width > 0 ? rect.width : 900,
            altura: rect.height > 0 ? rect.height : 560,
        };
    }
    function telaParaMundo(clientX, clientY) {
        const rect = canvas.getBoundingClientRect();
        const x = (clientX - rect.left - estado.viewport.x) / estado.viewport.zoom;
        const y = (clientY - rect.top - estado.viewport.y) / estado.viewport.zoom;
        return { x, y };
    }
    function centroDoMundo() {
        const { largura, altura } = obterDimensoesPalco();
        return {
            x: Math.round((largura / 2 - estado.viewport.x) / estado.viewport.zoom - LARGURA_NO_PADRAO / 2),
            y: Math.round((altura / 2 - estado.viewport.y) / estado.viewport.zoom - ALTURA_NO_PADRAO / 2),
        };
    }
    function fecharMenusFlutuantes() {
        menuCompativel = null;
        menuInserir = null;
    }
    function aplicarEstado(novo) {
        estado = novo;
        renderizarTudo();
    }
    function calcularPontoPorta(no, tipoPorta, portaId) {
        const def = defs.get(no.tipo);
        const pos = arrasteNos?.posicoesAtuais[no.id] ?? obterPosicaoNo(estado.documento, no.id);
        const lista = tipoPorta === 'entrada' ? (def?.entradas ?? []) : (def?.saidas ?? []);
        const idx = Math.max(0, lista.findIndex((p) => p.id === portaId));
        const total = Math.max(1, lista.length);
        const topoBase = 48;
        const espaco = 26;
        const y = pos.y + topoBase + idx * espaco + (total === 1 ? 8 : 0);
        const x = tipoPorta === 'entrada' ? pos.x : pos.x + LARGURA_NO_PADRAO;
        return { x, y };
    }
    function montarCurvaBezier(p1, p2) {
        const dx = Math.max(48, Math.abs(p2.x - p1.x) * 0.5);
        return `M ${p1.x} ${p1.y} C ${p1.x + dx} ${p1.y}, ${p2.x - dx} ${p2.y}, ${p2.x} ${p2.y}`;
    }
    // ---------- Renderização ----------
    function renderizarBarra() {
        barra.innerHTML = '';
        const esquerda = el('div', 'mf-barra__grupo');
        const tituloEl = el('h1', 'mf-titulo', opcoes.titulo ?? 'Editor de Fluxos');
        const badgeModo = el('span', `mf-modo mf-modo--${modo}`, tx.modos[modo]);
        badgeModo.setAttribute('role', 'status');
        esquerda.appendChild(tituloEl);
        esquerda.appendChild(badgeModo);
        const centro = el('div', 'mf-barra__grupo mf-barra__ferramentas');
        const somenteLeitura = modo === 'ao-vivo';
        const btnDesfazer = el('button', 'mf-btn', tx.desfazer);
        btnDesfazer.type = 'button';
        btnDesfazer.title = 'Desfazer (Ctrl+Z)';
        btnDesfazer.disabled = somenteLeitura || !podeDesfazer(estado);
        btnDesfazer.addEventListener('click', () => aplicarEstado(desfazerNoEditor(estado)), { signal });
        const btnRefazer = el('button', 'mf-btn', tx.refazer);
        btnRefazer.type = 'button';
        btnRefazer.title = 'Refazer (Ctrl+Y)';
        btnRefazer.disabled = somenteLeitura || !podeRefazer(estado);
        btnRefazer.addEventListener('click', () => aplicarEstado(refazerNoEditor(estado)), { signal });
        const btnEnquadrar = el('button', 'mf-btn', tx.enquadrar);
        btnEnquadrar.type = 'button';
        btnEnquadrar.addEventListener('click', () => {
            const { largura, altura } = obterDimensoesPalco();
            aplicarEstado(enquadrarFluxo(estado, largura, altura, false));
        }, { signal });
        const btnEnquadrarSel = el('button', 'mf-btn', tx.enquadrarSelecao);
        btnEnquadrarSel.type = 'button';
        btnEnquadrarSel.disabled = estado.selecao.length === 0;
        btnEnquadrarSel.addEventListener('click', () => {
            const { largura, altura } = obterDimensoesPalco();
            aplicarEstado(enquadrarFluxo(estado, largura, altura, true));
        }, { signal });
        const btnAlinharH = el('button', 'mf-btn', tx.alinharH);
        btnAlinharH.type = 'button';
        btnAlinharH.title = 'Alinhar seleção horizontalmente';
        btnAlinharH.disabled = somenteLeitura || estado.selecao.length < 2;
        btnAlinharH.addEventListener('click', () => aplicarEstado(alinharSelecaoNoEditor(estado, 'horizontal')), { signal });
        const btnAlinharV = el('button', 'mf-btn', tx.alinharV);
        btnAlinharV.type = 'button';
        btnAlinharV.title = 'Alinhar seleção verticalmente';
        btnAlinharV.disabled = somenteLeitura || estado.selecao.length < 2;
        btnAlinharV.addEventListener('click', () => aplicarEstado(alinharSelecaoNoEditor(estado, 'vertical')), { signal });
        const btnDistribuir = el('button', 'mf-btn', tx.distribuir);
        btnDistribuir.type = 'button';
        btnDistribuir.title = 'Distribuir seleção uniformemente';
        btnDistribuir.disabled = somenteLeitura || estado.selecao.length < 3;
        btnDistribuir.addEventListener('click', () => aplicarEstado(alinharSelecaoNoEditor(estado, 'distribuir')), { signal });
        const btnComentario = el('button', 'mf-btn', tx.comentario);
        btnComentario.type = 'button';
        btnComentario.disabled = somenteLeitura;
        btnComentario.addEventListener('click', () => {
            const pos = centroDoMundo();
            const noId = estado.selecao.length === 1 ? estado.selecao[0] : undefined;
            aplicarEstado(adicionarComentarioNoEditor(estado, 'Anotação', pos, noId));
        }, { signal });
        const btnLista = el('button', `mf-btn ${estado.modoListaTeclado ? 'mf-btn--ativo' : ''}`, estado.modoListaTeclado ? 'Ver canvas' : 'Modo lista');
        btnLista.type = 'button';
        btnLista.title = 'Alternar entre canvas visual e lista navegável por teclado (Alt+L)';
        btnLista.setAttribute('aria-pressed', String(estado.modoListaTeclado));
        btnLista.addEventListener('click', () => {
            fecharMenusFlutuantes();
            aplicarEstado(alternarModoListaTeclado(estado));
        }, { signal });
        centro.append(btnDesfazer, btnRefazer, btnEnquadrar, btnEnquadrarSel, btnAlinharH, btnAlinharV, btnDistribuir, btnComentario, btnLista);
        const direita = el('div', 'mf-barra__grupo');
        if (opcoes.aoTestar) {
            const btnTestar = el('button', 'mf-btn', tx.simular);
            btnTestar.type = 'button';
            btnTestar.addEventListener('click', () => opcoes.aoTestar?.(clonarDocumentoFluxo(estado.documento)), { signal });
            direita.appendChild(btnTestar);
        }
        if (opcoes.aoVoltarSimples) {
            const btnSimples = el('button', 'mf-btn', tx.voltarSimples);
            btnSimples.type = 'button';
            const podeVoltar = opcoes.podeVoltarSimples !== false;
            btnSimples.disabled = !podeVoltar;
            if (!podeVoltar && opcoes.motivosImpeditivos && opcoes.motivosImpeditivos.length > 0) {
                btnSimples.title = opcoes.motivosImpeditivos.map((m) => m.motivo).join(' | ');
            }
            btnSimples.addEventListener('click', () => {
                if (podeVoltar)
                    opcoes.aoVoltarSimples?.(clonarDocumentoFluxo(estado.documento));
            }, { signal });
            direita.appendChild(btnSimples);
        }
        const btnCancelar = el('button', 'mf-btn', tx.cancelar);
        btnCancelar.type = 'button';
        btnCancelar.addEventListener('click', () => opcoes.aoCancelar(), { signal });
        const btnSalvar = el('button', 'mf-btn mf-btn--primario', tx.salvar);
        btnSalvar.type = 'button';
        btnSalvar.addEventListener('click', () => opcoes.aoSalvar(clonarDocumentoFluxo(estado.documento)), { signal });
        direita.append(btnCancelar, btnSalvar);
        barra.append(esquerda, centro, direita);
    }
    function renderizarPaleta() {
        paletaLista.innerHTML = '';
        const somenteLeitura = modo === 'ao-vivo';
        const porCategoria = new Map();
        for (const cat of ORDEM_CATEGORIAS) {
            porCategoria.set(cat, []);
        }
        for (const def of opcoes.catalogo.nos) {
            const alvoTexto = `${def.rotulo} ${def.tipo} ${def.descricao ?? ''} ${nomeCategoria(def.categoria)}`.toLowerCase();
            if (buscaPaleta && !alvoTexto.includes(buscaPaleta))
                continue;
            porCategoria.get(def.categoria)?.push(def);
        }
        let totalVisiveis = 0;
        for (const cat of ORDEM_CATEGORIAS) {
            const lista = porCategoria.get(cat) ?? [];
            if (lista.length === 0)
                continue;
            totalVisiveis += lista.length;
            const grupo = el('div', 'mf-paleta__grupo');
            const cab = el('div', `mf-paleta__categoria mf-cat--${cat}`);
            cab.appendChild(criarSvgIcone(cat));
            cab.appendChild(el('span', undefined, nomeCategoria(cat)));
            grupo.appendChild(cab);
            for (const def of lista) {
                const item = el('button', `mf-paleta__item mf-cat--${cat}`);
                item.type = 'button';
                item.disabled = somenteLeitura;
                item.draggable = !somenteLeitura;
                item.title = def.descricao ?? def.tipo;
                item.appendChild(criarSvgIcone(cat));
                const info = el('span', 'mf-paleta__item-texto');
                info.appendChild(el('strong', undefined, def.rotulo));
                info.appendChild(el('small', undefined, nomeCategoria(cat)));
                item.appendChild(info);
                item.addEventListener('click', () => {
                    if (somenteLeitura)
                        return;
                    const pos = centroDoMundo();
                    aplicarEstado(adicionarNoNoEditor(estado, def.tipo, pos, opcoes.catalogo));
                }, { signal });
                item.addEventListener('dragstart', (e) => {
                    if (somenteLeitura) {
                        e.preventDefault();
                        return;
                    }
                    e.dataTransfer?.setData('application/x-mesa-fluxo-tipo', def.tipo);
                    e.dataTransfer?.setData('text/plain', def.tipo);
                }, { signal });
                grupo.appendChild(item);
            }
            paletaLista.appendChild(grupo);
        }
        if (totalVisiveis === 0) {
            paletaLista.appendChild(el('p', 'mf-vazio', 'Nenhum bloco encontrado.'));
        }
    }
    function renderizarConexoesSvg() {
        svgConexoes.innerHTML = '';
        const nosPorId = new Map(estado.documento.nos.map((n) => [n.id, n]));
        for (const con of estado.documento.conexoes) {
            const origem = nosPorId.get(con.origemNo);
            const destino = nosPorId.get(con.destinoNo);
            if (!origem || !destino)
                continue;
            const p1 = calcularPontoPorta(origem, 'saida', con.origemSaida);
            const p2 = calcularPontoPorta(destino, 'entrada', con.destinoEntrada);
            const d = montarCurvaBezier(p1, p2);
            const selecionada = estado.selecaoConexaoId === con.id;
            const grupo = document.createElementNS(SVG_NS, 'g');
            grupo.classList.add('mf-conexao-grupo');
            if (selecionada)
                grupo.classList.add('mf-conexao-grupo--selecionada');
            const trilhaClique = document.createElementNS(SVG_NS, 'path');
            trilhaClique.setAttribute('d', d);
            trilhaClique.classList.add('mf-conexao-hit');
            trilhaClique.addEventListener('click', (e) => {
                e.stopPropagation();
                fecharMenusFlutuantes();
                aplicarEstado(selecionarConexaoNoEditor(estado, con.id));
            }, { signal });
            const linha = document.createElementNS(SVG_NS, 'path');
            linha.setAttribute('d', d);
            linha.classList.add('mf-conexao-linha');
            if (selecionada)
                linha.classList.add('mf-conexao-linha--selecionada');
            grupo.appendChild(trilhaClique);
            grupo.appendChild(linha);
            // Botão "+" no ponto médio para inserir nó na conexão
            if (modo !== 'ao-vivo') {
                const meioX = (p1.x + p2.x) / 2;
                const meioY = (p1.y + p2.y) / 2;
                const btnG = document.createElementNS(SVG_NS, 'g');
                btnG.classList.add('mf-conexao-inserir');
                btnG.setAttribute('transform', `translate(${meioX}, ${meioY})`);
                const circulo = document.createElementNS(SVG_NS, 'circle');
                circulo.setAttribute('r', '10');
                const textoMais = document.createElementNS(SVG_NS, 'text');
                textoMais.setAttribute('text-anchor', 'middle');
                textoMais.setAttribute('dominant-baseline', 'central');
                textoMais.textContent = '+';
                btnG.appendChild(circulo);
                btnG.appendChild(textoMais);
                btnG.addEventListener('click', (e) => {
                    e.stopPropagation();
                    const rect = canvas.getBoundingClientRect();
                    menuCompativel = null;
                    menuInserir = {
                        conexaoId: con.id,
                        xTela: e.clientX - rect.left,
                        yTela: e.clientY - rect.top,
                    };
                    renderizarOverlay();
                }, { signal });
                grupo.appendChild(btnG);
            }
            svgConexoes.appendChild(grupo);
        }
        if (arrasteConexao) {
            const rascunho = document.createElementNS(SVG_NS, 'path');
            rascunho.setAttribute('d', montarCurvaBezier({ x: arrasteConexao.inicioX, y: arrasteConexao.inicioY }, { x: arrasteConexao.atualX, y: arrasteConexao.atualY }));
            rascunho.classList.add('mf-conexao-rascunho');
            svgConexoes.appendChild(rascunho);
        }
    }
    function renderizarCanvas() {
        canvas.hidden = estado.modoListaTeclado;
        if (estado.modoListaTeclado)
            return;
        mundo.style.transform = `translate(${estado.viewport.x}px, ${estado.viewport.y}px) scale(${estado.viewport.zoom})`;
        camadaNos.innerHTML = '';
        const selecionados = new Set(estado.selecao);
        const validacao = validarFluxo(estado.documento, opcoes.catalogo);
        const nosComErro = new Set(validacao.erros.map((d) => d.noId).filter((id) => Boolean(id)));
        const somenteLeitura = modo === 'ao-vivo';
        estado.documento.nos.forEach((no, idx) => {
            const def = defs.get(no.tipo);
            const categoria = def?.categoria ?? 'acao';
            const pos = arrasteNos?.posicoesAtuais[no.id] ?? obterPosicaoNo(estado.documento, no.id, idx);
            const destaqueExec = estado.nosEmDestaque?.[no.id];
            const ehLocalizado = estado.destaqueNoId === no.id;
            const cartao = el('div', `mf-no mf-no--${categoria}`);
            cartao.dataset.noId = no.id;
            cartao.style.left = `${pos.x}px`;
            cartao.style.top = `${pos.y}px`;
            cartao.style.width = `${LARGURA_NO_PADRAO}px`;
            if (selecionados.has(no.id))
                cartao.classList.add('mf-no--selecionado');
            if (ehLocalizado)
                cartao.classList.add('mf-no--localizado');
            if (nosComErro.has(no.id))
                cartao.classList.add('mf-no--invalido');
            if (destaqueExec)
                cartao.classList.add(`mf-no--estado-${destaqueExec}`);
            const cab = el('div', 'mf-no__cab');
            cab.appendChild(criarSvgIcone(categoria));
            const tagCat = el('span', 'mf-no__cat', nomeCategoria(categoria));
            const tituloNo = el('strong', 'mf-no__titulo', no.rotulo ?? def?.rotulo ?? no.tipo);
            cab.append(tagCat, tituloNo);
            if (destaqueExec) {
                const badgeEstado = el('span', `mf-no__estado mf-no__estado--${destaqueExec}`, tx.destaques[destaqueExec]);
                cab.appendChild(badgeEstado);
            }
            cartao.appendChild(cab);
            const resumo = resumirParametrosNo(no, def);
            if (resumo) {
                cartao.appendChild(el('div', 'mf-no__resumo', resumo));
            }
            const corpoPortas = el('div', 'mf-no__portas');
            const colEntradas = el('div', 'mf-no__entradas');
            const colSaidas = el('div', 'mf-no__saidas');
            for (const entrada of def?.entradas ?? []) {
                const portaBtn = el('button', 'mf-porta mf-porta--entrada');
                portaBtn.type = 'button';
                portaBtn.dataset.portaTipo = 'entrada';
                portaBtn.dataset.noId = no.id;
                portaBtn.dataset.portaId = entrada.id;
                portaBtn.title = `Entrada: ${entrada.rotulo} (${entrada.tipo})`;
                portaBtn.appendChild(el('span', 'mf-porta__ponto'));
                portaBtn.appendChild(el('span', 'mf-porta__rotulo', entrada.rotulo));
                colEntradas.appendChild(portaBtn);
            }
            for (const saida of def?.saidas ?? []) {
                const portaBtn = el('button', 'mf-porta mf-porta--saida');
                portaBtn.type = 'button';
                portaBtn.dataset.portaTipo = 'saida';
                portaBtn.dataset.noId = no.id;
                portaBtn.dataset.portaId = saida.id;
                portaBtn.title = `Saída: ${saida.rotulo} (${saida.tipo}) — clique ou arraste para conectar`;
                if (ehLocalizado && estado.destaqueSaidaId === saida.id) {
                    portaBtn.classList.add('mf-porta--destacada');
                }
                portaBtn.appendChild(el('span', 'mf-porta__rotulo', saida.rotulo));
                portaBtn.appendChild(el('span', 'mf-porta__ponto'));
                portaBtn.addEventListener('pointerdown', (e) => {
                    if (somenteLeitura || e.button !== 0)
                        return;
                    e.stopPropagation();
                    e.preventDefault();
                    fecharMenusFlutuantes();
                    const ponto = calcularPontoPorta(no, 'saida', saida.id);
                    arrasteConexao = {
                        origemNo: no.id,
                        origemSaida: saida.id,
                        inicioX: ponto.x,
                        inicioY: ponto.y,
                        atualX: ponto.x,
                        atualY: ponto.y,
                        moveu: false,
                    };
                }, { signal });
                colSaidas.appendChild(portaBtn);
            }
            corpoPortas.append(colEntradas, colSaidas);
            cartao.appendChild(corpoPortas);
            cartao.addEventListener('pointerenter', () => opcoes.aoPassarPorNo?.(no.id), { signal });
            cartao.addEventListener('pointerleave', () => opcoes.aoPassarPorNo?.(null), { signal });
            cartao.addEventListener('pointerdown', (e) => {
                if (e.button !== 0)
                    return;
                if (e.target.closest('.mf-porta'))
                    return;
                e.stopPropagation();
                fecharMenusFlutuantes();
                const shift = e.shiftKey;
                let proxEstado = estado;
                if (shift) {
                    proxEstado = selecionarNosNoEditor(estado, [no.id], true);
                }
                else if (!selecionados.has(no.id)) {
                    proxEstado = selecionarNosNoEditor(estado, [no.id], false);
                }
                if (proxEstado !== estado) {
                    estado = proxEstado;
                    renderizarBarra();
                    renderizarPropriedades();
                }
                if (!somenteLeitura) {
                    const idsMover = estado.selecao.includes(no.id) ? estado.selecao : [no.id];
                    const iniciais = new Map();
                    const atuais = {};
                    for (const id of idsMover) {
                        const p = obterPosicaoNo(estado.documento, id);
                        iniciais.set(id, p);
                        atuais[id] = { ...p };
                    }
                    arrasteNos = {
                        inicioPointerX: e.clientX,
                        inicioPointerY: e.clientY,
                        posicoesIniciais: iniciais,
                        posicoesAtuais: atuais,
                        moveu: false,
                    };
                }
                renderizarCanvas();
            }, { signal });
            camadaNos.appendChild(cartao);
        });
        // Comentários no canvas
        camadaComentarios.innerHTML = '';
        for (const com of estado.documento.layout?.comentarios ?? []) {
            const box = el('div', 'mf-comentario');
            const posX = arrasteComentario?.comentarioId === com.id ? arrasteComentario.atualX : com.x;
            const posY = arrasteComentario?.comentarioId === com.id ? arrasteComentario.atualY : com.y;
            box.style.left = `${posX}px`;
            box.style.top = `${posY}px`;
            const cab = el('div', 'mf-comentario__cab');
            cab.appendChild(el('span', undefined, 'Comentário'));
            if (!somenteLeitura) {
                const btnRm = el('button', 'mf-comentario__fechar', '×');
                btnRm.type = 'button';
                btnRm.title = 'Remover comentário';
                btnRm.addEventListener('click', (e) => {
                    e.stopPropagation();
                    aplicarEstado(removerComentarioNoEditor(estado, com.id));
                }, { signal });
                cab.appendChild(btnRm);
            }
            cab.addEventListener('pointerdown', (e) => {
                if (somenteLeitura || e.button !== 0)
                    return;
                if (e.target.closest('button'))
                    return;
                e.stopPropagation();
                arrasteComentario = {
                    comentarioId: com.id,
                    inicioPointerX: e.clientX,
                    inicioPointerY: e.clientY,
                    inicioX: com.x,
                    inicioY: com.y,
                    atualX: com.x,
                    atualY: com.y,
                    moveu: false,
                };
            }, { signal });
            const area = el('textarea', 'mf-comentario__texto');
            area.value = com.texto;
            area.rows = 2;
            area.disabled = somenteLeitura;
            area.setAttribute('aria-label', 'Texto do comentário');
            area.addEventListener('pointerdown', (e) => e.stopPropagation(), { signal });
            area.addEventListener('change', () => aplicarEstado(atualizarComentarioNoEditor(estado, com.id, { texto: area.value })), { signal });
            box.append(cab, area);
            camadaComentarios.appendChild(box);
        }
        renderizarConexoesSvg();
        renderizarOverlay();
    }
    function executarAcaoCompativel(origemNo, origemSaida, acao, posMundo) {
        if (acao.tipo === 'no-existente') {
            aplicarEstado(conectarPortasNoEditor(estado, origemNo, origemSaida, acao.noId, acao.entradaId, opcoes.catalogo));
            return;
        }
        // Cria o novo nó e já conecta em sequência
        const comNo = adicionarNoNoEditor(estado, acao.tipoNo, posMundo, opcoes.catalogo);
        const novoNo = comNo.documento.nos[comNo.documento.nos.length - 1];
        if (!novoNo) {
            aplicarEstado(comNo);
            return;
        }
        aplicarEstado(conectarPortasNoEditor(comNo, origemNo, origemSaida, novoNo.id, acao.entradaId, opcoes.catalogo));
    }
    function renderizarOverlay() {
        camadaOverlay.innerHTML = '';
        if (menuCompativel) {
            const m = menuCompativel;
            const acoes = acoesCompativeisParaSaida(opcoes.catalogo, estado.documento, m.origemNo, m.origemSaida);
            const pop = el('div', 'mf-menu-compativel');
            pop.style.left = `${Math.max(8, m.xTela)}px`;
            pop.style.top = `${Math.max(8, m.yTela)}px`;
            pop.setAttribute('role', 'menu');
            const cab = el('div', 'mf-menu-compativel__cab');
            cab.appendChild(el('strong', undefined, 'Conectar saída'));
            const fechar = el('button', 'mf-btn-mini', '×');
            fechar.type = 'button';
            fechar.addEventListener('click', () => {
                fecharMenusFlutuantes();
                renderizarOverlay();
            }, { signal });
            cab.appendChild(fechar);
            pop.appendChild(cab);
            if (acoes.length === 0) {
                pop.appendChild(el('p', 'mf-vazio', 'Nenhum destino compatível.'));
            }
            else {
                const existentes = acoes.filter((a) => a.tipo === 'no-existente');
                const novos = acoes.filter((a) => a.tipo === 'criar-no');
                if (existentes.length > 0) {
                    pop.appendChild(el('div', 'mf-menu-compativel__secao', 'Nós existentes'));
                    for (const acao of existentes) {
                        const btn = el('button', 'mf-menu-compativel__item');
                        btn.type = 'button';
                        btn.appendChild(criarSvgIcone(acao.categoria));
                        btn.appendChild(el('span', undefined, `${acao.rotulo} (${acao.entradaRotulo})`));
                        btn.addEventListener('click', () => {
                            fecharMenusFlutuantes();
                            executarAcaoCompativel(m.origemNo, m.origemSaida, acao, m.posMundo);
                        }, { signal });
                        pop.appendChild(btn);
                    }
                }
                if (novos.length > 0) {
                    pop.appendChild(el('div', 'mf-menu-compativel__secao', 'Criar e conectar'));
                    for (const acao of novos) {
                        const btn = el('button', 'mf-menu-compativel__item');
                        btn.type = 'button';
                        btn.appendChild(criarSvgIcone(acao.categoria));
                        btn.appendChild(el('span', undefined, acao.rotulo));
                        btn.addEventListener('click', () => {
                            fecharMenusFlutuantes();
                            executarAcaoCompativel(m.origemNo, m.origemSaida, acao, m.posMundo);
                        }, { signal });
                        pop.appendChild(btn);
                    }
                }
            }
            pop.addEventListener('pointerdown', (e) => e.stopPropagation(), { signal });
            camadaOverlay.appendChild(pop);
        }
        if (menuInserir) {
            const m = menuInserir;
            const tipos = tiposCompativeisParaInserir(opcoes.catalogo, estado.documento, m.conexaoId);
            const pop = el('div', 'mf-menu-compativel');
            pop.style.left = `${Math.max(8, m.xTela)}px`;
            pop.style.top = `${Math.max(8, m.yTela)}px`;
            pop.setAttribute('role', 'menu');
            const cab = el('div', 'mf-menu-compativel__cab');
            cab.appendChild(el('strong', undefined, 'Inserir na conexão'));
            const fechar = el('button', 'mf-btn-mini', '×');
            fechar.type = 'button';
            fechar.addEventListener('click', () => {
                fecharMenusFlutuantes();
                renderizarOverlay();
            }, { signal });
            cab.appendChild(fechar);
            pop.appendChild(cab);
            if (tipos.length === 0) {
                pop.appendChild(el('p', 'mf-vazio', 'Nenhum bloco compatível para inserir.'));
            }
            else {
                for (const def of tipos) {
                    const btn = el('button', 'mf-menu-compativel__item');
                    btn.type = 'button';
                    btn.appendChild(criarSvgIcone(def.categoria));
                    btn.appendChild(el('span', undefined, def.rotulo));
                    btn.addEventListener('click', () => {
                        fecharMenusFlutuantes();
                        aplicarEstado(inserirNoNaConexao(estado, m.conexaoId, def.tipo, opcoes.catalogo));
                    }, { signal });
                    pop.appendChild(btn);
                }
            }
            pop.addEventListener('pointerdown', (e) => e.stopPropagation(), { signal });
            camadaOverlay.appendChild(pop);
        }
    }
    function renderizarListaTeclado() {
        listaTeclado.hidden = !estado.modoListaTeclado;
        if (!estado.modoListaTeclado)
            return;
        listaTeclado.innerHTML = '';
        const somenteLeitura = modo === 'ao-vivo';
        const cab = el('div', 'mf-lista-teclado__cab');
        cab.appendChild(el('h2', 'mf-secao-titulo', 'Nós do fluxo (teclado)'));
        if (!somenteLeitura) {
            const addWrap = el('div', 'mf-lista-teclado__add');
            const selNovo = el('select', 'mf-campo');
            selNovo.setAttribute('aria-label', 'Escolher bloco para adicionar');
            for (const def of opcoes.catalogo.nos) {
                const opt = document.createElement('option');
                opt.value = def.tipo;
                opt.textContent = `[${nomeCategoria(def.categoria)}] ${def.rotulo}`;
                selNovo.appendChild(opt);
            }
            const btnAdd = el('button', 'mf-btn mf-btn--primario', 'Adicionar bloco');
            btnAdd.type = 'button';
            btnAdd.addEventListener('click', () => {
                const idx = estado.documento.nos.length;
                aplicarEstado(adicionarNoNoEditor(estado, selNovo.value, { x: 60 + (idx % 4) * 260, y: 60 + Math.floor(idx / 4) * 150 }, opcoes.catalogo));
            }, { signal });
            addWrap.append(selNovo, btnAdd);
            cab.appendChild(addWrap);
        }
        listaTeclado.appendChild(cab);
        const ul = el('ul', 'mf-lista-teclado__itens');
        const selecionados = new Set(estado.selecao);
        for (const no of estado.documento.nos) {
            const def = defs.get(no.tipo);
            const cat = def?.categoria ?? 'acao';
            const li = el('li', `mf-lista-teclado__item mf-cat--${cat}`);
            if (selecionados.has(no.id))
                li.classList.add('mf-lista-teclado__item--selecionado');
            li.dataset.noId = no.id;
            const topo = el('div', 'mf-lista-teclado__topo');
            const btnSel = el('button', 'mf-lista-teclado__selecionar');
            btnSel.type = 'button';
            btnSel.appendChild(criarSvgIcone(cat));
            btnSel.appendChild(el('span', undefined, `${nomeCategoria(cat)}: ${no.rotulo ?? def?.rotulo ?? no.tipo} (${no.id})`));
            btnSel.addEventListener('click', () => aplicarEstado(selecionarNosNoEditor(estado, [no.id], false)), { signal });
            topo.appendChild(btnSel);
            if (!somenteLeitura) {
                const acoesNo = el('div', 'mf-lista-teclado__acoes');
                const btnDup = el('button', 'mf-btn-mini', tx.duplicar);
                btnDup.type = 'button';
                btnDup.addEventListener('click', () => {
                    const comSel = selecionarNosNoEditor(estado, [no.id], false);
                    aplicarEstado(duplicarSelecaoNoEditor(comSel));
                }, { signal });
                const btnDel = el('button', 'mf-btn-mini mf-btn-mini--perigo', tx.excluir);
                btnDel.type = 'button';
                btnDel.addEventListener('click', () => {
                    const comSel = selecionarNosNoEditor(estado, [no.id], false);
                    aplicarEstado(excluirSelecaoNoEditor(comSel));
                }, { signal });
                acoesNo.append(btnDup, btnDel);
                topo.appendChild(acoesNo);
            }
            li.appendChild(topo);
            // Conexões de saída editáveis sem arrastar
            if ((def?.saidas.length ?? 0) > 0) {
                const blocoSaidas = el('div', 'mf-lista-teclado__saidas');
                for (const saida of def.saidas) {
                    const linha = el('div', 'mf-lista-teclado__saida');
                    linha.appendChild(el('span', 'mf-lista-teclado__saida-nome', `Saída "${saida.rotulo}":`));
                    const conexoesSaida = estado.documento.conexoes.filter((c) => c.origemNo === no.id && c.origemSaida === saida.id);
                    for (const con of conexoesSaida) {
                        const dest = estado.documento.nos.find((n) => n.id === con.destinoNo);
                        const destDef = dest ? defs.get(dest.tipo) : undefined;
                        const chip = el('span', 'mf-chip');
                        chip.textContent = `→ ${dest?.rotulo ?? destDef?.rotulo ?? con.destinoNo}`;
                        if (!somenteLeitura) {
                            const btnRmCon = el('button', 'mf-btn-mini', '×');
                            btnRmCon.type = 'button';
                            btnRmCon.title = 'Desconectar';
                            btnRmCon.addEventListener('click', () => aplicarEstado(excluirSelecaoNoEditor(estado, con.id)), { signal });
                            chip.appendChild(btnRmCon);
                        }
                        linha.appendChild(chip);
                    }
                    if (!somenteLeitura) {
                        const acoes = acoesCompativeisParaSaida(opcoes.catalogo, estado.documento, no.id, saida.id);
                        const sel = el('select', 'mf-campo mf-campo--compacto');
                        sel.setAttribute('aria-label', `Conectar saída ${saida.rotulo} de ${no.id}`);
                        const optVazio = document.createElement('option');
                        optVazio.value = '';
                        optVazio.textContent = 'Conectar a...';
                        sel.appendChild(optVazio);
                        acoes.forEach((acao, idx) => {
                            const opt = document.createElement('option');
                            opt.value = String(idx);
                            opt.textContent =
                                acao.tipo === 'no-existente'
                                    ? `Nó: ${acao.rotulo} (${acao.noId})`
                                    : `+ Criar: ${acao.rotulo}`;
                            sel.appendChild(opt);
                        });
                        sel.addEventListener('change', () => {
                            const idx = Number(sel.value);
                            const escolhida = acoes[idx];
                            if (!escolhida)
                                return;
                            const posOrigem = obterPosicaoNo(estado.documento, no.id);
                            executarAcaoCompativel(no.id, saida.id, escolhida, {
                                x: posOrigem.x + 280,
                                y: posOrigem.y,
                            });
                        }, { signal });
                        linha.appendChild(sel);
                    }
                    blocoSaidas.appendChild(linha);
                }
                li.appendChild(blocoSaidas);
            }
            ul.appendChild(li);
        }
        listaTeclado.appendChild(ul);
    }
    function renderizarCampoParametro(no, defParam, somenteLeitura) {
        const campoWrap = el('div', 'mf-prop-campo');
        const label = el('label', 'mf-prop-rotulo', defParam.rotulo + (defParam.obrigatorio ? ' *' : ''));
        campoWrap.appendChild(label);
        const valorAtual = no.parametros[defParam.chave];
        if (defParam.tipo === 'booleano') {
            const chk = el('input');
            chk.type = 'checkbox';
            chk.checked = Boolean(valorAtual);
            chk.disabled = somenteLeitura;
            chk.addEventListener('change', () => aplicarEstado(atualizarParametroNoEditor(estado, no.id, defParam.chave, chk.checked)), { signal });
            label.prepend(chk);
            return campoWrap;
        }
        if (defParam.tipo === 'opcao') {
            const sel = el('select', 'mf-campo');
            sel.disabled = somenteLeitura;
            const optVazio = document.createElement('option');
            optVazio.value = '';
            optVazio.textContent = 'Selecione...';
            sel.appendChild(optVazio);
            for (const op of defParam.opcoes ?? []) {
                const opt = document.createElement('option');
                opt.value = op;
                opt.textContent = op;
                if (valorAtual === op)
                    opt.selected = true;
                sel.appendChild(opt);
            }
            sel.addEventListener('change', () => aplicarEstado(atualizarParametroNoEditor(estado, no.id, defParam.chave, sel.value)), { signal });
            campoWrap.appendChild(sel);
            return campoWrap;
        }
        if (defParam.tipo === 'numero') {
            const inp = el('input', 'mf-campo');
            inp.type = 'number';
            if (defParam.minimo !== undefined)
                inp.min = String(defParam.minimo);
            if (defParam.maximo !== undefined)
                inp.max = String(defParam.maximo);
            inp.value = typeof valorAtual === 'number' ? String(valorAtual) : '';
            inp.disabled = somenteLeitura;
            inp.addEventListener('change', () => {
                const num = Number(inp.value);
                if (Number.isFinite(num)) {
                    aplicarEstado(atualizarParametroNoEditor(estado, no.id, defParam.chave, num));
                }
            }, { signal });
            campoWrap.appendChild(inp);
            return campoWrap;
        }
        if (defParam.tipo === 'lista' || defParam.tipo === 'objeto') {
            const area = el('textarea', 'mf-campo');
            area.rows = 3;
            area.value = valorAtual !== undefined ? JSON.stringify(valorAtual, null, 2) : '';
            area.disabled = somenteLeitura;
            area.addEventListener('change', () => {
                try {
                    const parsed = JSON.parse(area.value);
                    aplicarEstado(atualizarParametroNoEditor(estado, no.id, defParam.chave, parsed));
                }
                catch {
                    // Mantém o texto até JSON válido
                }
            }, { signal });
            campoWrap.appendChild(area);
            return campoWrap;
        }
        // texto ou alvo
        const linha = el('div', 'mf-prop-linha');
        const inp = el('input', 'mf-campo');
        inp.type = 'text';
        inp.value = typeof valorAtual === 'string' ? valorAtual : '';
        inp.disabled = somenteLeitura;
        inp.addEventListener('change', () => aplicarEstado(atualizarParametroNoEditor(estado, no.id, defParam.chave, inp.value)), { signal });
        linha.appendChild(inp);
        if (defParam.tipo === 'alvo' && opcoes.aoInspecionarAlvo) {
            const btnInsp = el('button', 'mf-btn-mini', 'Inspecionar');
            btnInsp.type = 'button';
            btnInsp.addEventListener('click', () => {
                opcoes.aoInspecionarAlvo?.({
                    noId: no.id,
                    chave: defParam.chave,
                    valor: typeof valorAtual === 'string' ? valorAtual : '',
                    ...(defParam.tipoAlvo !== undefined ? { tipoAlvo: defParam.tipoAlvo } : {}),
                });
            }, { signal });
            linha.appendChild(btnInsp);
        }
        campoWrap.appendChild(linha);
        return campoWrap;
    }
    function renderizarPropriedades() {
        propriedades.innerHTML = '';
        const somenteLeitura = modo === 'ao-vivo';
        // 1. Seção de seleção (nó, múltiplos nós ou conexão)
        const secSel = el('section', 'mf-prop-secao');
        if (estado.selecao.length === 1) {
            const no = estado.documento.nos.find((n) => n.id === estado.selecao[0]);
            if (no) {
                const def = defs.get(no.tipo);
                const cat = def?.categoria ?? 'acao';
                const cab = el('div', 'mf-prop-cab');
                cab.appendChild(criarSvgIcone(cat));
                cab.appendChild(el('h2', 'mf-secao-titulo', def?.rotulo ?? no.tipo));
                secSel.appendChild(cab);
                secSel.appendChild(el('p', 'mf-prop-meta', `${nomeCategoria(cat)} · ID: ${no.id}`));
                const campoRotulo = el('div', 'mf-prop-campo');
                campoRotulo.appendChild(el('label', 'mf-prop-rotulo', tx.rotulo));
                const inpRotulo = el('input', 'mf-campo');
                inpRotulo.type = 'text';
                inpRotulo.value = no.rotulo ?? '';
                inpRotulo.placeholder = def?.rotulo ?? no.tipo;
                inpRotulo.disabled = somenteLeitura;
                inpRotulo.addEventListener('change', () => aplicarEstado(atualizarRotuloNoEditor(estado, no.id, inpRotulo.value)), { signal });
                campoRotulo.appendChild(inpRotulo);
                secSel.appendChild(campoRotulo);
                for (const p of def?.parametros ?? []) {
                    secSel.appendChild(renderizarCampoParametro(no, p, somenteLeitura));
                }
                if (!somenteLeitura) {
                    const acoes = el('div', 'mf-prop-acoes');
                    const btnDup = el('button', 'mf-btn', tx.duplicar);
                    btnDup.type = 'button';
                    btnDup.addEventListener('click', () => aplicarEstado(duplicarSelecaoNoEditor(estado)), {
                        signal,
                    });
                    const btnDel = el('button', 'mf-btn mf-btn--perigo', tx.excluir);
                    btnDel.type = 'button';
                    btnDel.addEventListener('click', () => aplicarEstado(excluirSelecaoNoEditor(estado)), {
                        signal,
                    });
                    acoes.append(btnDup, btnDel);
                    secSel.appendChild(acoes);
                }
            }
        }
        else if (estado.selecao.length > 1) {
            secSel.appendChild(el('h2', 'mf-secao-titulo', `${estado.selecao.length} blocos selecionados`));
            if (!somenteLeitura) {
                const acoes = el('div', 'mf-prop-acoes');
                const btnDup = el('button', 'mf-btn', 'Duplicar seleção');
                btnDup.type = 'button';
                btnDup.addEventListener('click', () => aplicarEstado(duplicarSelecaoNoEditor(estado)), {
                    signal,
                });
                const btnDel = el('button', 'mf-btn mf-btn--perigo', 'Excluir seleção');
                btnDel.type = 'button';
                btnDel.addEventListener('click', () => aplicarEstado(excluirSelecaoNoEditor(estado)), {
                    signal,
                });
                acoes.append(btnDup, btnDel);
                secSel.appendChild(acoes);
            }
        }
        else if (estado.selecaoConexaoId) {
            const con = estado.documento.conexoes.find((c) => c.id === estado.selecaoConexaoId);
            if (con) {
                secSel.appendChild(el('h2', 'mf-secao-titulo', 'Conexão'));
                secSel.appendChild(el('p', 'mf-prop-meta', `${con.origemNo}.${con.origemSaida} → ${con.destinoNo}.${con.destinoEntrada}`));
                if (!somenteLeitura) {
                    // Reconectar destino
                    const destinos = acoesCompativeisParaSaida(opcoes.catalogo, estado.documento, con.origemNo, con.origemSaida).filter((a) => a.tipo === 'no-existente');
                    if (destinos.length > 0) {
                        const wrap = el('div', 'mf-prop-campo');
                        wrap.appendChild(el('label', 'mf-prop-rotulo', 'Reconectar destino'));
                        const sel = el('select', 'mf-campo');
                        const opt0 = document.createElement('option');
                        opt0.value = '';
                        opt0.textContent = 'Escolher novo destino...';
                        sel.appendChild(opt0);
                        destinos.forEach((d, idx) => {
                            const opt = document.createElement('option');
                            opt.value = String(idx);
                            opt.textContent = `${d.rotulo} (${d.entradaRotulo})`;
                            sel.appendChild(opt);
                        });
                        sel.addEventListener('change', () => {
                            const escolhido = destinos[Number(sel.value)];
                            if (!escolhido)
                                return;
                            aplicarEstado(reconectarNoEditor(estado, con.id, escolhido.noId, escolhido.entradaId, opcoes.catalogo));
                        }, { signal });
                        wrap.appendChild(sel);
                        secSel.appendChild(wrap);
                    }
                    // Inserir nó na conexão
                    const tiposInserir = tiposCompativeisParaInserir(opcoes.catalogo, estado.documento, con.id);
                    if (tiposInserir.length > 0) {
                        const wrapIns = el('div', 'mf-prop-campo');
                        wrapIns.appendChild(el('label', 'mf-prop-rotulo', 'Inserir bloco no meio'));
                        const selIns = el('select', 'mf-campo');
                        const opt0 = document.createElement('option');
                        opt0.value = '';
                        opt0.textContent = 'Escolher bloco...';
                        selIns.appendChild(opt0);
                        for (const def of tiposInserir) {
                            const opt = document.createElement('option');
                            opt.value = def.tipo;
                            opt.textContent = def.rotulo;
                            selIns.appendChild(opt);
                        }
                        selIns.addEventListener('change', () => {
                            if (!selIns.value)
                                return;
                            aplicarEstado(inserirNoNaConexao(estado, con.id, selIns.value, opcoes.catalogo));
                        }, { signal });
                        wrapIns.appendChild(selIns);
                        secSel.appendChild(wrapIns);
                    }
                    const btnDelCon = el('button', 'mf-btn mf-btn--perigo', 'Remover conexão');
                    btnDelCon.type = 'button';
                    btnDelCon.addEventListener('click', () => aplicarEstado(excluirSelecaoNoEditor(estado, con.id)), { signal });
                    secSel.appendChild(btnDelCon);
                }
            }
        }
        else {
            secSel.appendChild(el('h2', 'mf-secao-titulo', 'Propriedades'));
            secSel.appendChild(el('p', 'mf-vazio', 'Selecione um bloco ou conexão para editar seus parâmetros.'));
        }
        propriedades.appendChild(secSel);
        // 2. Motivos impeditivos para volta ao simples (quando informados)
        if (opcoes.motivosImpeditivos && opcoes.motivosImpeditivos.length > 0) {
            const secImp = el('section', 'mf-prop-secao');
            secImp.appendChild(el('h2', 'mf-secao-titulo', 'Impeditivos do modo simples'));
            for (const imp of opcoes.motivosImpeditivos) {
                const item = el('div', 'mf-diag mf-diag--aviso');
                item.appendChild(el('span', 'mf-diag__msg', imp.motivo));
                if (imp.noId) {
                    const btnLoc = el('button', 'mf-btn-mini', 'Localizar');
                    btnLoc.type = 'button';
                    btnLoc.addEventListener('click', () => localizarNo(imp.noId), { signal });
                    item.appendChild(btnLoc);
                }
                secImp.appendChild(item);
            }
            propriedades.appendChild(secImp);
        }
        // 3. Diagnósticos de validação estrutural
        const validacao = validarFluxo(estado.documento, opcoes.catalogo);
        const secDiag = el('section', 'mf-prop-secao');
        const resumoStatus = validacao.valido
            ? `Validação: OK (${validacao.avisos.length} aviso(s))`
            : `Validação: ${validacao.erros.length} erro(s), ${validacao.avisos.length} aviso(s)`;
        secDiag.appendChild(el('h2', 'mf-secao-titulo', resumoStatus));
        if (validacao.diagnosticos.length === 0) {
            secDiag.appendChild(el('p', 'mf-vazio', 'Nenhum problema encontrado.'));
        }
        else {
            for (const diag of validacao.diagnosticos) {
                secDiag.appendChild(criarItemDiagnostico(diag));
            }
        }
        propriedades.appendChild(secDiag);
    }
    function criarItemDiagnostico(diag) {
        const item = el('div', `mf-diag mf-diag--${diag.severidade}`);
        item.appendChild(el('span', 'mf-diag__msg', diag.mensagem));
        if (diag.noId) {
            const btnLoc = el('button', 'mf-btn-mini', 'Localizar');
            btnLoc.type = 'button';
            btnLoc.addEventListener('click', () => localizarNo(diag.noId, diag.saida), { signal });
            item.appendChild(btnLoc);
        }
        return item;
    }
    function renderizarTudo() {
        if (destruido)
            return;
        raiz.dataset.modo = modo;
        renderizarBarra();
        renderizarPaleta();
        renderizarCanvas();
        renderizarListaTeclado();
        renderizarPropriedades();
    }
    // ---------- Eventos de Canvas (Pan, Zoom, Drop, Drag) ----------
    canvas.addEventListener('wheel', (e) => {
        e.preventDefault();
        e.stopPropagation();
        const rect = canvas.getBoundingClientRect();
        const cursorX = e.clientX - rect.left;
        const cursorY = e.clientY - rect.top;
        const fator = e.deltaY < 0 ? 1.1 : 1 / 1.1;
        const novoViewport = aplicarZoomAncorado(estado.viewport, fator, cursorX, cursorY);
        aplicarEstado(atualizarViewportNoEditor(estado, novoViewport));
    }, { passive: false, signal });
    canvas.addEventListener('pointerdown', (e) => {
        if (e.button !== 0 && e.button !== 1)
            return;
        if (e.target.closest('.mf-no, .mf-comentario, .mf-menu-compativel')) {
            return;
        }
        fecharMenusFlutuantes();
        if (estado.selecao.length > 0 || estado.selecaoConexaoId !== undefined) {
            estado = { ...estado, selecao: [], selecaoConexaoId: undefined };
            renderizarBarra();
            renderizarPropriedades();
        }
        arrastePan = {
            inicioPointerX: e.clientX,
            inicioPointerY: e.clientY,
            inicioViewportX: estado.viewport.x,
            inicioViewportY: estado.viewport.y,
        };
        renderizarCanvas();
    }, { signal });
    canvas.addEventListener('dragover', (e) => {
        if (modo === 'ao-vivo')
            return;
        e.preventDefault();
    }, { signal });
    canvas.addEventListener('drop', (e) => {
        if (modo === 'ao-vivo')
            return;
        e.preventDefault();
        const tipo = e.dataTransfer?.getData('application/x-mesa-fluxo-tipo') ||
            e.dataTransfer?.getData('text/plain');
        if (!tipo)
            return;
        const pos = telaParaMundo(e.clientX, e.clientY);
        aplicarEstado(adicionarNoNoEditor(estado, tipo, { x: pos.x - LARGURA_NO_PADRAO / 2, y: pos.y - 24 }, opcoes.catalogo));
    }, { signal });
    window.addEventListener('pointermove', (e) => {
        if (arrastePan) {
            const dx = e.clientX - arrastePan.inicioPointerX;
            const dy = e.clientY - arrastePan.inicioPointerY;
            estado = atualizarViewportNoEditor(estado, {
                x: arrastePan.inicioViewportX + dx,
                y: arrastePan.inicioViewportY + dy,
                zoom: estado.viewport.zoom,
            });
            mundo.style.transform = `translate(${estado.viewport.x}px, ${estado.viewport.y}px) scale(${estado.viewport.zoom})`;
            return;
        }
        if (arrasteNos) {
            const dx = (e.clientX - arrasteNos.inicioPointerX) / estado.viewport.zoom;
            const dy = (e.clientY - arrasteNos.inicioPointerY) / estado.viewport.zoom;
            if (Math.hypot(dx, dy) > 2)
                arrasteNos.moveu = true;
            const atualizadas = {};
            for (const [id, inicial] of arrasteNos.posicoesIniciais.entries()) {
                atualizadas[id] = { x: Math.round(inicial.x + dx), y: Math.round(inicial.y + dy) };
            }
            arrasteNos.posicoesAtuais = atualizadas;
            renderizarCanvas();
            return;
        }
        if (arrasteComentario) {
            const dx = (e.clientX - arrasteComentario.inicioPointerX) / estado.viewport.zoom;
            const dy = (e.clientY - arrasteComentario.inicioPointerY) / estado.viewport.zoom;
            if (Math.hypot(dx, dy) > 2)
                arrasteComentario.moveu = true;
            arrasteComentario.atualX = Math.round(arrasteComentario.inicioX + dx);
            arrasteComentario.atualY = Math.round(arrasteComentario.inicioY + dy);
            renderizarCanvas();
            return;
        }
        if (arrasteConexao) {
            const posMundo = telaParaMundo(e.clientX, e.clientY);
            if (Math.hypot(posMundo.x - arrasteConexao.inicioX, posMundo.y - arrasteConexao.inicioY) > 6) {
                arrasteConexao.moveu = true;
            }
            arrasteConexao.atualX = posMundo.x;
            arrasteConexao.atualY = posMundo.y;
            renderizarConexoesSvg();
        }
    }, { signal });
    window.addEventListener('pointerup', (e) => {
        if (arrastePan) {
            arrastePan = null;
            return;
        }
        if (arrasteNos) {
            const finalizado = arrasteNos;
            arrasteNos = null;
            if (finalizado.moveu) {
                aplicarEstado(moverNosNoEditor(estado, finalizado.posicoesAtuais));
            }
            return;
        }
        if (arrasteComentario) {
            const fin = arrasteComentario;
            arrasteComentario = null;
            if (fin.moveu) {
                aplicarEstado(atualizarComentarioNoEditor(estado, fin.comentarioId, {
                    x: fin.atualX,
                    y: fin.atualY,
                }));
            }
            return;
        }
        if (arrasteConexao) {
            const fin = arrasteConexao;
            arrasteConexao = null;
            const elemSobCursor = document.elementFromPoint(e.clientX, e.clientY);
            const portaEntradaEl = elemSobCursor?.closest('.mf-porta--entrada');
            if (fin.moveu && portaEntradaEl?.dataset.noId && portaEntradaEl.dataset.portaId) {
                aplicarEstado(conectarPortasNoEditor(estado, fin.origemNo, fin.origemSaida, portaEntradaEl.dataset.noId, portaEntradaEl.dataset.portaId, opcoes.catalogo));
                return;
            }
            // Soltou no vazio ou apenas clicou na saída -> abre menu de ações compatíveis
            const rect = canvas.getBoundingClientRect();
            const posMundo = fin.moveu
                ? telaParaMundo(e.clientX, e.clientY)
                : { x: fin.inicioX + 120, y: fin.inicioY - 24 };
            menuInserir = null;
            menuCompativel = {
                origemNo: fin.origemNo,
                origemSaida: fin.origemSaida,
                xTela: e.clientX - rect.left,
                yTela: e.clientY - rect.top,
                posMundo,
            };
            renderizarConexoesSvg();
            renderizarOverlay();
        }
    }, { signal });
    // ---------- Atalhos isolados dentro do editor ----------
    raiz.addEventListener('keydown', (e) => {
        // Impede que qualquer atalho do editor vaze para o mapa ou quadro por trás
        e.stopPropagation();
        if (e.key === 'Escape') {
            if (menuCompativel || menuInserir) {
                e.preventDefault();
                fecharMenusFlutuantes();
                renderizarOverlay();
            }
            return;
        }
        if (e.altKey && (e.key === 'l' || e.key === 'L')) {
            e.preventDefault();
            fecharMenusFlutuantes();
            aplicarEstado(alternarModoListaTeclado(estado));
            return;
        }
        const emCampo = ehCampoEditavel(e.target);
        const somenteLeitura = modo === 'ao-vivo';
        if ((e.ctrlKey || e.metaKey) && !e.altKey) {
            const tecla = e.key.toLowerCase();
            if (tecla === 'z' && !somenteLeitura && !emCampo) {
                e.preventDefault();
                aplicarEstado(e.shiftKey ? refazerNoEditor(estado) : desfazerNoEditor(estado));
                return;
            }
            if (tecla === 'y' && !somenteLeitura && !emCampo) {
                e.preventDefault();
                aplicarEstado(refazerNoEditor(estado));
                return;
            }
            if (tecla === 'd' && !somenteLeitura && !emCampo) {
                e.preventDefault();
                aplicarEstado(duplicarSelecaoNoEditor(estado));
                return;
            }
        }
        if (emCampo || somenteLeitura)
            return;
        if (e.key === 'Delete' || e.key === 'Backspace') {
            if (estado.selecao.length > 0 || estado.selecaoConexaoId) {
                e.preventDefault();
                aplicarEstado(excluirSelecaoNoEditor(estado));
            }
            return;
        }
        if (!estado.modoListaTeclado &&
            estado.selecao.length > 0 &&
            (e.key === 'ArrowUp' || e.key === 'ArrowDown' || e.key === 'ArrowLeft' || e.key === 'ArrowRight')) {
            e.preventDefault();
            const passo = e.shiftKey ? 32 : 12;
            const dx = e.key === 'ArrowLeft' ? -passo : e.key === 'ArrowRight' ? passo : 0;
            const dy = e.key === 'ArrowUp' ? -passo : e.key === 'ArrowDown' ? passo : 0;
            const novasPos = {};
            for (const id of estado.selecao) {
                const p = obterPosicaoNo(estado.documento, id);
                novasPos[id] = { x: p.x + dx, y: p.y + dy };
            }
            aplicarEstado(moverNosNoEditor(estado, novasPos));
        }
    }, { signal });
    // ---------- Controlador público ----------
    function localizarNo(noId, saidaId) {
        const { largura, altura } = obterDimensoesPalco();
        aplicarEstado(localizarNoNoEditor(estado, noId, largura, altura, saidaId));
    }
    function focarSelecao() {
        const { largura, altura } = obterDimensoesPalco();
        aplicarEstado(enquadrarFluxo(estado, largura, altura, true));
        raiz.focus();
    }
    // Enquadra inicialmente após montar
    const dim = obterDimensoesPalco();
    estado = enquadrarFluxo(estado, dim.largura, dim.altura, false);
    renderizarTudo();
    return {
        destruir() {
            if (destruido)
                return;
            destruido = true;
            ac.abort();
            raiz.remove();
        },
        obterDocumento() {
            return clonarDocumentoFluxo(estado.documento);
        },
        atualizarDestaques(mapa) {
            aplicarEstado(atualizarDestaquesNoEditor(estado, mapa));
        },
        definirModo(novoModo) {
            modo = novoModo;
            renderizarTudo();
        },
        localizarNo,
        focarSelecao,
    };
}
