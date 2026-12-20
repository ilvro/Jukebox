// @ts-check
import test from 'node:test';
import assert from 'node:assert/strict';

import {
    criarClipe,
    criarFonte,
    criarGeradorIdSequencial,
    criarPista,
    criarProjeto,
} from '../studio/projeto.mjs';
import { criarRegistroMidias } from '../studio/midias.js';
import {
    CODIGOS_ERRO_REPOSITORIO,
    STORES_STUDIO,
    criarArmazenamentoMemoria,
    criarRepositorioStudio,
} from '../studio/repositorio.js';
import {
    ACAO_SAIDA,
    ATRASO_AUTOSAVE_PADRAO_MS,
    ESTADO_SALVAMENTO,
    criarControladorSalvamento,
} from '../studio/salvamento.js';

/**
 * Relógio controlado com timers determinísticos (para testar debounce e autosave de 1 s).
 */
function criarRelogioTimers() {
    let tempoMs = 0;
    let proximoId = 1;
    /** @type {Map<number, { disparoEm: number, fn: () => void }>} */
    const ativos = new Map();

    function agendarTimer(fn, ms) {
        const id = proximoId;
        proximoId += 1;
        ativos.set(id, { disparoEm: tempoMs + ms, fn });
        return id;
    }

    function cancelarTimer(id) {
        ativos.delete(id);
    }

    async function avancar(ms) {
        const alvo = tempoMs + ms;
        while (true) {
            /** @type {number | null} */
            let menorId = null;
            let menorTempo = Infinity;
            for (const [id, item] of ativos.entries()) {
                if (item.disparoEm <= alvo && item.disparoEm < menorTempo) {
                    menorTempo = item.disparoEm;
                    menorId = id;
                }
            }
            if (menorId === null) break;
            const tarefa = ativos.get(menorId);
            ativos.delete(menorId);
            tempoMs = tarefa.disparoEm;
            tarefa.fn();
            // Permite drenar microtasks geradas pelo callback do timer
            await Promise.resolve();
            await Promise.resolve();
        }
        tempoMs = alvo;
    }

    return {
        agendarTimer,
        cancelarTimer,
        avancar,
        quantidadeAtivos: () => ativos.size,
    };
}

/**
 * Canal BroadcastChannel falso em memória para simular comunicação informativa entre duas abas.
 */
function criarBarramentoBroadcast() {
    /** @type {Set<{ id: number, ouvintes: Set<(ev: { data: unknown }) => void> }>} */
    const participantes = new Set();
    let seq = 0;

    function criarPorta() {
        const porta = { id: ++seq, ouvintes: new Set() };
        participantes.add(porta);
        return {
            postMessage(data) {
                for (const destino of participantes) {
                    if (destino === porta) continue;
                    for (const fn of [...destino.ouvintes]) {
                        fn({ data: structuredClone(data) });
                    }
                }
            },
            addEventListener(tipo, fn) {
                if (tipo === 'message') porta.ouvintes.add(fn);
            },
            removeEventListener(tipo, fn) {
                if (tipo === 'message') porta.ouvintes.delete(fn);
            },
            close() {
                participantes.delete(porta);
                porta.ouvintes.clear();
            },
        };
    }

    return { criarPorta };
}

function criarRelogioIso(inicioMs = Date.parse('2026-12-13T12:00:00.000Z')) {
    let atual = inicioMs;
    return () => {
        const iso = new Date(atual).toISOString();
        atual += 1000;
        return iso;
    };
}

function criarProjetoTeste(id = 'prj-1', name = 'Trilha Base') {
    const gerarId = criarGeradorIdSequencial('sv');
    const agora = () => '2026-12-13T11:00:00.000Z';
    const fonte = criarFonte(
        {
            id: 'src-1',
            hash: 'b'.repeat(64),
            name: 'ambiente.wav',
            mimeType: 'audio/wav',
            originalSampleRate: 48000,
            channels: 2,
            originalFrames: 96000,
            projectFrames: 96000,
        },
        { gerarId, agora }
    );
    const pista = criarPista({ id: 'trk-1', name: 'Pista 1' }, { gerarId, agora });
    const clipe = criarClipe(
        {
            id: 'clp-1',
            trackId: pista.id,
            sourceId: fonte.id,
            startFrame: 0,
            sourceOffsetFrame: 0,
            durationFrames: 48000,
        },
        { gerarId, agora }
    );
    return criarProjeto(
        {
            id,
            name,
            sources: [fonte],
            tracks: [pista],
            clips: [clipe],
        },
        { gerarId, agora }
    );
}

test('ST04b: relógio controlado testa autosave após 1 s sem comando e debounce ao editar repetidamente', async () => {
    const timers = criarRelogioTimers();
    const repo = criarRepositorioStudio({
        armazenamento: criarArmazenamentoMemoria(),
        agora: criarRelogioIso(),
    });
    const ctrl = criarControladorSalvamento({
        repositorio: repo,
        atrasoAutosaveMs: ATRASO_AUTOSAVE_PADRAO_MS,
        agendarTimer: timers.agendarTimer,
        cancelarTimer: timers.cancelarTimer,
    });

    const p0 = criarProjetoTeste('prj-auto', 'Inicial');
    const salvo0 = await repo.salvar(p0, 0);
    ctrl.definirProjeto(salvo0.projeto, { revisaoBase: 1, salvoInicialmente: true });
    assert.equal(ctrl.obterEstado().estado, ESTADO_SALVAMENTO.SALVO);

    // Edita em t=0
    ctrl.registrarAlteracao({ ...salvo0.projeto, name: 'Edição 1' });
    assert.equal(ctrl.obterEstado().estado, ESTADO_SALVAMENTO.ALTERADO);
    assert.equal(ctrl.obterEstado().autosaveAgendado, true);

    // Avança 700 ms (ainda não deve ter salvo)
    await timers.avancar(700);
    assert.equal((await repo.abrir('prj-auto'))?.revisao, 1);

    // Nova edição reinicia o debounce de 1.000 ms
    ctrl.registrarAlteracao({ ...salvo0.projeto, name: 'Edição 2' });
    await timers.avancar(700);
    assert.equal((await repo.abrir('prj-auto'))?.revisao, 1);

    // Completando 1.000 ms após a última edição dispara autosave único para "Edição 2"
    await timers.avancar(300);
    // Aguarda microtasks da promessa de escrita
    await new Promise((r) => setTimeout(r, 0));

    assert.equal(ctrl.obterEstado().estado, ESTADO_SALVAMENTO.SALVO);
    assert.equal(ctrl.obterEstado().revisaoConfirmada, 2);
    const aberto = await repo.abrir('prj-auto');
    assert.equal(aberto?.revisao, 2);
    assert.equal(aberto?.projeto.name, 'Edição 2');

    ctrl.fechar();
});

test('ST04b: edição ocorrida durante escrita em andamento permanece suja e só fica salvo após gravar nova revisão', async () => {
    const timers = criarRelogioTimers();
    const repoReal = criarRepositorioStudio({
        armazenamento: criarArmazenamentoMemoria(),
        agora: criarRelogioIso(),
    });

    let escritasSimultaneas = 0;
    let maxSimultaneas = 0;
    /** @type {(() => void) | null} */
    let liberarPrimeiraEscrita = null;
    let contagemChamadas = 0;

    /** @type {import('../studio/salvamento.js').RepositorioSalvamentoCompat} */
    const repoControlado = {
        abrir: (id, opts) => repoReal.abrir(id, opts),
        async salvar(projeto, revisaoEsperada, opts) {
            contagemChamadas += 1;
            escritasSimultaneas += 1;
            maxSimultaneas = Math.max(maxSimultaneas, escritasSimultaneas);
            try {
                if (contagemChamadas === 1) {
                    await new Promise((resolve) => {
                        liberarPrimeiraEscrita = () => resolve(undefined);
                    });
                }
                return await repoReal.salvar(projeto, revisaoEsperada, opts);
            } finally {
                escritasSimultaneas -= 1;
            }
        },
    };

    const ctrl = criarControladorSalvamento({
        repositorio: repoControlado,
        agendarTimer: timers.agendarTimer,
        cancelarTimer: timers.cancelarTimer,
    });

    const p0 = criarProjetoTeste('prj-durante', 'V0');
    ctrl.definirProjeto(p0, { revisaoBase: 0, salvoInicialmente: false });

    // Inicia gravação da revisão 1
    const promessaSave1 = ctrl.salvarAgora();
    assert.equal(ctrl.obterEstado().estado, ESTADO_SALVAMENTO.SALVANDO);
    assert.equal(ctrl.obterEstado().escrevendo, true);

    // Usuário edita ENQUANTO a revisão 1 está sendo gravada!
    ctrl.registrarAlteracao({ ...p0, name: 'Editado durante save 1' });
    assert.equal(ctrl.obterEstado().temAlteracoesNaoSalvas, true);

    // Libera a primeira escrita
    assert.ok(liberarPrimeiraEscrita);
    liberarPrimeiraEscrita();
    const res1 = await promessaSave1;

    assert.equal(res1.ok, true);
    assert.equal(res1.aindaAlterado, true);
    assert.equal(ctrl.obterEstado().revisaoConfirmada, 1);
    // CRÍTICO: NÃO pode marcar 'salvo' porque houve edição durante a escrita!
    assert.equal(ctrl.obterEstado().estado, ESTADO_SALVAMENTO.ALTERADO);
    assert.equal(ctrl.obterEstado().temAlteracoesNaoSalvas, true);
    assert.equal(ctrl.obterEstado().autosaveAgendado, true);

    // Avança 1 s para autosalvar a revisão 2 com a edição ocorrida durante a escrita 1
    await timers.avancar(ATRASO_AUTOSAVE_PADRAO_MS);
    await new Promise((r) => setTimeout(r, 0));

    assert.equal(ctrl.obterEstado().estado, ESTADO_SALVAMENTO.SALVO);
    assert.equal(ctrl.obterEstado().revisaoConfirmada, 2);
    assert.equal(ctrl.obterEstado().temAlteracoesNaoSalvas, false);
    assert.equal(maxSimultaneas, 1, 'Nunca deve executar duas escritas simultâneas do mesmo projeto');

    const final = await repoReal.abrir('prj-durante');
    assert.equal(final?.revisao, 2);
    assert.equal(final?.projeto.name, 'Editado durante save 1');

    ctrl.fechar();
});

test('ST04b: duas abas no mesmo armazenamento detectam conflito sem perda silenciosa e oferecem recarregar ou salvar cópia', async () => {
    const armazenamento = criarArmazenamentoMemoria();
    const barramento = criarBarramentoBroadcast();
    const relogio = criarRelogioIso();

    const portaA = barramento.criarPorta();
    const portaB = barramento.criarPorta();

    const repoA = criarRepositorioStudio({ armazenamento, agora: relogio, broadcastChannel: portaA });
    const repoB = criarRepositorioStudio({ armazenamento, agora: relogio, broadcastChannel: portaB });

    const base = criarProjetoTeste('prj-abas', 'Comum R1');
    const r1 = await repoA.salvar(base, 0);

    // Cenário 1: conflito transacional direto (sem depender de broadcast) -> Recarregar
    const ctrlA = criarControladorSalvamento({ repositorio: repoA });
    const ctrlB = criarControladorSalvamento({ repositorio: repoB });

    ctrlA.definirProjeto(r1.projeto, { revisaoBase: 1, salvoInicialmente: true });
    ctrlB.definirProjeto(r1.projeto, { revisaoBase: 1, salvoInicialmente: true });

    ctrlA.registrarAlteracao({ ...r1.projeto, name: 'Alteração Aba A' }, { autosave: false });
    const salvoA = await ctrlA.salvarAgora();
    assert.equal(salvoA.ok, true);
    assert.equal(ctrlA.obterEstado().revisaoConfirmada, 2);

    // Aba B tenta salvar sua alteração baseada na revisão 1
    ctrlB.registrarAlteracao({ ...r1.projeto, name: 'Alteração Aba B' }, { autosave: false });
    const salvoB = await ctrlB.salvarAgora();
    assert.equal(salvoB.ok, false);
    assert.equal(salvoB.motivo, CODIGOS_ERRO_REPOSITORIO.CONFLITO_REVISAO);
    assert.equal(ctrlB.obterEstado().estado, ESTADO_SALVAMENTO.CONFLITO);
    assert.equal(ctrlB.obterEstado().conflito?.revisaoLocal, 1);
    assert.equal(ctrlB.obterEstado().conflito?.revisaoAtual, 2);

    // Alteração local da Aba B NÃO foi perdida silenciosamente
    assert.equal(ctrlB.obterProjetoAtual()?.name, 'Alteração Aba B');

    // Opção 1: Aba B salva como nova cópia preservando sua alteração e a revisão 2 da Aba A
    const copia = await ctrlB.salvarComoCopia({
        gerarId: () => 'prj-abas-copia',
        novoNome: 'Alteração Aba B (cópia)',
    });
    assert.equal(copia.ok, true);
    assert.equal(ctrlB.obterEstado().estado, ESTADO_SALVAMENTO.SALVO);
    assert.equal(ctrlB.obterEstado().projectId, 'prj-abas-copia');
    assert.equal(ctrlB.obterEstado().revisaoConfirmada, 1);

    // Original continua intacto com a alteração da Aba A
    assert.equal((await repoA.abrir('prj-abas'))?.projeto.name, 'Alteração Aba A');
    assert.equal((await repoB.abrir('prj-abas-copia'))?.projeto.name, 'Alteração Aba B (cópia)');

    // Cenário 2: detecção informativa via BroadcastChannel + escolha de Recarregar revisão mais recente
    const ctrlC = criarControladorSalvamento({ repositorio: repoB, broadcastChannel: portaB });
    ctrlC.definirProjeto(r1.projeto, { revisaoBase: 1, salvoInicialmente: true });
    ctrlA.registrarAlteracao({ ...ctrlA.obterProjetoAtual(), name: 'Aba A Rev 3' }, { autosave: false });
    await ctrlA.salvarAgora();

    // Broadcast informou ctrlC sobre a revisão 3
    assert.equal(ctrlC.obterEstado().estado, ESTADO_SALVAMENTO.CONFLITO);
    assert.equal(ctrlC.obterEstado().conflito?.origem, 'broadcast');
    assert.equal(ctrlC.obterEstado().conflito?.revisaoAtual, 3);

    const recarregado = await ctrlC.recarregarDoRepositorio();
    assert.equal(recarregado.ok, true);
    assert.equal(recarregado.revisao, 3);
    assert.equal(ctrlC.obterEstado().estado, ESTADO_SALVAMENTO.SALVO);
    assert.equal(ctrlC.obterProjetoAtual()?.name, 'Aba A Rev 3');

    ctrlA.fechar();
    ctrlB.fechar();
    ctrlC.fechar();
    portaA.close();
    portaB.close();
});

test('ST04b: quota esgotada preserva revisão anterior, não descarta dados e gera exportação de emergência', async () => {
    let estourarQuota = false;
    const armazenamento = criarArmazenamentoMemoria({
        aoExecutarOperacao({ store, operacao }) {
            if (estourarQuota && store === STORES_STUDIO.REVISIONS && operacao === 'put') {
                const err = new Error('Quota exceeded');
                err.name = 'QuotaExceededError';
                throw err;
            }
        },
    });
    const registroMidias = criarRegistroMidias();
    const repo = criarRepositorioStudio({ armazenamento, agora: criarRelogioIso(), registroMidias });
    const ctrl = criarControladorSalvamento({ repositorio: repo, registroMidias, agora: criarRelogioIso() });

    const p0 = criarProjetoTeste('prj-q', 'Salvo R1');
    const r1 = await repo.salvar(p0, 0);
    ctrl.definirProjeto(r1.projeto, { revisaoBase: 1, salvoInicialmente: true });

    ctrl.registrarAlteracao({ ...r1.projeto, name: 'Edição Sem Espaço' }, { autosave: false });
    estourarQuota = true;

    const tentativa = await ctrl.salvarAgora();
    assert.equal(tentativa.ok, false);
    assert.equal(tentativa.quotaEsgotada, true);
    assert.equal(ctrl.obterEstado().estado, ESTADO_SALVAMENTO.ERRO);
    assert.equal(ctrl.obterEstado().erro?.quotaEsgotada, true);

    // Não descartou automaticamente a edição em memória nem corrompeu a revisão 1 no banco
    assert.equal(ctrl.obterProjetoAtual()?.name, 'Edição Sem Espaço');
    assert.equal((await repo.abrir('prj-q'))?.projeto.name, 'Salvo R1');

    // Exportação de emergência contém o documento atual e o inventário de fontes
    const emergencia = ctrl.gerarExportacaoEmergencia();
    assert.ok(emergencia);
    assert.equal(emergencia.dados.formato, 'jukebox-studio-emergencia-v1');
    assert.equal(emergencia.dados.motivo, CODIGOS_ERRO_REPOSITORIO.QUOTA_EXCEDIDA);
    assert.equal(emergencia.dados.documento.name, 'Edição Sem Espaço');
    assert.equal(emergencia.dados.inventarioFontes.length, 1);
    assert.equal(emergencia.dados.inventarioFontes[0].hash, 'b'.repeat(64));
    assert.deepEqual(JSON.parse(emergencia.json).documento.id, 'prj-q');

    ctrl.fechar();
});

test('ST04b: fluxo de saída com mudanças não salvas suporta ficar, descartar só não salvas e salvar e sair', async () => {
    const repo = criarRepositorioStudio({
        armazenamento: criarArmazenamentoMemoria(),
        agora: criarRelogioIso(),
    });
    const ctrl = criarControladorSalvamento({ repositorio: repo });

    const p0 = criarProjetoTeste('prj-saida', 'Confirmado R1');
    const r1 = await repo.salvar(p0, 0);
    ctrl.definirProjeto(r1.projeto, { revisaoBase: 1, salvoInicialmente: true });

    // Sem alterações -> pode sair imediatamente
    assert.equal(ctrl.solicitarSaida().podeSairImediatamente, true);

    // Com alteração não salva -> pede decisão com as 3 opções
    ctrl.registrarAlteracao({ ...r1.projeto, name: 'Rascunho não salvo' }, { autosave: false });
    const pedido = ctrl.solicitarSaida();
    assert.equal(pedido.podeSairImediatamente, false);
    assert.deepEqual(pedido.opcoes, [
        ACAO_SAIDA.SALVAR_E_SAIR,
        ACAO_SAIDA.FICAR,
        ACAO_SAIDA.DESCARTAR_E_SAIR,
    ]);
    assert.equal(ctrl.obterEstado().avisoSaidaPendente, true);

    // 1. Ficar
    const ficar = await ctrl.decidirSaida(ACAO_SAIDA.FICAR);
    assert.equal(ficar.sair, false);
    assert.equal(ctrl.obterEstado().avisoSaidaPendente, false);
    assert.equal(ctrl.obterProjetoAtual()?.name, 'Rascunho não salvo');

    // 2. Descartar apenas as mudanças não salvas -> restaura revisão 1 sem apagar projeto salvo
    ctrl.solicitarSaida();
    const descartar = await ctrl.decidirSaida(ACAO_SAIDA.DESCARTAR_E_SAIR);
    assert.equal(descartar.sair, true);
    assert.equal(descartar.revisaoPreservada, 1);
    assert.equal(ctrl.obterProjetoAtual()?.name, 'Confirmado R1');
    assert.equal(ctrl.obterEstado().estado, ESTADO_SALVAMENTO.SALVO);
    assert.equal((await repo.abrir('prj-saida'))?.projeto.name, 'Confirmado R1');

    // 3. Salvar e sair -> grava revisão 2 e libera saída
    ctrl.registrarAlteracao({ ...r1.projeto, name: 'Salvo ao sair R2' }, { autosave: false });
    ctrl.solicitarSaida();
    const salvarSair = await ctrl.decidirSaida(ACAO_SAIDA.SALVAR_E_SAIR);
    assert.equal(salvarSair.sair, true);
    assert.equal(ctrl.obterEstado().revisaoConfirmada, 2);
    assert.equal((await repo.abrir('prj-saida'))?.projeto.name, 'Salvo ao sair R2');

    // 4. Modo somente-leitura bloqueia alterações e salvamento
    ctrl.definirProjeto(r1.projeto, { revisaoBase: 2, somenteLeitura: true });
    assert.equal(ctrl.obterEstado().estado, ESTADO_SALVAMENTO.SOMENTE_LEITURA);
    assert.equal(ctrl.obterEstado().podeSalvar, false);
    assert.equal(ctrl.registrarAlteracao({ ...r1.projeto, name: 'Tentativa' }), false);
    const bloqueado = await ctrl.salvarAgora();
    assert.equal(bloqueado.ok, false);
    assert.equal(bloqueado.motivo, 'SOMENTE_LEITURA');

    ctrl.fechar();
});
