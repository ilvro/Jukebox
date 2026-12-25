// MA14a: política para ouvintes remotos. Decisões puras e a ligação no mesa.js (DOM falso, como studio-integracao).
const elementoFalso = () => ({
    addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => {},
    classList: { contains: () => false, add: () => {}, remove: () => {}, toggle: () => {} },
    querySelector: () => null, querySelectorAll: () => [], replaceChildren: () => {}, appendChild: () => {}, removeChild: () => {},
    append: () => {}, setAttribute: () => {}, removeAttribute: () => {}, remove: () => {}, dataset: {}, style: {}, value: '', defaultValue: '',
});
globalThis.document = {
    body: elementoFalso(), getElementById: () => elementoFalso(), querySelector: () => elementoFalso(), querySelectorAll: () => [],
    createElement: () => {
        const el = elementoFalso();
        const filhos = [];
        el.append = (...f) => filhos.push(...f);
        el.querySelector = (sel) => filhos.find((f) => sel === `.${f.className}`) ?? null;
        return el;
    }, addEventListener: () => {}, dispatchEvent: () => {},
};
globalThis.window = { addEventListener: () => {} };
const armazem = new Map();
globalThis.localStorage = {
    getItem: (k) => armazem.get(k) ?? null, setItem: (k, v) => { armazem.set(k, String(v)); },
    removeItem: (k) => armazem.delete(k), clear: () => armazem.clear(),
};
globalThis.Audio = class {
    constructor(src) { this.src = src; this.paused = true; this.currentTime = 0; this.volume = 1; this.duration = 1; }
    addEventListener() {} removeEventListener() {} load() {} pause() { this.paused = true; } removeAttribute() {}
    play() { this.paused = false; return Promise.resolve(); }
};

const { test } = await import('node:test');
const assert = (await import('node:assert/strict')).default;
const {
    AVISOS_COMPATIBILIDADE: A, cenaDoMix, chamadorMostraRecusa, decidirModo, estadoDaTransmissao, fontesDoModo, mudancaDeOuvinte,
} = await import('../adaptativa/compatibilidade.mjs');
const { montarMix, criarIndice } = await import('../mix.mjs');

const base = { escolha: /** @type {const} */ ('completo'), remoto: false, completoPronto: true, reservaPronta: true, chamador: 'local' };

test('MA14a: sem ouvintes, o modo escolhido; ouvinte antes do início força a reserva para todos', () => {
    assert.deepEqual(decidirModo(base), { ok: true, modo: 'completo' });
    assert.deepEqual(decidirModo({ ...base, escolha: 'reserva' }), { ok: true, modo: 'reserva' });
    for (const chamador of ['local', 'mesa', 'atlas', null]) {
        assert.deepEqual(decidirModo({ ...base, remoto: true, chamador }), { ok: true, modo: 'reserva', aviso: A.REMOTO });
    }
    // reserva ausente com ouvinte: recusa, nunca o pacote só aqui
    assert.deepEqual(decidirModo({ ...base, remoto: true, reservaPronta: false }), { ok: false, motivo: A.SEM_RESERVA_REMOTO, preparar: false });
    assert.deepEqual(decidirModo({ ...base, escolha: 'reserva', reservaPronta: false }), { ok: false, motivo: A.SEM_RESERVA, preparar: false });
});

test('MA14a: pacote em preparo recusa a quem mostra a recusa; a quem não mostra, toca a reserva', () => {
    assert.equal(chamadorMostraRecusa('mesa'), true);
    assert.equal(chamadorMostraRecusa('local'), true);
    assert.equal(chamadorMostraRecusa('atlas'), false, 'o Atlas ignora a resposta do pedido');
    assert.equal(chamadorMostraRecusa(undefined), false, 'sem suporte comprovado, modo compatível');
    const preparo = { ...base, completoPronto: false };
    assert.deepEqual(decidirModo({ ...preparo, chamador: 'mesa' }), { ok: false, motivo: A.PREPARANDO, preparar: true });
    assert.deepEqual(decidirModo({ ...preparo, chamador: 'atlas' }), { ok: true, modo: 'reserva', aviso: A.PREPARANDO });
    assert.deepEqual(decidirModo({ ...preparo, chamador: 'atlas', reservaPronta: false }), { ok: false, motivo: A.SEM_RESERVA, preparar: true });
});

test('MA14a: ouvinte depois do início pede migração visível; desconectar só oferece voltar', () => {
    assert.deepEqual(mudancaDeOuvinte({ remoto: true, modoAtual: 'completo', escolha: 'completo' }), { migrar: true, podeVoltar: false, aviso: A.MIGRAR });
    assert.deepEqual(mudancaDeOuvinte({ remoto: true, modoAtual: 'reserva', escolha: 'completo' }), { migrar: false, podeVoltar: false, aviso: null });
    assert.deepEqual(mudancaDeOuvinte({ remoto: false, modoAtual: 'reserva', escolha: 'completo' }), { migrar: false, podeVoltar: true, aviso: null });
    assert.deepEqual(mudancaDeOuvinte({ remoto: false, modoAtual: 'reserva', escolha: 'reserva' }), { migrar: false, podeVoltar: false, aviso: null });
    assert.deepEqual(mudancaDeOuvinte({ remoto: true, modoAtual: null, escolha: null }), { migrar: false, podeVoltar: false, aviso: null });
});

test('MA14a: nunca reserva e pacote juntos; pacote local não é anunciado como sincronizado', () => {
    for (const modo of ['completo', 'reserva', null]) {
        const f = fontesDoModo(/** @type {any} */ (modo));
        assert.ok(!(f.pacote && f.reserva));
    }
    const cena = { app: 'jukebox', tipo: 'cena-sonora', id: 'c1' };
    assert.equal(cenaDoMix({ cena, modoAtual: 'completo' }), null);
    assert.equal(cenaDoMix({ cena, modoAtual: 'reserva' }), cena);
    assert.equal(cenaDoMix({ cena, modoAtual: null }), cena);
    assert.equal(estadoDaTransmissao({ remoto: true, modoAtual: 'completo' }), 'divergente');
    assert.equal(estadoDaTransmissao({ remoto: true, modoAtual: 'reserva' }), 'sincronizada');
    assert.equal(estadoDaTransmissao({ remoto: false, modoAtual: 'completo' }), 'sem-ouvintes');
});

test('MA14a: cliente legado recebe a reserva como faixa comum, sem campo novo no mix', async () => {
    const blob = new Blob([new Uint8Array([1, 2, 3])]);
    const audio = { currentTime: 1.5, paused: false, playbackRate: 1, loop: false };
    const fonte = { chave: 'blob:reserva', obterBlob: async () => blob, titulo: 'Taverna Viva', audio, audioEffects: null, progressBar: null, crossfade: false, volume: 1 };
    const indice = criarIndice({ hash: async () => 'f'.repeat(64) });
    const estadoDaFaixa = () => ({ volume: 1, efeitos: ['loop'], ajustes: {}, regioes: [{ inicio: 0, fim: 2, efeitos: ['loop'] }] });
    const opcoes = { cena: { app: 'jukebox', tipo: 'cena-sonora', id: 'c1' }, mestre: 1, fontes: [fonte], indice, estadoDaFaixa };
    montarMix(opcoes);
    await indice.garantir('blob:reserva', fonte.obterBlob);
    const mix = montarMix(opcoes);
    assert.deepEqual(Object.keys(mix).sort(), ['cena', 'faixas', 'mestre']);
    assert.equal(mix.faixas.length, 1);
    assert.equal(mix.faixas[0].faixaId, 'f'.repeat(64));
});

test('MA14a: mesa.js deixa de anunciar a cena com o pacote tocando e avisa a sessão quando o ouvinte liga e desliga', async () => {
    const { codificarWavPcm16, analisarPicos } = await import('../studio/wav.mjs');
    const { criarArmazenamentoMemoria, criarRepositorioStudio } = await import('../studio/repositorio.js');
    const { criarServicoPublicacoes } = await import('../studio/publicacao.js');
    const { criarIntegracaoBiblioteca, idDaCenaPublicada } = await import('../studio/integracao.js');
    const { criarBibliotecaNavegador, criarCenasNavegador } = await import('../studio/biblioteca-navegador.js');
    const { pedidoDeCena, pedidoDeOuvir, montarMixAtual, registrarSessaoAdaptativa, remotoAtivo } = await import('../mesa.js');
    const canais = [new Float32Array(480).fill(0.2), new Float32Array(480).fill(0.2)];
    const render = { ok: true, analise: analisarPicos(canais), gerarWav: () => codificarWavPcm16({ canais, sampleRate: 48000 }) };
    const servico = criarServicoPublicacoes({ repositorio: criarRepositorioStudio({ armazenamento: criarArmazenamentoMemoria() }), criarUrl: () => 'blob:x', revogarUrl: () => {} });
    const integracao = criarIntegracaoBiblioteca({ servico, biblioteca: criarBibliotecaNavegador({ doc: globalThis.document, storage: globalThis.localStorage }), cenas: criarCenasNavegador() });
    await integracao.publicarEIntegrar({ projectId: 'p', projectRevision: 1, render, nome: 'Taverna Viva', destino: 'cena', publicacaoId: 'pub-viva' });
    const ref = { app: 'jukebox', tipo: 'cena-sonora', id: idDaCenaPublicada('pub-viva') };
    assert.equal(pedidoDeCena({ ref }, { app: 'mesa' }).ok, true);

    let modo = /** @type {'completo' | 'reserva' | null} */ ('completo');
    const avisos = [];
    const soltar = registrarSessaoAdaptativa({ modoAtual: () => modo, escolha: () => 'completo', aoMudarOuvinte: (m) => avisos.push(m) });
    assert.equal(montarMixAtual().cena, null, 'pacote completo: a cena não é anunciada');
    modo = 'reserva';
    assert.deepEqual(montarMixAtual().cena, ref, 'reserva: a cena é a mesma para todos');

    modo = 'completo';
    pedidoDeOuvir({ ligado: true });
    assert.equal(remotoAtivo(), true);
    assert.deepEqual(avisos.at(-1), { migrar: true, podeVoltar: false, aviso: A.MIGRAR });
    modo = 'reserva';
    pedidoDeOuvir({ ligado: false });
    assert.equal(remotoAtivo(), false);
    assert.deepEqual(avisos.at(-1), { migrar: false, podeVoltar: true, aviso: null });
    soltar();
    modo = 'completo';
    assert.deepEqual(montarMixAtual().cena, ref, 'sem sessão registrada, tudo como antes');
});
