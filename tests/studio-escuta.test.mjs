import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
    MENSAGEM_AUDIO_INDISPONIVEL,
    criarEscutaPrivada,
    inspecionarSessaoAtiva,
} from '../studio/escuta.js';
import { getAudioContext, getMasterVolume } from '../mixing/audio-context.js';

function criarContextoFalso({ estadoInicial = 'suspended', aoResume = null } = {}) {
    const log = [];
    const nosCriados = [];
    const ctx = {
        state: estadoInicial,
        destination: { tipo: 'destino-privado-studio' },
        createGain() {
            const no = {
                gain: { value: 1 },
                conectadoA: null,
                desconectado: 0,
                connect(dest) {
                    this.conectadoA = dest;
                    log.push('gain:connect');
                },
                disconnect() {
                    this.desconectado += 1;
                    log.push('gain:disconnect');
                },
            };
            nosCriados.push(no);
            log.push('createGain');
            return no;
        },
        async resume() {
            log.push('resume:start');
            if (typeof aoResume === 'function') {
                await aoResume(ctx);
            }
            if (ctx.state !== 'closed') {
                ctx.state = 'running';
            }
            log.push('resume:end');
        },
        async suspend() {
            log.push('suspend');
            if (ctx.state === 'running') {
                ctx.state = 'suspended';
            }
        },
        async close() {
            log.push('close');
            ctx.state = 'closed';
        },
    };
    return { ctx, log, nosCriados };
}

test('criarEscutaPrivada nasce silenciosa e só cria contexto sob demanda ao iniciar', async () => {
    let criacoes = 0;
    const falso = criarContextoFalso();
    const escuta = criarEscutaPrivada({
        criarContexto: () => {
            criacoes += 1;
            return falso.ctx;
        },
        detectarSessaoAtiva: () => ({ ativa: false, faixasTocando: 0 }),
    });

    assert.equal(criacoes, 0);
    assert.equal(escuta.obterEstado().estado, 'ociosa');
    assert.equal(escuta.obterEstado().temContexto, false);
    assert.equal(escuta.obterContexto(), null);

    const res = await escuta.iniciar();
    assert.equal(res.ok, true);
    assert.equal(criacoes, 1);
    assert.equal(escuta.obterEstado().estado, 'pronta');
    assert.equal(escuta.obterContexto(), falso.ctx);
    assert.equal(falso.nosCriados[0].conectadoA, falso.ctx.destination);
});

test('inspecionarSessaoAtiva lê estados e fontes de mix sem duplicar crossfade nem contar pausadas', () => {
    assert.deepEqual(inspecionarSessaoAtiva([]), { ativa: false, faixasTocando: 0 });
    assert.deepEqual(
        inspecionarSessaoAtiva([
            { id: 's1', status: 'stopped', audio: { paused: true } },
            { id: 's2', status: 'player-paused', audio: { paused: true } },
            { id: 's3', status: 'playing', audio: { paused: true } },
        ]),
        { ativa: false, faixasTocando: 0 }
    );
    assert.deepEqual(
        inspecionarSessaoAtiva([
            { songId: 's1', state: { id: 's1', status: 'playing' }, audio: { paused: false }, crossfade: false },
            { songId: 's1', state: { id: 's1', status: 'playing' }, audio: { paused: false }, crossfade: true },
            { songId: 's2', state: { id: 's2', status: 'playing' }, audio: { paused: false }, crossfade: false },
        ]),
        { ativa: true, faixasTocando: 2 }
    );
});

test('sessão ativa exige escolha explícita entre cancelar e ouvir simultaneamente sem alterar a sessão', async () => {
    let criacoes = 0;
    const falso = criarContextoFalso();
    const sessaoMock = { ativa: true, faixasTocando: 2, volume: 0.8 };
    const escuta = criarEscutaPrivada({
        criarContexto: () => {
            criacoes += 1;
            return falso.ctx;
        },
        detectarSessaoAtiva: () => ({ ativa: sessaoMock.ativa, faixasTocando: sessaoMock.faixasTocando }),
    });

    // Sem callback, pausa em aguardando-confirmacao e não cria contexto.
    const semCallback = await escuta.iniciar();
    assert.equal(semCallback.ok, false);
    if (!semCallback.ok) assert.equal(semCallback.motivo, 'confirmacao-necessaria');
    assert.equal(escuta.obterEstado().estado, 'aguardando-confirmacao');
    assert.equal(criacoes, 0);

    assert.equal(escuta.cancelarConfirmacao(), true);
    assert.equal(escuta.obterEstado().estado, 'ociosa');

    // Com callback cancelando: não cria contexto e não mexe na sessão.
    const cancelado = await escuta.iniciar({ confirmarSimultaneo: async () => false });
    assert.equal(cancelado.ok, false);
    if (!cancelado.ok) assert.equal(cancelado.motivo, 'cancelado-pelo-usuario');
    assert.equal(criacoes, 0);
    assert.equal(sessaoMock.ativa, true);
    assert.equal(sessaoMock.volume, 0.8);

    // Com callback confirmando simultâneo: cria contexto privado e preserva sessão intacta.
    const confirmado = await escuta.iniciar({ confirmarSimultaneo: async () => true });
    assert.equal(confirmado.ok, true);
    if (confirmado.ok) assert.equal(confirmado.simultaneo, true);
    assert.equal(criacoes, 1);
    assert.equal(sessaoMock.ativa, true);
    assert.equal(sessaoMock.volume, 0.8);
});

test('parar() limpa apenas descartáveis de execução e fechar() é idempotente', async () => {
    const falso = criarContextoFalso();
    const escuta = criarEscutaPrivada({
        criarContexto: () => falso.ctx,
        detectarSessaoAtiva: () => ({ ativa: false, faixasTocando: 0 }),
    });

    await escuta.iniciar();

    let execucaoLimpa = 0;
    let cicloLimpo = 0;
    escuta.registrarDescartavel(() => { execucaoLimpa += 1; }, 'execucao');
    escuta.registrarDescartavel(() => { cicloLimpo += 1; }, 'ciclo');

    await escuta.parar();
    assert.equal(execucaoLimpa, 1);
    assert.equal(cicloLimpo, 0);
    assert.equal(escuta.obterEstado().estado, 'parada');
    assert.equal(falso.ctx.state, 'suspended');

    // Novo descartável de execução antes de fechar.
    let execucao2 = 0;
    escuta.registrarDescartavel(() => { execucao2 += 1; }, 'execucao');

    assert.equal(await escuta.fechar(), true);
    assert.equal(await escuta.fechar(), false); // idempotente
    assert.equal(execucaoLimpa, 1);
    assert.equal(execucao2, 1);
    assert.equal(cicloLimpo, 1);
    assert.equal(falso.ctx.state, 'closed');
    assert.equal(falso.log.filter(e => e === 'close').length, 1);
    assert.equal(falso.nosCriados[0].desconectado, 1);
    assert.equal(escuta.obterContexto(), null);
    assert.equal(escuta.obterDestino(), null);
});

test('fechar() rejeita retomada tardia e invalida promessas em andamento', async () => {
    let liberarResume = null;
    const promessaResume = new Promise(resolve => { liberarResume = resolve; });
    const falso = criarContextoFalso({
        estadoInicial: 'suspended',
        aoResume: () => promessaResume,
    });

    let criacoes = 0;
    const escuta = criarEscutaPrivada({
        criarContexto: () => {
            criacoes += 1;
            return falso.ctx;
        },
        detectarSessaoAtiva: () => ({ ativa: false, faixasTocando: 0 }),
    });

    // Inicia mas fecha antes do resume resolver.
    const pInicio = escuta.iniciar();
    await escuta.fechar();
    liberarResume();

    const resultadoTardio = await pInicio;
    assert.equal(resultadoTardio.ok, false);
    if (!resultadoTardio.ok) assert.equal(resultadoTardio.motivo, 'escuta-fechada');
    assert.equal(escuta.obterEstado().estado, 'fechada');
    assert.equal(falso.ctx.state, 'closed');

    // Tentar iniciar de novo depois de fechar não cria novo contexto.
    const aposFechar = await escuta.iniciar();
    assert.equal(aposFechar.ok, false);
    if (!aposFechar.ok) assert.equal(aposFechar.motivo, 'escuta-fechada');
    assert.equal(criacoes, 1);
});

test('sem suporte a AudioContext, escuta explica indisponibilidade sem lançar erro', async () => {
    const escuta = criarEscutaPrivada({
        criarContexto: null,
        suportado: false,
    });

    const snap = escuta.obterEstado();
    assert.equal(snap.suportado, false);
    assert.equal(snap.estado, 'indisponivel');
    assert.equal(snap.mensagem, MENSAGEM_AUDIO_INDISPONIVEL);

    const res = await escuta.iniciar();
    assert.equal(res.ok, false);
    if (!res.ok) {
        assert.equal(res.motivo, 'audio-indisponivel');
        assert.equal(res.mensagem, MENSAGEM_AUDIO_INDISPONIVEL);
    }

    assert.equal(await escuta.fechar(), true);
});

test('escuta privada é completamente isolada de mixing/audio-context.js', async () => {
    const codigo = readFileSync(new URL('../studio/escuta.js', import.meta.url), 'utf8');
    assert.equal(/from\s+['"][^'"]*mixing\/audio-context/.test(codigo), false);
    assert.equal(/\b(useAudioContext|setMasterVolume|createRecordingTap)\s*\(/.test(codigo), false);

    const volumeAntes = getMasterVolume();
    const ctxSessaoAntes = getAudioContext(null).audioContext;

    const falso = criarContextoFalso();
    const escuta = criarEscutaPrivada({
        criarContexto: () => falso.ctx,
        detectarSessaoAtiva: () => ({ ativa: false, faixasTocando: 0 }),
    });

    await escuta.iniciar();
    await escuta.fechar();

    assert.equal(getMasterVolume(), volumeAntes);
    assert.equal(getAudioContext(null).audioContext, ctxSessaoAntes);
});
