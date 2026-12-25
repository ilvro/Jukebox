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
const { obterCena, registrarCenaIntegrada, registrarCenasAdaptativas, estadoDaCena, activateSceneById, getActiveSceneId, migrarCenaParaReserva, clearActiveScene } = await import('../scenes.js');
const { pedidoDeProntidao, pedidoDeCena, pedidoDeParar } = await import('../mesa.js');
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
async function montar({ falharCanal = false, remoto = false, suspenso = false } = {}) {
    clearActiveScene();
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
    if (suspenso) ctx.state = 'suspended';
    const estado = { remoto };
    const adaptador = criarAdaptadorCenas({
        servico: /** @type {any} */ (servicoVisto), abrirSaida: () => ({ contexto: ctx, entrada: ctx.destination }), remotoAtivo: () => estado.remoto,
        agendarRepeticao: () => () => {}, esperar: async () => {},
    });
    const soltar = registrarCenasAdaptativas(adaptador);
    const cenaId = idDaCenaPublicada('pub-viva');
    // a integração preserva o modo escolhido antes (outro teste pode ter escolhido a reserva)
    const cena = obterCena(cenaId);
    registrarCenaIntegrada({ ...cena, adaptativa: { ...cena.adaptativa, modo: 'completo' } });
    const ref = { app: 'jukebox', tipo: 'cena-sonora', id: cenaId };
    const fim = () => { clearActiveScene(); soltar(); adaptador.descartar(); };
    const soando = () => ctx.log.fontes.filter((f) => f.fim === null).length;
    return { servico, integracao, adaptador, cenaId, ref, ctx, estado, fim, soando };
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

const pausa = () => new Promise((r) => setTimeout(r, 5));

test('MA12b: pedido da Mesa antes do preparo recusa com motivo e prepara sem tocar; depois toca o pacote', async () => {
    const m = await montar();
    const antes = pedidoDeCena({ ref: m.ref }, { app: 'mesa' });
    assert.deepEqual(antes, { ok: false, motivo: A.PREPARANDO });
    assert.equal(m.adaptador.classificar(obterCena(m.cenaId)).pacote, 'preparando');
    await esperarPreparo(m);
    assert.equal(m.soando(), 0, 'a conclusão do preparo não inicia som');
    assert.equal(getActiveSceneId(), null);
    assert.deepEqual(pedidoDeCena({ ref: m.ref }, { app: 'mesa' }), { ok: true });
    await pausa();
    assert.equal(getActiveSceneId(), m.cenaId);
    assert.ok(m.soando() > 0);
    assert.equal(m.adaptador.runtime.modoAtual(), 'completo');
    // parar pela Mesa: nada fica soando
    assert.deepEqual(await pedidoDeParar({ ms: 0 }), { ok: true });
    assert.equal(m.soando(), 0);
    assert.equal(getActiveSceneId(), null);
    m.fim();
});

test('MA12b: o Atlas, que ignora recusas, recebe a reserva enquanto o pacote prepara; nunca os dois juntos', async () => {
    const m = await montar();
    const r = pedidoDeCena({ ref: m.ref }, { app: 'atlas' });
    assert.equal(r.ok, true);
    await pausa();
    assert.equal(m.adaptador.runtime.modoAtual(), 'reserva');
    assert.equal(m.soando(), 0, 'o pacote não toca junto com a reserva');
    m.fim();
});

test('MA12b: ativação local prepara e toca; outra ativação no meio cancela o preparo velho', async () => {
    let m = await montar();
    assert.equal(activateSceneById(m.cenaId, { chamador: 'local' }).ok, true);
    await esperarPreparo(m);
    await pausa();
    assert.equal(getActiveSceneId(), m.cenaId);
    assert.ok(m.soando() > 0);
    m.fim();

    m = await montar();
    activateSceneById(m.cenaId, { chamador: 'local' });
    // antes de terminar o preparo, o operador para tudo
    clearActiveScene();
    await esperarPreparo(m);
    await pausa();
    assert.equal(m.soando(), 0, 'o preparo concluído de uma ativação substituída não toca');
    assert.equal(getActiveSceneId(), null);
    m.fim();
});

test('MA12b: áudio bloqueado deixa a cena anterior e um erro claro, sem dupla reprodução', async () => {
    const m = await montar({ suspenso: true });
    await m.adaptador.preparar(obterCena(m.cenaId));
    assert.equal(registrarCenaIntegrada({ id: 'cena-antiga', name: 'Antiga', tracks: [{ title: 'Nada' }] }).ok, true);
    const r = pedidoDeCena({ ref: m.ref }, { app: 'mesa' });
    assert.equal(r.ok, true, 'a resposta sai na hora');
    await pausa();
    assert.equal(m.soando(), 0);
    assert.equal(getActiveSceneId(), null, 'volta à cena anterior (nenhuma)');
    m.fim();
});

test('MA12b: nova versão publicada com a cena tocando não troca a execução até a próxima ativação', async () => {
    const m = await montar();
    await esperarPreparo(m);
    pedidoDeCena({ ref: m.ref }, { app: 'mesa' });
    await pausa();
    assert.equal(m.adaptador.runtime.referencia()?.versao, 1);
    const outro = projetoCurto({ revision: 2 });
    outro.extensions.adaptativa.data.states[0].gains.ambiente = 0.9;
    const v2 = await publicarComposicao({ servico: m.servico, integracao: m.integracao, projeto: outro, nome: 'Taverna Viva', reserva: { stateId: 'calmo' }, publicacaoId: 'pub-viva', obterPcm });
    assert.ok(v2.ok);
    assert.equal(obterCena(m.cenaId).adaptativa.versao, 2);
    assert.equal(m.adaptador.runtime.referencia()?.versao, 1, 'a revisão em execução fica até a troca explícita');
    assert.notEqual(m.adaptador.classificar(obterCena(m.cenaId)).pacote, 'pronto', 'a versão nova ainda precisa ser preparada');
    await esperarPreparo(m);
    assert.equal(m.adaptador.runtime.referencia()?.versao, 1, 'preparar a nova não mexe na que toca');
    assert.ok(m.soando() > 0);
    m.fim();
});

test('MA12b: pacote com canal faltando recusa a ativação completa com o motivo e não toca nada', async () => {
    const m = await montar({ falharCanal: true });
    await m.adaptador.preparar(obterCena(m.cenaId));
    const r = pedidoDeCena({ ref: m.ref }, { app: 'atlas' });
    assert.equal(r.ok, false);
    assert.match(r.motivo, /Falta o áudio.*escolha o modo reserva/);
    await pausa();
    assert.equal(m.soando(), 0);
    assert.equal(m.adaptador.runtime.modoAtual(), null);
    m.fim();
});

test('MA12b: migrar para a reserva para o pacote antes de a reserva entrar', async () => {
    const m = await montar();
    await esperarPreparo(m);
    pedidoDeCena({ ref: m.ref }, { app: 'mesa' });
    await pausa();
    assert.equal(m.adaptador.runtime.modoAtual(), 'completo');
    assert.equal(migrarCenaParaReserva().ok, true);
    await pausa();
    assert.equal(m.soando(), 0, 'o pacote saiu');
    assert.equal(m.adaptador.runtime.modoAtual(), 'reserva');
    assert.equal(getActiveSceneId(), m.cenaId);
    clearActiveScene();
    assert.equal(m.adaptador.runtime.modoAtual(), null, 'parar a cena tira o modo reserva do cartão');
    m.fim();
});
