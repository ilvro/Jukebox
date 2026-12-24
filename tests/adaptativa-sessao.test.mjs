import { test } from 'node:test';
import assert from 'node:assert/strict';
import { congelarComposicao } from '../adaptativa/pedidos.mjs';
import { criarPreparador } from '../adaptativa/preparo.js';
import { criarExecucaoAdaptativa, criarSessaoAdaptativa } from '../adaptativa/sessao.js';
import { criarContextoFalso, ganhoDaCamadaFalsa } from './fixtures/contexto-audio-falso.mjs';
import { dadosCasaVazia, dbParaLinear, QUADROS_CASA_VAZIA as QUADROS, TAXA_CASA_VAZIA as TAXA } from './fixtures/adaptativa-casa-vazia.mjs';

const perto = (a, b, e = 1e-9) => assert.ok(Math.abs(a - b) < e, `${a} ≠ ${b}`);
const tick = () => new Promise((r) => setImmediate(r));
const silencio = new Float32Array(QUADROS);

function dadosSimples() {
    const d = dadosCasaVazia();
    d.transitions = d.transitions.filter((t) => t.id === 'padrao');
    return d;
}
function relogioManual(ctx) {
    const tiques = new Set();
    return {
        tiques,
        agendarRepeticao: (fn) => { tiques.add(fn); return () => tiques.delete(fn); },
        passar(s) { ctx.avancar(s); for (const fn of [...tiques]) fn(); },
    };
}

function montarExecucao({ dados = dadosSimples(), ctx = criarContextoFalso(), canais = dados.layers.map((c) => c.id) } = {}) {
    const rel = relogioManual(ctx);
    const avisos = [];
    const execucao = criarExecucaoAdaptativa({
        composicao: congelarComposicao(dados, TAXA).composicao, contexto: ctx, destino: ctx.createGain(),
        canais: canais.map((layerId) => ({ layerId, pcm: { canais: [silencio], sampleRate: TAXA, frames: QUADROS } })),
        agendarRepeticao: rel.agendarRepeticao, aoMudar: () => avisos.push(execucao.estado().fase),
    });
    return { ctx, execucao, avisos, fontes: ctx.log.fontes, ...rel };
}
/** Ganho da camada `i` na fonte mais recente, `s` segundos depois do início dela. */
const ganho = (m, i, s) => ganhoDaCamadaFalsa(m.fontes.at(-1), i).valorEm(m.fontes.at(-1).inicio + s);

test('pedido em 5,3 s muda o som em 6 s e a fase acompanha', () => {
    const m = montarExecucao();
    assert.equal(m.execucao.iniciar().ok, true);
    m.passar(m.fontes[0].inicio - m.ctx.currentTime + 5.3);
    const r = m.execucao.pedirEstado('combate');
    assert.deepEqual([r.codigo, r.fronteira.quadroExecucao], ['AGENDADO', 6 * TAXA]);
    perto(m.execucao.estado().pendente.segundosRestantes, 0.7, 1e-4);
    assert.equal(ganho(m, 3, 6), 0);
    perto(ganho(m, 3, 6.5), dbParaLinear(-3) / 2);
    perto(ganho(m, 3, 7), dbParaLinear(-3));
    perto(ganho(m, 1, 7), 0);
    m.passar(0.9);
    assert.equal(m.execucao.estado().fase, 'transicionando');
    m.passar(1);
    assert.deepEqual([m.execucao.estado().fase, m.execucao.estado().estavel], ['tocando', 'combate']);
    assert.equal(m.fontes.length, 1);
    assert.deepEqual(m.avisos, ['tocando', 'tocando', 'transicionando', 'tocando'], 'avisa só quando algo muda');
});

test('parar no meio do fade: nada ressuscita, nem tique, nem pedido, nem fonte', () => {
    const m = montarExecucao();
    m.execucao.iniciar();
    m.passar(5);
    m.execucao.pedirEstado('tensao');
    m.execucao.agora();
    m.passar(0.5);
    assert.equal(m.execucao.estado().fase, 'transicionando');
    assert.equal(m.execucao.parar().ok, true);
    assert.equal(m.tiques.size, 0);
    m.passar(1);
    assert.ok(m.fontes[0].fim !== null && m.fontes[0].conexoes.length === 0);
    assert.equal(m.execucao.parar().codigo, 'JA_PARADO');
    assert.equal(m.execucao.pedirEstado('combate').codigo, 'NAO_INICIADA');
    assert.equal(m.execucao.retomar().ok, false);
    m.passar(30);
    assert.equal(m.fontes.length, 1);
    assert.equal(m.execucao.estado().fase, 'parado');
    // recomeçar é outra execução: ciclo 1, estado inicial, sem resto do fade
    m.execucao.iniciar();
    assert.deepEqual([m.execucao.estado().posicao.ciclo, m.execucao.estado().estavel], [1, 'exploracao']);
    assert.equal(ganho(m, 2, 3), 0);
});

test('pausar remove os eventos e retomar repõe o fade da posição congelada', () => {
    const m = montarExecucao();
    m.execucao.iniciar();
    m.passar(m.fontes[0].inicio - m.ctx.currentTime + 5.3);
    m.execucao.pedirEstado('combate');
    m.passar(1.2); // 6,5 s: metade do fade
    m.execucao.pausar();
    assert.deepEqual([m.execucao.estado().fase, m.tiques.size], ['pausado', 0]);
    m.passar(100);
    perto(m.execucao.estado().posicao.segundosExecucao, 6.5, 1e-4);
    assert.equal(m.execucao.retomar().ok, true);
    assert.equal(m.fontes.length, 2);
    perto(m.fontes[1].offset, 6.5, 1e-4);
    perto(ganho(m, 3, 0), dbParaLinear(-3) / 2, 1e-4);
    perto(ganho(m, 3, 0.5), dbParaLinear(-3), 1e-4);
});

test('suspensão do navegador pausa com aviso; atraso irrecuperável ao agendar também', () => {
    const m = montarExecucao();
    m.execucao.iniciar();
    m.passar(3);
    m.ctx.mudarEstado('suspended');
    assert.equal(m.execucao.estado().fase, 'pausado');
    assert.match(m.execucao.estado().mensagem, /suspenso/);
    m.ctx.mudarEstado('running');
    assert.equal(m.execucao.estado().fase, 'pausado', 'não retoma sozinho');
    assert.equal(m.execucao.retomar().ok, true);
    assert.equal(m.execucao.estado().mensagem, null);

    // o relógio salta entre calcular a fronteira e agendar
    m.passar(1);
    let leituras = 0;
    let agora = m.ctx.currentTime;
    Object.defineProperty(m.ctx, 'currentTime', { configurable: true, get: () => ((leituras += 1) > 1 ? agora + 5 : agora), set: (v) => { agora = v; } });
    const r = m.execucao.pedirEstado('tensao');
    assert.deepEqual([r.ok, r.codigo], [false, 'JANELA_PERDIDA']);
    assert.equal(m.execucao.estado().fase, 'pausado');
    assert.match(m.execucao.estado().mensagem, /atrasou/);
});

test('encerrar termina sozinho e solta a fonte; descartar repetido é seguro', () => {
    const m = montarExecucao();
    m.execucao.iniciar();
    m.passar(5);
    m.execucao.encerrar();
    assert.equal(m.execucao.estado().fase, 'encerrando');
    perto(ganho(m, 0, 18), 0);
    for (let i = 0; i < 14; i += 1) m.passar(1);
    assert.deepEqual([m.execucao.estado().fase, m.tiques.size], ['parado', 0]);
    assert.ok(m.fontes[0].fim !== null);
    m.execucao.descartar();
    m.execucao.descartar();
    assert.equal(m.execucao.iniciar().codigo, 'DESCARTADA');
    assert.equal(m.ctx.log.fechado, 0);
});

test('estado com camada sem áudio é recusado em vez de tocar pela metade', () => {
    const m = montarExecucao({ canais: ['ambiente', 'caixa', 'cordas'] });
    assert.equal(m.execucao.iniciar().ok, true);
    assert.equal(m.execucao.pedirEstado('combate').codigo, 'CANAL_AUSENTE');
    assert.equal(m.execucao.estado().pendente, null);
    assert.equal(montarExecucao({ canais: ['ambiente'] }).execucao.iniciar().codigo, 'CANAL_AUSENTE');
});

// --- sessão ---

function montarSessao({ ctx = criarContextoFalso(), decodificar = async () => ({ canais: [silencio.slice()], sampleRate: TAXA }), politica } = {}) {
    const rel = relogioManual(ctx);
    const mestre = ctx.createGain();
    const preparador = criarPreparador({ decodificar, ...(politica ? { politica } : {}) });
    const sessao = criarSessaoAdaptativa({ abrirSaida: () => ({ contexto: ctx, entrada: mestre }), preparador, agendarRepeticao: rel.agendarRepeticao });
    const pedido = (dados = dadosSimples(), prefixo = 'h') => ({
        dados, sampleRate: TAXA,
        canais: dados.layers.map((c) => ({ layerId: c.id, hash: `${prefixo}-${c.id}`, sampleRate: TAXA, channelCount: 1, frames: QUADROS, bytesComprimidos: 1000 })),
        reserva: { hash: 'reserva', sampleRate: TAXA, channelCount: 1, frames: QUADROS, bytesComprimidos: 1000 },
    });
    return { ctx, mestre, preparador, sessao, pedido, fontes: ctx.log.fontes, ...rel };
}

test('sessão: preparar não toca; iniciar toca; editar o projeto não muda a execução', async () => {
    const m = montarSessao();
    assert.equal((await m.sessao.iniciar()).codigo, 'NAO_PREPARADA');
    const dados = dadosSimples();
    const r = await m.sessao.preparar(m.pedido(dados));
    assert.deepEqual([r.ok, r.modo, r.revisao], [true, 'completo', 1]);
    assert.equal(m.fontes.length, 0);
    dados.states[0].gains.ambiente = 0;
    assert.equal((await m.sessao.iniciar()).ok, true);
    assert.equal(ganho(m, 0, 0), 1);
    assert.equal(m.sessao.estado().ativa.fase, 'tocando');
    assert.equal((await m.sessao.iniciar()).codigo, 'JA_INICIADA');
});

test('sessão: a cena anterior continua até a nova estar tocando, e só os recursos dela são soltos', async () => {
    const m = montarSessao();
    await m.sessao.preparar(m.pedido());
    await m.sessao.iniciar();
    m.passar(3);
    const outra = { ...dadosSimples(), id: 'outra', revision: 7 };
    await m.sessao.preparar(m.pedido(outra, 'x'));
    assert.equal(m.fontes[0].fim, null, 'preparar não interrompe');
    assert.deepEqual([m.sessao.estado().ativa.id, m.sessao.estado().pronta.id], ['casa-vazia', 'outra']);
    assert.equal(m.preparador.estatisticas().entradas, 8);
    await m.sessao.iniciar();
    assert.ok(m.fontes[0].fim !== null);
    assert.deepEqual([m.sessao.estado().ativa.id, m.sessao.estado().ativa.revisao, m.sessao.estado().pronta], ['outra', 7, null]);
    assert.equal(m.preparador.estatisticas().entradas, 4);
    assert.equal(m.tiques.size, 1);
});

test('sessão: falha ou cancelamento do preparo preserva a música que toca', async () => {
    let liberar = () => {};
    let falhar = false;
    const m = montarSessao({ decodificar: async (hash) => {
        if (falhar && hash.startsWith('x')) throw new Error('corrompido');
        if (hash.startsWith('lento')) await new Promise((r) => { liberar = r; });
        return { canais: [silencio.slice()], sampleRate: TAXA };
    } });
    await m.sessao.preparar(m.pedido());
    await m.sessao.iniciar();
    falhar = true;
    const r = await m.sessao.preparar(m.pedido(dadosSimples(), 'x'));
    assert.deepEqual([r.codigo, r.ofertas], ['CANAL_INVALIDO', ['reserva']]);
    assert.equal(m.sessao.estado().ativa.fase, 'tocando');
    const lento = m.sessao.preparar(m.pedido(dadosSimples(), 'lento'));
    await tick();
    const novo = m.sessao.preparar(m.pedido({ ...dadosSimples(), id: 'nova' }, 'y'));
    liberar();
    assert.equal((await lento).codigo, 'CANCELADO');
    assert.equal((await novo).ok, true);
    assert.equal(m.sessao.estado().pronta.id, 'nova');
    assert.equal(m.fontes.length, 1);
    // escolher a reserva não cria execução: quem toca é o player comum
    const reserva = await m.sessao.preparar({ ...m.pedido(dadosSimples(), 'x'), escolha: 'reserva' });
    assert.deepEqual(reserva, { ok: true, modo: 'reserva' });
});

test('sessão: parar enquanto o navegador libera o áudio invalida o início', async () => {
    const ctx = criarContextoFalso();
    ctx.state = 'suspended';
    let concluir = () => {};
    ctx.resume = () => new Promise((r) => { concluir = () => { ctx.state = 'running'; r(); }; });
    const m = montarSessao({ ctx });
    await m.sessao.preparar(m.pedido());
    const inicio = m.sessao.iniciar();
    m.sessao.parar();
    concluir();
    assert.equal((await inicio).codigo, 'CANCELADO');
    assert.equal(m.fontes.length, 0);
    ctx.state = 'suspended';
    ctx.resume = async () => {};
    assert.equal((await m.sessao.iniciar()).codigo, 'AUDIO_BLOQUEADO');
});

test('sessão: descartar solta pins e fontes sem fechar o contexto, mesmo durante o preparo', async () => {
    const m = montarSessao();
    await m.sessao.preparar(m.pedido());
    await m.sessao.iniciar();
    const tarde = m.sessao.preparar(m.pedido(dadosSimples(), 'z'));
    m.sessao.descartar();
    m.sessao.descartar();
    assert.equal((await tarde).ok, false);
    assert.equal(m.preparador.estatisticas().entradas, 0);
    assert.ok(m.fontes.every((f) => f.fim !== null));
    assert.equal(m.tiques.size, 0);
    assert.equal(m.ctx.log.fechado, 0);
    assert.equal((await m.sessao.preparar(m.pedido())).codigo, 'DESCARTADA');
});
