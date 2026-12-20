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
    assert.equal(alvoEditavel(null), false);
    assert.equal(alvoEditavel({ tagName: 'BUTTON' }), false);
    assert.equal(alvoEditavel({ tagName: 'input' }), true);
    assert.equal(alvoEditavel({ tagName: 'TEXTAREA' }), true);
    assert.equal(alvoEditavel({ tagName: 'SELECT' }), true);
    assert.equal(alvoEditavel({ tagName: 'DIV', isContentEditable: true }), true);
    assert.equal(alvoEditavel({ tagName: 'SPAN', dentroDeEditavel: true }), true);
    assert.equal(alvoEditavel({ tagName: 'SPAN', closest: () => ({}) }), true);
});

test('atalhos 1-9 da biblioteca disparam só na biblioteca e fora de campos editáveis', () => {
    for (const tecla of ['1', '5', '9']) {
        const naBiblioteca = decidirAtalhoBiblioteca({ key: tecla }, { superficie: SUPERFICIE_BIBLIOTECA, canal: 'hotkey-faixa' });
        assert.equal(naBiblioteca.permitir, true);
        assert.equal(naBiblioteca.acao, 'executar');

        const noStudio = decidirAtalhoBiblioteca({ key: tecla }, { superficie: SUPERFICIE_STUDIO, canal: 'hotkey-faixa' });
        assert.equal(noStudio.permitir, false);
        assert.equal(noStudio.motivo, 'studio-ativo');
    }

    assert.equal(
        decidirAtalhoBiblioteca({ key: '1', target: { tagName: 'INPUT' } }, { superficie: SUPERFICIE_BIBLIOTECA, canal: 'hotkey-faixa' }).permitir,
        false
    );
    assert.equal(
        decidirAtalhoBiblioteca({ key: '2', target: { tagName: 'DIV', isContentEditable: true } }, { superficie: SUPERFICIE_BIBLIOTECA, canal: 'hotkey-faixa' }).permitir,
        false
    );
    assert.equal(
        decidirAtalhoBiblioteca({ key: '3', repeat: true }, { superficie: SUPERFICIE_BIBLIOTECA, canal: 'hotkey-faixa' }).permitir,
        false
    );
    assert.equal(
        decidirAtalhoBiblioteca({ key: '4', ctrlKey: true }, { superficie: SUPERFICIE_BIBLIOTECA, canal: 'hotkey-faixa' }).permitir,
        false
    );
});

test('Escape de popups, cenas e atribuição de atalho ficam isolados no Studio', () => {
    for (const canal of /** @type {const} */ (['escape-popup', 'escape-cena', 'hotkey-atribuicao'])) {
        assert.equal(
            decidirAtalhoBiblioteca({ key: 'Escape' }, { superficie: SUPERFICIE_BIBLIOTECA, canal }).permitir,
            true
        );
        assert.equal(
            decidirAtalhoBiblioteca({ key: 'Escape' }, { superficie: SUPERFICIE_STUDIO, canal }).permitir,
            false
        );
    }
});

test('Ctrl+K e / respeitam biblioteca, Studio, conteúdo editável e modo casca', () => {
    // Biblioteca fora da casca: Ctrl+K executa busca rápida local.
    assert.deepEqual(
        decidirAtalhoBiblioteca({ key: 'k', ctrlKey: true }, { superficie: SUPERFICIE_BIBLIOTECA, canal: 'busca-rapida', embutidoNaCasca: false }),
        { permitir: true, acao: 'executar', motivo: 'biblioteca-ativa' }
    );

    // Biblioteca na casca: Ctrl+K repassa para busca global da casca.
    assert.deepEqual(
        decidirAtalhoBiblioteca({ key: 'K', metaKey: true }, { superficie: SUPERFICIE_BIBLIOTECA, canal: 'busca-rapida', embutidoNaCasca: true }),
        { permitir: false, acao: 'repassar-casca', motivo: 'casca-busca-global' }
    );

    // Studio fora da casca: Ctrl+K não abre busca rápida da biblioteca.
    assert.deepEqual(
        decidirAtalhoBiblioteca({ key: 'k', ctrlKey: true }, { superficie: SUPERFICIE_STUDIO, canal: 'busca-rapida', embutidoNaCasca: false }),
        { permitir: false, acao: 'ignorar', motivo: 'studio-ativo' }
    );

    // Studio na casca: fora de campo editável repassa para casca; dentro de campo editável ignora.
    assert.deepEqual(
        decidirAtalhoBiblioteca({ key: 'k', ctrlKey: true }, { superficie: SUPERFICIE_STUDIO, canal: 'busca-rapida', embutidoNaCasca: true }),
        { permitir: false, acao: 'repassar-casca', motivo: 'casca-busca-global' }
    );
    assert.deepEqual(
        decidirAtalhoBiblioteca({ key: 'k', ctrlKey: true, target: { tagName: 'INPUT' } }, { superficie: SUPERFICIE_STUDIO, canal: 'busca-rapida', embutidoNaCasca: true }),
        { permitir: false, acao: 'ignorar', motivo: 'studio-ativo' }
    );

    // Barra `/`: funciona na biblioteca fora de editável/modal e nunca no Studio.
    assert.equal(
        decidirAtalhoBiblioteca({ key: '/' }, { superficie: SUPERFICIE_BIBLIOTECA, canal: 'busca-barra' }).permitir,
        true
    );
    assert.equal(
        decidirAtalhoBiblioteca({ key: '/' }, { superficie: SUPERFICIE_STUDIO, canal: 'busca-barra' }).permitir,
        false
    );
    assert.equal(
        decidirAtalhoBiblioteca({ key: '/', target: { tagName: 'DIV', isContentEditable: true } }, { superficie: SUPERFICIE_BIBLIOTECA, canal: 'busca-barra' }).permitir,
        false
    );
});

test('Escape no Studio sai apenas fora de diálogos e campos editáveis', () => {
    assert.deepEqual(
        decidirAtalhoStudio({ key: 'Escape' }, { superficie: SUPERFICIE_STUDIO }),
        { permitir: true, acao: 'sair-studio', motivo: 'escape-studio' }
    );
    assert.equal(
        decidirAtalhoStudio({ key: 'Escape', target: { tagName: 'INPUT' } }, { superficie: SUPERFICIE_STUDIO }).permitir,
        false
    );
    assert.equal(
        decidirAtalhoStudio({ key: 'Escape', target: { tagName: 'DIV', isContentEditable: true } }, { superficie: SUPERFICIE_STUDIO }).permitir,
        false
    );
    assert.equal(
        decidirAtalhoStudio({ key: 'Escape' }, { superficie: SUPERFICIE_STUDIO, dialogoAberto: true }).permitir,
        false
    );
    assert.equal(
        decidirAtalhoStudio({ key: 'Escape' }, { superficie: SUPERFICIE_BIBLIOTECA }).permitir,
        false
    );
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
