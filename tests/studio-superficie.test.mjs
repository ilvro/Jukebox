import test from 'node:test';
import assert from 'node:assert/strict';
import {
    SUPERFICIE_BIBLIOTECA,
    SUPERFICIE_STUDIO,
    alvoEditavel,
    criarControladorSuperficie,
    decidirAtalhoBiblioteca,
    decidirAtalhoStudio,
    decidirPedidoExterno,
} from '../superficie.mjs';

test('controlador de superfície alterna biblioteca/studio, preserva foco de origem e notifica ouvintes', () => {
    const ctrl = criarControladorSuperficie();
    const historico = [];
    const cancelar = ctrl.aoMudar((atual, anterior) => historico.push(`${anterior}->${atual}`));

    assert.equal(ctrl.obterSuperficie(), SUPERFICIE_BIBLIOTECA);
    assert.equal(ctrl.ehBibliotecaAtiva(), true);
    assert.equal(ctrl.ehStudioAtivo(), false);

    const botaoOrigem = { id: 'open-studio-button' };
    const r1 = ctrl.entrarNoStudio(botaoOrigem);
    assert.equal(r1.mudou, true);
    assert.equal(r1.superficie, SUPERFICIE_STUDIO);
    assert.equal(ctrl.ehStudioAtivo(), true);
    assert.equal(ctrl.obterFocoOrigem(), botaoOrigem);

    // Chamar entrarNoStudio novamente não sobrescreve o foco de origem nem dispara ouvinte duplicado.
    const r2 = ctrl.entrarNoStudio({ id: 'outro-botao' });
    assert.equal(r2.mudou, false);
    assert.equal(ctrl.obterFocoOrigem(), botaoOrigem);

    const r3 = ctrl.voltarParaBiblioteca();
    assert.equal(r3.mudou, true);
    assert.equal(r3.superficie, SUPERFICIE_BIBLIOTECA);
    assert.equal(r3.focoOrigem, botaoOrigem);
    assert.equal(ctrl.obterFocoOrigem(), null);

    // Voltar novamente é no-op.
    const r4 = ctrl.voltarParaBiblioteca();
    assert.equal(r4.mudou, false);
    assert.equal(r4.focoOrigem, null);

    cancelar();
    ctrl.entrarNoStudio(botaoOrigem);
    assert.deepEqual(historico, ['biblioteca->studio', 'studio->biblioteca']);
});

test('alvoEditavel detecta inputs, textareas, selects e contenteditable (inclusive ancestral)', () => {
    for (const alvo of [null, { tagName: 'BUTTON' }]) assert.equal(alvoEditavel(alvo), false);
    for (const alvo of [
        { tagName: 'input' },
        { tagName: 'TEXTAREA' },
        { tagName: 'SELECT' },
        { tagName: 'DIV', isContentEditable: true },
        { tagName: 'SPAN', dentroDeEditavel: true },
        { tagName: 'SPAN', closest: () => ({}) },
    ]) assert.equal(alvoEditavel(alvo), true);
});

const BIB = SUPERFICIE_BIBLIOTECA;
const STU = SUPERFICIE_STUDIO;
const editavelDiv = { tagName: 'DIV', isContentEditable: true };

test('atalhos 1-9 da biblioteca disparam só na biblioteca e fora de campos editáveis', () => {
    for (const tecla of ['1', '5', '9']) {
        const naBiblioteca = decidirAtalhoBiblioteca({ key: tecla }, { superficie: BIB, canal: 'hotkey-faixa' });
        assert.equal(naBiblioteca.permitir, true);
        assert.equal(naBiblioteca.acao, 'executar');
        const noStudio = decidirAtalhoBiblioteca({ key: tecla }, { superficie: STU, canal: 'hotkey-faixa' });
        assert.equal(noStudio.permitir, false);
        assert.equal(noStudio.motivo, 'studio-ativo');
    }
    for (const evento of [
        { key: '1', target: { tagName: 'INPUT' } },
        { key: '2', target: editavelDiv },
        { key: '3', repeat: true },
        { key: '4', ctrlKey: true },
    ]) {
        assert.equal(decidirAtalhoBiblioteca(evento, { superficie: BIB, canal: 'hotkey-faixa' }).permitir, false);
    }
});

test('Escape de popups, cenas e atribuição de atalho ficam isolados no Studio', () => {
    for (const canal of /** @type {const} */ (['escape-popup', 'escape-cena', 'hotkey-atribuicao'])) {
        assert.equal(decidirAtalhoBiblioteca({ key: 'Escape' }, { superficie: BIB, canal }).permitir, true);
        assert.equal(decidirAtalhoBiblioteca({ key: 'Escape' }, { superficie: STU, canal }).permitir, false);
    }
});

test('Ctrl+K e / respeitam biblioteca, Studio, conteúdo editável e modo casca', () => {
    const repassa = { permitir: false, acao: 'repassar-casca', motivo: 'casca-busca-global' };
    const studioAtivo = { permitir: false, acao: 'ignorar', motivo: 'studio-ativo' };
    const busca = (evento, superficie, embutidoNaCasca) =>
        decidirAtalhoBiblioteca(evento, { superficie, canal: 'busca-rapida', embutidoNaCasca });
    const ctrlK = { key: 'k', ctrlKey: true };

    assert.deepEqual(busca(ctrlK, BIB, false), { permitir: true, acao: 'executar', motivo: 'biblioteca-ativa' });
    assert.deepEqual(busca({ key: 'K', metaKey: true }, BIB, true), repassa);
    assert.deepEqual(busca(ctrlK, STU, false), studioAtivo);
    assert.deepEqual(busca(ctrlK, STU, true), repassa);
    assert.deepEqual(busca({ ...ctrlK, target: { tagName: 'INPUT' } }, STU, true), studioAtivo);

    const barra = (evento, superficie) => decidirAtalhoBiblioteca(evento, { superficie, canal: 'busca-barra' }).permitir;
    assert.equal(barra({ key: '/' }, BIB), true);
    assert.equal(barra({ key: '/' }, STU), false);
    assert.equal(barra({ key: '/', target: editavelDiv }, BIB), false);
});

test('Escape no Studio sai apenas fora de diálogos e campos editáveis', () => {
    assert.deepEqual(
        decidirAtalhoStudio({ key: 'Escape' }, { superficie: STU }),
        { permitir: true, acao: 'sair-studio', motivo: 'escape-studio' }
    );
    for (const [evento, contexto] of /** @type {const} */ ([
        [{ key: 'Escape', target: { tagName: 'INPUT' } }, { superficie: STU }],
        [{ key: 'Escape', target: editavelDiv }, { superficie: STU }],
        [{ key: 'Escape' }, { superficie: STU, dialogoAberto: true }],
        [{ key: 'Escape' }, { superficie: BIB }],
    ])) {
        assert.equal(decidirAtalhoStudio(evento, contexto).permitir, false);
    }
});

test('parada externa e demais pedidos da Mesa continuam atendidos no Studio', () => {
    for (const tipo of /** @type {const} */ (['parar', 'cena', 'efeito', 'prontidao', 'ouvir'])) {
        assert.equal(decidirPedidoExterno(tipo, { superficie: SUPERFICIE_BIBLIOTECA }).permitir, true);
        assert.equal(decidirPedidoExterno(tipo, { superficie: SUPERFICIE_STUDIO }).permitir, true);
    }
});

test('abrir e fechar dez ciclos seguidos preserva foco de origem sem acumular ouvintes', () => {
    const ctrl = criarControladorSuperficie();
    let transicoes = 0;
    const cancelar = ctrl.aoMudar(() => { transicoes += 1; });

    for (let i = 0; i < 10; i += 1) {
        const origem = { id: `btn-${i}` };
        assert.equal(ctrl.entrarNoStudio(origem).mudou, true);
        assert.equal(ctrl.ehStudioAtivo(), true);
        const volta = ctrl.voltarParaBiblioteca();
        assert.equal(volta.mudou, true);
        assert.equal(volta.focoOrigem, origem);
        assert.equal(ctrl.ehBibliotecaAtiva(), true);
    }

    cancelar();
    assert.equal(transicoes, 20);
});
