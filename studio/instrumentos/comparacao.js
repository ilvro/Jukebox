// @ts-check
// Painel "Stems sincronizados" (IN03b): importar stems, escolher referência, nomear papéis, deslocar por quadro
// ou marcador, solo/mudo privados, medir atraso/deriva e aceitar como sincronizado. Adaptador de UI: toda
// decisão está em `comparacao.mjs`; toda edição passa pela sessão (uma entrada de histórico por ação).
// Solo e mudo são monitoração: vivem em conjuntos fora do documento (o mudo entra no plano da escuta como
// `mudoPrivado`, igual ao solo) e nunca viram comando nem são salvos.

import { lerExtensaoInstrumentos } from './documento.mjs';
import {
    PAPEIS_MUSICAIS,
    aceitarComoSincronizado,
    localizarClipesDoMembro,
    medirMembroNoGrupo,
    planejarAceitacao,
    planejarDefinirOrigem,
    planejarDeslocamentoMembro,
    planejarImportacaoStems,
    planejarPapelMembro,
    planejarRemocaoMembro,
} from './comparacao.mjs';

/**
 * @typedef {Object} OpcoesPainelStems
 * @property {HTMLElement} host
 * @property {import('../projeto.mjs').ProjetoStudioV1} projeto
 * @property {ReturnType<typeof import('../gestos.mjs').criarSessaoEdicao> | null} sessao
 * @property {() => boolean} editavel
 * @property {{ ids: Set<string>, aoMudar: () => void }} solo Solo de monitoração (fora do documento).
 * @property {{ ids: Set<string>, aoMudar: () => void }} mudo Mudo de monitoração (fora do documento).
 * @property {(arquivo: File, signal: AbortSignal) => Promise<{ hash: string, nome: string, mimeType: string }>} registrarArquivo Registro com as guardas ST03.
 * @property {(hash: string, taxa: number, signal: AbortSignal) => Promise<{ originalSampleRate: number, channels: number, originalFrames: number, canais: Float32Array[] }>} prepararStem Decodifica sob o orçamento ST03 e devolve o PCM na taxa do projeto.
 * @property {(texto: string, erro?: boolean) => void} mensagem
 * @property {(documento: import('../projeto.mjs').ProjetoStudioV1) => void} aoEditar
 * @property {AbortSignal} signal
 */

/**
 * @param {string} tag
 * @param {string} [classe]
 * @param {string} [texto]
 * @returns {HTMLElement}
 */
function el(tag, classe, texto) {
    const e = document.createElement(tag);
    if (classe) e.className = classe;
    if (texto !== undefined) e.textContent = texto;
    return e;
}

let contadorIds = 0;

/**
 * @param {OpcoesPainelStems} opcoes
 */
export function montarPainelStems(opcoes) {
    const { host, signal } = opcoes;
    let projeto = opcoes.projeto;
    let destruido = false;
    let ocupado = false;
    /** @type {Array<{ chave: string, hash: string, nome: string, mimeType: string, originalSampleRate: number, channels: number, originalFrames: number, papel: string, frames: number, marcadorId: string }>} */
    let preparados = [];
    let referencia = '';
    /** Medições da sessão (não persistem): grupoId -> sourceId -> medição. @type {Map<string, Record<string, any>>} */
    const medicoes = new Map();
    const somenteLeitura = () => !opcoes.sessao || !opcoes.editavel();

    const raiz = el('section', 'studio__stems');
    raiz.dataset.studioStems = 'raiz';
    raiz.setAttribute('aria-label', 'Stems sincronizados');
    host.appendChild(raiz);

    /**
     * @param {{ ok: true, comando: Record<string, any> } | { ok: false, erro: { mensagem: string } }} plano
     * @param {string} rotulo
     */
    function executar(plano, rotulo) {
        if (somenteLeitura() || !opcoes.sessao) {
            opcoes.mensagem('Projeto somente leitura: os stems não podem ser alterados.', true);
            return false;
        }
        if (!plano.ok) {
            opcoes.mensagem(plano.erro.mensagem, true);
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

    /**
     * @param {HTMLElement} pai
     * @param {string} rotulo
     * @param {string} acao
     * @param {() => void} fn
     * @param {{ desabilitado?: boolean, motivo?: string }} [extra]
     */
    function botao(pai, rotulo, acao, fn, extra = {}) {
        const b = /** @type {HTMLButtonElement} */ (el('button', 'mc-botao-leve studio__stems-botao', rotulo));
        b.type = 'button';
        b.dataset.studioStems = acao;
        b.disabled = Boolean(extra.desabilitado);
        if (extra.motivo) b.title = extra.motivo;
        b.addEventListener('click', fn, { signal });
        pai.appendChild(b);
        return b;
    }

    /**
     * @param {HTMLElement} pai
     * @param {string} rotulo
     * @param {HTMLInputElement | HTMLSelectElement} controle
     */
    function campo(pai, rotulo, controle) {
        const id = `studio-stems-${++contadorIds}`;
        controle.id = id;
        const l = /** @type {HTMLLabelElement} */ (el('label', 'studio__stems-campo', rotulo));
        l.htmlFor = id;
        l.appendChild(controle);
        pai.appendChild(l);
        return controle;
    }

    /** @param {string} valor @param {string} aria */
    function entradaNumero(valor, aria) {
        const i = /** @type {HTMLInputElement} */ (el('input', 'studio__stems-numero'));
        i.type = 'number';
        i.step = '1';
        i.value = valor;
        i.setAttribute('aria-label', aria);
        return i;
    }

    /** @param {string} valor */
    function seletorMarcador(valor) {
        const s = /** @type {HTMLSelectElement} */ (el('select', 'studio__stems-marcador'));
        s.appendChild(new Option('Sem marcador', ''));
        for (const m of projeto.markers) s.appendChild(new Option(`${m.name || m.id} (quadro ${m.frame})`, m.id));
        s.value = valor;
        return s;
    }

    // --- Importação -------------------------------------------------------------------------------------------

    async function aoEscolherArquivos(/** @type {FileList | null} */ arquivos) {
        if (!arquivos || arquivos.length === 0 || ocupado) return;
        const lista = [...arquivos];
        ocupado = true;
        renderizar();
        try {
            for (const arquivo of lista) {
                try {
                    const reg = await opcoes.registrarArquivo(arquivo, signal);
                    const pcm = await opcoes.prepararStem(reg.hash, projeto.sampleRate, signal);
                    if (destruido) return;
                    if (preparados.some((p) => p.hash === reg.hash)) {
                        opcoes.mensagem(`"${reg.nome}" já está na lista.`, true);
                        continue;
                    }
                    preparados.push({ chave: reg.hash, hash: reg.hash, nome: reg.nome, mimeType: reg.mimeType, originalSampleRate: pcm.originalSampleRate, channels: pcm.channels, originalFrames: pcm.originalFrames, papel: PAPEIS_MUSICAIS[preparados.length % PAPEIS_MUSICAIS.length], frames: 0, marcadorId: '' });
                    if (!referencia) referencia = reg.hash;
                } catch (erro) {
                    opcoes.mensagem(`Não foi possível preparar "${arquivo.name}": ${erro instanceof Error ? erro.message : String(erro)}`, true);
                }
            }
        } finally {
            ocupado = false;
            if (!destruido) renderizar();
        }
    }

    function renderizarImportacao() {
        const bloco = el('div', 'studio__stems-importar');
        bloco.appendChild(el('h3', 'studio__stems-titulo mc-rot', 'Importar stems'));
        const entrada = /** @type {HTMLInputElement} */ (el('input'));
        entrada.type = 'file';
        entrada.multiple = true;
        entrada.accept = 'audio/wav,audio/x-wav,audio/mpeg,.wav,.mp3';
        entrada.hidden = true;
        entrada.dataset.studioStems = 'arquivos';
        entrada.addEventListener('change', () => { void aoEscolherArquivos(entrada.files); entrada.value = ''; }, { signal });
        bloco.appendChild(entrada);
        botao(bloco, 'Adicionar arquivos…', 'adicionar', () => entrada.click(), { desabilitado: somenteLeitura() || ocupado });
        if (ocupado) bloco.appendChild(el('p', 'studio__stems-dica', 'Preparando arquivos (decodificação sob o orçamento de memória)…'));

        if (preparados.length > 0) {
            const lista = el('ul', 'studio__stems-lista');
            lista.setAttribute('aria-label', 'Stems a importar');
            for (const p of preparados) {
                const li = el('li', 'studio__stems-item');
                li.appendChild(el('span', 'studio__stems-nome', `${p.nome} · ${p.originalSampleRate} Hz · ${p.originalFrames} quadros`));
                const radio = /** @type {HTMLInputElement} */ (el('input'));
                radio.type = 'radio';
                radio.name = 'studio-stems-referencia';
                radio.checked = referencia === p.chave;
                radio.addEventListener('change', () => { referencia = p.chave; }, { signal });
                campo(li, 'Referência', radio);
                const papel = /** @type {HTMLInputElement} */ (el('input'));
                papel.type = 'text';
                papel.value = p.papel;
                papel.setAttribute('list', 'studio-stems-papeis');
                papel.addEventListener('change', () => { p.papel = papel.value; }, { signal });
                campo(li, 'Papel musical', papel);
                const q = entradaNumero(String(p.frames), `Deslocamento em quadros de ${p.nome}`);
                q.addEventListener('change', () => { p.frames = Number(q.value); }, { signal });
                campo(li, 'Deslocamento (quadros)', q);
                const m = seletorMarcador(p.marcadorId);
                m.addEventListener('change', () => { p.marcadorId = m.value; }, { signal });
                campo(li, 'Ou iniciar no marcador', m);
                botao(li, 'Descartar', 'descartar', () => {
                    preparados = preparados.filter((x) => x !== p);
                    if (referencia === p.chave) referencia = preparados[0]?.chave ?? '';
                    renderizar();
                });
                lista.appendChild(li);
            }
            const dl = el('datalist');
            dl.id = 'studio-stems-papeis';
            for (const papel of PAPEIS_MUSICAIS) dl.appendChild(new Option(papel));
            bloco.append(lista, dl);
            botao(bloco, 'Importar como grupo sincronizado', 'importar', () => {
                const plano = planejarImportacaoStems(projeto, {
                    referencia,
                    nome: 'Stems sincronizados',
                    stems: preparados.map((p) => ({ ...p, deslocamento: p.marcadorId ? { marcadorId: p.marcadorId } : { frames: Number.isFinite(p.frames) ? Math.trunc(p.frames) : 0 } })),
                });
                if (executar(plano, 'Importar stems')) {
                    preparados = [];
                    referencia = '';
                    opcoes.mensagem('Grupo de stems importado: desfazer remove todas as pistas de uma vez.');
                }
            }, { desabilitado: somenteLeitura() || ocupado || !referencia });
        }
        return bloco;
    }

    // --- Grupos existentes ------------------------------------------------------------------------------------

    /** @param {import('./documento.mjs').Grupo} grupo */
    async function medirGrupo(grupo) {
        if (ocupado) return;
        ocupado = true;
        renderizar();
        try {
            /** @type {Map<string, Float32Array[]>} */
            const pcm = new Map();
            for (const m of grupo.members) {
                const fonte = projeto.sources.find((f) => f.id === m.sourceId);
                if (!fonte) throw new Error(`Fonte "${m.sourceId}" ausente do projeto.`);
                pcm.set(m.sourceId, (await opcoes.prepararStem(fonte.hash, projeto.sampleRate, signal)).canais);
            }
            /** @type {Record<string, any>} */
            const resultado = {};
            for (const m of grupo.members) {
                if (m.sourceId === grupo.originSourceId) continue;
                const r = medirMembroNoGrupo(grupo, m.sourceId, pcm);
                if (r.ok) resultado[m.sourceId] = r;
            }
            medicoes.set(grupo.id, resultado);
            opcoes.mensagem('Atraso medido no início e no fim. Nada foi corrigido automaticamente.');
        } catch (erro) {
            opcoes.mensagem(`Não foi possível medir: ${erro instanceof Error ? erro.message : String(erro)}`, true);
        } finally {
            ocupado = false;
            if (!destruido) renderizar();
        }
    }

    /** @param {Set<string>} conjunto @param {string[]} ids @param {boolean} ligado */
    function alternarConjunto(conjunto, ids, ligado) {
        for (const id of ids) {
            if (ligado) conjunto.add(id);
            else conjunto.delete(id);
        }
    }

    /** @param {import('./documento.mjs').Grupo} grupo */
    function renderizarGrupo(grupo) {
        const bloco = el('div', 'studio__stems-grupo');
        bloco.dataset.studioStemsGrupo = grupo.id;
        bloco.appendChild(el('h3', 'studio__stems-titulo mc-rot', `${grupo.name ?? 'Grupo'} · ${grupo.lengthFrames} quadros`));
        const med = medicoes.get(grupo.id) ?? {};
        const lista = el('ul', 'studio__stems-lista');
        lista.setAttribute('aria-label', `Membros de ${grupo.name ?? 'grupo'}`);
        for (const m of grupo.members) {
            const fonte = projeto.sources.find((f) => f.id === m.sourceId);
            const { clipes } = localizarClipesDoMembro(projeto, grupo, m.sourceId);
            const pistas = [...new Set(clipes.map((/** @type {any} */ c) => c.trackId))];
            const ehOrigem = m.sourceId === grupo.originSourceId;
            const li = el('li', 'studio__stems-item');
            li.dataset.studioStemsMembro = m.sourceId;
            li.appendChild(el('span', 'studio__stems-nome', `${fonte?.name ?? m.sourceId}${ehOrigem ? ' (referência)' : ''} · início em ${m.offsetFrames}`));

            const papel = /** @type {HTMLInputElement} */ (el('input'));
            papel.type = 'text';
            papel.value = m.role;
            papel.disabled = somenteLeitura();
            papel.setAttribute('list', 'studio-stems-papeis');
            papel.addEventListener('change', () => executar(planejarPapelMembro(projeto, grupo.id, m.sourceId, papel.value), 'Papel do stem'), { signal });
            campo(li, 'Papel musical', papel);

            const delta = entradaNumero('0', `Deslocar ${fonte?.name ?? m.sourceId} por quadros (com sinal)`);
            delta.disabled = somenteLeitura();
            campo(li, 'Deslocar (quadros)', delta);
            botao(li, 'Aplicar', 'deslocar', () => executar(planejarDeslocamentoMembro(projeto, grupo.id, m.sourceId, Math.trunc(Number(delta.value))), 'Deslocar stem'), { desabilitado: somenteLeitura() });
            const marc = seletorMarcador('');
            marc.disabled = somenteLeitura();
            campo(li, 'Mover para o marcador', marc);
            botao(li, 'Mover', 'ao-marcador', () => {
                const marcador = projeto.markers.find((k) => k.id === marc.value);
                const inicio = clipes[0]?.startFrame;
                if (!marcador || inicio === undefined) { opcoes.mensagem('Escolha um marcador do projeto.', true); return; }
                executar(planejarDeslocamentoMembro(projeto, grupo.id, m.sourceId, marcador.frame - inicio), 'Mover stem ao marcador');
            }, { desabilitado: somenteLeitura() });

            const solo = /** @type {HTMLInputElement} */ (el('input'));
            solo.type = 'checkbox';
            solo.checked = pistas.length > 0 && pistas.every((id) => opcoes.solo.ids.has(id));
            solo.addEventListener('change', () => { alternarConjunto(opcoes.solo.ids, pistas, solo.checked); opcoes.solo.aoMudar(); }, { signal });
            campo(li, 'Solo (só para ouvir)', solo);
            const mudo = /** @type {HTMLInputElement} */ (el('input'));
            mudo.type = 'checkbox';
            mudo.checked = pistas.length > 0 && pistas.every((id) => opcoes.mudo.ids.has(id));
            mudo.addEventListener('change', () => { alternarConjunto(opcoes.mudo.ids, pistas, mudo.checked); opcoes.mudo.aoMudar(); }, { signal });
            campo(li, 'Mudo (só para ouvir)', mudo);

            if (!ehOrigem) botao(li, 'Tornar referência', 'referencia', () => executar(planejarDefinirOrigem(projeto, grupo.id, m.sourceId), 'Referência do grupo'), { desabilitado: somenteLeitura() });
            botao(li, 'Remover do grupo', 'remover', () => executar(planejarRemocaoMembro(projeto, grupo.id, m.sourceId), 'Remover stem'), {
                desabilitado: somenteLeitura() || ehOrigem || grupo.members.length < 2,
                motivo: ehOrigem ? 'Escolha outra referência antes de remover esta.' : undefined,
            });

            const r = med[m.sourceId];
            if (r) {
                const d = r.deriva;
                const txt = d.derivaFrames === null
                    ? 'Medição incompleta: sem pico claro no início ou no fim.'
                    : `Atraso início ${r.atrasoInicio}, fim ${r.atrasoFim}: deriva de ${d.derivaFrames} quadros (${d.excede ? 'acima' : 'dentro'} da tolerância de ${d.tolerancia}).`;
                const p = el('p', d.excede || d.derivaFrames === null ? 'studio__stems-deriva studio__stems-deriva--alerta' : 'studio__stems-deriva', txt);
                li.appendChild(p);
            }
            lista.appendChild(li);
        }
        bloco.appendChild(lista);

        const acoes = el('div', 'studio__stems-acoes');
        botao(acoes, 'Medir atraso (início e fim)', 'medir', () => { void medirGrupo(grupo); }, { desabilitado: ocupado || grupo.members.length < 2 });
        const decisao = aceitarComoSincronizado(grupo, Object.fromEntries(Object.entries(med).map(([id, r]) => [id, { atrasoInicio: r.atrasoInicio, atrasoFim: r.atrasoFim }])));
        const aceito = Boolean(grupo.acceptance);
        const motivoId = `studio-stems-motivo-${++contadorIds}`;
        const motivo = aceito
            ? `Aceito como sincronizado (tolerância de ${grupo.acceptance?.toleranceFrames} quadros). Deslocar um stem remove a aceitação.`
            : (decisao.ok ? 'Medição dentro da tolerância: pode aceitar.' : decisao.erro.mensagem);
        const b = botao(acoes, 'Aceitar como sincronizado', 'aceitar', () => {
            const plano = planejarAceitacao(projeto, grupo.id, Object.fromEntries(Object.entries(med).map(([id, r]) => [id, { atrasoInicio: r.atrasoInicio, atrasoFim: r.atrasoFim }])));
            if (executar(plano, 'Aceitar sincronia')) opcoes.mensagem('Grupo aceito como sincronizado.');
        }, { desabilitado: somenteLeitura() || aceito || !decisao.ok, motivo });
        b.setAttribute('aria-describedby', motivoId);
        const p = el('p', 'studio__stems-motivo', motivo);
        p.id = motivoId;
        bloco.append(acoes, p);
        return bloco;
    }

    function renderizar() {
        if (destruido) return;
        raiz.textContent = '';
        raiz.appendChild(el('h2', 'studio__stems-cabecalho mc-rot', 'Stems sincronizados'));
        if (somenteLeitura()) raiz.appendChild(el('p', 'studio__stems-dica', 'Somente leitura: é possível ouvir (solo e mudo), mas não importar nem alterar.'));
        const leitura = lerExtensaoInstrumentos(projeto);
        if (leitura.estado === 'futura' || leitura.estado === 'invalida') {
            raiz.appendChild(el('p', 'studio__stems-dica', leitura.estado === 'futura' ? 'A extensão de instrumentos é de uma versão futura: somente leitura.' : `A extensão de instrumentos está inválida: ${leitura.problemas[0].mensagem}`));
            return;
        }
        raiz.appendChild(renderizarImportacao());
        const grupos = leitura.estado === 'suportada' ? leitura.dados.groups.filter((g) => g.studioGroupId) : [];
        for (const g of grupos) raiz.appendChild(renderizarGrupo(g));
    }

    function destruir() {
        destruido = true;
        raiz.remove();
    }
    signal.addEventListener('abort', destruir, { once: true });
    renderizar();

    return {
        /** @param {import('../projeto.mjs').ProjetoStudioV1} novo */
        atualizarProjeto(novo) {
            projeto = novo;
            const trilhas = new Set(novo.tracks.map((p) => p.id));
            for (const conjunto of [opcoes.solo.ids, opcoes.mudo.ids]) for (const id of [...conjunto]) if (!trilhas.has(id)) conjunto.delete(id);
            renderizar();
        },
        destruir,
    };
}
