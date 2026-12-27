import test from 'node:test';
import assert from 'node:assert/strict';

import { instalarDomFalso } from './dom-falso.mjs';
import { criarFonte, criarGeradorIdSequencial, criarProjeto, carregarDocumentoProtegido, exportarBytesProtegidos } from '../studio/projeto.mjs';
import { criarSessaoEdicao } from '../studio/gestos.mjs';
import { lerExtensaoAdaptativa } from '../adaptativa/validacao.mjs';
import { montarPainelAdaptativa } from '../studio/adaptativa/painel.js';
import { criarContextoFalso, ganhoDaCamadaFalsa, monitorFalso } from './fixtures/contexto-audio-falso.mjs';
import { criarEnsaioAdaptativo } from '../studio/adaptativa/ensaio.js';
import { DB_MAXIMO, dbParaLinear, formatarDb, interpretarDb, linearParaDb } from '../studio/adaptativa/matriz-formato.mjs';

const TAXA = 48000;
const QUADROS = 768000;
const CAMADAS = ['ambiente', 'caixa', 'cordas', 'bateria'];
const fonte = (c) => criarFonte({ id: `src-${c}`, hash: `h-${c}`, name: `${c}.wav`, mimeType: 'audio/wav', originalSampleRate: TAXA, channels: 1, originalFrames: QUADROS, projectFrames: QUADROS });
const REFERENCIA = {
    Exploração: { ambiente: 0, caixa: -3 },
    Tensão: { ambiente: -3, caixa: -6, cordas: -3 },
    Combate: { ambiente: -6, cordas: 0, bateria: -3 },
    Desfecho: { ambiente: -3, caixa: -3 },
};

function achar(raiz, acao, filtro = () => true) {
    const out = [];
    const visita = (n) => { for (const c of n.children) { if (c.dataset?.studioAdaptativa === acao && filtro(c)) out.push(c); visita(c); } };
    visita(raiz);
    return out;
}
const porAria = (host, acao, aria) => achar(host, acao, (n) => n.getAttribute('aria-label') === aria)[0];
const clicar = (b) => b.dispatchEvent({ type: 'click' });
const mudar = (c, valor) => { c.value = valor; c.dispatchEvent({ type: 'change' }); };
const marcar = (c, v) => { c.checked = v; c.dispatchEvent({ type: 'change' }); };
const dados = (doc) => lerExtensaoAdaptativa(doc).envelope.data;
const tick = () => new Promise((r) => setImmediate(r));

// --- dublês de áudio: o ensaio só pode usar o contexto injetado ---
function criarAudioFalso({ semPcm = [] } = {}) {
    const ctx = criarContextoFalso({ sampleRate: TAXA });
    const log = Object.assign(ctx.log, { iniciar: 0, chamadasProibidas: [] });
    const destino = ctx.createGain();
    const tiques = new Set();
    const agendarRepeticao = (fn) => { tiques.add(fn); return () => tiques.delete(fn); };
    /** Avança o relógio do contexto e roda a manutenção. */
    const passar = (segundos) => { ctx.avancar(segundos); for (const fn of [...tiques]) fn(); };
    const escuta = new Proxy({
        iniciar: async () => { log.iniciar += 1; return { ok: true, contexto: ctx, destino }; },
        registrarDescartavel: () => () => {},
    }, { get: (alvo, k) => { if (!(k in alvo)) log.chamadasProibidas.push(String(k)); return alvo[k]; } });
    const pins = new Set();
    const fontesPcm = {
        obterPcm: (f) => (semPcm.includes(f.id) ? null : { canais: [new Float32Array(QUADROS)], convertedFrames: QUADROS, sampleRate: TAXA }),
        pinar: (f, dono) => { pins.add(`${f.id}|${dono}`); return true; },
        despinar: (f, dono) => { pins.delete(`${f.id}|${dono}`); },
    };
    return { ctx, escuta, fontesPcm, log, pins, agendarRepeticao, passar, tiques };
}

function montar({ audio = criarAudioFalso() } = {}) {
    const dom = instalarDomFalso();
    const host = dom.novoContainer();
    const projeto = criarProjeto({ id: 'p', sampleRate: TAXA, sources: CAMADAS.map(fonte) });
    const estado = { doc: projeto, msgs: [] };
    const sessao = criarSessaoEdicao({ obterDocumento: () => estado.doc, registrar: (d) => ((estado.doc = d), true), gerarId: criarGeradorIdSequencial('n') });
    const ac = new AbortController();
    const ensaio = criarEnsaioAdaptativo({ escuta: audio.escuta, fontesPcm: audio.fontesPcm, agendarRepeticao: audio.agendarRepeticao, aoMudar: () => painel.atualizarProjeto(estado.doc) });
    const painel = montarPainelAdaptativa({
        host, projeto, sessao, editavel: () => true, mensagem: (t, e) => estado.msgs.push({ t, e }), aoEditar: (d) => painel.atualizarProjeto(d),
        signal: ac.signal, gerarId: criarGeradorIdSequencial('g'), localizarFonte: () => {}, decodificar: async () => { throw new Error('não usado'); }, ensaio,
    });
    return { dom, host, estado, sessao, ac, painel, ensaio, audio };
}

/** Monta a Casa vazia só por interações no DOM. */
function montarCasaVazia(m) {
    const { host, estado } = m;
    clicar(achar(host, 'criar-composicao')[0]);
    for (const c of CAMADAS) { mudar(achar(host, 'fonte-nova')[0], `src-${c}`); clicar(achar(host, 'adicionar-camada')[0]); }
    for (let i = 0; i < 4; i++) clicar(achar(host, 'adicionar-estado')[0]);
    const nomes = Object.keys(REFERENCIA);
    nomes.forEach((n, i) => mudar(achar(host, 'nome-estado')[i], n));
    for (const [nome, ganhos] of Object.entries(REFERENCIA)) {
        for (const [camada, db] of Object.entries(ganhos)) mudar(porAria(host, 'ganho', `Estado ${nome}, camada ${camada}, ganho em dB`), String(db));
    }
    marcar(achar(host, 'inicial')[0], true);
    // o loop ainda não tem UI (MA04+): entra direto no documento.
    const d = structuredClone(estado.doc);
    d.extensions.adaptativa.data.loop = { startFrame: 0, endFrame: QUADROS };
    estado.doc = d;
    m.painel.atualizarProjeto(d);
}

test('conversões dB <-> linear: arredondamento, silêncio, recusa de excesso e de infinitos', () => {
    assert.equal(dbParaLinear(0), 1);
    assert.ok(Math.abs(dbParaLinear(-6) - 0.5012) < 1e-3);
    assert.equal(linearParaDb(1), 0);
    assert.equal(linearParaDb(dbParaLinear(-3)), -3);
    assert.equal(linearParaDb(0), null);
    assert.equal(linearParaDb(undefined), null);
    assert.equal(formatarDb(undefined), '');
    assert.equal(formatarDb(dbParaLinear(-6)), '-6');
    assert.equal(interpretarDb('-3').ok, true);
    assert.equal(interpretarDb('-1,5').db, -1.5);
    assert.equal(interpretarDb('12').ok, true);
    assert.equal(interpretarDb('12.1').ok, false);
    assert.match(interpretarDb('13').mensagem, /máximo/);
    for (const ruim of ['', '  ', 'abc', '-Infinity', 'Infinity', 'NaN']) assert.equal(interpretarDb(ruim).ok, false, ruim);
    assert.ok(DB_MAXIMO > 12 && DB_MAXIMO < 12.1);
});

test('monta a Casa vazia só pelo DOM, salva, desfaz por célula e reabre mantendo a matriz', () => {
    const m = montar();
    try {
        montarCasaVazia(m);
        const d = dados(m.estado.doc);
        assert.deepEqual(d.states.map((s) => s.name), Object.keys(REFERENCIA));
        for (const s of d.states) {
            const ref = REFERENCIA[s.name];
            assert.deepEqual(Object.keys(s.gains).sort(), Object.keys(ref).map((c) => d.layers.find((l) => l.name === c).id).sort(), s.name);
            for (const [c, db] of Object.entries(ref)) assert.ok(Math.abs(s.gains[d.layers.find((l) => l.name === c).id] - dbParaLinear(db)) < 1e-12);
        }
        assert.equal(d.initialStateId, d.states[0].id);

        // reabrir via bytes protegidos mantém IDs e matriz
        const leitura = carregarDocumentoProtegido(JSON.parse(new TextDecoder().decode(exportarBytesProtegidos(carregarDocumentoProtegido(m.estado.doc)))));
        assert.equal(leitura.classificacao, 'suportada');
        assert.deepEqual(dados(leitura.documento), d);

        // um desfazer por célula; silêncio explícito remove a chave; Esc/entrada inválida não grava
        const antes = m.sessao.tamanho();
        mudar(porAria(m.host, 'ganho', 'Estado Exploração, camada caixa, ganho em dB'), '-9');
        assert.equal(m.sessao.tamanho().desfazer, antes.desfazer + 1);
        marcar(porAria(m.host, 'silencio', 'Estado Exploração, camada caixa, silêncio'), true);
        const caixa = d.layers.find((l) => l.name === 'caixa').id;
        assert.equal(Object.hasOwn(dados(m.estado.doc).states[0].gains, caixa), false);
        m.sessao.desfazer(); m.painel.atualizarProjeto(m.estado.doc);
        assert.ok(Math.abs(dados(m.estado.doc).states[0].gains[caixa] - dbParaLinear(-9)) < 1e-12);
        const n = m.sessao.tamanho().desfazer;
        mudar(porAria(m.host, 'ganho', 'Estado Exploração, camada caixa, ganho em dB'), '20');
        assert.equal(m.sessao.tamanho().desfazer, n);
        assert.match(m.estado.msgs.at(-1).t, /máximo/);
        assert.equal(JSON.stringify(m.estado.msgs.at(-1).e), 'true');
        m.sessao.desfazer(); m.painel.atualizarProjeto(m.estado.doc);
        assert.ok(Math.abs(dados(m.estado.doc).states[0].gains[caixa] - dbParaLinear(-3)) < 1e-12);
    } finally { m.ac.abort(); m.dom.restaurar(); }
});

test('estados: ordenar, ícone, duplicar copia ganhos, remover com dependências pede confirmação e desfaz', () => {
    const m = montar();
    try {
        montarCasaVazia(m);
        const nomes = () => dados(m.estado.doc).states.map((s) => s.name);
        clicar(achar(m.host, 'descer')[0]);
        assert.deepEqual(nomes(), ['Tensão', 'Exploração', 'Combate', 'Desfecho']);
        assert.equal(achar(m.host, 'subir')[0].disabled, true);
        mudar(achar(m.host, 'icone')[0], '😰');
        assert.equal(dados(m.estado.doc).states[0].icon, '😰');
        clicar(achar(m.host, 'duplicar')[0]);
        const d = dados(m.estado.doc);
        const copia = d.states.at(-1);
        assert.equal(copia.name, 'Tensão (cópia)');
        assert.deepEqual(copia.gains, d.states[0].gains);
        assert.notEqual(copia.id, d.states[0].id);

        const inicial = d.initialStateId;
        const linhaInicial = d.states.findIndex((s) => s.id === inicial);
        clicar(achar(m.host, 'remover-estado')[linhaInicial]);
        assert.equal(dados(m.estado.doc).states.length, 5, 'pede confirmação antes');
        assert.equal(achar(m.host, 'confirmacao-estado').length, 1);
        clicar(achar(m.host, 'confirmar-remocao-estado')[0]);
        assert.equal(dados(m.estado.doc).states.length, 4);
        assert.equal(dados(m.estado.doc).initialStateId, null);
        assert.ok(achar(m.host, 'problema-estado').some((p) => p.dataset.codigo === 'ESTADO_INICIAL_AUSENTE'));
        m.sessao.desfazer(); m.painel.atualizarProjeto(m.estado.doc);
        assert.equal(dados(m.estado.doc).initialStateId, inicial);
    } finally { m.ac.abort(); m.dom.restaurar(); }
});

test('ensaio: toca o estado, pede a transição com a música andando, e o solo não toca o documento', async () => {
    const m = montar();
    try {
        montarCasaVazia(m);
        const d = structuredClone(m.estado.doc);
        Object.assign(d.extensions.adaptativa.data, {
            grid: { bpm: 120, numerator: 4, denominator: 4, pulseUnit: 4, firstBeatFrame: 0 },
            transitions: [{ id: 'padrao', from: null, to: null, boundary: 'bar', durationPulses: 2, curve: 'linear', priority: 0 }],
        });
        m.estado.doc = d;
        m.painel.atualizarProjeto(d);
        const docAntes = structuredClone(d);
        const texto = (acao) => achar(m.host, acao)[0].textContent;

        clicar(achar(m.host, 'ouvir')[1]); // Tensão
        await tick(); await tick();
        const { log, ctx } = m.audio;
        assert.equal(log.fontes.length, 1);
        const [f] = log.fontes;
        assert.ok(f.inicio > 10 && f.loop && f.loopStart === 0 && f.loopEnd === QUADROS / TAXA && f.offset === 0);
        const g = (i, t = f.inicio) => ganhoDaCamadaFalsa(f, i).valorEm(t);
        [-3, -6, -3].forEach((db, i) => assert.ok(Math.abs(g(i) - dbParaLinear(db)) < 1e-12));
        assert.equal(g(3), 0);
        assert.equal(texto('status-ensaio'), 'Ouvindo Tensão');
        assert.ok(m.audio.pins.size > 0);

        // solo da camada "cordas": só ela soa; documento intacto
        marcar(achar(m.host, 'solo', (n) => n.getAttribute('aria-label').includes('cordas'))[0], true);
        assert.deepEqual([0, 1, 2, 3].map((i) => monitorFalso(f, i).gain.value), [0, 0, 1, 0]);
        assert.deepEqual(m.estado.doc, docAntes);

        // outro estado com a música tocando: mesma fonte, troca na próxima barra
        m.audio.passar(0.1 + 5.3);
        clicar(achar(m.host, 'ouvir')[2]); // Combate
        await tick();
        assert.equal(log.fontes.length, 1, 'não reinicia');
        assert.equal(texto('status-ensaio'), 'Ouvindo Tensão. Depois: Combate, na próxima fronteira');
        assert.match(texto('contagem-ensaio'), /^ciclo 1, compasso 3, tempo 3 · troca em 0,7 s$/);
        assert.equal(g(3, f.inicio + 6), 0);
        assert.ok(Math.abs(g(3, f.inicio + 7) - dbParaLinear(-3)) < 1e-9);
        clicar(achar(m.host, 'ensaio-cancelar')[0]);
        assert.equal(texto('status-ensaio'), 'Ouvindo Tensão');
        assert.equal(g(3, f.inicio + 7), 0);
        clicar(achar(m.host, 'ouvir')[2]);
        await tick();
        clicar(achar(m.host, 'ensaio-agora')[0]);
        m.audio.passar(0.2);
        assert.equal(texto('status-ensaio'), 'Tensão → Combate');
        m.audio.passar(1);
        assert.equal(texto('status-ensaio'), 'Ouvindo Combate');

        clicar(achar(m.host, 'ensaio-pausar')[0]);
        assert.equal(texto('status-ensaio'), 'Ouvindo Combate, pausado');
        assert.equal(m.audio.tiques.size, 0);
        clicar(achar(m.host, 'ensaio-pausar')[0]);
        assert.equal(log.fontes.length, 2);

        // editar não muda o que toca; o próximo "Ouvir" recomeça com a versão nova
        mudar(achar(m.host, 'ganho')[3 * 4], '-12');
        assert.equal(log.fontes.length, 2);
        clicar(achar(m.host, 'ouvir')[3]);
        await tick(); await tick();
        assert.equal(log.fontes.length, 3);
        assert.ok(Math.abs(ganhoDaCamadaFalsa(log.fontes[2], 0).valorEm(log.fontes[2].inicio) - dbParaLinear(-12)) < 1e-9);
        assert.ok(log.fontes[1].fim !== null);

        clicar(achar(m.host, 'parar-ensaio')[0]);
        assert.ok(log.fontes.every((x) => x.fim !== null));
        assert.equal(m.audio.pins.size, 0);
        assert.equal(m.audio.tiques.size, 0);
        assert.equal(m.ensaio.estado().tocando, false);
        assert.equal(ctx.log.fechado, 0);
        // só usou o contexto injetado: nenhuma outra API da escuta
        assert.deepEqual(log.chamadasProibidas.filter((k) => !['iniciar', 'registrarDescartavel', 'then', 'toJSON'].includes(k)), []);
    } finally { m.ac.abort(); m.dom.restaurar(); }
});

test('ensaio: recusa sem loop ou com camada audível sem PCM, sem tocar parcialmente; desmontar descarta', async () => {
    const m = montar({ audio: criarAudioFalso({ semPcm: ['src-cordas'] }) });
    try {
        montarCasaVazia(m);
        const estados = dados(m.estado.doc).states;
        // Tensão usa cordas, que não tem PCM
        clicar(achar(m.host, 'ouvir')[1]);
        await tick(); await tick();
        assert.equal(m.audio.log.fontes.length, 0);
        assert.equal(m.audio.log.iniciar, 0, 'nem abre o contexto');
        assert.match(m.estado.msgs.at(-1).t, /cordas/);
        assert.equal(m.audio.pins.size, 0);
        // Exploração não usa cordas audíveis: toca (cordas silenciosa não entra)
        clicar(achar(m.host, 'ouvir')[0]);
        await tick(); await tick();
        assert.equal(m.audio.log.fontes[0].buffer.numberOfChannels, 3);
        // pedir um estado que usa a camada ausente não mistura pela metade
        clicar(achar(m.host, 'ouvir')[1]);
        await tick();
        assert.match(m.estado.msgs.at(-1).t, /não foi preparado/);
        assert.equal(m.ensaio.estado().execucao.pendente, null);
        // sem loop
        const d = structuredClone(m.estado.doc);
        d.extensions.adaptativa.data.loop = null;
        const r = await m.ensaio.tocarEstado(d, dados(d), estados[0].id);
        assert.equal(r.ok, false);
        assert.match(r.mensagem, /loop/);
        // sem loop o estado anterior não continua tocando
        assert.equal(m.ensaio.estado().tocando, false);

        await m.ensaio.tocarEstado(m.estado.doc, dados(m.estado.doc), estados[0].id);
        assert.equal(m.ensaio.estado().tocando, true);
        m.ac.abort();
        assert.equal(m.ensaio.estado().tocando, false);
        assert.equal(m.audio.pins.size, 0);
        assert.equal((await m.ensaio.tocarEstado(m.estado.doc, dados(m.estado.doc), estados[0].id)).ok, false);
    } finally { m.ac.abort(); m.dom.restaurar(); }
});
