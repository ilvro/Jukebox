import test from 'node:test';
import assert from 'node:assert/strict';

import { criarClipe, criarFonte, criarGeradorIdSequencial, criarPista, criarProjeto } from '../studio/projeto.mjs';
import {
    MENSAGEM_CONFIRMACAO_SIMULTANEA,
    MENSAGEM_EDICAO_DURANTE_PREVIA,
    decidirAlternar,
    escolherIntervaloTocar,
    fontesNecessarias,
    mensagemDeRecusa,
    normalizarSelecaoRegua,
} from '../studio/reproducao.mjs';
import { criarControleReproducao } from '../studio/reproducao.js';

function fixture() {
    const opcoes = { gerarId: criarGeradorIdSequencial('t'), agora: () => '2026-12-13T00:00:00.000Z' };
    const a = criarFonte({ id: 'src-a', hash: 'sha256:a', name: 'a.wav', mimeType: 'audio/wav', originalSampleRate: 48000, channels: 1, originalFrames: 100000 }, opcoes);
    const b = criarFonte({ id: 'src-b', hash: 'sha256:b', name: 'b.wav', mimeType: 'audio/wav', originalSampleRate: 48000, channels: 1, originalFrames: 100000 }, opcoes);
    const c = criarFonte({ id: 'src-c', hash: 'sha256:c', name: 'c.wav', mimeType: 'audio/wav', originalSampleRate: 48000, channels: 1, originalFrames: 100000, availability: 'blob-ausente' }, opcoes);
    const p = criarPista({ id: 'trk-1' }, opcoes);
    return criarProjeto({
        id: 'prj', sources: [a, b, c], tracks: [p], clips: [
            criarClipe({ id: 'c1', trackId: 'trk-1', sourceId: 'src-a', startFrame: 0, durationFrames: 1000 }),
            criarClipe({ id: 'c2', trackId: 'trk-1', sourceId: 'src-b', startFrame: 5000, durationFrames: 1000 }),
            criarClipe({ id: 'c3', trackId: 'trk-1', sourceId: 'src-c', startFrame: 5000, durationFrames: 1000 }),
        ],
    }, opcoes);
}

test('intervalo a tocar: seleção da régua tem prioridade; senão playhead até o fim dos clipes', () => {
    const regua = escolherIntervaloTocar({ selecao: { inicioFrame: 100, fimFrame: 900 }, playhead: 50, fimClipes: 6000 });
    assert.deepEqual(regua, { ok: true, inicioFrame: 100, fimFrame: 900, origem: 'regua' });
    const play = escolherIntervaloTocar({ selecao: null, playhead: 2000, fimClipes: 6000 });
    assert.deepEqual(play, { ok: true, inicioFrame: 2000, fimFrame: 6000, origem: 'playhead' });
    assert.equal(escolherIntervaloTocar({ selecao: null, playhead: 6000, fimClipes: 6000 }).ok, false);
    assert.match(escolherIntervaloTocar({ selecao: null, playhead: 9000, fimClipes: 6000 }).mensagem, /depois do último clipe/);
    assert.equal(escolherIntervaloTocar({ selecao: null, playhead: 0, fimClipes: 0 }).ok, false);
    // Seleção inválida cai no playhead.
    assert.equal(escolherIntervaloTocar({ selecao: { inicioFrame: 10, fimFrame: 10 }, playhead: 0, fimClipes: 100 }).origem, 'playhead');
});

test('seleção da régua é ordenada e recusa vazio ou quadros inválidos', () => {
    assert.deepEqual(normalizarSelecaoRegua(900, 100), { inicioFrame: 100, fimFrame: 900 });
    assert.equal(normalizarSelecaoRegua(5, 5), null);
    assert.equal(normalizarSelecaoRegua(-1, 5), null);
    assert.equal(normalizarSelecaoRegua(1.5, 5), null);
});

test('só fontes disponíveis de clipes dentro do intervalo precisam de PCM', () => {
    const doc = fixture();
    assert.deepEqual(fontesNecessarias(doc, 0, 1000).map((f) => f.id), ['src-a']);
    assert.deepEqual(fontesNecessarias(doc, 1000, 5000).map((f) => f.id), []);
    assert.deepEqual(fontesNecessarias(doc, 0, 9000).map((f) => f.id), ['src-a', 'src-b'], 'fonte ausente não é decodificada');
});

test('Espaço: pausa se toca, retoma se a seleção é a mesma, toca de novo se mudou', () => {
    const sel = { inicioFrame: 0, fimFrame: 100 };
    assert.equal(decidirAlternar('tocando', sel, sel), 'pausar');
    assert.equal(decidirAlternar('pausado', sel, sel), 'retomar');
    assert.equal(decidirAlternar('suspenso', sel, sel), 'retomar');
    assert.equal(decidirAlternar('pausado', { inicioFrame: 5, fimFrame: 100 }, sel), 'tocar');
    assert.equal(decidirAlternar('parado', sel, sel), 'tocar');
    assert.equal(decidirAlternar('preparando', sel, sel), 'ignorar');
    assert.equal(decidirAlternar('fechado', sel, sel), 'ignorar');
});

test('mensagens de recusa são textuais; pedidos substituídos ficam em silêncio', () => {
    assert.equal(mensagemDeRecusa({ motivo: 'cancelado' }), null);
    assert.equal(mensagemDeRecusa({ motivo: 'confirmacao-necessaria' }), MENSAGEM_CONFIRMACAO_SIMULTANEA);
    assert.match(mensagemDeRecusa({ motivo: 'plano-bloqueado', mensagem: 'Há 1 clipe(s) sem mídia disponível: x' }), /sem mídia/);
    assert.match(mensagemDeRecusa({ motivo: 'pin-recusado', mensagem: 'Não foi possível reservar memória' }), /memória/);
    assert.match(mensagemDeRecusa({ motivo: 'coisa-nova' }), /Não foi possível tocar/);
});

function criarFalsos(doc, { respostas = [], estadoInicial = 'parado' } = {}) {
    const chamadas = [];
    const mensagens = [];
    const preparadas = [];
    const pcm = new Set();
    const st = { estado: estadoInicial, inicioFrame: 0, fimFrame: 0, posicaoFrame: 0, mensagem: null };
    const transporte = {
        async tocar(p) { chamadas.push(['tocar', p]); return respostas.shift() ?? { ok: true }; },
        pausar() { chamadas.push(['pausar']); st.estado = 'pausado'; return true; },
        buscar(q) { chamadas.push(['buscar', q]); return true; },
        async parar() { chamadas.push(['parar']); return true; },
        obterEstado: () => ({ ...st }),
    };
    let intervalo = { ok: true, inicioFrame: 0, fimFrame: 1000, origem: 'playhead', posicaoFrame: 0 };
    const controle = criarControleReproducao({
        transporte,
        obterProjeto: () => doc,
        obterIntervalo: () => intervalo,
        prepararFonte: async (f) => { preparadas.push(f.id); pcm.add(f.id); },
        temPcm: (f) => pcm.has(f.id),
        aoMensagem: (t, erro) => mensagens.push({ t, erro }),
    });
    return { controle, chamadas, mensagens, preparadas, st, definirIntervalo: (i) => { intervalo = i; } };
}

test('tocar prepara só as fontes do intervalo e passa quadros inteiros ao transporte', async () => {
    const doc = fixture();
    const f = criarFalsos(doc);
    f.definirIntervalo({ ok: true, inicioFrame: 0, fimFrame: 6000, origem: 'regua', posicaoFrame: 3000 });
    await f.controle.definirRepetir(true);
    await f.controle.tocar();
    assert.deepEqual(f.preparadas, ['src-a', 'src-b']);
    assert.deepEqual(f.chamadas[0], ['tocar', { inicioFrame: 0, fimFrame: 6000, posicaoFrame: 3000, repetir: true }]);
    // Segunda vez: PCM já está pronto, nada é decodificado de novo.
    await f.controle.tocar();
    assert.deepEqual(f.preparadas, ['src-a', 'src-b']);
});

test('recusa por falha de decode ou intervalo aparece como mensagem e não chama o transporte', async () => {
    const doc = fixture();
    const f = criarFalsos(doc);
    f.definirIntervalo({ ok: false, mensagem: 'O playhead está depois do último clipe.' });
    await f.controle.tocar();
    assert.equal(f.chamadas.length, 0);
    assert.equal(f.mensagens.at(-1).erro, true);

    const g = criarFalsos(doc);
    const controle = criarControleReproducao({
        transporte: { tocar: async () => ({ ok: true }), pausar() {}, buscar() {}, parar: async () => true, obterEstado: () => g.st },
        obterProjeto: () => doc,
        obterIntervalo: () => ({ ok: true, inicioFrame: 0, fimFrame: 500, origem: 'regua' }),
        prepararFonte: async () => { throw new Error('Orçamento excedido'); },
        temPcm: () => false,
        aoMensagem: (t, erro) => g.mensagens.push({ t, erro }),
    });
    assert.equal(await controle.tocar(), null);
    assert.match(g.mensagens.at(-1).t, /Não foi possível preparar "a\.wav": Orçamento excedido/);
});

test('sessão ativa: confirmação pendente é refeita com permitirSimultaneo e pode ser cancelada', async () => {
    const doc = fixture();
    const f = criarFalsos(doc, { respostas: [{ ok: false, motivo: 'confirmacao-necessaria' }, { ok: true }] });
    await f.controle.tocar();
    assert.equal(f.controle.temPendente(), true);
    assert.equal(f.mensagens.at(-1).t, MENSAGEM_CONFIRMACAO_SIMULTANEA);
    await f.controle.confirmarSimultaneo();
    assert.equal(f.chamadas[1][1].permitirSimultaneo, true);
    assert.equal(f.controle.temPendente(), false);

    const g = criarFalsos(doc, { respostas: [{ ok: false, motivo: 'confirmacao-necessaria' }] });
    await g.controle.tocar();
    g.controle.cancelarPendente();
    assert.equal(await g.controle.confirmarSimultaneo(), null);
    assert.equal(g.chamadas.length, 1);
});

test('recusas do transporte (plano bloqueado, pin recusado) viram mensagem sem lançar', async () => {
    const doc = fixture();
    for (const resposta of [
        { ok: false, motivo: 'plano-bloqueado', mensagem: 'Há 1 clipe(s) sem mídia disponível: c3' },
        { ok: false, motivo: 'pin-recusado', mensagem: 'Não foi possível reservar memória para "a.wav".' },
        { ok: false, motivo: 'janela-perdida', mensagem: 'A prévia foi interrompida: o navegador atrasou o agendamento.' },
    ]) {
        const f = criarFalsos(doc, { respostas: [resposta] });
        await f.controle.tocar();
        assert.equal(f.mensagens.at(-1).t, resposta.mensagem);
        assert.equal(f.mensagens.at(-1).erro, true);
    }
});

test('editar durante a prévia a pausa com aviso; parada e pausada não são afetadas', () => {
    const doc = fixture();
    const f = criarFalsos(doc, { estadoInicial: 'tocando' });
    assert.equal(f.controle.aoEdicao(), true);
    assert.deepEqual(f.chamadas.at(-1), ['pausar']);
    assert.equal(f.mensagens.at(-1).t, MENSAGEM_EDICAO_DURANTE_PREVIA);
    const n = f.chamadas.length;
    assert.equal(f.controle.aoEdicao(), false);
    assert.equal(f.chamadas.length, n);
});

test('alternar e buscar seguem o estado do transporte', async () => {
    const doc = fixture();
    const f = criarFalsos(doc, { estadoInicial: 'tocando' });
    await f.controle.alternar();
    assert.deepEqual(f.chamadas.at(-1), ['pausar']);
    f.st.estado = 'pausado';
    f.st.inicioFrame = 0;
    f.st.fimFrame = 1000;
    await f.controle.alternar();
    assert.deepEqual(f.chamadas.at(-1), ['tocar', {}], 'mesma seleção: retoma recompilando o plano');
    f.st.estado = 'parado';
    assert.equal(f.controle.buscar(500), false, 'parado: só o playhead da timeline se move');
    f.st.estado = 'tocando';
    assert.equal(f.controle.buscar(500), true);
    assert.deepEqual(f.chamadas.at(-1), ['buscar', 500]);
});
