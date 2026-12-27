// @ts-check
// Seção "Estados" do painel adaptativo: grade estados x camadas com ganhos em dB, silêncio explícito, ordem, ícone,
// duplicar, remover (com confirmação) e ensaio. Cada edição de célula é um comando na sessão (um desfazer por célula).

import {
    criarEstado, definirEstadoInicial, definirGanho, definirIconeEstado, moverEstado, removerEstado, renomearEstado,
} from './edicao.mjs';
import { DB_MAXIMO, ICONES_ESTADO, dbParaLinear, formatarDb, interpretarDb } from './matriz-formato.mjs';

let contadorIds = 0;

const FRONTEIRAS_TEXTO = /** @type {Record<string, string>} */ ({
    'imediata-possivel': 'o quanto antes',
    'fallback-ciclo': 'na volta do loop (o marcador não passa mais)',
    'marcador-proximo-ciclo': 'no marcador, no próximo ciclo',
    'antecedencia-insuficiente': 'na fronteira seguinte (esta já está perto demais)',
    'atraso-agendador': 'na fronteira seguinte (o navegador atrasou)',
});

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
 * @param {{
 *   host: HTMLElement,
 *   signal: AbortSignal,
 *   executar: (plano: any, rotulo: string) => boolean,
 *   somenteLeitura: () => boolean,
 *   mensagem: (texto: string, erro?: boolean) => void,
 *   obterProjeto: () => any,
 *   gerarId?: (prefixo?: string) => string,
 *   nova: () => void,
 *   solo: Set<string>,
 *   ensaio: ReturnType<typeof import('./ensaio.js').criarEnsaioAdaptativo> | null,
 * }} ctx
 */
export function criarSecaoMatriz(ctx) {
    const { host, signal } = ctx;
    /** @type {{ id: string, dependencias: Array<{ descricao: string }> } | null} */
    let confirmando = null;

    /** @param {HTMLElement} pai @param {string} rotulo @param {string} acao @param {() => void} fn @param {boolean} [desabilitado] @param {string} [aria] */
    function botao(pai, rotulo, acao, fn, desabilitado = false, aria) {
        const b = /** @type {HTMLButtonElement} */ (el('button', 'mc-botao-leve studio__ad-botao', rotulo));
        b.type = 'button';
        b.dataset.studioAdaptativa = acao;
        b.disabled = desabilitado;
        if (aria) b.setAttribute('aria-label', aria);
        b.addEventListener('click', fn, { signal });
        pai.appendChild(b);
        return b;
    }

    /** @param {any} plano @param {string} rotulo */
    const aplicar = (plano, rotulo) => { if (!ctx.executar(plano, rotulo)) ctx.nova(); };

    /** Enter confirma pelo `change` nativo; Esc reverte o valor exibido. @param {HTMLInputElement} entrada @param {string} original */
    function reverterComEsc(entrada, original) {
        entrada.addEventListener('keydown', (e) => { if (/** @type {KeyboardEvent} */ (e).key === 'Escape') entrada.value = original; }, { signal });
    }

    function remover(/** @type {string} */ id, /** @type {boolean} */ confirmado) {
        const r = removerEstado(ctx.obterProjeto(), id, { confirmado });
        if (!r.ok && r.erro.codigo === 'DEPENDENCIAS') {
            confirmando = { id, dependencias: r.erro.dependencias ?? [] };
            ctx.nova();
            return;
        }
        confirmando = null;
        aplicar(r, 'remover estado');
    }

    async function ouvir(/** @type {string} */ stateId) {
        if (!ctx.ensaio) return;
        const projeto = ctx.obterProjeto();
        const r = await ctx.ensaio.tocarEstado(projeto, projeto.extensions.adaptativa.data, stateId, { solo: ctx.solo });
        if (!r.ok) ctx.mensagem(r.mensagem, true);
        renderizarEnsaio();
    }

    const slotEnsaio = el('div', 'studio__ad-bloco');
    /** @type {HTMLElement | null} */
    let contagem = null;

    /** Só este bloco acompanha o ensaio: refazer a seção inteira tiraria o foco de quem está editando. */
    function renderizarEnsaio() {
        slotEnsaio.textContent = '';
        contagem = null;
        if (!ctx.ensaio) return;
        const ensaio = ctx.ensaio;
        const { execucao, mensagem } = ensaio.estado();
        const dados = ctx.obterProjeto().extensions?.adaptativa?.data;
        const nome = (/** @type {string | null} */ id) => dados?.states.find((/** @type {any} */ s) => s.id === id)?.name ?? 'mistura';
        let texto = mensagem ?? 'Toque em Ouvir num estado para ensaiar a passagem.';
        if (execucao) {
            const { fase, estavel, transicao, pendente } = execucao;
            texto = transicao ? `${nome(transicao.de)} → ${nome(transicao.para)}` : `Ouvindo ${nome(estavel)}`;
            if (fase === 'pausado') texto += ', pausado';
            if (fase === 'encerrando') texto += ', encerrando';
            if (pendente) texto += `. Depois: ${nome(pendente.destino)}, ${FRONTEIRAS_TEXTO[pendente.fronteira.motivo] ?? 'na próxima fronteira'}`;
            if (mensagem) texto += `. ${mensagem}`;
        }
        const status = el('p', 'studio__ad-dica', texto);
        status.dataset.studioAdaptativa = 'status-ensaio';
        status.setAttribute('role', 'status');
        slotEnsaio.appendChild(status);
        if (!execucao) return;
        // Fora do `role=status`: o leitor de tela não deve anunciar cada décimo de segundo.
        contagem = el('p', 'studio__ad-dica');
        contagem.dataset.studioAdaptativa = 'contagem-ensaio';
        contagem.setAttribute('aria-hidden', 'true');
        slotEnsaio.appendChild(contagem);
        atualizarContagem();
        const linha = el('div', 'studio__ad-linha');
        const comandar = (/** @type {'agora' | 'cancelar' | 'pausar' | 'retomar' | 'encerrar'} */ c) => () => {
            const r = ensaio.comandar(c);
            if (!r.ok) ctx.mensagem(r.mensagem, true);
            renderizarEnsaio();
        };
        const pausado = execucao.fase === 'pausado';
        botao(linha, 'Trocar agora', 'ensaio-agora', comandar('agora'), !execucao.pendente);
        botao(linha, 'Cancelar troca', 'ensaio-cancelar', comandar('cancelar'), !execucao.pendente && execucao.fase !== 'encerrando');
        botao(linha, pausado ? 'Retomar' : 'Pausar', 'ensaio-pausar', comandar(pausado ? 'retomar' : 'pausar'));
        botao(linha, 'Encerrar', 'ensaio-encerrar', comandar('encerrar'), execucao.fase === 'encerrando');
        botao(linha, 'Parar ensaio', 'parar-ensaio', () => { ensaio.parar(); renderizarEnsaio(); });
        slotEnsaio.appendChild(linha);
    }

    /** Chamada a cada tique do ensaio. */
    function atualizarContagem() {
        const e = ctx.ensaio?.estado().execucao;
        if (!contagem || !e) return;
        const { ciclo, compasso, pulso } = e.posicao;
        const onde = compasso && pulso && compasso.indice >= 0 ? `ciclo ${ciclo}, compasso ${compasso.indice + 1}, tempo ${compasso.tempoNoCompasso + 1}` : `ciclo ${ciclo}`;
        const falta = e.pendente ? ` · troca em ${e.pendente.segundosRestantes.toFixed(1).replace('.', ',')} s` : '';
        contagem.textContent = onde + falta;
    }

    /** @param {HTMLElement} td @param {any} estado @param {any} camada */
    function celula(td, estado, camada) {
        const original = formatarDb(estado.gains[camada.id]);
        const silencio = !Object.hasOwn(estado.gains, camada.id);
        const ro = ctx.somenteLeitura();
        const rotulo = `Estado ${estado.name}, camada ${camada.name}, ganho em dB`;
        const entrada = /** @type {HTMLInputElement} */ (el('input', 'studio__ad-ganho'));
        entrada.type = 'number';
        entrada.step = '0.5';
        entrada.max = String(Math.floor(DB_MAXIMO * 10) / 10);
        entrada.value = original;
        entrada.placeholder = '—';
        entrada.disabled = ro;
        entrada.id = `studio-adaptativa-m${++contadorIds}`;
        entrada.dataset.studioAdaptativa = 'ganho';
        entrada.setAttribute('aria-label', rotulo);
        entrada.addEventListener('change', () => {
            const r = interpretarDb(entrada.value);
            if (!r.ok) { ctx.mensagem(r.mensagem, true); entrada.value = original; return; }
            if (!silencio && formatarDb(dbParaLinear(r.db)) === original) { entrada.value = original; return; }
            aplicar(definirGanho(ctx.obterProjeto(), estado.id, camada.id, r.linear), 'ganho da célula');
        }, { signal });
        reverterComEsc(entrada, original);
        td.appendChild(entrada);

        const mudo = /** @type {HTMLInputElement} */ (el('input'));
        mudo.type = 'checkbox';
        mudo.checked = silencio;
        mudo.disabled = ro;
        mudo.dataset.studioAdaptativa = 'silencio';
        mudo.setAttribute('aria-label', `Estado ${estado.name}, camada ${camada.name}, silêncio`);
        mudo.addEventListener('change', () => {
            aplicar(definirGanho(ctx.obterProjeto(), estado.id, camada.id, mudo.checked ? null : 1), mudo.checked ? 'silenciar célula' : 'ganho da célula');
        }, { signal });
        td.appendChild(mudo);
        td.appendChild(el('span', 'studio__ad-dica', ' mudo'));
    }

    /** @param {any} projeto @param {any} dados @param {any[]} problemas */
    function renderizar(projeto, dados, problemas) {
        host.textContent = '';
        const ro = ctx.somenteLeitura();
        const secao = el('section', 'studio__ad-corpo');
        secao.setAttribute('aria-label', 'Estados');
        secao.appendChild(el('h3', 'studio__ad-subtitulo mc-rot', 'Estados'));
        host.appendChild(secao);
        if (dados.layers.length === 0) secao.appendChild(el('p', 'studio__ad-dica', 'Adicione uma camada primeiro.'));

        const tabela = el('table', 'studio__ad-matriz');
        tabela.setAttribute('aria-label', 'Matriz de estados por camada (ganho em dB)');
        const cabeca = el('tr');
        cabeca.appendChild(el('th', undefined, 'Estado'));
        for (const c of dados.layers) {
            const th = el('th');
            th.appendChild(el('span', undefined, c.name));
            const solo = /** @type {HTMLInputElement} */ (el('input'));
            solo.type = 'checkbox';
            solo.checked = ctx.solo.has(c.id);
            solo.dataset.studioAdaptativa = 'solo';
            solo.setAttribute('aria-label', `Solo da camada ${c.name} (só no ensaio)`);
            solo.addEventListener('change', () => {
                if (solo.checked) ctx.solo.add(c.id); else ctx.solo.delete(c.id);
                ctx.ensaio?.atualizarSolo(ctx.solo);
            }, { signal });
            th.appendChild(solo);
            th.appendChild(el('span', 'studio__ad-dica', ' solo'));
            cabeca.appendChild(th);
        }
        tabela.appendChild(cabeca);

        dados.states.forEach((/** @type {any} */ e, /** @type {number} */ i) => {
            const tr = el('tr');
            tr.dataset.studioAdaptativa = `estado:${e.id}`;
            const cab = el('th');

            const inicial = /** @type {HTMLInputElement} */ (el('input'));
            inicial.type = 'radio';
            inicial.name = 'studio-adaptativa-inicial';
            inicial.checked = dados.initialStateId === e.id;
            inicial.disabled = ro;
            inicial.dataset.studioAdaptativa = 'inicial';
            inicial.setAttribute('aria-label', `Estado ${e.name} é o inicial`);
            inicial.addEventListener('change', () => aplicar(definirEstadoInicial(ctx.obterProjeto(), e.id), 'estado inicial'), { signal });
            cab.appendChild(inicial);

            const icone = /** @type {HTMLSelectElement} */ (el('select'));
            for (const ic of ICONES_ESTADO) { const o = /** @type {HTMLOptionElement} */ (el('option', undefined, ic.rotulo)); o.value = ic.valor; icone.appendChild(o); }
            icone.value = e.icon ?? '';
            icone.disabled = ro;
            icone.dataset.studioAdaptativa = 'icone';
            icone.setAttribute('aria-label', `Ícone do estado ${e.name}`);
            icone.addEventListener('change', () => aplicar(definirIconeEstado(ctx.obterProjeto(), e.id, icone.value || null), 'ícone do estado'), { signal });
            cab.appendChild(icone);

            const nome = /** @type {HTMLInputElement} */ (el('input'));
            nome.type = 'text';
            nome.value = e.name;
            nome.disabled = ro;
            nome.dataset.studioAdaptativa = 'nome-estado';
            nome.setAttribute('aria-label', `Nome do estado ${e.name}`);
            nome.addEventListener('change', () => aplicar(renomearEstado(ctx.obterProjeto(), e.id, nome.value), 'renomear estado'), { signal });
            reverterComEsc(nome, e.name);
            cab.appendChild(nome);

            botao(cab, '↑', 'subir', () => aplicar(moverEstado(ctx.obterProjeto(), e.id, i - 1), 'mover estado'), ro || i === 0, `Subir o estado ${e.name}`);
            botao(cab, '↓', 'descer', () => aplicar(moverEstado(ctx.obterProjeto(), e.id, i + 1), 'mover estado'), ro || i === dados.states.length - 1, `Descer o estado ${e.name}`);
            botao(cab, 'Duplicar', 'duplicar', () => aplicar(criarEstado(ctx.obterProjeto(), { name: `${e.name} (cópia)`, icon: e.icon, copiarDe: e.id, gerarId: ctx.gerarId }), 'duplicar estado'), ro, `Duplicar o estado ${e.name}`);
            botao(cab, 'Remover', 'remover-estado', () => remover(e.id, false), ro, `Remover o estado ${e.name}`);
            botao(cab, 'Ouvir', 'ouvir', () => { void ouvir(e.id); }, !ctx.ensaio, `Ouvir o estado ${e.name}`);
            tr.appendChild(cab);
            for (const c of dados.layers) {
                const td = el('td');
                celula(td, e, c);
                tr.appendChild(td);
            }
            tabela.appendChild(tr);
        });
        secao.appendChild(tabela);

        // Problemas de publicação ligados aos estados.
        dados.states.forEach((/** @type {any} */ e, /** @type {number} */ i) => {
            for (const p of problemas.filter((x) => x.caminho.startsWith(`extensions.adaptativa.data.states[${i}]`))) {
                const a = el('p', 'studio__ad-aviso', `${e.name}: ${p.mensagem}`);
                a.dataset.codigo = p.codigo;
                a.dataset.studioAdaptativa = 'problema-estado';
                secao.appendChild(a);
            }
        });
        for (const p of problemas.filter((x) => x.codigo === 'ESTADO_INICIAL_AUSENTE')) {
            const a = el('p', 'studio__ad-aviso', p.mensagem);
            a.dataset.codigo = p.codigo;
            a.dataset.studioAdaptativa = 'problema-estado';
            secao.appendChild(a);
        }

        const pendente = confirmando;
        const alvo = pendente ? dados.states.find((/** @type {any} */ s) => s.id === pendente.id) : null;
        if (pendente && alvo) {
            const caixa = el('div', 'studio__ad-confirmacao');
            caixa.setAttribute('role', 'alertdialog');
            caixa.dataset.studioAdaptativa = 'confirmacao-estado';
            caixa.appendChild(el('p', 'studio__ad-aviso', `Remover "${alvo.name}" também limpa ${pendente.dependencias.length} referência(s):`));
            const ul = el('ul');
            for (const d of pendente.dependencias) ul.appendChild(el('li', undefined, d.descricao));
            caixa.appendChild(ul);
            botao(caixa, 'Confirmar remoção', 'confirmar-remocao-estado', () => remover(pendente.id, true), ro);
            botao(caixa, 'Cancelar', 'cancelar-remocao-estado', () => { confirmando = null; ctx.nova(); });
            secao.appendChild(caixa);
        }

        const rodape = el('div', 'studio__ad-linha');
        botao(rodape, 'Adicionar estado', 'adicionar-estado', () => aplicar(criarEstado(ctx.obterProjeto(), { name: `Estado ${dados.states.length + 1}`, gerarId: ctx.gerarId }), 'adicionar estado'), ro);
        secao.appendChild(rodape);
        secao.appendChild(slotEnsaio);
        renderizarEnsaio();
    }

    return { renderizar, renderizarEnsaio, atualizarContagem };
}
