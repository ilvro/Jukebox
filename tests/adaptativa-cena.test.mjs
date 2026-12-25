// MA12: cena adaptativa. Decisões puras e prontidão/ativação reais (publicação, adaptador e scenes.js sobre DOM falso).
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
const { criarArmazenamentoMemoria, criarRepositorioStudio } = await import('../studio/repositorio.js');
const { criarServicoPublicacoes } = await import('../studio/publicacao.js');
const { criarIntegracaoBiblioteca, idDaCenaPublicada } = await import('../studio/integracao.js');
const { criarBibliotecaNavegador, criarCenasNavegador } = await import('../studio/biblioteca-navegador.js');
const { clearSongStateRegistryForTests } = await import('../song-state.mjs');
const { obterCena, registrarCenaIntegrada, registrarCenasAdaptativas, estadoDaCena } = await import('../scenes.js');
const { pedidoDeProntidao } = await import('../mesa.js');
const { publicarComposicao } = await import('../adaptativa/publicacao.js');
const { criarAdaptadorCenas } = await import('../adaptativa/runtime-navegador.js');
const { prontidaoAdaptativa, decidirAtivacaoAdaptativa, TEXTOS_CENA_ADAPTATIVA: T } = await import('../adaptativa/cena.mjs');
const { AVISOS_COMPATIBILIDADE: A } = await import('../adaptativa/compatibilidade.mjs');
const { limparFontesDeSessaoParaTestes } = await import('../mixing/fonte-sessao.mjs');
const { criarContextoFalso } = await import('./fixtures/contexto-audio-falso.mjs');
const { projetoCurto, pcmCurto, TAXA_CURTA } = await import('./fixtures/adaptativa-pacote.mjs');

const pcm = pcmCurto();
const obterPcm = async (/** @type {string} */ hash) => pcm.get(hash);

/** Publica a composição curta e liga o adaptador com um contexto falso na taxa do pacote. */
async function montar({ falharCanal = false, remoto = false } = {}) {
    clearSongStateRegistryForTests();
    limparFontesDeSessaoParaTestes();
    const repositorio = criarRepositorioStudio({ armazenamento: criarArmazenamentoMemoria() });
    const servico = criarServicoPublicacoes({ repositorio, criarUrl: () => 'blob:x', revogarUrl: () => {} });
    const integracao = criarIntegracaoBiblioteca({ servico, biblioteca: criarBibliotecaNavegador({ doc: globalThis.document, storage: globalThis.localStorage }), cenas: criarCenasNavegador() });
    const pub = await publicarComposicao({ servico, integracao, projeto: projetoCurto(), nome: 'Taverna Viva', reserva: { stateId: 'calmo' }, publicacaoId: 'pub-viva', obterPcm });
    assert.ok(pub.ok && pub.integrada, /** @type {any} */ (pub).mensagem);
    const [primeiro] = /** @type {any} */ (pub).manifesto.adaptativa.channels;
    const servicoVisto = falharCanal ? { ...servico, obterArquivoAdaptativo: async (h) => (h === primeiro.hash ? null : servico.obterArquivoAdaptativo(h)) } : servico;
    const ctx = criarContextoFalso({ sampleRate: TAXA_CURTA });
    const estado = { remoto };
    const adaptador = criarAdaptadorCenas({
        servico: /** @type {any} */ (servicoVisto), abrirSaida: () => ({ contexto: ctx, entrada: ctx.destination }), remotoAtivo: () => estado.remoto,
        agendarRepeticao: () => () => {},
    });
    const soltar = registrarCenasAdaptativas(adaptador);
    const cenaId = idDaCenaPublicada('pub-viva');
    // a integração preserva o modo escolhido antes (outro teste pode ter escolhido a reserva)
    const cena = obterCena(cenaId);
    registrarCenaIntegrada({ ...cena, adaptativa: { ...cena.adaptativa, modo: 'completo' } });
    const ref = { app: 'jukebox', tipo: 'cena-sonora', id: cenaId };
    const fim = () => { soltar(); adaptador.descartar(); };
    return { servico, adaptador, cenaId, ref, ctx, estado, fim };
}

/** Espera o preparo em segundo plano terminar. */
const esperarPreparo = async (m) => { await m.adaptador.preparar(obterCena(m.cenaId)); };

test('MA12a: prontidão conta a reserva e as companheiras, mas só zera com o modo escolhido validado', () => {
    const base = { total: 2, faltandoConvencional: 0, reservaPronta: true, escolha: /** @type {const} */ ('completo'), remoto: false };
    assert.deepEqual(prontidaoAdaptativa({ ...base, pacote: 'pronto' }), { faltando: 0, classificacao: 'completo', motivo: null });
    assert.deepEqual(prontidaoAdaptativa({ ...base, pacote: 'preparando' }), { faltando: 1, classificacao: 'indisponivel', motivo: T.PREPARANDO });
    assert.deepEqual(prontidaoAdaptativa({ ...base, pacote: 'nao-carregado' }), { faltando: 1, classificacao: 'indisponivel', motivo: T.NAO_CARREGADO });
    assert.deepEqual(prontidaoAdaptativa({ ...base, pacote: 'falhou', motivoFalha: 'Falta o áudio.' }), { faltando: 1, classificacao: 'indisponivel', motivo: 'Falta o áudio.' });
    assert.equal(prontidaoAdaptativa({ ...base, faltandoConvencional: 2, pacote: 'nao-carregado' }).faltando, 2, 'nunca passa do total');
    assert.deepEqual(prontidaoAdaptativa({ ...base, escolha: 'reserva', pacote: 'falhou' }), { faltando: 0, classificacao: 'reserva', motivo: null });
    assert.deepEqual(prontidaoAdaptativa({ ...base, remoto: true, pacote: 'nao-carregado' }), { faltando: 0, classificacao: 'reserva', motivo: null });
    assert.deepEqual(prontidaoAdaptativa({ ...base, escolha: 'reserva', reservaPronta: false, faltandoConvencional: 1, pacote: 'pronto' }), { faltando: 1, classificacao: 'indisponivel', motivo: null });
});

test('MA12a/b: ativação decide entre completo, reserva, preparar e recusar', () => {
    const base = { escolha: /** @type {const} */ ('completo'), remoto: false, reservaPronta: true };
    assert.deepEqual(decidirAtivacaoAdaptativa({ ...base, pacote: 'pronto', chamador: 'mesa' }), { acao: 'completo' });
    assert.deepEqual(decidirAtivacaoAdaptativa({ ...base, pacote: 'nao-carregado', chamador: 'local' }), { acao: 'preparar-e-iniciar' });
    assert.deepEqual(decidirAtivacaoAdaptativa({ ...base, pacote: 'nao-carregado', chamador: 'mesa' }), { acao: 'recusar', motivo: A.PREPARANDO, preparar: true });
    assert.deepEqual(decidirAtivacaoAdaptativa({ ...base, pacote: 'preparando', chamador: 'mesa' }), { acao: 'recusar', motivo: A.PREPARANDO, preparar: false });
    assert.deepEqual(decidirAtivacaoAdaptativa({ ...base, pacote: 'preparando', chamador: 'atlas' }), { acao: 'reserva', aviso: A.PREPARANDO });
    const falhou = decidirAtivacaoAdaptativa({ ...base, pacote: 'falhou', motivoFalha: 'Falta o áudio.', chamador: 'atlas' });
    assert.equal(falhou.acao, 'recusar', 'pacote parcial não cai na reserva sem ela ser escolhida');
    assert.match(/** @type {any} */ (falhou).motivo, /Falta o áudio\. Para tocar mesmo assim, escolha o modo reserva/);
    assert.deepEqual(decidirAtivacaoAdaptativa({ ...base, escolha: 'reserva', pacote: 'falhou', chamador: 'mesa' }), { acao: 'reserva' });
    assert.deepEqual(decidirAtivacaoAdaptativa({ ...base, remoto: true, pacote: 'pronto', chamador: 'local' }), { acao: 'reserva', aviso: A.REMOTO });
});

test('MA12a: prontidão real sem o Studio: o pedido começa o preparo, e só depois a cena fica pronta', async () => {
    const m = await montar();
    assert.deepEqual(pedidoDeProntidao({ ref: m.ref }), { ok: true, total: 1, faltando: 1, nome: 'Taverna Viva' }, 'preparo em andamento');
    assert.equal(m.adaptador.classificar(obterCena(m.cenaId)).pacote, 'preparando');
    assert.equal(m.ctx.log.fontes.length, 0, 'preparar não toca');
    await esperarPreparo(m);
    assert.deepEqual(pedidoDeProntidao({ ref: m.ref }), { ok: true, total: 1, faltando: 0, nome: 'Taverna Viva' });
    assert.equal(m.ctx.log.fontes.length, 0);
    // com ouvinte remoto, o que toca é a reserva: pronta igual
    m.estado.remoto = true;
    assert.equal(estadoDaCena(m.cenaId).faltando, 0);
    m.fim();
});

test('MA12a: pacote parcial fica indisponível com motivo; a reserva escolhida continua pronta; cena antiga intacta', async () => {
    const m = await montar({ falharCanal: true });
    estadoDaCena(m.cenaId);
    await esperarPreparo(m);
    const c = m.adaptador.classificar(obterCena(m.cenaId));
    assert.equal(c.pacote, 'falhou');
    assert.match(c.motivo, /Falta o áudio/);
    assert.equal(estadoDaCena(m.cenaId).faltando, 1);
    const cena = obterCena(m.cenaId);
    assert.equal(registrarCenaIntegrada({ ...cena, adaptativa: { ...cena.adaptativa, modo: 'reserva' } }).ok, true);
    assert.equal(estadoDaCena(m.cenaId).faltando, 0, 'a reserva escolhida toca');
    // uma cena sem `adaptativa` segue o cálculo de sempre
    assert.equal(registrarCenaIntegrada({ id: 'cena-comum', name: 'Comum', tracks: [{ title: 'Nada carregado' }] }).ok, true);
    assert.deepEqual(estadoDaCena('cena-comum'), { existe: true, nome: 'Comum', total: 1, faltando: 1 });
    m.fim();
});

test('MA12a: sem o adaptador (boot ainda não ligou), o modo completo conta como não preparado', async () => {
    const m = await montar();
    m.fim();
    assert.equal(estadoDaCena(m.cenaId).faltando, 1);
});
