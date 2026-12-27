// Modo simples/avançado do Studio (ST16a): catálogo, leitura/gravação e marcação de nós.
import assert from 'node:assert/strict';
import test from 'node:test';
import {
    CHAVE_MODO,
    CONTROLES,
    MODOS,
    gravarModo,
    lerModo,
    marcarControle,
    visivel,
} from '../studio/modo.mjs';

/** Armazenamento em memória com a mesma forma do `localStorage`. */
function memoria(inicial = {}) {
    const dados = new Map(Object.entries(inicial));
    return {
        getItem: (k) => (dados.has(k) ? dados.get(k) : null),
        setItem: (k, v) => { dados.set(k, String(v)); },
    };
}

const quebrado = {
    getItem() { throw new Error('bloqueado'); },
    setItem() { throw new Error('bloqueado'); },
};

test('a chave e os modos têm os valores combinados', () => {
    assert.equal(CHAVE_MODO, 'jukebox-studio-modo-v1');
    assert.deepEqual({ ...MODOS }, { SIMPLES: 'simples', AVANCADO: 'avancado' });
});

test('sem valor salvo, abre no simples', () => {
    assert.equal(lerModo(memoria()), 'simples');
    assert.equal(lerModo(null), 'simples');
    assert.equal(lerModo(undefined), 'simples');
});

test('valor inválido vira simples', () => {
    for (const lixo of ['', 'Avancado', 'avançado', '1', 'null', '{"modo":"avancado"}']) {
        assert.equal(lerModo(memoria({ [CHAVE_MODO]: lixo })), 'simples', lixo);
    }
});

test('armazenamento que lança não quebra a leitura nem a gravação', () => {
    assert.equal(lerModo(quebrado), 'simples');
    assert.equal(gravarModo(quebrado, 'avancado'), false);
    assert.equal(gravarModo(null, 'avancado'), false);
});

test('gravar e ler devolvem o mesmo modo', () => {
    const arm = memoria();
    assert.equal(gravarModo(arm, 'avancado'), true);
    assert.equal(arm.getItem(CHAVE_MODO), 'avancado');
    assert.equal(lerModo(arm), 'avancado');
    assert.equal(gravarModo(arm, 'simples'), true);
    assert.equal(lerModo(arm), 'simples');
});

test('gravar recusa modo desconhecido sem tocar no armazenamento', () => {
    const arm = memoria();
    assert.equal(gravarModo(arm, 'turbo'), false);
    assert.equal(arm.getItem(CHAVE_MODO), null);
});

test('visivel: simples aparece nos dois modos, avançado só no avançado', () => {
    assert.equal(visivel('tocar', 'simples'), true);
    assert.equal(visivel('tocar', 'avancado'), true);
    assert.equal(visivel('crossfade', 'simples'), false);
    assert.equal(visivel('crossfade', 'avancado'), true);
});

test('visivel e marcarControle recusam id desconhecido', () => {
    assert.throws(() => visivel('tocarr', 'simples'), /desconhecido/);
    assert.throws(() => visivel('toString', 'simples'), /desconhecido/);
    assert.throws(() => marcarControle({ dataset: {} }, 'nao-existe'), /desconhecido/);
});

test('marcarControle grava id e nível no dataset e devolve o nó', () => {
    const no = { dataset: {} };
    assert.equal(marcarControle(no, 'mixer-pan'), no);
    assert.deepEqual(no.dataset, { studioControle: 'mixer-pan', studioNivel: 'avancado' });
    marcarControle(no, 'tocar');
    assert.equal(no.dataset.studioNivel, 'simples');
});

test('o catálogo é congelado e só tem os dois níveis', () => {
    assert.ok(Object.isFrozen(CONTROLES));
    for (const nivel of Object.values(CONTROLES)) assert.ok(nivel === 'simples' || nivel === 'avancado');
});

test('lista exata dos controles simples', () => {
    const simples = Object.entries(CONTROLES).filter(([, n]) => n === 'simples').map(([id]) => id).sort();
    assert.deepEqual(simples, [
        'alternar-modo',
        'backup',
        'banner-escuta',
        'banner-pacote',
        'banner-salvamento',
        'dividir',
        'desfazer',
        'duplicar',
        'excluir',
        'exportar-pacote',
        'fechar-projeto',
        'importar-pacote',
        'mensagem-edicao',
        'mixer-ganho',
        'mixer-medidor',
        'mixer-mudo',
        'mixer-solo',
        'ouvir',
        'painel-audios',
        'parar',
        'prop-fade-in',
        'prop-fade-out',
        'prop-ganho',
        'publicar',
        'refazer',
        'repetir',
        'restaurar-versao',
        'abrir-projeto',
        'salvar',
        'tocar',
        'zoom-ajustar',
        'zoom-mais',
        'zoom-menos',
    ].sort());
});
