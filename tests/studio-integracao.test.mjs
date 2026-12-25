// ST12b: publicações do Studio na biblioteca, nos SFX e nas cenas, sem abrir o Studio.
// Usa player.js, scenes.js e mesa.js reais sobre um DOM mínimo falso (como tests/prontidao.test.mjs).
const elementoFalso = () => ({
    addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => {},
    classList: { contains: () => false, add: () => {}, remove: () => {}, toggle: () => {} },
    querySelector: () => null, querySelectorAll: () => [], replaceChildren: () => {}, appendChild: () => {}, removeChild: () => {},
    append: () => {}, setAttribute: () => {}, removeAttribute: () => {}, remove: () => {}, dataset: {}, style: {}, value: '', defaultValue: '',
});
const eventos = [];
globalThis.document = {
    body: elementoFalso(), getElementById: () => elementoFalso(), querySelector: () => elementoFalso(), querySelectorAll: () => [],
    createElement: () => {
        const el = elementoFalso();
        const filhos = [];
        el.append = (...f) => filhos.push(...f);
        el.querySelector = (sel) => filhos.find((f) => sel === `.${f.className}`) ?? null;
        return el;
    }, addEventListener: () => {}, dispatchEvent: (e) => { eventos.push(e.type); },
};
globalThis.window = { addEventListener: () => {} };
const armazem = new Map();
let falharCenas = false;
globalThis.localStorage = {
    getItem: (k) => armazem.get(k) ?? null,
    setItem: (k, v) => { if (falharCenas && k === 'jukebox-scenes-v1') throw new Error('QuotaExceededError'); armazem.set(k, String(v)); },
    removeItem: (k) => armazem.delete(k), clear: () => armazem.clear(),
};
globalThis.Audio = class {
    constructor(src) { this.src = src; this.paused = true; this.currentTime = 0; this.volume = 1; this.duration = 1; }
    addEventListener() {} removeEventListener() {} load() {} pause() { this.paused = true; } removeAttribute() {}
    play() { this.paused = false; return Promise.resolve(); }
};

const { test } = await import('node:test');
const assert = (await import('node:assert/strict')).default;
const { codificarWavPcm16, analisarPicos } = await import('../studio/wav.mjs');
const { criarArmazenamentoMemoria, criarRepositorioStudio } = await import('../studio/repositorio.js');
const { criarServicoPublicacoes } = await import('../studio/publicacao.js');
const { criarIntegracaoBiblioteca, idDaCenaPublicada } = await import('../studio/integracao.js');
const { criarBibliotecaNavegador, criarCenasNavegador } = await import('../studio/biblioteca-navegador.js');
const { clearSongStateRegistryForTests, getAllSongStates } = await import('../song-state.mjs');
const { ensureSongAudio, definirFonteDaFaixa, addSongToPlayer } = await import('../player.js');
const { getScenesSnapshot, estadoDaCena, obterCena, registrarCenaIntegrada } = await import('../scenes.js');
const { pedidoDeProntidao, pedidoDeCena, pedidoDeEfeito, slugDoTitulo } = await import('../mesa.js');

function renderFalso(valor = 0.25, frames = 480) {
    const canais = [new Float32Array(frames).fill(valor), new Float32Array(frames).fill(valor)];
    const analise = analisarPicos(canais);
    return { ok: true, analise, gerarWav: ({ confirmarClipping = false } = {}) => (analise.requerConfirmacao && !confirmarClipping ? { ok: false, codigo: 'CLIPPING_NAO_CONFIRMADO', mensagem: 'Clipping não confirmado.' } : codificarWavPcm16({ canais, sampleRate: 48000 })) };
}
const base = { projectId: 'prj-1', projectRevision: 1 };

/** Uma "sessão" do Jukebox: registro de faixas zerado e integração nova sobre o mesmo banco. */
function sessao(armazenamento) {
    clearSongStateRegistryForTests();
    const repositorio = criarRepositorioStudio({ armazenamento });
    const servico = criarServicoPublicacoes({ repositorio, criarUrl: () => 'blob:x', revogarUrl: () => {} });
    const biblioteca = criarBibliotecaNavegador({ doc: globalThis.document, storage: globalThis.localStorage });
    const integracao = criarIntegracaoBiblioteca({ servico, biblioteca, cenas: criarCenasNavegador() });
    return { repositorio, servico, biblioteca, integracao };
}
const publicados = () => getAllSongStates().filter((s) => s.publicacao);

test('faixa publicada entra na biblioteca sem efeitos ativos e sem decodificar; reiniciar resolve em segundo plano', async () => {
    const armazenamento = criarArmazenamentoMemoria();
    let s = sessao(armazenamento);
    const r = await s.integracao.publicarEIntegrar({ ...base, render: renderFalso(), nome: 'Taverna', destino: 'faixa', publicacaoId: 'pub-taverna' });
    assert.equal(r.ok && r.integrada, true);
    const [estado] = publicados();
    assert.equal(estado.publicacao.pronta, true);
    assert.deepEqual(estado.activeEffects, []);
    assert.equal(estado.publicacao.efeitosImpressos, true);
    assert.equal(estado.audio, null, 'sem elemento de áudio até tocar');
    assert.ok(estado.audioSource instanceof Blob);
    assert.ok(ensureSongAudio(estado.id));

    // reiniciar: nada de projeto, fontes ou rascunho; só o banco
    s = sessao(armazenamento);
    assert.equal(publicados().length, 0);
    const catalogo = await s.integracao.carregarCatalogo();
    assert.equal(catalogo.registradas, 1);
    const [novo] = publicados();
    assert.equal(novo.publicacao.pronta, false, 'a mídia ainda está sendo resolvida');
    assert.equal(novo.audio, null);
    assert.equal(ensureSongAudio(novo.id), null, 'sem mídia não há áudio');
    const resultado = await catalogo.midias;
    assert.deepEqual([resultado.prontas, resultado.falhas], [1, 0]);
    assert.equal(novo.publicacao.pronta, true);
    assert.equal(novo.audio, null, 'resolver a mídia não cria elemento de áudio');
    assert.ok(ensureSongAudio(novo.id));
});

test('SFX publicado toca pelo pedido de efeito da Mesa e guarda o atalho entre sessões', async () => {
    const armazenamento = criarArmazenamentoMemoria();
    let s = sessao(armazenamento);
    await s.integracao.publicarEIntegrar({ ...base, render: renderFalso(), nome: 'Trovão Longo', destino: 'sfx', publicacaoId: 'pub-trovao' });
    const [estado] = publicados();
    assert.equal(estado.element.dataset.genres, 'sfx');
    // o usuário dá o atalho "5" ao cartão: o evento chega ao adaptador, que o guarda
    estado.hotkey.key = '5';
    s.biblioteca.lembrarAtalho(estado.id);
    assert.deepEqual(JSON.parse(armazem.get('jukebox-publicacoes-atalhos-v1')), { 'pub-trovao': { key: '5', effects: [] } });

    s = sessao(armazenamento);
    const { midias } = await s.integracao.carregarCatalogo();
    const antes = pedidoDeEfeito({ ref: { app: 'jukebox', tipo: 'efeito', id: slugDoTitulo('Trovão Longo') } });
    assert.equal(antes.ok, false, 'enquanto a mídia não resolveu, o efeito conta como não carregado');
    await midias;
    const depois = pedidoDeEfeito({ ref: { app: 'jukebox', tipo: 'efeito', id: slugDoTitulo('Trovão Longo') } });
    assert.equal(depois.ok, true);
    assert.equal(publicados()[0].audio.paused, false);
});

test('cena publicada: reiniciar, prontidão só depois da mídia e ativação pela Mesa', async () => {
    const armazenamento = criarArmazenamentoMemoria();
    let s = sessao(armazenamento);
    const r = await s.integracao.publicarEIntegrar({ ...base, render: renderFalso(), nome: 'Chuva na Taverna', destino: 'cena', publicacaoId: 'pub-chuva' });
    assert.equal(r.ok && r.integrada, true);
    const cenaId = idDaCenaPublicada('pub-chuva');
    const cena = obterCena(cenaId);
    assert.equal(cena.tracks.length, 1);
    assert.equal(cena.tracks[0].publicacaoId, 'pub-chuva');
    assert.equal(cena.tracks[0].publicacaoVersao, 1);
    assert.deepEqual(estadoDaCena(cenaId), { existe: true, nome: 'Chuva na Taverna', total: 1, faltando: 0 });

    s = sessao(armazenamento);
    const { midias } = await s.integracao.carregarCatalogo();
    const ref = { app: 'jukebox', tipo: 'cena-sonora', id: cenaId };
    assert.equal(pedidoDeProntidao({ ref }).faltando, 1, 'mídia ainda não resolvida: faltante, sem sucesso antecipado');
    assert.equal(pedidoDeCena({ ref }).ok, false);
    await midias;
    assert.deepEqual(pedidoDeProntidao({ ref }), { ok: true, total: 1, faltando: 0, nome: 'Chuva na Taverna' });
    assert.equal(pedidoDeCena({ ref }).ok, true);
    // repetir a integração não duplica faixa nem cena
    const pend = await s.servico.listarIntegracoes();
    assert.equal(pend.length, 1);
    const de_novo = await s.integracao.integrar(pend[0].integracaoId);
    assert.equal(de_novo.integrada, true);
    assert.equal(publicados().length, 1);
    assert.equal(getScenesSnapshot().filter((c) => c.id === cenaId).length, 1);
});

test('nomes iguais não trocam identidade entre faixa legada e publicada', async () => {
    const s = sessao(criarArmazenamentoMemoria());
    const legado = document.createElement('div');
    legado.dataset = { presetTitle: 'Taverna', fileTitle: 'Taverna' };
    legado.querySelector = () => ({ value: 'Taverna', defaultValue: 'Taverna' });
    addSongToPlayer(legado, new Blob([new Uint8Array(4)]), null);
    await s.integracao.publicarEIntegrar({ ...base, render: renderFalso(), nome: 'Taverna', destino: 'cena', publicacaoId: 'pub-a' });
    await s.integracao.publicarEIntegrar({ ...base, render: renderFalso(0.5), nome: 'Taverna', destino: 'faixa', publicacaoId: 'pub-b' });
    const [leg, a, b] = getAllSongStates();
    // a cena de pub-a resolve pela publicação, não pelo título "Taverna" do legado
    const { resolverFaixaDeCena } = await import('../studio/resolucao-cena.mjs');
    const casaPorTitulo = (st, t) => st.element?.querySelector?.('.title-input')?.value === t.title;
    const faixaA = obterCena(idDaCenaPublicada('pub-a')).tracks[0];
    assert.equal(resolverFaixaDeCena(getAllSongStates(), faixaA, casaPorTitulo), a);
    // cena antiga (sem publicacaoId) só acha o legado
    assert.equal(resolverFaixaDeCena(getAllSongStates(), { title: 'Taverna', songId: 'velho' }, casaPorTitulo), leg);
    // publicação ainda sem mídia pronta é faltante, não cai no legado de mesmo nome
    b.publicacao.pronta = false;
    assert.equal(resolverFaixaDeCena(getAllSongStates(), { title: 'Taverna', publicacaoId: 'pub-b' }, casaPorTitulo), null);
    // publicação desconhecida neste navegador cai no fallback legado
    assert.equal(resolverFaixaDeCena(getAllSongStates(), { title: 'Taverna', publicacaoId: 'pub-fora' }, casaPorTitulo), leg);
});

test('nova versão só entra com confirmação; tocando, vale quando parar; remover a fonte não afeta nada', async () => {
    const armazenamento = criarArmazenamentoMemoria();
    const s = sessao(armazenamento);
    await s.integracao.publicarEIntegrar({ ...base, render: renderFalso(0.1), nome: 'Tema', destino: 'faixa', publicacaoId: 'pub-t' });
    const [estado] = publicados();
    const blobV1 = estado.audioSource;
    const v2 = await s.integracao.publicarEIntegrar({ ...base, projectRevision: 2, render: renderFalso(0.2), nome: 'Tema', destino: 'faixa', publicacaoId: 'pub-t' });
    assert.equal(v2.integrada, false);
    assert.equal(v2.aguardandoConfirmacao, true);
    assert.equal(estado.publicacao.versao, 1);
    assert.equal(estado.audioSource, blobV1);
    assert.equal((await s.integracao.listarPendencias()).length, 1);

    // tocando: a confirmação agenda a troca para depois
    estado.status = 'playing';
    const confirmada = await s.integracao.confirmarVersao(v2.integracao.integracaoId);
    assert.equal(confirmada.integrada, true);
    assert.equal(confirmada.aplicadaAgora, false);
    assert.equal(estado.publicacao.versao, 1);
    assert.equal(estado.publicacao.versaoPendente, 2);
    assert.equal(s.integracao.aplicarTrocasPendentes(), 0);
    estado.status = 'stopped';
    assert.equal(s.integracao.aplicarTrocasPendentes(), 1);
    assert.equal(estado.publicacao.versao, 2);
    assert.notEqual(estado.audioSource, blobV1);

    // projeto e fontes não existem: reiniciar usa a versão confirmada
    assert.equal(armazenamento.inspecionar().projects.length, 0);
    const s2 = sessao(armazenamento);
    const { midias } = await s2.integracao.carregarCatalogo();
    await midias;
    assert.equal(publicados()[0].publicacao.versao, 2);
});

test('cena que não grava no localStorage fica pendente, preserva a cena anterior e se repete depois', async () => {
    const armazenamento = criarArmazenamentoMemoria();
    const s = sessao(armazenamento);
    const primeira = await s.integracao.publicarEIntegrar({ ...base, render: renderFalso(0.1), nome: 'Vento', destino: 'cena', publicacaoId: 'pub-v' });
    assert.equal(primeira.integrada, true);
    const cenaId = idDaCenaPublicada('pub-v');
    const antes = obterCena(cenaId);
    // nova versão confirmada, mas o localStorage está cheio
    falharCenas = true;
    const v2 = await s.integracao.publicarEIntegrar({ ...base, projectRevision: 2, render: renderFalso(0.2), nome: 'Vento', destino: 'cena', publicacaoId: 'pub-v', confirmarTrocaDeVersao: true });
    falharCenas = false;
    assert.equal(v2.ok, true);
    assert.equal(v2.integrada, false);
    assert.match(v2.pendencia, /salvar a cena/);
    assert.deepEqual(obterCena(cenaId), antes, 'cena anterior preservada');
    assert.equal(JSON.parse(armazem.get('jukebox-scenes-v1')).find((c) => c.id === cenaId).tracks[0].publicacaoVersao, 1);
    assert.equal((await s.servico.listarVersoes({ publicacaoId: 'pub-v' })).length, 2, 'o WAV novo está durável');
    // mais tarde, a repetição integra sem duplicar
    const r = await s.integracao.integrar(v2.integracao.integracaoId, { confirmarTrocaDeVersao: true });
    assert.equal(r.integrada, true);
    assert.equal(obterCena(cenaId).tracks[0].publicacaoVersao, 2);
    assert.equal(getScenesSnapshot().filter((c) => c.id === cenaId).length, 1);
    assert.equal(publicados().length, 1);
});

test('falha de publicação (WAV recusado) não deixa faixa nem integração', async () => {
    const s = sessao(criarArmazenamentoMemoria());
    const r = await s.integracao.publicarEIntegrar({ ...base, render: renderFalso(1.5), nome: 'Estouro', destino: 'faixa' });
    assert.equal(r.ok, false);
    assert.equal(publicados().length, 0);
    assert.deepEqual(await s.servico.listarIntegracoes(), []);
});

test('o boot do catálogo não cria o banco do Studio para quem nunca o usou', async () => {
    const { bancoStudioExiste, iniciarCatalogoPublicado, NOME_BANCO_STUDIO_BOOT } = await import('../studio/catalogo-boot.js');
    const { NOME_BANCO_STUDIO } = await import('../studio/repositorio.js');
    assert.equal(NOME_BANCO_STUDIO_BOOT, NOME_BANCO_STUDIO);
    let aberturas = 0;
    const idb = (bancos) => ({ databases: async () => bancos, open: () => { aberturas += 1; throw new Error('não deveria abrir'); } });
    assert.equal(await bancoStudioExiste(idb([{ name: 'outro' }])), false);
    assert.equal(await bancoStudioExiste(idb([{ name: NOME_BANCO_STUDIO }])), true);
    assert.equal(await bancoStudioExiste({ open() {} }), true, 'sem databases(): abre normalmente');
    assert.equal(await bancoStudioExiste({ databases: async () => { throw new Error('x'); } }), true);
    const r = await iniciarCatalogoPublicado({ indexedDB: idb([]) });
    assert.deepEqual(r, { ignorado: true, motivo: 'sem-banco' });
    assert.equal(aberturas, 0);
});

test('obterCatalogoPublicado é idempotente: boot e Studio compartilham a mesma instância e a mesma escuta', async () => {
    const { obterCatalogoPublicado, iniciarCatalogoPublicado, CHAVE_CATALOGO_PUBLICADO } = await import('../studio/catalogo-boot.js');
    const { criarIntegracaoNavegador } = await import('../studio/integracao-navegador.js');
    const alvo = {};
    let ouvintes = 0;
    const doc = { addEventListener: () => { ouvintes += 1; }, dispatchEvent: () => {}, createElement: globalThis.document.createElement };
    const repositorio = criarRepositorioStudio({ armazenamento: criarArmazenamentoMemoria() });
    // duas chamadas concorrentes (boot e Studio) devolvem a mesma coisa e registram a escuta uma vez
    const [a, b] = await Promise.all([obterCatalogoPublicado({ alvo, doc, repositorio }), obterCatalogoPublicado({ alvo, doc, repositorio })]);
    assert.equal(a, b);
    assert.equal(alvo[CHAVE_CATALOGO_PUBLICADO], a);
    assert.equal(ouvintes, 5);
    assert.equal(await obterCatalogoPublicado({ alvo, doc }), a);
    assert.equal(ouvintes, 5);
    // o boot depois do Studio reutiliza a instância; banco inexistente não impede o Studio de criar a sua
    const idbVazio = { databases: async () => [] };
    const sobBoot = await iniciarCatalogoPublicado({ alvo, doc, indexedDB: idbVazio, repositorio });
    assert.equal(sobBoot.integracao, a.integracao);
    const alvo2 = {};
    assert.deepEqual(await iniciarCatalogoPublicado({ alvo: alvo2, doc, indexedDB: idbVazio }), { ignorado: true, motivo: 'sem-banco' });
    assert.equal(alvo2[CHAVE_CATALOGO_PUBLICADO], undefined);
    const doStudio = await obterCatalogoPublicado({ alvo: alvo2, doc, repositorio, biblioteca: criarBibliotecaNavegador({ doc: globalThis.document }), cenas: criarCenasNavegador() });
    assert.equal(alvo2[CHAVE_CATALOGO_PUBLICADO], doStudio);
    // o caminho real do Studio usa o global da sessão
    delete globalThis[CHAVE_CATALOGO_PUBLICADO];
    const x = await criarIntegracaoNavegador({ repositorio, doc });
    const y = await criarIntegracaoNavegador({ repositorio, doc });
    assert.equal(x.integracao, y.integracao);
    delete globalThis[CHAVE_CATALOGO_PUBLICADO];
});

test('abrir um preset limpa a biblioteca e as publicações voltam quando ele termina', async () => {
    const { obterCatalogoPublicado } = await import('../studio/catalogo-boot.js');
    const armazenamento = criarArmazenamentoMemoria();
    const s = sessao(armazenamento);
    await s.integracao.publicarEIntegrar({ ...base, render: renderFalso(), nome: 'Vento', destino: 'faixa', publicacaoId: 'pub-vento' });
    /** @type {Map<string, Array<() => void>>} */
    const ouvintes = new Map();
    const doc = {
        addEventListener: (tipo, fn) => { ouvintes.set(tipo, [...(ouvintes.get(tipo) ?? []), fn]); },
        dispatchEvent: () => {}, createElement: globalThis.document.createElement,
    };
    const emitir = (tipo) => { for (const fn of ouvintes.get(tipo) ?? []) fn({}); };
    const repositorio = criarRepositorioStudio({ armazenamento });
    await obterCatalogoPublicado({ alvo: {}, doc, repositorio, biblioteca: s.biblioteca, cenas: criarCenasNavegador() });
    clearSongStateRegistryForTests();
    emitir('jukeboxSongsCleared');
    globalThis.__isLoadingPreset = true;
    emitir('songsUpdated');
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(publicados().length, 0, 'durante o carregamento nada volta');
    globalThis.__isLoadingPreset = false;
    emitir('songsUpdated');
    await new Promise((r) => setTimeout(r, 20));
    assert.deepEqual(publicados().map((e) => e.publicacao.publicacaoId), ['pub-vento']);
    emitir('songsUpdated');
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(publicados().length, 1, 'só recarrega uma vez por limpeza');
    delete globalThis.__isLoadingPreset;
});
