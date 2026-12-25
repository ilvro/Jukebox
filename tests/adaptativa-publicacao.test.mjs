// MA10b: publicação da composição (canais, reserva e cena), reabertura e preset portátil para outro perfil.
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
const { criarArmazenamentoMemoria, criarRepositorioStudio, STORES_STUDIO } = await import('../studio/repositorio.js');
const { criarServicoPublicacoes, validarManifesto, CODIGOS_PUBLICACAO } = await import('../studio/publicacao.js');
const { criarIntegracaoBiblioteca, idDaCenaPublicada } = await import('../studio/integracao.js');
const { criarBibliotecaNavegador, criarCenasNavegador } = await import('../studio/biblioteca-navegador.js');
const { clearSongStateRegistryForTests } = await import('../song-state.mjs');
const { obterCena, registrarCenaIntegrada } = await import('../scenes.js');
const { publicarComposicao } = await import('../adaptativa/publicacao.js');
const { verificarPacote } = await import('../adaptativa/pacote.js');
const { lerMidiaDoItem, resolverArquivosDoItem, planejarEscritaPreset, executarPlanoDePreset, removerReferenciados, CODIGOS_PRESET_FORMATO } = await import('../studio/preset-formato.mjs');
const { projetoCurto, pcmCurto, QUADROS_CURTOS } = await import('./fixtures/adaptativa-pacote.mjs');

function sessao(armazenamento) {
    clearSongStateRegistryForTests();
    const repositorio = criarRepositorioStudio({ armazenamento });
    const servico = criarServicoPublicacoes({ repositorio, criarUrl: () => 'blob:x', revogarUrl: () => {} });
    const biblioteca = criarBibliotecaNavegador({ doc: globalThis.document, storage: globalThis.localStorage });
    const integracao = criarIntegracaoBiblioteca({ servico, biblioteca, cenas: criarCenasNavegador() });
    return { repositorio, servico, integracao };
}

const pcm = pcmCurto();
const obterPcm = async (/** @type {string} */ hash) => { const p = pcm.get(hash); if (!p) throw new Error('decode falhou'); return p; };

/** Publica a composição curta; `projeto` muda a entrada (outra revisão = outro áudio). */
async function publicar(s, extra = {}) {
    return publicarComposicao({ servico: s.servico, integracao: s.integracao, projeto: projetoCurto(), nome: 'Taverna Viva', reserva: { stateId: 'calmo' }, publicacaoId: 'pub-viva', obterPcm, ...extra });
}

const bytesDe = async (/** @type {Blob} */ b) => new Uint8Array(await b.arrayBuffer());

test('MA10b: publicar grava canais antes da versão; reabrir resolve o pacote e a cena guarda a referência', async () => {
    const armazenamento = criarArmazenamentoMemoria();
    let s = sessao(armazenamento);
    const r = await publicar(s);
    assert.equal(r.ok, true, /** @type {any} */ (r).mensagem);
    if (!r.ok) return;
    assert.equal(r.integrada, true);
    const m = r.manifesto;
    assert.equal(validarManifesto(m).ok, true);
    assert.equal(m.destino, 'cena');
    assert.equal(m.canais, 2);
    assert.equal(m.quadros, QUADROS_CURTOS - 100, 'a reserva é o loop, que repete sem a introdução');
    assert.equal(m.adaptativa?.fallback.hash, m.hash);
    const cena = obterCena(idDaCenaPublicada('pub-viva'));
    assert.deepEqual(cena.adaptativa, { publicacaoId: 'pub-viva', versao: 1, compositionId: 'curta', revision: 1, modo: 'completo' });
    assert.deepEqual(cena.tracks[0].regions[0].effects, ['loop']);

    // reiniciar: só o banco; o pacote inteiro (canais + reserva) confere
    s.repositorio.fechar();
    s = sessao(armazenamento);
    const [versao] = await s.servico.listarVersoes({ publicacaoId: 'pub-viva' });
    const arquivos = new Map();
    for (const c of versao.adaptativa.channels) arquivos.set(c.hash, await bytesDe(await s.servico.obterArquivoAdaptativo(c.hash)));
    arquivos.set(versao.hash, await bytesDe(await s.servico.obterArquivoAdaptativo(versao.hash)));
    const v = await verificarPacote({ manifesto: versao.adaptativa, obterArquivo: (a) => arquivos.get(a.hash) ?? null });
    assert.equal(v.ok, true, JSON.stringify(v));
});

test('MA10b: o canal é gravado uma vez só e a versão não existe sem ele', async () => {
    const s = sessao(criarArmazenamentoMemoria());
    const r = await publicar(s);
    assert.ok(r.ok);
    if (!r.ok) return;
    const [c] = r.manifesto.adaptativa.channels;
    const bytes = await bytesDe(await s.servico.obterArquivoAdaptativo(c.hash));
    assert.deepEqual(await s.servico.gravarArquivoAdaptativo({ hash: c.hash, bytes }), { ok: true, criado: false });
    const errado = await s.servico.gravarArquivoAdaptativo({ hash: 'f'.repeat(64), bytes });
    assert.ok(!errado.ok && errado.codigo === CODIGOS_PUBLICACAO.HASH_DIVERGENTE);
    // publicar a versão sem os canais gravados é recusado
    const reserva = await bytesDe(await s.servico.obterArquivoAdaptativo(r.manifesto.hash));
    const semCanal = await s.servico.publicarWav({
        bytes: reserva, projectId: 'prj-curto', projectRevision: 1, nome: 'x', destino: 'cena', picoAmostra: 0.5,
        adaptativa: { ...r.manifesto.adaptativa, channels: [{ ...c, hash: 'e'.repeat(64) }] },
    });
    assert.ok(!semCanal.ok && semCanal.codigo === CODIGOS_PUBLICACAO.NAO_ENCONTRADA);
    // pacote em faixa comum também é recusado
    const comoFaixa = await s.servico.publicarWav({ bytes: reserva, projectId: 'prj-curto', projectRevision: 1, nome: 'x', destino: 'faixa', picoAmostra: 0.5, adaptativa: r.manifesto.adaptativa });
    assert.equal(comoFaixa.ok, false);
});

test('MA10b: quota ou cancelamento entre canais e versão mantém a versão anterior', async () => {
    let estourarVersao = false;
    const armazenamento = criarArmazenamentoMemoria({
        aoExecutarOperacao: ({ store, operacao }) => {
            if (estourarVersao && store === STORES_STUDIO.PUBLICATIONS && operacao === 'put') { const e = new Error('cheio'); e.name = 'QuotaExceededError'; throw e; }
        },
    });
    const s = sessao(armazenamento);
    const v1 = await publicar(s);
    assert.ok(v1.ok);
    // outra revisão: áudio diferente, mas a versão não cabe
    const outro = projetoCurto({ revision: 2 });
    outro.extensions.adaptativa.data.states[0].gains.ambiente = 0.9;
    estourarVersao = true;
    const cheio = await publicar(s, { projeto: outro });
    assert.equal(cheio.ok, false);
    estourarVersao = false;
    const ctrl = new AbortController();
    ctrl.abort();
    const cancelada = await publicar(s, { projeto: outro, signal: ctrl.signal });
    assert.ok(!cancelada.ok && cancelada.cancelado);
    const versoes = await s.servico.listarVersoes({ publicacaoId: 'pub-viva' });
    assert.deepEqual(versoes.map((v) => v.versao), [1]);
    assert.equal(obterCena(idDaCenaPublicada('pub-viva')).adaptativa.versao, 1);
    const v2 = await publicar(s, { projeto: outro });
    assert.ok(v2.ok && v2.manifesto.versao === 2);
});

test('MA10b: a cena preserva o modo "reserva" escolhido ao receber nova versão', async () => {
    const s = sessao(criarArmazenamentoMemoria());
    await publicar(s);
    const id = idDaCenaPublicada('pub-viva');
    const cena = obterCena(id);
    assert.equal(registrarCenaIntegrada({ ...cena, adaptativa: { ...cena.adaptativa, modo: 'reserva' } }).ok, true);
    const outro = projetoCurto({ revision: 2 });
    outro.extensions.adaptativa.data.states[0].gains.ambiente = 0.8;
    const v2 = await publicar(s, { projeto: outro });
    assert.ok(v2.ok && v2.integrada);
    assert.deepEqual([obterCena(id).adaptativa.versao, obterCena(id).adaptativa.modo], [2, 'reserva']);
});

/** Salva o item da reserva num "preset" (Map nome -> bytes) pelo plano real. */
async function salvarPreset(s, manifesto, pasta = new Map()) {
    const arquivos = new Map(manifesto.adaptativa.channels.map((c) => [c.ref, c.hash]));
    const adaptativa = { publicacao: manifesto, arquivos: [...arquivos].map(([arquivo, hash]) => ({ arquivo, hash })) };
    const plano = planejarEscritaPreset({
        modo: 'pasta', existe: (n) => pasta.has(n),
        itens: [{
            chave: 'k1', tituloAtual: 'Taverna Viva', tituloPersistido: null, fileTitlePersistido: null, audioEditado: false, formatoNovo: 'wav',
            publicacao: { publicacaoId: manifesto.publicacaoId, versao: manifesto.versao, hash: manifesto.hash }, adaptativa, campos: {},
        }],
    });
    assert.ok(plano.ok, JSON.stringify(plano));
    if (!plano.ok) return { plano, pasta };
    let manifestoPreset = null;
    const r = await executarPlanoDePreset({
        plano,
        io: {
            gravarAudio: async (i) => { pasta.set(i.audio.nome, await bytesDe(await s.servico.obterArquivoAdaptativo(manifesto.hash))); },
            gravarImagem: async (i) => { pasta.set(i.imagem.nome, new Uint8Array([0xff, 0xd8])); },
            gravarCanal: async (_i, c) => { pasta.set(c.nome, await bytesDe(await s.servico.obterArquivoAdaptativo(c.hash))); },
            gravarManifesto: async (entradas) => { manifestoPreset = entradas; },
        },
    });
    assert.equal(r.ok, true, /** @type {any} */ (r).mensagem);
    return { plano, pasta, manifestoPreset };
}

test('MA10b: preset leva canais e manifesto; outro perfil importa a mesma versão e refaz a cena', async () => {
    const origem = sessao(criarArmazenamentoMemoria());
    const pub = await publicar(origem);
    assert.ok(pub.ok);
    if (!pub.ok) return;
    const { plano, pasta, manifestoPreset } = await salvarPreset(origem, pub.manifesto);
    assert.ok(plano.ok);
    const canais = plano.itens[0].canais;
    assert.equal(canais.length, pub.manifesto.adaptativa.channels.length);
    assert.ok(canais.every((c) => c.gravar && pasta.has(c.nome)));
    assert.deepEqual(plano.gravar.filter((g) => g.tipo === 'canal').map((g) => g.nome), canais.map((c) => c.nome));
    const [entrada] = manifestoPreset;
    assert.equal(entrada.midia.adaptativa.versao, 1);

    // salvar de novo na mesma pasta: canais existentes não são regravados nem removidos
    const segunda = await salvarPreset(origem, pub.manifesto, pasta);
    assert.ok(segunda.plano.ok && segunda.plano.itens[0].canais.every((c) => !c.gravar));
    assert.ok(!segunda.plano.removerDepois.some((n) => canais.some((c) => c.nome === n)));
    assert.deepEqual(removerReferenciados(canais.map((c) => c.nome), [entrada]), []);

    // outro perfil: banco vazio
    const destino = sessao(criarArmazenamentoMemoria());
    const resolvido = resolverArquivosDoItem({ item: entrada, titulosCandidatos: ['Taverna Viva'], temArquivo: (n) => pasta.has(n) });
    assert.ok(resolvido.ok && resolvido.adaptativa && resolvido.faltamCanais.length === 0);
    if (!resolvido.ok || !resolvido.adaptativa) return;
    for (const a of resolvido.adaptativa.arquivos) {
        assert.deepEqual(await destino.servico.gravarArquivoAdaptativo({ hash: a.hash, bytes: pasta.get(a.arquivo) }), { ok: true, criado: true });
    }
    const imp = await destino.servico.importarVersao({ manifesto: resolvido.adaptativa.publicacao, bytes: pasta.get(resolvido.nomeAudio) });
    assert.deepEqual(imp, { ok: true, criada: true });
    assert.deepEqual(await destino.servico.importarVersao({ manifesto: resolvido.adaptativa.publicacao, bytes: pasta.get(resolvido.nomeAudio) }), { ok: true, criada: false });
    const reg = await destino.servico.registrarIntegracao({ publicacaoId: 'pub-viva', versao: 1, destino: 'cena' });
    assert.ok(reg.ok);
    if (!reg.ok) return;
    const fim = await destino.integracao.integrar(reg.integracao.integracaoId);
    assert.ok(fim.ok && fim.integrada);
    assert.equal(obterCena(idDaCenaPublicada('pub-viva')).adaptativa.versao, 1);

    // sem um canal: o pacote não entra, a reserva ainda resolve
    const semCanal = new Map(pasta);
    semCanal.delete(canais[0].nome);
    const parcial = resolverArquivosDoItem({ item: entrada, titulosCandidatos: ['Taverna Viva'], temArquivo: (n) => semCanal.has(n) });
    assert.ok(parcial.ok && parcial.faltamCanais.length === 1);
});

test('MA10b: mesma versão com outro áudio é conflito; importar exige os canais', async () => {
    const origem = sessao(criarArmazenamentoMemoria());
    const pub = await publicar(origem);
    assert.ok(pub.ok);
    if (!pub.ok) return;
    const reserva = await bytesDe(await origem.servico.obterArquivoAdaptativo(pub.manifesto.hash));
    const destino = sessao(criarArmazenamentoMemoria());
    const semCanais = await destino.servico.importarVersao({ manifesto: pub.manifesto, bytes: reserva });
    assert.ok(!semCanais.ok && semCanais.codigo === CODIGOS_PUBLICACAO.NAO_ENCONTRADA);
    // outro perfil publicou a sua própria "versão 1" de pub-viva, com outro áudio
    const outroProjeto = projetoCurto();
    outroProjeto.extensions.adaptativa.data.states[0].gains.ambiente = 0.7;
    const alheia = await publicar(destino, { projeto: outroProjeto });
    assert.ok(alheia.ok && alheia.manifesto.versao === 1 && alheia.manifesto.hash !== pub.manifesto.hash);
    for (const c of pub.manifesto.adaptativa.channels) {
        await destino.servico.gravarArquivoAdaptativo({ hash: c.hash, bytes: await bytesDe(await origem.servico.obterArquivoAdaptativo(c.hash)) });
    }
    const conflito = await destino.servico.importarVersao({ manifesto: pub.manifesto, bytes: reserva });
    assert.ok(!conflito.ok && conflito.codigo === CODIGOS_PUBLICACAO.CONFLITO_VERSAO);
    const [mantida] = await destino.servico.listarVersoes({ publicacaoId: 'pub-viva' });
    assert.equal(mantida.hash, alheia.manifesto.hash);
});

test('MA10b: midia.adaptativa inválida é recusada; leitor sem a extensão vê só a reserva', async () => {
    const s = sessao(criarArmazenamentoMemoria());
    const pub = await publicar(s);
    assert.ok(pub.ok);
    if (!pub.ok) return;
    const m = pub.manifesto;
    const item = (adaptativa, extra = {}) => ({
        currentTitle: 'Taverna Viva',
        midia: { versao: 1, audio: { arquivo: 'Taverna Viva.wav', formato: 'wav', mime: 'audio/wav', hash: m.hash, publicacaoId: 'pub-viva', publicacaoVersao: 1, ...extra }, adaptativa },
    });
    assert.ok(lerMidiaDoItem(item({ versao: 1, publicacao: m })).ok);
    for (const ruim of [
        { versao: 2, publicacao: m },
        { versao: 1, publicacao: { ...m, hash: 'b'.repeat(64) } },
        { versao: 1, publicacao: { ...m, publicacaoId: 'outra' } },
        { versao: 1, publicacao: { ...m, adaptativa: { ...m.adaptativa, channels: [{ ...m.adaptativa.channels[0], ref: '../x.wav' }] } } },
        { versao: 1, publicacao: { ...m, adaptativa: { ...m.adaptativa, channels: [{ ...m.adaptativa.channels[0], ref: 'x.mp3' }] } } },
    ]) {
        const r = lerMidiaDoItem(item(ruim));
        assert.ok(!r.ok && r.codigo === CODIGOS_PRESET_FORMATO.MIDIA_INVALIDA, JSON.stringify(ruim).slice(0, 80));
    }
    // o leitor legado só olha midia.audio: a reserva continua um WAV comum
    const semExtensao = item(undefined);
    delete semExtensao.midia.adaptativa;
    const r = resolverArquivosDoItem({ item: semExtensao, titulosCandidatos: ['Taverna Viva'], temArquivo: () => true });
    assert.ok(r.ok && r.adaptativa === null && r.nomeAudio === 'Taverna Viva.wav');
});
