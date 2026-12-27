// @ts-check
// Seção "Transições": regra padrão, exceções, formulário e tabela "regra efetiva por par". É só intenção musical:
// a contagem até a fronteira aparece no ensaio. Não toca som. Abrir/cancelar o formulário
// não emite comando; a edição só acontece ao confirmar.

import { ganhosDoEstado, picoPotencial } from '../../adaptativa/curvas.mjs';
import { resumoPares } from '../../adaptativa/transicoes.mjs';
import { atualizarTransicao, criarTransicao, removerTransicao } from './edicao.mjs';
import {
    FRONTEIRAS_UI, formularioParaTransicao, formularioRegraVazio, framesParaSegundos, transicaoParaFormulario,
} from './formularios.mjs';
import { formatarDb } from './matriz-formato.mjs';
import { campo, criarBotao, el, entrada, seletor } from './ui.js';

export const MENSAGEM_RELOGIO = 'Para conferir uma passagem, toque "Ouvir" num estado e depois em outro: o ensaio espera a fronteira da regra e mostra a contagem.';
const ETIQUETAS = { excecao: 'Exceção', 'padrao-origem': 'Padrão de origem', 'padrao-destino': 'Padrão de destino', padrao: 'Padrão' };
const CURVAS_UI = [
    { valor: 'linear', rotulo: 'Linear (camadas correlacionadas)' },
    { valor: 'potencia-constante', rotulo: 'Potência constante (materiais distintos)' },
];

/** Resumo em texto de uma regra. @param {any} t @param {number} taxa @param {any} dados */
export function descreverRegra(t, taxa, dados) {
    const f = FRONTEIRAS_UI.find((x) => x.valor === t.boundary)?.rotulo ?? t.boundary;
    const marcador = t.boundary === 'marker' ? ` "${dados.markers.find((/** @type {any} */ m) => m.id === t.markerId)?.name ?? t.markerId}" (${t.markerFallback === 'cycle' ? 'senão, ciclo' : 'senão, erro'})` : '';
    const dur = t.durationPulses !== undefined ? `${t.durationPulses} pulso(s)` : `${framesParaSegundos(t.durationFrames ?? 0, taxa)} s`;
    return `${f}${marcador}, ${dur}, ${t.curve === 'linear' ? 'linear' : 'potência constante'}, prioridade ${t.priority}`;
}

/** Maior pico que a soma das camadas pode atingir na passagem. @param {any} dados @param {any} curva @param {string} de @param {string} para */
function descreverPico(dados, curva, de, para) {
    const passagem = { de: ganhosDoEstado(dados, de), para: ganhosDoEstado(dados, para), curva };
    const semMedida = dados.layers.some((/** @type {any} */ c) => !c.analysis && (passagem.de[c.id] > 0 || passagem.para[c.id] > 0));
    if (semMedida) return { texto: 'Analise as camadas para estimar o pico', alto: false };
    const pico = picoPotencial(passagem, Object.fromEntries(dados.layers.map((/** @type {any} */ c) => [c.id, c.analysis?.peak])));
    if (pico === 0) return { texto: 'Silêncio', alto: false };
    return { texto: `Pico de até ${formatarDb(pico)} dBFS${pico > 1 ? ': pode distorcer' : ''}`, alto: pico > 1 };
}

/**
 * @param {{
 *   host: HTMLElement, signal: AbortSignal,
 *   executar: (plano: any, rotulo: string) => boolean,
 *   somenteLeitura: () => boolean,
 *   mensagem: (texto: string, erro?: boolean) => void,
 *   obterProjeto: () => any,
 *   gerarId?: (prefixo?: string) => string,
 *   nova: () => void,
 * }} ctx
 */
export function criarSecaoTransicoes(ctx) {
    const { host, signal } = ctx;
    const botao = criarBotao(signal);
    /** @type {{ id: string | null, valores: ReturnType<typeof formularioRegraVazio>, erros: Record<string, string> } | null} */
    let formulario = null;

    function abrir(/** @type {string | null} */ id, /** @type {ReturnType<typeof formularioRegraVazio>} */ valores) {
        formulario = { id, valores, erros: {} };
        ctx.nova();
    }

    function confirmar(/** @type {any} */ dados, /** @type {any} */ projeto, /** @type {ReturnType<typeof formularioRegraVazio>} */ valores) {
        if (!formulario) return;
        const r = formularioParaTransicao(valores, { sampleRate: projeto.sampleRate, grid: dados.grid, estados: dados.states.map((/** @type {any} */ s) => s.id), marcadores: dados.markers.map((/** @type {any} */ m) => m.id) });
        if (!r.ok) {
            formulario = { ...formulario, valores, erros: r.erros };
            ctx.mensagem(Object.values(r.erros)[0], true);
            return ctx.nova();
        }
        const doc = ctx.obterProjeto();
        const plano = formulario.id === null
            ? criarTransicao(doc, { ...r.regra, gerarId: ctx.gerarId })
            : atualizarTransicao(doc, formulario.id, { durationFrames: undefined, durationPulses: undefined, markerId: undefined, markerFallback: undefined, ...r.regra });
        const anterior = { ...formulario, valores };
        const rotulo = formulario.id === null ? 'criar regra' : 'editar regra';
        formulario = null;
        if (!ctx.executar(plano, rotulo)) { formulario = anterior; ctx.nova(); }
    }

    /** @param {HTMLElement} pai @param {any} dados @param {any} projeto */
    function renderizarFormulario(pai, dados, projeto) {
        if (!formulario) return;
        const f = formulario;
        const v = f.valores;
        const ro = ctx.somenteLeitura();
        const caixa = el('form', 'studio__ad-formulario');
        caixa.setAttribute('aria-label', f.id === null ? 'Nova regra de transição' : 'Editar regra de transição');
        caixa.dataset.studioAdaptativa = 'formulario-regra';
        const estados = [{ valor: '', rotulo: 'Qualquer estado' }, ...dados.states.map((/** @type {any} */ s) => ({ valor: s.id, rotulo: s.name }))];
        const origem = seletor(estados, v.from);
        const destino = seletor(estados, v.to);
        const grade = Boolean(dados.grid);
        const fronteira = seletor(FRONTEIRAS_UI.map((x) => ({ valor: x.valor, rotulo: x.exigeGrade && !grade ? `${x.rotulo} (exige grade)` : x.rotulo, desabilitado: Boolean(x.exigeGrade && !grade) })), v.boundary);
        const marcador = seletor([{ valor: '', rotulo: 'Escolha um marcador' }, ...dados.markers.map((/** @type {any} */ m) => ({ valor: m.id, rotulo: m.name }))], v.markerId);
        const fallback = seletor([{ valor: 'error', rotulo: 'Sem marcador futuro: erro' }, { valor: 'cycle', rotulo: 'Sem marcador futuro: próximo ciclo' }], v.markerFallback);
        const unidade = seletor([{ valor: 'segundos', rotulo: 'Segundos' }, { valor: 'pulsos', rotulo: grade ? 'Pulsos' : 'Pulsos (exige grade)', desabilitado: !grade }], v.unidade);
        const duracao = entrada(v.duracao, 'Duração da transição', 'number');
        /** @type {any} */ (duracao).step = 'any';
        const curva = seletor(CURVAS_UI, v.curve);
        const prioridade = entrada(v.priority, 'Prioridade da regra', 'number');
        const lerValores = () => ({ from: origem.value, to: destino.value, boundary: fronteira.value, markerId: marcador.value, markerFallback: fallback.value, unidade: /** @type {'segundos' | 'pulsos'} */ (unidade.value), duracao: duracao.value, curve: curva.value, priority: prioridade.value });
        for (const c of [origem, destino, fronteira, marcador, fallback, unidade, duracao, curva, prioridade]) c.disabled = ro;
        // Trocar a fronteira mostra/oculta marcador: re-renderiza com os valores digitados, sem emitir comando.
        fronteira.addEventListener('change', () => { f.valores = lerValores(); ctx.nova(); }, { signal });
        campo(caixa, 'Origem', origem, 'regra-origem', f.erros.from);
        campo(caixa, 'Destino', destino, 'regra-destino', f.erros.to);
        campo(caixa, 'Fronteira', fronteira, 'regra-fronteira', f.erros.boundary);
        if (v.boundary === 'marker') {
            campo(caixa, 'Marcador', marcador, 'regra-marcador', f.erros.markerId);
            campo(caixa, 'Se não houver marcador futuro', fallback, 'regra-fallback', f.erros.markerFallback);
        }
        campo(caixa, 'Unidade da duração', unidade, 'regra-unidade');
        campo(caixa, 'Duração', duracao, 'regra-duracao', f.erros.duracao);
        campo(caixa, 'Curva', curva, 'regra-curva', f.erros.curve);
        campo(caixa, 'Prioridade', prioridade, 'regra-prioridade', f.erros.priority);
        botao(caixa, 'Confirmar regra', 'confirmar-regra', () => confirmar(dados, projeto, lerValores()), ro);
        botao(caixa, 'Cancelar', 'cancelar-regra', () => { formulario = null; ctx.nova(); });
        pai.appendChild(caixa);
    }

    /** @param {any} projeto @param {any} dados @param {any[]} problemas */
    function renderizar(projeto, dados, problemas) {
        host.textContent = '';
        const ro = ctx.somenteLeitura();
        const taxa = projeto.sampleRate;
        const secao = el('section', 'studio__ad-corpo');
        secao.setAttribute('aria-label', 'Transições');
        secao.appendChild(el('h3', 'studio__ad-subtitulo mc-rot', 'Transições'));
        host.appendChild(secao);
        const nomeEstado = (/** @type {string | null} */ id) => (id === null ? 'qualquer estado' : dados.states.find((/** @type {any} */ s) => s.id === id)?.name ?? id);

        /** @param {any} t @param {number} indice */
        const linha = (t, indice) => {
            const li = el('li', 'studio__ad-item');
            li.dataset.studioAdaptativa = `regra:${t.id}`;
            li.appendChild(el('span', undefined, `${nomeEstado(t.from)} → ${nomeEstado(t.to)}: ${descreverRegra(t, taxa, dados)}`));
            for (const p of problemas.filter((x) => x.caminho.startsWith(`extensions.adaptativa.data.transitions[${indice}]`))) li.appendChild(el('p', 'studio__ad-aviso', `${p.codigo}: ${p.mensagem}`));
            botao(li, 'Editar', 'editar-regra', () => abrir(t.id, transicaoParaFormulario(t, taxa)), ro, `Editar a regra ${nomeEstado(t.from)} para ${nomeEstado(t.to)}`);
            botao(li, 'Remover', 'remover-regra', () => { if (!ctx.executar(removerTransicao(ctx.obterProjeto(), t.id), 'remover regra')) ctx.nova(); }, ro, `Remover a regra ${nomeEstado(t.from)} para ${nomeEstado(t.to)}`);
            return li;
        };

        // Regra padrão (qualquer → qualquer)
        const padroes = dados.transitions.map((/** @type {any} */ t, /** @type {number} */ i) => [t, i]).filter((/** @type {[any, number]} */ [t]) => t.from === null && t.to === null);
        const bp = el('div', 'studio__ad-bloco');
        bp.appendChild(el('h4', 'studio__ad-subtitulo', 'Regra padrão'));
        if (padroes.length === 0) {
            bp.appendChild(el('p', 'studio__ad-aviso', 'Sem regra padrão: pares sem exceção ficam sem regra (impublicável).'));
            botao(bp, 'Criar regra padrão', 'criar-padrao', () => abrir(null, formularioRegraVazio()), ro);
        } else {
            const ul = el('ul', 'studio__ad-lista');
            for (const [t, i] of padroes) ul.appendChild(linha(t, i));
            bp.appendChild(ul);
        }
        secao.appendChild(bp);

        // Exceções
        const be = el('div', 'studio__ad-bloco');
        be.appendChild(el('h4', 'studio__ad-subtitulo', 'Exceções'));
        const excecoes = dados.transitions.map((/** @type {any} */ t, /** @type {number} */ i) => [t, i]).filter((/** @type {[any, number]} */ [t]) => !(t.from === null && t.to === null));
        const ul = el('ul', 'studio__ad-lista');
        ul.setAttribute('aria-label', 'Exceções');
        for (const [t, i] of excecoes) ul.appendChild(linha(t, i));
        be.appendChild(ul);
        botao(be, 'Nova exceção', 'nova-excecao', () => abrir(null, formularioRegraVazio()), ro);
        secao.appendChild(be);

        renderizarFormulario(secao, dados, projeto);

        // Regra efetiva por par
        const bt = el('div', 'studio__ad-bloco');
        bt.appendChild(el('h4', 'studio__ad-subtitulo', 'Regra efetiva por par'));
        const tabela = el('table', 'studio__ad-matriz');
        tabela.setAttribute('aria-label', 'Regra efetiva por par de estados');
        for (const par of resumoPares(dados)) {
            const tr = el('tr');
            tr.dataset.studioAdaptativa = `par:${par.from}:${par.to}`;
            tr.appendChild(el('th', undefined, `${nomeEstado(par.from)} → ${nomeEstado(par.to)}`));
            const etiqueta = el('td', undefined, par.origem ? ETIQUETAS[par.origem] : '—');
            etiqueta.dataset.studioAdaptativa = 'etiqueta-par';
            tr.appendChild(etiqueta);
            const texto = par.transicao ? descreverRegra(par.transicao, taxa, dados) : '';
            tr.appendChild(el('td', undefined, par.problema ? `${par.problema.codigo === 'SEM_REGRA' ? 'PAR_SEM_REGRA' : par.problema.codigo}: ${par.problema.mensagem}` : texto));
            const pico = par.transicao ? descreverPico(dados, par.transicao.curve, par.from, par.to) : { texto: '', alto: false };
            const tdPico = el('td', pico.alto ? 'studio__ad-aviso' : 'studio__ad-dica', pico.texto);
            tdPico.dataset.studioAdaptativa = 'pico-par';
            tr.appendChild(tdPico);
            const acoes = el('td');
            botao(acoes, 'Criar exceção para este par', 'excecao-do-par', () => {
                const base = par.transicao ? transicaoParaFormulario(par.transicao, taxa) : formularioRegraVazio();
                abrir(null, { ...base, from: par.from, to: par.to });
            }, ro || par.origem === 'excecao', `Criar exceção para ${nomeEstado(par.from)} para ${nomeEstado(par.to)}`);
            tr.appendChild(acoes);
            tabela.appendChild(tr);
        }
        bt.appendChild(tabela);
        bt.appendChild(el('p', 'studio__ad-dica', MENSAGEM_RELOGIO));
        secao.appendChild(bt);
    }

    return { renderizar };
}
