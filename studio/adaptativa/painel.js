// @ts-check
// Painel "Música adaptativa" do Studio (lateral da timeline). Esta ficha traz só a seção de camadas; a matriz (MA03) e as
// transições (MA04b) entram como novas seções. Edições passam pela sessão (histórico/autosave); nada aqui toca som.

import { lerExtensaoAdaptativa, validarComposicao } from '../../adaptativa/validacao.mjs';
import { criarComposicao } from './edicao.mjs';
import { criarSecaoCamadas } from './camadas.js';
import { criarSecaoMatriz } from './matriz.js';
import { criarSecaoComposicao } from './composicao.js';
import { criarSecaoTransicoes } from './transicoes.js';
import { criarSecaoPublicar } from './publicar.js';
import { criarEnsaioAdaptativo } from './ensaio.js';
import { criarFontesPcmDeMidias } from '../transporte.js';

/**
 * @typedef {Object} OpcoesPainelAdaptativa
 * @property {HTMLElement} host
 * @property {any} projeto
 * @property {any} sessao
 * @property {() => boolean} editavel
 * @property {(texto: string, erro?: boolean) => void} mensagem
 * @property {(documento: any) => void} aoEditar
 * @property {AbortSignal} signal
 * @property {(sourceId: string) => void} localizarFonte Seleciona os clipes da fonte e leva a vista ao primeiro.
 * @property {(hash: string, sampleRate: number, signal?: AbortSignal) => Promise<any>} decodificar PCM no `sampleRate` do projeto.
 * @property {() => ({ inicioFrame: number, fimFrame: number } | null)} [obterSelecaoRegua] Seleção atual da régua da timeline.
 * @property {(prefixo?: string) => string} [gerarId]
 * @property {ReturnType<typeof criarEnsaioAdaptativo> | null} [ensaio] Ensaio injetado (testes); sem ele, é criado de `escuta` + `registroMidias`.
 * @property {any} [escuta] Escuta privada do Studio.
 * @property {any} [registroMidias] Registro de mídias (PCM decodificado).
 * @property {() => Promise<{ servico: any, integracao: any }>} [obterCatalogo] Publicações (testes); sem ele, a instância única do Jukebox.
 */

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

/** @param {OpcoesPainelAdaptativa} opcoes */
export function montarPainelAdaptativa(opcoes) {
    const { host, signal } = opcoes;
    let projeto = opcoes.projeto;
    const somenteLeitura = () => !opcoes.sessao || !opcoes.editavel();

    const raiz = el('section', 'studio__ad-corpo');
    raiz.dataset.studioAdaptativa = 'raiz';
    raiz.setAttribute('aria-label', 'Música adaptativa');
    host.appendChild(raiz);
    const corpo = el('div');
    const slotCamadas = el('div');
    const slotMatriz = el('div');
    const slotComposicao = el('div');
    const slotTransicoes = el('div');
    const slotPublicar = el('div');
    /** Solo de camadas: monitoração privada do ensaio, nunca vai ao documento. @type {Set<string>} */
    const solo = new Set();
    const ensaio = opcoes.ensaio !== undefined ? opcoes.ensaio
        : opcoes.escuta && opcoes.registroMidias
            ? criarEnsaioAdaptativo({
                escuta: opcoes.escuta,
                fontesPcm: {
                    obterPcm: (f) => criarFontesPcmDeMidias(opcoes.registroMidias, projeto.sampleRate).obterPcm(f),
                    pinar: (f, dono) => criarFontesPcmDeMidias(opcoes.registroMidias, projeto.sampleRate).pinar(f, dono),
                    despinar: (f, dono) => criarFontesPcmDeMidias(opcoes.registroMidias, projeto.sampleRate).despinar(f, dono),
                },
                aoMudar: () => matriz.renderizarEnsaio(),
                aoTique: () => matriz.atualizarContagem(),
            })
            : null;
    signal.addEventListener('abort', () => ensaio?.descartar(), { once: true });

    /** @param {{ ok: boolean, comando?: any, erro?: { mensagem: string } }} plano @param {string} rotulo */
    function executar(plano, rotulo) {
        if (somenteLeitura()) {
            opcoes.mensagem('Projeto somente leitura: a composição não pode ser alterada.', true);
            return false;
        }
        if (!plano.ok) {
            opcoes.mensagem(/** @type {any} */ (plano).erro.mensagem, true);
            return false;
        }
        const r = opcoes.sessao.executar(plano.comando, rotulo);
        if (!r.ok) {
            opcoes.mensagem(r.erro.mensagem, true);
            return false;
        }
        opcoes.aoEditar(r.documento);
        return true;
    }

    const camadas = criarSecaoCamadas({
        host: slotCamadas,
        signal,
        executar,
        somenteLeitura,
        mensagem: opcoes.mensagem,
        decodificar: opcoes.decodificar,
        localizarFonte: opcoes.localizarFonte,
        obterProjeto: () => projeto,
        gerarId: opcoes.gerarId,
        nova: () => renderizar(),
    });

    const matriz = criarSecaoMatriz({
        host: slotMatriz, signal, executar, somenteLeitura, mensagem: opcoes.mensagem, obterProjeto: () => projeto,
        gerarId: opcoes.gerarId, nova: () => renderizar(), solo, ensaio,
    });

    const base = { signal, executar, somenteLeitura, mensagem: opcoes.mensagem, obterProjeto: () => projeto, gerarId: opcoes.gerarId, nova: () => renderizar() };
    const composicao = criarSecaoComposicao({ ...base, host: slotComposicao, obterSelecaoRegua: opcoes.obterSelecaoRegua });
    const transicoes = criarSecaoTransicoes({ ...base, host: slotTransicoes });
    const publicar = criarSecaoPublicar({
        host: slotPublicar, signal, somenteLeitura, mensagem: opcoes.mensagem, obterProjeto: () => projeto, decodificar: opcoes.decodificar,
        ...(opcoes.obterCatalogo ? { obterCatalogo: opcoes.obterCatalogo } : {}),
    });

    function renderizar() {
        raiz.textContent = '';
        const leitura = lerExtensaoAdaptativa(projeto);
        if (leitura.estado === 'futura') {
            const p = el('p', 'studio__ad-aviso', `A composição adaptativa é de uma versão futura (esquema ${leitura.envelope.schemaVersion}): somente leitura. Os dados foram preservados.`);
            p.dataset.studioAdaptativa = 'futura';
            raiz.appendChild(p);
        } else if (leitura.estado === 'invalida') {
            raiz.appendChild(el('p', 'studio__ad-aviso', 'A composição adaptativa tem problemas estruturais e não pode ser editada aqui:'));
            const ul = el('ul', 'studio__ad-lista');
            ul.dataset.studioAdaptativa = 'problemas-estruturais';
            for (const p of leitura.problemas) ul.appendChild(el('li', undefined, `${p.codigo} (${p.caminho}): ${p.mensagem}`));
            raiz.appendChild(ul);
        } else if (leitura.estado === 'ausente') {
            raiz.appendChild(el('p', 'studio__ad-dica', 'Este projeto ainda não tem composição adaptativa.'));
            const b = /** @type {HTMLButtonElement} */ (el('button', 'mc-botao-leve studio__ad-botao', 'Criar composição'));
            b.type = 'button';
            b.dataset.studioAdaptativa = 'criar-composicao';
            b.disabled = somenteLeitura();
            b.addEventListener('click', () => executar(criarComposicao(projeto, { gerarId: opcoes.gerarId }), 'criar composição'), { signal });
            raiz.appendChild(b);
        } else {
            const { publicacao } = validarComposicao(leitura.envelope.data, { projeto });
            raiz.appendChild(slotCamadas);
            camadas.renderizar(projeto, leitura.envelope.data, publicacao);
            raiz.appendChild(slotMatriz);
            matriz.renderizar(projeto, leitura.envelope.data, publicacao);
            raiz.appendChild(slotComposicao);
            composicao.renderizar(projeto, leitura.envelope.data);
            raiz.appendChild(slotTransicoes);
            transicoes.renderizar(projeto, leitura.envelope.data, publicacao);
            raiz.appendChild(slotPublicar);
            publicar.renderizar(leitura.envelope.data, publicacao);
        }
    }
    renderizar();

    return {
        /** @param {any} novo */
        atualizarProjeto(novo) {
            projeto = novo;
            renderizar();
        },
    };
}
