// @ts-check
// Painel "Interpretação" do piano roll (IN12 na UI).
// Aberto, mostra a prévia da transformação escolhida sobre as notas atuais (o piano roll a desenha: posição
// original em contorno fantasma, removidas riscadas, acordes marcados, pedal na faixa de baixo), sem tocar o
// documento. A lista textual traz removidas, limitadas e avisos. "Aplicar" grava UMA entrada de histórico pela
// sessão; "Cancelar" (ou Esc no painel) fecha e descarta a prévia. Com notas selecionadas, atua só nelas.
// No perfil monofônico, "Criar cópia com voz principal" cria uma revisão manual e preserva a partitura atual.

import { botao, caixa, el, novoIdDom, rotulado } from './piano-roll-dom.js';
import { TRANSFORMACOES_INTERPRETACAO, calcularInterpretacao, mapaDoMidiOriginal, parametrosPadraoInterpretacao } from './piano-roll-interpretacao.mjs';

/**
 * @typedef {import('./piano-roll-interpretacao.mjs').CalculoInterpretacao} CalculoInterpretacao
 * @typedef {import('./piano-roll-interpretacao.mjs').ContextoInterpretacao} ContextoInterpretacao
 * @typedef {import('./piano-roll-interpretacao.mjs').TipoInterpretacao} TipoInterpretacao
 * @typedef {{
 *   host: HTMLElement,
 *   signal: AbortSignal,
 *   obterContexto: () => { chave: unknown[], contexto: ContextoInterpretacao, bruta: boolean } | null,
 *   podeEditar: () => boolean,
 *   aoMudar: () => void,
 *   aplicar: (calculo: Extract<CalculoInterpretacao, { ok: true }>, rotulo: string) => boolean,
 *   criarCopia: (calculo: Extract<CalculoInterpretacao, { ok: true }>) => boolean,
 * }} OpcoesPainelInterpretacao
 */

const MAX_LINHAS = 40;

/** @param {OpcoesPainelInterpretacao} opcoes */
export function montarPainelInterpretacao(opcoes) {
    const { host, signal } = opcoes;
    /** @type {TipoInterpretacao} */
    let tipo = 'quantizar';
    const params = parametrosPadraoInterpretacao();
    let versaoParams = 0;
    /** @type {{ chave: unknown[], calculo: CalculoInterpretacao | null } | null} */
    let memo = null;

    const raiz = el('details', 'studio__pr-interp');
    raiz.dataset.studioPr = 'interp';
    const resumo = el('summary', 'studio__pr-interp-resumo');
    resumo.append(el('span', 'studio__pr-interp-titulo', 'Interpretação'), el('span', 'studio__pr-resumo-info', 'quantizar, legato, pedal, dinâmica, monofonia (com prévia)'));
    const corpo = el('div', 'studio__pr-interp-corpo');
    raiz.append(resumo, corpo);
    host.appendChild(raiz);

    const selTipo = el('select', 'studio__pr-input');
    selTipo.dataset.studioPr = 'interp-tipo';
    for (const t of TRANSFORMACOES_INTERPRETACAO) selTipo.appendChild(new Option(t.rotulo, t.id));
    const escopo = el('span', 'studio__pr-interp-escopo');
    escopo.dataset.studioPr = 'interp-escopo';
    const dica = el('p', 'studio__pr-interp-dica');
    const linhaTopo = el('div', 'studio__pr-barra studio__pr-interp-topo');
    linhaTopo.append(rotulado('Transformação', selTipo), escopo);

    // ---------- campos ----------
    /** @type {Record<string, HTMLInputElement | HTMLSelectElement>} */
    const campos = {};
    /** @param {string} nome @param {string} dicaCampo @param {string} [modo] */
    const texto = (nome, dicaCampo, modo = 'decimal') => {
        const i = el('input', 'studio__pr-input studio__pr-input--num');
        i.type = 'text';
        i.inputMode = modo;
        i.autocomplete = 'off';
        i.title = dicaCampo;
        i.dataset.studioPrInterp = nome;
        i.value = String(params[nome] ?? '');
        campos[nome] = i;
        return i;
    };
    /** @param {string} nome @param {Array<[string, string]>} itens */
    const escolha = (nome, itens) => {
        const s = el('select', 'studio__pr-input');
        s.dataset.studioPrInterp = nome;
        for (const [v, r] of itens) s.appendChild(new Option(r, v));
        s.value = String(params[nome]);
        campos[nome] = s;
        return s;
    };
    const forca = el('input', 'studio__pr-interp-forca');
    forca.type = 'range';
    forca.min = '0';
    forca.max = '1';
    forca.step = '0.05';
    forca.value = String(params.forca);
    forca.dataset.studioPrInterp = 'forca';
    campos.forca = forca;
    const forcaValor = el('output', 'studio__pr-interp-valor', '100%');
    const rotForca = rotulado('Força', forca);
    rotForca.append(forcaValor);
    const { l: rotRemoverPedal, c: chkRemoverPedal } = caixa('interp-remover-pedal', 'Também remover o pedal (só sem seleção)');
    chkRemoverPedal.dataset.studioPrInterp = 'removerPedal';

    /** @type {Record<TipoInterpretacao, HTMLElement>} */
    const grupos = /** @type {any} */ ({});
    /** @param {TipoInterpretacao} t @param {...HTMLElement} filhos */
    const grupo = (t, ...filhos) => {
        const g = el('div', 'studio__pr-barra studio__pr-interp-campos');
        g.dataset.studioPrInterpGrupo = t;
        g.append(...filhos);
        grupos[t] = g;
        return g;
    };
    const selGradeTipo = escolha('gradeTipo', [['tempo', 'Em tempo'], ['midi', 'Batidas do MIDI original']]);
    const rotGrade = rotulado('Grade', texto('grade', 'Passo da grade: quadros, segundos (0.125s) ou ms (125ms)'));
    const rotSubdivisao = rotulado('Subdivisão da semínima', escolha('subdivisao', [['1', '1 (semínima)'], ['2', '2 (colcheia)'], ['3', '3 (tercina)'], ['4', '4 (semicolcheia)'], ['6', '6'], ['8', '8 (fusa)']]));
    grupo('quantizar', rotulado('Grade', selGradeTipo), rotGrade, rotSubdivisao, rotForca,
        rotulado('Quantizar', escolha('modo', [['inicio', 'Início (move a nota)'], ['fim', 'Só o fim'], ['ambos', 'Início e fim']])));
    grupo('curtas', rotulado('Limiar (menor que)', texto('limiar', 'Notas com duração menor que isto são removidas: quadros, s ou ms')));
    grupo('legato',
        rotulado('Intervalo (gap)', texto('gap', 'Distância deixada antes da próxima nota: quadros, s ou ms')),
        rotulado('Voz', escolha('voz', [['canal', 'Por canal'], ['canal-altura', 'Por canal e altura']])),
        rotulado('Extensão máxima', texto('maxExtensao', 'Vazio = sem limite; pausas maiores ficam como estão')));
    grupo('gerar-pedal',
        rotulado('Canal', texto('canal', 'Canal MIDI 0-15', 'numeric')),
        rotulado('Janela', texto('periodo', 'Duração de cada janela de pedal: quadros, s ou ms')),
        rotulado('Soltar antes', texto('liberar', 'Quanto antes do fim da janela o pedal sobe')));
    grupo('remover-pedal', rotulado('Canal (vazio = todos)', texto('canalRemover', 'Canal MIDI 0-15; vazio = todos', 'numeric')),
        el('span', 'studio__pr-interp-nota', 'Faixa: a seleção da régua, se houver; senão a partitura inteira.'));
    grupo('achatar-pedal', rotRemoverPedal);
    grupo('dinamica',
        rotulado('Razão', texto('razao', '1 = neutro; < 1 comprime, > 1 expande em torno do centro')),
        rotulado('Centro', texto('centro', 'Velocidade em torno da qual comprimir/expandir', 'numeric')),
        rotulado('Escala', texto('escala', 'Multiplica a velocidade (1 = neutro)')),
        rotulado('Offset', texto('offset', 'Soma à velocidade (0 = neutro)')),
        rotulado('Fora de 1–127', escolha('limite', [['recusar', 'Recusar (listar as notas)'], ['clamp', 'Limitar e listar']])));
    grupo('monofonia',
        rotulado('Voz principal', escolha('criterio', [['aguda', 'A mais aguda'], ['grave', 'A mais grave'], ['forte', 'A mais forte']])),
        rotulado('Acordes', escolha('vozMono', [['canal', 'Por canal'], ['global', 'Entre canais']])),
        rotulado('Tolerância', texto('tolerancia', 'Sobreposições até isto não contam como acorde: quadros, s ou ms')));

    const saida = el('div', 'studio__pr-interp-saida');
    const resumoSaida = el('p', 'studio__pr-interp-sumario');
    resumoSaida.dataset.studioPr = 'interp-resumo';
    resumoSaida.setAttribute('role', 'status');
    resumoSaida.setAttribute('aria-live', 'polite');
    const erro = el('p', 'studio__pr-form-erro');
    erro.dataset.studioPr = 'interp-erro';
    erro.setAttribute('role', 'alert');
    erro.id = novoIdDom('studio-pr-interp-erro');
    const lista = el('ul', 'studio__pr-interp-lista');
    lista.dataset.studioPr = 'interp-lista';
    lista.setAttribute('aria-label', 'Notas removidas, limitadas e avisos');
    saida.append(resumoSaida, erro, lista);

    const btnAplicar = botao('Aplicar', 'interp-aplicar', 'Gravar a transformação (uma entrada de desfazer)');
    btnAplicar.classList.add('studio__pr-btn--primario');
    const btnCopia = botao('Criar cópia com voz principal', 'interp-copia', 'Cria uma revisão manual só com a voz principal e preserva esta partitura');
    const btnCancelar = botao('Cancelar', 'interp-cancelar', 'Descartar a prévia e fechar (Esc)');
    const acoes = el('div', 'studio__pr-barra studio__pr-interp-acoes');
    acoes.append(btnAplicar, btnCopia, btnCancelar);

    corpo.append(linhaTopo, dica, ...Object.values(grupos), saida, acoes);

    // ---------- cálculo (memorizado pelas entradas) ----------

    /** @returns {CalculoInterpretacao | null} */
    function calculo() {
        if (!raiz.open) return null;
        const c = opcoes.obterContexto();
        if (!c) return null;
        const chave = [...c.chave, tipo, versaoParams];
        if (memo && memo.chave.length === chave.length && memo.chave.every((v, i) => v === chave[i])) return memo.calculo;
        const calc = calcularInterpretacao(tipo, params, c.contexto);
        memo = { chave, calculo: calc };
        renderizar(calc, c);
        return calc;
    }

    /**
     * @param {CalculoInterpretacao} calc
     * @param {{ contexto: ContextoInterpretacao, bruta: boolean }} c
     */
    function renderizar(calc, c) {
        const { contexto } = c;
        const n = contexto.ids ? contexto.ids.length : contexto.notas.length;
        escopo.textContent = tipo === 'remover-pedal'
            ? (contexto.selecaoRegua ? 'Atua na seleção da régua.' : 'Atua na partitura inteira.')
            : contexto.ids ? `Atua nas ${n} notas selecionadas.` : `Atua em todas as ${n} notas.`;
        if (contexto.ids?.length === 1 && tipo !== 'remover-pedal') escopo.textContent = 'Atua na nota selecionada.';
        const temMapa = Boolean(mapaDoMidiOriginal(contexto.midiOrigin));
        /** @type {HTMLOptionElement} */ (selGradeTipo.options[1]).disabled = !temMapa;
        const midi = params.gradeTipo === 'midi';
        rotGrade.hidden = midi;
        rotSubdivisao.hidden = !midi;
        chkRemoverPedal.disabled = Boolean(contexto.ids);
        forcaValor.textContent = `${Math.round(Number(params.forca) * 100)}%`;
        for (const i of Object.values(campos)) i.removeAttribute('aria-invalid');
        lista.replaceChildren();
        const editavel = opcoes.podeEditar();
        btnCopia.hidden = tipo !== 'monofonia';
        btnAplicar.textContent = tipo === 'monofonia' ? 'Manter só a voz principal aqui' : 'Aplicar';
        if (!calc.ok) {
            resumoSaida.textContent = calc.problemas.length ? `${calc.problemas.length} nota(s) com problema (contorno vermelho na prévia).` : 'Prévia indisponível.';
            erro.textContent = calc.mensagem;
            const campo = calc.campo ? campos[calc.campo] : null;
            if (campo) {
                campo.setAttribute('aria-invalid', 'true');
                campo.setAttribute('aria-errormessage', erro.id);
            }
            btnAplicar.disabled = true;
            btnCopia.disabled = true;
            return;
        }
        erro.textContent = '';
        resumoSaida.textContent = calc.resumo;
        const linhas = calc.linhas;
        for (const t of linhas.slice(0, MAX_LINHAS)) lista.appendChild(el('li', '', t));
        if (linhas.length > MAX_LINHAS) lista.appendChild(el('li', 'studio__pr-interp-mais', `… e mais ${linhas.length - MAX_LINHAS}.`));
        btnAplicar.disabled = !editavel || calc.neutra || c.bruta;
        btnAplicar.title = c.bruta ? 'A partitura inferida bruta é somente leitura: crie uma revisão manual (ou use a cópia monofônica).'
            : !editavel ? 'Projeto somente leitura.' : 'Gravar a transformação (uma entrada de desfazer)';
        btnCopia.disabled = !editavel;
    }

    function invalidar() {
        memo = null;
        opcoes.aoMudar();
    }

    function cancelar() {
        if (!raiz.open) return;
        raiz.open = false;
        memo = null;
        opcoes.aoMudar();
    }

    // ---------- eventos ----------
    selTipo.addEventListener('change', () => {
        tipo = /** @type {TipoInterpretacao} */ (selTipo.value);
        const t = TRANSFORMACOES_INTERPRETACAO.find((x) => x.id === tipo);
        dica.textContent = t?.dica ?? '';
        for (const [k, g] of Object.entries(grupos)) g.hidden = k !== tipo;
        invalidar();
    }, { signal });
    for (const [nome, i] of Object.entries(campos)) {
        i.addEventListener('input', () => {
            params[nome] = i.value;
            versaoParams += 1;
            invalidar();
        }, { signal });
    }
    chkRemoverPedal.addEventListener('change', () => { params.removerPedal = chkRemoverPedal.checked; versaoParams += 1; invalidar(); }, { signal });
    raiz.addEventListener('toggle', () => { memo = null; opcoes.aoMudar(); }, { signal });
    raiz.addEventListener('keydown', (e) => {
        if (e.key === 'Escape') {
            e.preventDefault();
            e.stopPropagation();
            cancelar();
            resumo.focus();
        }
    }, { signal });
    btnCancelar.addEventListener('click', () => { cancelar(); resumo.focus(); }, { signal });
    btnAplicar.addEventListener('click', () => {
        const c = calculo();
        if (!c || !c.ok || c.neutra) return;
        const rotulo = TRANSFORMACOES_INTERPRETACAO.find((x) => x.id === tipo)?.rotulo ?? 'Interpretação';
        if (opcoes.aplicar(c, rotulo)) invalidar();
    }, { signal });
    btnCopia.addEventListener('click', () => {
        const c = calculo();
        if (!c || !c.ok) return;
        if (opcoes.criarCopia(c)) invalidar();
    }, { signal });

    selTipo.dispatchEvent(new Event('change'));

    return {
        /** Cálculo atual (null com o painel fechado). Atualiza o texto do painel quando as entradas mudam. */
        calculo,
        cancelar,
        /** Esquece o cálculo memorizado (projeto ou partitura trocados). */
        invalidar: () => { memo = null; },
        aberto: () => raiz.open,
    };
}
