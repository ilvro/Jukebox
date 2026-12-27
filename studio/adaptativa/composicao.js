// @ts-check
// Seção "Tempo e loop": loop, grade musical e marcadores. Cada ação é um comando na sessão.

import { quadrosParaSegundos } from '../tempo.mjs';
import {
    criarMarcador, definirGrade, definirLoop, moverMarcador, removerMarcador, renomearMarcador,
} from './edicao.mjs';
import { UNIDADES_PULSO, formularioParaGrade, formularioParaLoop, framesParaSegundos, segundosParaFrames } from './formularios.mjs';
import { campo, criarBotao, el, entrada, seletor } from './ui.js';

const PADRAO_GRADE = { bpm: '120', numerator: '4', denominator: '4', pulseUnit: '4', primeiroTempo: '0' };

/**
 * @param {{
 *   host: HTMLElement, signal: AbortSignal,
 *   executar: (plano: any, rotulo: string) => boolean,
 *   somenteLeitura: () => boolean,
 *   mensagem: (texto: string, erro?: boolean) => void,
 *   obterProjeto: () => any,
 *   gerarId?: (prefixo?: string) => string,
 *   nova: () => void,
 *   obterSelecaoRegua?: () => ({ inicioFrame: number, fimFrame: number } | null),
 * }} ctx
 */
export function criarSecaoComposicao(ctx) {
    const { host, signal } = ctx;
    const botao = criarBotao(signal);
    /** Rascunhos e erros por bloco, mantidos entre renderizações até a edição ser aceita. @type {{ loop: any, grade: any, marcador: any }} */
    const rascunho = { loop: null, grade: null, marcador: null };
    /** @type {{ loop: Record<string, string>, grade: Record<string, string>, marcador: Record<string, string> }} */
    const erros = { loop: {}, grade: {}, marcador: {} };
    /** Regras que bloqueiam a remoção de um marcador. @type {{ id: string, dependencias: Array<{ descricao: string }> } | null} */
    let bloqueio = null;

    /** @param {'loop' | 'grade' | 'marcador'} bloco @param {any} plano @param {string} rotulo */
    function aplicar(bloco, plano, rotulo) {
        if (ctx.executar(plano, rotulo)) { rascunho[bloco] = null; erros[bloco] = {}; return; }
        ctx.nova();
    }

    /** @param {'loop' | 'grade' | 'marcador'} bloco @param {Record<string, string>} e */
    function recusar(bloco, e) {
        erros[bloco] = e;
        ctx.mensagem(Object.values(e)[0], true);
        ctx.nova();
    }

    function renderizar(/** @type {any} */ projeto, /** @type {any} */ dados) {
        host.textContent = '';
        const ro = ctx.somenteLeitura();
        const taxa = projeto.sampleRate;
        const secao = el('section', 'studio__ad-corpo');
        secao.setAttribute('aria-label', 'Tempo e loop');
        secao.appendChild(el('h3', 'studio__ad-subtitulo mc-rot', 'Tempo e loop'));
        host.appendChild(secao);

        // --- Loop ---
        const bl = el('div', 'studio__ad-bloco');
        bl.appendChild(el('h4', 'studio__ad-subtitulo', 'Loop'));
        const rl = rascunho.loop ?? { inicio: dados.loop ? framesParaSegundos(dados.loop.startFrame, taxa) : '0', fim: dados.loop ? framesParaSegundos(dados.loop.endFrame, taxa) : '' };
        const inicio = entrada(rl.inicio, 'Início do loop em segundos', 'number');
        const fim = entrada(rl.fim, 'Fim do loop em segundos', 'number');
        for (const i of [inicio, fim]) { i.disabled = ro; /** @type {any} */ (i).step = '0.001'; }
        campo(bl, 'Início (s)', inicio, 'loop-inicio', erros.loop.inicio);
        campo(bl, 'Fim (s)', fim, 'loop-fim', erros.loop.fim);
        bl.appendChild(el('p', 'studio__ad-dica', dados.loop ? `Loop atual: quadros ${dados.loop.startFrame} a ${dados.loop.endFrame} (exclusivo), ${quadrosParaSegundos(dados.loop.endFrame - dados.loop.startFrame, taxa).toFixed(3)} s.` : 'Sem loop definido: a publicação e o ensaio exigem um.'));
        botao(bl, 'Aplicar loop', 'aplicar-loop', () => {
            rascunho.loop = { inicio: inicio.value, fim: fim.value };
            const r = formularioParaLoop(rascunho.loop, taxa);
            if (!r.ok) return recusar('loop', r.erros);
            aplicar('loop', definirLoop(ctx.obterProjeto(), r.loop), 'definir loop');
        }, ro);
        botao(bl, 'Usar seleção da régua', 'loop-da-regua', () => {
            const s = ctx.obterSelecaoRegua?.() ?? null;
            if (!s || s.fimFrame <= s.inicioFrame) return ctx.mensagem('Selecione um trecho na régua da timeline.', true);
            aplicar('loop', definirLoop(ctx.obterProjeto(), { startFrame: s.inicioFrame, endFrame: s.fimFrame }), 'loop da régua');
        }, ro || !ctx.obterSelecaoRegua);
        botao(bl, 'Usar duração da camada mais curta', 'loop-camada-curta', () => {
            const duracoes = dados.layers.map((/** @type {any} */ c) => c.analysis?.frames ?? projeto.sources.find((/** @type {any} */ f) => f.id === c.sourceId)?.projectFrames).filter((/** @type {any} */ n) => Number.isSafeInteger(n) && n > 0);
            if (duracoes.length === 0) return ctx.mensagem('Nenhuma camada tem duração conhecida.', true);
            aplicar('loop', definirLoop(ctx.obterProjeto(), { startFrame: 0, endFrame: Math.min(...duracoes) }), 'loop da camada mais curta');
        }, ro);
        botao(bl, 'Remover loop', 'remover-loop', () => aplicar('loop', definirLoop(ctx.obterProjeto(), null), 'remover loop'), ro || !dados.loop);
        secao.appendChild(bl);

        // --- Grade ---
        const bg = el('div', 'studio__ad-bloco');
        bg.appendChild(el('h4', 'studio__ad-subtitulo', 'Grade musical'));
        const g = dados.grid;
        const rg = rascunho.grade ?? (g ? { bpm: String(g.bpm), numerator: String(g.numerator), denominator: String(g.denominator), pulseUnit: String(g.pulseUnit), primeiroTempo: framesParaSegundos(g.firstBeatFrame, taxa) } : PADRAO_GRADE);
        const usar = entrada('', 'Usar grade musical', 'checkbox');
        usar.checked = g !== null;
        usar.disabled = ro;
        const lerForm = () => ({ bpm: bpm.value, numerator: num.value, denominator: den.value, pulseUnit: pulso.value, primeiroTempo: primeiro.value });
        const bpm = entrada(rg.bpm, 'BPM', 'number');
        const num = entrada(rg.numerator, 'Numerador do compasso', 'number');
        const den = entrada(rg.denominator, 'Denominador do compasso', 'number');
        const pulso = seletor(UNIDADES_PULSO.map((u) => ({ valor: String(u.valor), rotulo: u.rotulo })), rg.pulseUnit);
        const primeiro = entrada(rg.primeiroTempo, 'Primeiro tempo em segundos', 'number');
        for (const i of [bpm, num, den, pulso, primeiro]) i.disabled = ro;
        /** @type {any} */ (bpm).step = 'any'; /** @type {any} */ (primeiro).step = '0.001';
        usar.addEventListener('change', () => {
            if (!usar.checked) return aplicar('grade', definirGrade(ctx.obterProjeto(), null), 'desligar grade');
            rascunho.grade = lerForm();
            const r = formularioParaGrade(rascunho.grade, taxa);
            if (!r.ok) return recusar('grade', r.erros);
            aplicar('grade', definirGrade(ctx.obterProjeto(), r.grade), 'ligar grade');
        }, { signal });
        campo(bg, 'Usar grade', usar, 'usar-grade');
        campo(bg, 'BPM', bpm, 'grade-bpm', erros.grade.bpm);
        campo(bg, 'Compasso: numerador', num, 'grade-numerador', erros.grade.numerator);
        campo(bg, 'Compasso: denominador', den, 'grade-denominador', erros.grade.denominator);
        campo(bg, 'Unidade de pulso (o BPM mede esta figura)', pulso, 'grade-pulso', erros.grade.pulseUnit);
        campo(bg, 'Primeiro tempo (s)', primeiro, 'grade-primeiro', erros.grade.primeiroTempo);
        botao(bg, 'Aplicar grade', 'aplicar-grade', () => {
            rascunho.grade = lerForm();
            const r = formularioParaGrade(rascunho.grade, taxa);
            if (!r.ok) return recusar('grade', r.erros);
            aplicar('grade', definirGrade(ctx.obterProjeto(), r.grade), 'definir grade');
        }, ro);
        if (!g) {
            const dependentes = dados.transitions.filter((/** @type {any} */ t) => t.boundary === 'beat' || t.boundary === 'bar' || t.durationPulses !== undefined);
            if (dependentes.length > 0) {
                const ul = el('ul', 'studio__ad-lista');
                ul.dataset.studioAdaptativa = 'regras-sem-grade';
                for (const t of dependentes) ul.appendChild(el('li', 'studio__ad-aviso', `Regra ${t.id} (${t.from ?? 'qualquer'} → ${t.to ?? 'qualquer'}) exige grade e fica impublicável.`));
                bg.appendChild(ul);
            }
        }
        secao.appendChild(bg);

        // --- Marcadores ---
        const bm = el('div', 'studio__ad-bloco');
        bm.appendChild(el('h4', 'studio__ad-subtitulo', 'Marcadores'));
        const ul = el('ul', 'studio__ad-lista');
        ul.setAttribute('aria-label', 'Marcadores');
        for (const m of dados.markers) {
            const li = el('li', 'studio__ad-item');
            li.dataset.studioAdaptativa = `marcador:${m.id}`;
            const nome = entrada(m.name, `Nome do marcador ${m.name}`);
            nome.disabled = ro;
            nome.addEventListener('change', () => aplicar('marcador', renomearMarcador(ctx.obterProjeto(), m.id, nome.value), 'renomear marcador'), { signal });
            campo(li, 'Nome', nome, 'marcador-nome');
            const pos = entrada(framesParaSegundos(m.frame, taxa), `Posição do marcador ${m.name} em segundos`, 'number');
            pos.disabled = ro;
            /** @type {any} */ (pos).step = '0.001';
            pos.addEventListener('change', () => {
                const r = segundosParaFrames(pos.value, taxa);
                if (!r.ok) { ctx.mensagem(r.mensagem, true); return ctx.nova(); }
                aplicar('marcador', moverMarcador(ctx.obterProjeto(), m.id, r.frames), 'mover marcador');
            }, { signal });
            campo(li, 'Posição (s)', pos, 'marcador-pos');
            li.appendChild(el('span', 'studio__ad-dica', `quadro ${m.frame}`));
            botao(li, 'Remover', 'remover-marcador', () => {
                const r = removerMarcador(ctx.obterProjeto(), m.id);
                if (!r.ok && r.erro.codigo === 'MARCADOR_EM_USO') { bloqueio = { id: m.id, dependencias: r.erro.dependencias ?? [] }; ctx.mensagem(r.erro.mensagem, true); return ctx.nova(); }
                bloqueio = null;
                aplicar('marcador', r, 'remover marcador');
            }, ro, `Remover o marcador ${m.name}`);
            const bq = bloqueio;
            if (bq && bq.id === m.id) {
                const b = el('div', 'studio__ad-aviso');
                b.dataset.studioAdaptativa = 'marcador-bloqueado';
                b.setAttribute('role', 'alert');
                b.appendChild(el('p', undefined, `O marcador "${m.name}" é usado por regras. Troque a fronteira delas antes de removê-lo:`));
                const l = el('ul');
                for (const d of bq.dependencias) l.appendChild(el('li', undefined, d.descricao));
                b.appendChild(l);
                li.appendChild(b);
            }
            ul.appendChild(li);
        }
        bm.appendChild(ul);
        const rm = rascunho.marcador ?? { nome: '', pos: '' };
        const novoNome = entrada(rm.nome, 'Nome do novo marcador');
        const novaPos = entrada(rm.pos, 'Posição do novo marcador em segundos', 'number');
        novoNome.disabled = novaPos.disabled = ro;
        /** @type {any} */ (novaPos).step = '0.001';
        campo(bm, 'Novo marcador: nome', novoNome, 'novo-marcador-nome', erros.marcador.nome);
        campo(bm, 'Novo marcador: posição (s)', novaPos, 'novo-marcador-pos', erros.marcador.pos);
        botao(bm, 'Adicionar marcador', 'adicionar-marcador', () => {
            rascunho.marcador = { nome: novoNome.value, pos: novaPos.value };
            const r = segundosParaFrames(novaPos.value, taxa);
            /** @type {Record<string, string>} */ const e = {};
            if (!novoNome.value.trim()) e.nome = 'Dê um nome ao marcador.';
            if (!r.ok) e.pos = r.mensagem;
            if (Object.keys(e).length > 0 || !r.ok) return recusar('marcador', e);
            aplicar('marcador', criarMarcador(ctx.obterProjeto(), { name: novoNome.value, frame: r.frames, gerarId: ctx.gerarId }), 'adicionar marcador');
        }, ro);
        secao.appendChild(bm);
    }

    return { renderizar };
}
