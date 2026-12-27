// @ts-check
// Seção "Camadas" do painel de música adaptativa: lista, adiciona, renomeia, troca fonte, analisa, localiza e remove.
// Só edita o documento (comandos via sessão); não toca som, não emite mix nem pedido à Mesa.

import { analisarCamada } from '../../adaptativa/preparo.js';
import { DISPONIBILIDADE_FONTE } from '../projeto.mjs';
import {
    criarCamada, definirFonteCamada, definirModoCamada, registrarAnalise, removerCamada, renomearCamada,
} from './edicao.mjs';

const GRUPO_PADRAO = 'mixagem-completa';
let contadorIds = 0;

/**
 * @param {string} tag @param {string} [classe] @param {string} [texto]
 * @returns {HTMLElement}
 */
function el(tag, classe, texto) {
    const e = document.createElement(tag);
    if (classe) e.className = classe;
    if (texto !== undefined) e.textContent = texto;
    return e;
}

/**
 * Estado de uma camada para a UI: nunca "pronta" sem fonte disponível e análise em dia.
 * @param {any} camada @param {any} projeto
 * @returns {{ codigo: 'sem-fonte' | 'fonte-ausente' | 'indisponivel' | 'nao-analisada' | 'desatualizada' | 'ok', texto: string }}
 */
export function statusDaCamada(camada, projeto) {
    if (camada.sourceId === null) return { codigo: 'sem-fonte', texto: 'Sem fonte' };
    const fonte = projeto.sources.find((/** @type {any} */ f) => f.id === camada.sourceId);
    if (!fonte) return { codigo: 'fonte-ausente', texto: 'Fonte indisponível: não está no projeto' };
    if (fonte.availability !== DISPONIBILIDADE_FONTE.DISPONIVEL) return { codigo: 'indisponivel', texto: `Fonte indisponível (${fonte.availability})` };
    const a = camada.analysis;
    if (!a) return { codigo: 'nao-analisada', texto: 'Não analisada' };
    if (a.sourceHash !== fonte.hash || a.sampleRate !== projeto.sampleRate) return { codigo: 'desatualizada', texto: 'Análise desatualizada' };
    const pico = a.peak > 0 ? `${(20 * Math.log10(a.peak)).toFixed(1)} dB` : 'silêncio';
    return { codigo: 'ok', texto: `OK: ${(a.frames / a.sampleRate).toFixed(2)} s, pico ${pico}` };
}

/**
 * @param {{
 *   host: HTMLElement,
 *   signal: AbortSignal,
 *   executar: (plano: any, rotulo: string) => boolean,
 *   somenteLeitura: () => boolean,
 *   mensagem: (texto: string, erro?: boolean) => void,
 *   decodificar: (hash: string, sampleRate: number, signal?: AbortSignal) => Promise<any>,
 *   localizarFonte: (sourceId: string) => void,
 *   obterProjeto: () => any,
 *   gerarId?: (prefixo?: string) => string,
 *   nova: () => void,
 * }} ctx `nova` pede nova renderização do painel (estado local mudou).
 */
export function criarSecaoCamadas(ctx) {
    const { host, signal } = ctx;
    /** Camadas em análise: layerId -> sourceId medido. */
    const analisando = new Map();
    /** Remoção aguardando confirmação inline. @type {{ id: string, dependencias: Array<{ descricao: string }> } | null} */
    let confirmando = null;
    let fonteNova = '';

    /** @param {HTMLElement} pai @param {string} rotulo @param {string} acao @param {() => void} fn @param {boolean} [desabilitado] */
    function botao(pai, rotulo, acao, fn, desabilitado = false) {
        const b = /** @type {HTMLButtonElement} */ (el('button', 'mc-botao-leve studio__ad-botao', rotulo));
        b.type = 'button';
        b.dataset.studioAdaptativa = acao;
        b.disabled = desabilitado;
        b.addEventListener('click', fn, { signal });
        pai.appendChild(b);
        return b;
    }

    /** @param {HTMLElement} pai @param {string} rotulo @param {HTMLElement} controle */
    function campo(pai, rotulo, controle) {
        const id = `studio-adaptativa-${++contadorIds}`;
        controle.id = id;
        const l = /** @type {HTMLLabelElement} */ (el('label', 'studio__ad-campo', rotulo));
        l.htmlFor = id;
        l.appendChild(controle);
        pai.appendChild(l);
    }

    /** @param {any} projeto @param {string} valor @param {boolean} comVazio */
    function seletorFonte(projeto, valor, comVazio) {
        const s = /** @type {HTMLSelectElement} */ (el('select'));
        if (comVazio) { const o = /** @type {HTMLOptionElement} */ (el('option', undefined, 'Sem fonte')); o.value = ''; s.appendChild(o); }
        for (const f of projeto.sources) {
            const indisponivel = f.availability !== DISPONIBILIDADE_FONTE.DISPONIVEL;
            const o = /** @type {HTMLOptionElement} */ (el('option', undefined, `${f.name}${indisponivel ? ' (indisponível)' : ''}`));
            o.value = f.id;
            s.appendChild(o);
        }
        s.value = valor;
        return s;
    }

    async function analisar(/** @type {string} */ layerId) {
        const projeto = ctx.obterProjeto();
        const camada = projeto.extensions?.adaptativa?.data?.layers?.find((/** @type {any} */ c) => c.id === layerId);
        const fonte = projeto.sources.find((/** @type {any} */ f) => f.id === camada?.sourceId);
        if (!camada || !fonte || analisando.has(layerId)) return;
        analisando.set(layerId, fonte.id);
        ctx.nova();
        const r = await analisarCamada({ decodificar: ctx.decodificar, hash: fonte.hash, sampleRate: projeto.sampleRate, signal });
        analisando.delete(layerId);
        if (signal.aborted) return;
        const atual = ctx.obterProjeto();
        const camadaAtual = atual.extensions?.adaptativa?.data?.layers?.find((/** @type {any} */ c) => c.id === layerId);
        if (!r.ok) ctx.mensagem(`Análise de "${camada.name}": ${r.erro.mensagem}`, true);
        else if (!camadaAtual || camadaAtual.sourceId !== fonte.id) ctx.mensagem(`A camada "${camada.name}" mudou durante a análise; o resultado foi descartado.`, true);
        else if (ctx.executar(registrarAnalise(atual, layerId, r.analysis), 'analisar camada')) return;
        ctx.nova();
    }

    function remover(/** @type {string} */ id, /** @type {boolean} */ confirmado) {
        const r = removerCamada(ctx.obterProjeto(), id, { confirmado });
        if (!r.ok && r.erro.codigo === 'DEPENDENCIAS') {
            confirmando = { id, dependencias: r.erro.dependencias ?? [] };
            ctx.nova();
            return;
        }
        confirmando = null;
        if (!ctx.executar(r, 'remover camada')) ctx.nova();
    }

    /** @param {any} projeto @param {any} dados @param {any[]} problemas */
    function renderizar(projeto, dados, problemas) {
        host.textContent = '';
        const ro = ctx.somenteLeitura();
        const secao = el('section', 'studio__ad-corpo');
        secao.setAttribute('aria-label', 'Camadas');
        secao.appendChild(el('h3', 'studio__ad-subtitulo mc-rot', 'Camadas'));
        host.appendChild(secao);
        if (!projeto.sources.some((/** @type {any} */ f) => f.id === fonteNova)) fonteNova = projeto.sources[0]?.id ?? '';

        if (dados.layers.length === 0) secao.appendChild(el('p', 'studio__ad-dica', 'Nenhuma camada. Adicione uma a partir de uma fonte do projeto.'));
        const lista = el('ul', 'studio__ad-lista');
        lista.setAttribute('aria-label', 'Camadas da composição');
        for (const c of dados.layers) {
            const li = el('li', 'studio__ad-item');
            li.dataset.studioAdaptativa = `camada:${c.id}`;
            const nome = /** @type {HTMLInputElement} */ (el('input'));
            nome.type = 'text';
            nome.value = c.name;
            nome.disabled = ro;
            nome.dataset.studioAdaptativa = 'nome';
            nome.addEventListener('change', () => { if (!ctx.executar(renomearCamada(ctx.obterProjeto(), c.id, nome.value), 'renomear camada')) ctx.nova(); }, { signal });
            campo(li, 'Nome da camada', nome);

            const fonte = seletorFonte(projeto, c.sourceId ?? '', true);
            fonte.disabled = ro;
            fonte.dataset.studioAdaptativa = 'fonte';
            fonte.addEventListener('change', () => {
                if (!ctx.executar(definirFonteCamada(ctx.obterProjeto(), c.id, fonte.value || null), 'trocar fonte da camada')) ctx.nova();
            }, { signal });
            campo(li, 'Fonte', fonte);

            const modo = /** @type {HTMLSelectElement} */ (el('select'));
            for (const [v, t] of [['additive', 'Aditiva (stem)'], ['exclusive', 'Exclusiva (mixagem completa)']]) { const o = /** @type {HTMLOptionElement} */ (el('option', undefined, t)); o.value = v; modo.appendChild(o); }
            modo.value = c.mode;
            modo.disabled = ro;
            modo.dataset.studioAdaptativa = 'modo';
            modo.addEventListener('change', () => {
                const m = /** @type {'additive' | 'exclusive'} */ (modo.value);
                if (!ctx.executar(definirModoCamada(ctx.obterProjeto(), c.id, m, c.exclusiveGroupId ?? GRUPO_PADRAO), 'modo da camada')) ctx.nova();
            }, { signal });
            campo(li, 'Modo', modo);
            if (c.mode === 'exclusive') {
                const grupo = /** @type {HTMLInputElement} */ (el('input'));
                grupo.type = 'text';
                grupo.value = c.exclusiveGroupId ?? '';
                grupo.disabled = ro;
                grupo.dataset.studioAdaptativa = 'grupo-exclusivo';
                grupo.addEventListener('change', () => { if (!ctx.executar(definirModoCamada(ctx.obterProjeto(), c.id, 'exclusive', grupo.value), 'grupo exclusivo')) ctx.nova(); }, { signal });
                campo(li, 'Grupo exclusivo', grupo);
            }

            const status = statusDaCamada(c, projeto);
            const p = el('p', `studio__ad-dica studio__ad-status-${status.codigo}`, analisando.has(c.id) ? 'Analisando…' : status.texto);
            p.dataset.studioAdaptativa = 'status';
            p.setAttribute('role', 'status');
            li.appendChild(p);
            for (const pr of problemas.filter((x) => x.caminho.startsWith(`extensions.adaptativa.data.layers[${dados.layers.indexOf(c)}]`))) {
                const a = el('p', 'studio__ad-aviso', `${pr.codigo}: ${pr.mensagem}`);
                a.dataset.studioAdaptativa = 'problema';
                li.appendChild(a);
            }

            const fonteOk = status.codigo !== 'sem-fonte' && status.codigo !== 'fonte-ausente' && status.codigo !== 'indisponivel';
            botao(li, 'Analisar', 'analisar', () => { void analisar(c.id); }, ro || !fonteOk || analisando.has(c.id));
            botao(li, 'Localizar na timeline', 'localizar', () => ctx.localizarFonte(/** @type {string} */ (c.sourceId)), c.sourceId === null);
            botao(li, 'Remover', 'remover', () => remover(c.id, false), ro);
            const pendente = confirmando;
            if (pendente && pendente.id === c.id) {
                const caixa = el('div', 'studio__ad-confirmacao');
                caixa.setAttribute('role', 'alertdialog');
                caixa.dataset.studioAdaptativa = 'confirmacao';
                caixa.appendChild(el('p', 'studio__ad-aviso', `Remover "${c.name}" também limpa ${pendente.dependencias.length} referência(s):`));
                const ul = el('ul');
                for (const d of pendente.dependencias) ul.appendChild(el('li', undefined, d.descricao));
                caixa.appendChild(ul);
                botao(caixa, 'Confirmar remoção', 'confirmar-remocao', () => remover(c.id, true), ro);
                botao(caixa, 'Cancelar', 'cancelar-remocao', () => { confirmando = null; ctx.nova(); });
                li.appendChild(caixa);
            }
            lista.appendChild(li);
        }
        secao.appendChild(lista);

        const novo = el('div', 'studio__ad-linha');
        const sel = seletorFonte(projeto, fonteNova, false);
        sel.dataset.studioAdaptativa = 'fonte-nova';
        sel.disabled = ro || projeto.sources.length === 0;
        sel.addEventListener('change', () => { fonteNova = sel.value; }, { signal });
        campo(novo, 'Fonte da nova camada', sel);
        botao(novo, 'Adicionar camada', 'adicionar-camada', () => {
            const f = projeto.sources.find((/** @type {any} */ x) => x.id === fonteNova);
            if (!f) return ctx.mensagem('Escolha uma fonte do projeto.', true);
            const r = criarCamada(ctx.obterProjeto(), { name: f.name.replace(/\.[^.]+$/, ''), sourceId: f.id, gerarId: ctx.gerarId });
            if (!ctx.executar(r, 'adicionar camada')) ctx.nova();
        }, ro || projeto.sources.length === 0);
        secao.appendChild(novo);
    }

    return { renderizar };
}
