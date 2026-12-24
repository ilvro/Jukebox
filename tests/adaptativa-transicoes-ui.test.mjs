import test from 'node:test';
import assert from 'node:assert/strict';

import { instalarDomFalso } from './dom-falso.mjs';
import { criarGeradorIdSequencial } from '../studio/projeto.mjs';
import { criarSessaoEdicao } from '../studio/gestos.mjs';
import { lerExtensaoAdaptativa } from '../adaptativa/validacao.mjs';
import { montarPainelAdaptativa } from '../studio/adaptativa/painel.js';
import {
    formularioParaGrade, formularioParaLoop, formularioParaTransicao, formularioRegraVazio, framesParaSegundos, segundosParaFrames, transicaoParaFormulario,
} from '../studio/adaptativa/formularios.mjs';
import { dadosCasaVazia, projetoCasaVazia } from './fixtures/adaptativa-casa-vazia.mjs';

const TAXA = 48000;
const GRADE = { bpm: 120, numerator: 4, denominator: 4, pulseUnit: 4, firstBeatFrame: 0 };

function achar(raiz, acao, filtro = () => true) {
    const out = [];
    const visita = (n) => { for (const c of n.children) { if (c.dataset?.studioAdaptativa === acao && filtro(c)) out.push(c); visita(c); } };
    visita(raiz);
    return out;
}
const clicar = (b) => b.dispatchEvent({ type: 'click' });
const mudar = (c, valor) => { c.value = valor; c.dispatchEvent({ type: 'change' }); };
const marcar = (c, v) => { c.checked = v; c.dispatchEvent({ type: 'change' }); };
const dados = (doc) => lerExtensaoAdaptativa(doc).envelope.data;

function montar({ selecao = null, composicao } = {}) {
    const dom = instalarDomFalso();
    const host = dom.novoContainer();
    const projeto = projetoCasaVazia(composicao);
    const estado = { doc: projeto, msgs: [] };
    const sessao = criarSessaoEdicao({ obterDocumento: () => estado.doc, registrar: (d) => ((estado.doc = d), true), gerarId: criarGeradorIdSequencial('n') });
    const ac = new AbortController();
    const painel = montarPainelAdaptativa({
        host, projeto, sessao, editavel: () => true, mensagem: (t, e) => estado.msgs.push({ t, e }), aoEditar: (d) => painel.atualizarProjeto(d),
        signal: ac.signal, gerarId: criarGeradorIdSequencial('g'), localizarFonte: () => {}, decodificar: async () => { throw new Error('não usado'); },
        ensaio: null, obterSelecaoRegua: () => selecao,
    });
    const fim = () => { ac.abort(); dom.restaurar(); };
    return { host, estado, sessao, painel, fim };
}
const desfazer = (m) => { assert.equal(m.sessao.desfazer().ok, true); m.painel.atualizarProjeto(m.estado.doc); };
const etiquetas = (host) => Object.fromEntries(achar(host, 'etiqueta-par').map((td) => [td.parentNode.dataset.studioAdaptativa, td.textContent]));

test('conversões puras: segundos -> quadros, pulsos sem grade = erro, valores inválidos por campo', () => {
    assert.deepEqual(segundosParaFrames('1,5', TAXA), { ok: true, frames: 72000 });
    assert.equal(segundosParaFrames('-1', TAXA).ok, false);
    assert.equal(segundosParaFrames('abc', TAXA).ok, false);
    assert.equal(segundosParaFrames('', TAXA).ok, false);
    assert.equal(framesParaSegundos(72000, TAXA), '1.5');
    assert.equal(framesParaSegundos(1, TAXA), '0.000021');

    const ctx = { sampleRate: TAXA, grid: null };
    const base = { ...formularioRegraVazio(), duracao: '0.5' };
    assert.deepEqual(formularioParaTransicao(base, ctx), { ok: true, regra: { from: null, to: null, boundary: 'now', durationFrames: 24000, curve: 'linear', priority: 0 } });
    assert.equal(formularioParaTransicao({ ...base, unidade: 'pulsos' }, ctx).erros.duracao, 'Duração em pulsos exige grade.');
    assert.equal(formularioParaTransicao({ ...base, boundary: 'bar' }, ctx).erros.boundary, 'Tempo e compasso exigem grade.');
    assert.ok(formularioParaTransicao({ ...base, boundary: 'marker' }, ctx).erros.markerId);
    assert.ok(formularioParaTransicao({ ...base, from: 'a', to: 'a' }, ctx).erros.to);
    assert.ok(formularioParaTransicao({ ...base, priority: '1.5' }, ctx).erros.priority);
    assert.ok(formularioParaTransicao({ ...base, duracao: '-1' }, ctx).erros.duracao);
    const comGrade = formularioParaTransicao({ ...base, unidade: 'pulsos', duracao: '2', boundary: 'bar', from: 'a', to: 'b' }, { sampleRate: TAXA, grid: GRADE });
    assert.deepEqual(comGrade.regra, { from: 'a', to: 'b', boundary: 'bar', durationPulses: 2, curve: 'linear', priority: 0 });
    const marcador = formularioParaTransicao({ ...base, boundary: 'marker', markerId: 'm', markerFallback: 'cycle' }, { sampleRate: TAXA, grid: null, marcadores: ['m'] });
    assert.equal(marcador.regra.markerId, 'm');
    // ida e volta
    const t = { id: 'x', from: 'a', to: null, boundary: 'marker', markerId: 'm', markerFallback: 'cycle', durationFrames: 12345, curve: 'potencia-constante', priority: 3 };
    const volta = formularioParaTransicao(transicaoParaFormulario(t, TAXA), { sampleRate: TAXA, grid: null, marcadores: ['m'] });
    assert.deepEqual({ id: 'x', ...volta.regra }, t);

    assert.equal(formularioParaLoop({ inicio: '2', fim: '1' }, TAXA).erros.fim, 'O fim deve ser depois do início.');
    assert.deepEqual(formularioParaLoop({ inicio: '0', fim: '16' }, TAXA).loop, { startFrame: 0, endFrame: 768000 });
    assert.ok(formularioParaGrade({ bpm: '0', numerator: '4', denominator: '3', pulseUnit: '4', primeiroTempo: '0' }, TAXA).erros.denominator);
    assert.deepEqual(formularioParaGrade({ bpm: '90,5', numerator: '6', denominator: '8', pulseUnit: '8', primeiroTempo: '0.25' }, TAXA).grade, { bpm: 90.5, numerator: 6, denominator: 8, pulseUnit: 8, firstBeatFrame: 12000 });
});

test('Casa vazia: 12 pares com etiquetas padrão/exceção; criar exceção do par, ajustar e desfazer', () => {
    const m = montar();
    try {
        assert.equal(achar(m.host, 'etiqueta-par').length, 12);
        let et = etiquetas(m.host);
        assert.equal(et['par:exploracao:tensao'], 'Exceção');
        assert.equal(Object.values(et).filter((x) => x === 'Exceção').length, 1);
        assert.equal(Object.values(et).filter((x) => x === 'Padrão').length, 11);

        // exceção para tensão -> combate, pré-preenchida com a regra efetiva (o padrão)
        const botoes = achar(m.host, 'excecao-do-par');
        assert.equal(botoes[0].disabled, true, 'par que já é exceção');
        const alvo = achar(m.host, 'excecao-do-par', (b) => b.parentNode.parentNode.dataset.studioAdaptativa === 'par:tensao:combate')[0];
        const antes = m.sessao.tamanho();
        clicar(alvo);
        assert.equal(achar(m.host, 'formulario-regra').length, 1);
        assert.equal(achar(m.host, 'regra-origem')[0].value, 'tensao');
        assert.equal(achar(m.host, 'regra-destino')[0].value, 'combate');
        assert.equal(achar(m.host, 'regra-fronteira')[0].value, 'bar');
        assert.equal(achar(m.host, 'regra-unidade')[0].value, 'pulsos');
        assert.deepEqual(m.sessao.tamanho(), antes, 'abrir não emite comando');
        mudar(achar(m.host, 'regra-unidade')[0], 'segundos');
        mudar(achar(m.host, 'regra-duracao')[0], '0.5');
        mudar(achar(m.host, 'regra-curva')[0], 'potencia-constante');
        mudar(achar(m.host, 'regra-prioridade')[0], '1');
        clicar(achar(m.host, 'confirmar-regra')[0]);
        const nova = dados(m.estado.doc).transitions.at(-1);
        assert.deepEqual({ ...nova, id: undefined }, { id: undefined, from: 'tensao', to: 'combate', boundary: 'bar', durationFrames: 24000, curve: 'potencia-constante', priority: 1 });
        assert.equal(achar(m.host, 'formulario-regra').length, 0);
        et = etiquetas(m.host);
        assert.equal(et['par:tensao:combate'], 'Exceção');
        assert.equal(Object.values(et).filter((x) => x === 'Exceção').length, 2);

        // ajustar a regra padrão: pulsos -> segundos; desfazer restaura
        const original = structuredClone(dados(m.estado.doc).transitions.find((t) => t.id === 'padrao'));
        clicar(achar(m.host, 'editar-regra', (b) => b.parentNode.dataset.studioAdaptativa === 'regra:padrao')[0]);
        mudar(achar(m.host, 'regra-unidade')[0], 'segundos');
        mudar(achar(m.host, 'regra-duracao')[0], '2');
        clicar(achar(m.host, 'confirmar-regra')[0]);
        const editada = dados(m.estado.doc).transitions.find((t) => t.id === 'padrao');
        assert.equal(editada.durationFrames, 96000);
        assert.equal(editada.durationPulses, undefined);
        desfazer(m);
        assert.deepEqual(dados(m.estado.doc).transitions.find((t) => t.id === 'padrao'), original);
        desfazer(m);
        assert.equal(dados(m.estado.doc).transitions.length, 2);
        assert.equal(Object.values(etiquetas(m.host)).filter((x) => x === 'Exceção').length, 1);
    } finally { m.fim(); }
});

test('cancelar o formulário e valores inválidos não criam comando', () => {
    const m = montar();
    try {
        const doc = m.estado.doc;
        const antes = m.sessao.tamanho();
        clicar(achar(m.host, 'nova-excecao')[0]);
        assert.equal(achar(m.host, 'formulario-regra').length, 1);
        clicar(achar(m.host, 'cancelar-regra')[0]);
        assert.equal(achar(m.host, 'formulario-regra').length, 0);
        assert.deepEqual(m.sessao.tamanho(), antes);
        assert.equal(m.estado.doc, doc);

        clicar(achar(m.host, 'nova-excecao')[0]);
        mudar(achar(m.host, 'regra-duracao')[0], 'abc');
        mudar(achar(m.host, 'regra-origem')[0], 'combate');
        mudar(achar(m.host, 'regra-destino')[0], 'combate');
        clicar(achar(m.host, 'confirmar-regra')[0]);
        assert.deepEqual(m.sessao.tamanho(), antes);
        assert.equal(achar(m.host, 'erro-campo').length, 2);
        assert.equal(achar(m.host, 'formulario-regra').length, 1, 'continua aberto para corrigir');
        assert.equal(m.estado.msgs.at(-1).e, true);
        // sem marcador o formulário esconde os campos; com fronteira marcador aparecem
        assert.equal(achar(m.host, 'regra-marcador').length, 0);
        mudar(achar(m.host, 'regra-fronteira')[0], 'marker');
        assert.equal(achar(m.host, 'regra-marcador').length, 1);
        assert.equal(achar(m.host, 'regra-fallback').length, 1);
    } finally { m.fim(); }
});

test('desligar a grade mostra as regras impublicáveis sem apagar nada; sem grade tempo/compasso ficam desabilitados', () => {
    const m = montar();
    try {
        assert.equal(achar(m.host, 'regras-sem-grade').length, 0);
        marcar(achar(m.host, 'usar-grade')[0], false);
        assert.equal(dados(m.estado.doc).grid, null);
        assert.equal(dados(m.estado.doc).transitions.length, 2, 'nada apagado');
        const lista = achar(m.host, 'regras-sem-grade')[0];
        assert.match(lista.textContent, /Regra padrao .* exige grade/);
        assert.match(m.host.textContent, /GRADE_AUSENTE/);

        clicar(achar(m.host, 'nova-excecao')[0]);
        const opcoes = achar(m.host, 'regra-fronteira')[0].options;
        assert.equal(opcoes.find((o) => o.value === 'beat').disabled, true);
        assert.equal(opcoes.find((o) => o.value === 'bar').disabled, true);
        assert.equal(opcoes.find((o) => o.value === 'now').disabled, false);
        assert.equal(achar(m.host, 'regra-unidade')[0].options.find((o) => o.value === 'pulsos').disabled, true);
        clicar(achar(m.host, 'cancelar-regra')[0]);

        // religar com valores novos
        mudar(achar(m.host, 'grade-bpm')[0], '90,5');
        marcar(achar(m.host, 'usar-grade')[0], true);
        assert.deepEqual(dados(m.estado.doc).grid, { bpm: 90.5, numerator: 4, denominator: 4, pulseUnit: 4, firstBeatFrame: 0 });
        desfazer(m);
        assert.equal(dados(m.estado.doc).grid, null);
    } finally { m.fim(); }
});

test('marcador usado por regra não pode ser removido até trocar a fronteira da regra', () => {
    const m = montar();
    try {
        const antes = m.sessao.tamanho();
        clicar(achar(m.host, 'remover-marcador')[0]);
        assert.equal(dados(m.estado.doc).markers.length, 1);
        assert.deepEqual(m.sessao.tamanho(), antes);
        const bloqueio = achar(m.host, 'marcador-bloqueado')[0];
        assert.match(bloqueio.textContent, /tensao-ponte/);

        clicar(achar(m.host, 'editar-regra', (b) => b.parentNode.dataset.studioAdaptativa === 'regra:tensao-ponte')[0]);
        mudar(achar(m.host, 'regra-fronteira')[0], 'now');
        clicar(achar(m.host, 'confirmar-regra')[0]);
        assert.equal(dados(m.estado.doc).transitions.find((t) => t.id === 'tensao-ponte').markerId, undefined);
        clicar(achar(m.host, 'remover-marcador')[0]);
        assert.equal(dados(m.estado.doc).markers.length, 0);
        desfazer(m);
        assert.equal(dados(m.estado.doc).markers.length, 1);
    } finally { m.fim(); }
});

test('loop e marcadores: campos em segundos, régua, camada mais curta e novo marcador', () => {
    const m = montar({ selecao: { inicioFrame: 48000, fimFrame: 144000 } });
    try {
        mudar(achar(m.host, 'loop-inicio')[0], '1');
        mudar(achar(m.host, 'loop-fim')[0], '0.5');
        clicar(achar(m.host, 'aplicar-loop')[0]);
        assert.equal(achar(m.host, 'erro-campo').length, 1);
        assert.deepEqual(dados(m.estado.doc).loop, { startFrame: 0, endFrame: 768000 });
        mudar(achar(m.host, 'loop-fim')[0], '4');
        clicar(achar(m.host, 'aplicar-loop')[0]);
        assert.deepEqual(dados(m.estado.doc).loop, { startFrame: 48000, endFrame: 192000 });
        clicar(achar(m.host, 'loop-da-regua')[0]);
        assert.deepEqual(dados(m.estado.doc).loop, { startFrame: 48000, endFrame: 144000 });
        clicar(achar(m.host, 'loop-camada-curta')[0]);
        assert.deepEqual(dados(m.estado.doc).loop, { startFrame: 0, endFrame: 768000 });
        clicar(achar(m.host, 'remover-loop')[0]);
        assert.equal(dados(m.estado.doc).loop, null);

        mudar(achar(m.host, 'novo-marcador-nome')[0], 'Clímax');
        mudar(achar(m.host, 'novo-marcador-pos')[0], '10');
        clicar(achar(m.host, 'adicionar-marcador')[0]);
        const novo = dados(m.estado.doc).markers.at(-1);
        assert.deepEqual({ name: novo.name, frame: novo.frame }, { name: 'Clímax', frame: 480000 });
        mudar(achar(m.host, 'marcador-pos')[1], '11');
        assert.equal(dados(m.estado.doc).markers.at(-1).frame, 528000);
        mudar(achar(m.host, 'marcador-nome')[1], 'Final');
        assert.equal(dados(m.estado.doc).markers.at(-1).name, 'Final');
        clicar(achar(m.host, 'remover-marcador')[1]);
        assert.equal(dados(m.estado.doc).markers.length, 1);
    } finally { m.fim(); }
});

test('tabela de pares mostra o pico potencial da passagem e avisa acima de 0 dBFS', () => {
    const comPico = (/** @type {number | null} */ pico) => {
        const d = dadosCasaVazia();
        for (const c of d.layers) if (pico === null) delete c.analysis; else c.analysis.peak = pico;
        return d;
    };
    const textos = (d) => {
        const m = montar({ composicao: d });
        try { return Object.fromEntries(achar(m.host, 'pico-par').map((td) => [td.parentNode.dataset.studioAdaptativa, td.textContent])); } finally { m.fim(); }
    };
    // Exploração: 0,2 x (1 + 0,708) = -9,3 dBFS; Desfecho é mais baixo
    assert.equal(textos(comPico(0.2))['par:exploracao:desfecho'], 'Pico de até -9.3 dBFS');
    assert.match(textos(comPico(0.9))['par:exploracao:desfecho'], /^Pico de até 3\.7 dBFS: pode distorcer$/);
    assert.match(textos(comPico(null))['par:exploracao:desfecho'], /Analise as camadas/);
});
