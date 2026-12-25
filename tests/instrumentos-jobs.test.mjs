import test from 'node:test';
import assert from 'node:assert/strict';

import {
    ESTADOS_JOB,
    CODIGOS_ERRO_JOB,
    podeTransicionarEstado,
    criarFilaJobs,
    reconciliarAposReinicio,
} from '../studio/instrumentos/jobs.mjs';

/**
 * Cria um deferred simples para controlar sincronização determinística nos testes.
 */
function criarDeferred() {
    /** @type {(valor?: any) => void} */
    let resolver = () => {};
    /** @type {(motivo?: any) => void} */
    let rejeitar = () => {};
    const promise = new Promise((res, rej) => {
        resolver = res;
        rejeitar = rej;
    });
    return { promise, resolver, rejeitar };
}

/**
 * Cria um cliente de processador em memória para testes.
 * @param {Partial<import('../studio/instrumentos/jobs.mjs').ClienteProcessador>} [overrides]
 */
function criarClienteMock(overrides = {}) {
    let seq = 0;
    return {
        capacidades: async () => ({ protocolVersion: 1, operations: ['separate', 'transcribe'] }),
        registrarMidia: async (_blob, hash) => ({ mediaId: `med_${hash.slice(0, 8)}`, hash, bytes: 1024 }),
        iniciarJob: async () => ({ jobId: `remote_${++seq}`, state: 'running' }),
        estado: async (jobId) => ({ jobId, state: 'completed', progress: 1 }),
        cancelar: async (jobId) => ({ jobId, state: 'cancelled' }),
        obterResultado: async (jobId) => ({
            jobId,
            complete: true,
            outputs: [{ role: 'piano', hash: 'abc123', complete: true }],
        }),
        ...overrides,
    };
}

test('máquina de estados valida transições permitidas e bloqueia inválidas', () => {
    assert.equal(podeTransicionarEstado('queued', 'running'), true);
    assert.equal(podeTransicionarEstado('running', 'cancelling'), true);
    assert.equal(podeTransicionarEstado('cancelling', 'cancelled'), true);
    assert.equal(podeTransicionarEstado('running', 'completed'), true);
    assert.equal(podeTransicionarEstado('running', 'uncertain'), true);

    // Proibido: conclusão após cancelamento ou saída de estado terminal
    assert.equal(podeTransicionarEstado('cancelling', 'completed'), false);
    assert.equal(podeTransicionarEstado('cancelled', 'completed'), false);
    assert.equal(podeTransicionarEstado('completed', 'running'), false);
    assert.equal(podeTransicionarEstado('failed', 'completed'), false);
    assert.equal(podeTransicionarEstado('uncertain', 'completed'), false);
});

test('1. ciclo feliz completo (queued -> running -> completed) com fila de 1 job por vez', async () => {
    const liberarPrimeiro = criarDeferred();
    /** @type {string[]} */
    const ordemInicio = [];
    let ativosNoBackend = 0;
    let picoConcorrencia = 0;

    const cliente = criarClienteMock({
        iniciarJob: async (req) => {
            ativosNoBackend += 1;
            picoConcorrencia = Math.max(picoConcorrencia, ativosNoBackend);
            const id = `rem_${req.mediaId}`;
            ordemInicio.push(id);
            return { jobId: id, state: 'running' };
        },
        estado: async (jobId) => {
            if (jobId === 'rem_m1') {
                await liberarPrimeiro.promise;
            }
            ativosNoBackend = Math.max(0, ativosNoBackend - 1);
            return { jobId, state: 'completed', progress: 1 };
        },
    });

    /** @type {Array<{ id: string, de: string | null, para: string }>} */
    const transicoes = [];
    const fila = criarFilaJobs(cliente, {
        intervaloPollMs: 0,
        aoMudarEstado: (job, de) => transicoes.push({ id: job.localJobId, de, para: job.state }),
    });

    const primeiro = fila.enfileirar({ operation: 'separate', mediaId: 'm1', idempotencyKey: 'k1' });
    const segundo = fila.enfileirar({ operation: 'separate', mediaId: 'm2', idempotencyKey: 'k2' });

    assert.equal(primeiro.deduplicado, false);
    assert.equal(segundo.deduplicado, false);
    assert.notEqual(primeiro.job.localJobId, segundo.job.localJobId);
    assert.notEqual(primeiro.job.attemptToken, segundo.job.attemptToken);

    // Enquanto o primeiro não termina, o segundo permanece em queued
    await Promise.resolve();
    assert.equal(fila.obterJob(primeiro.job.localJobId)?.state, ESTADOS_JOB.RUNNING);
    assert.equal(fila.obterJob(segundo.job.localJobId)?.state, ESTADOS_JOB.QUEUED);
    assert.deepEqual(ordemInicio, ['rem_m1']);

    liberarPrimeiro.resolver();
    const fim1 = await fila.aguardar(primeiro.job.localJobId);
    const fim2 = await fila.aguardar(segundo.job.localJobId);

    assert.equal(fim1.state, ESTADOS_JOB.COMPLETED);
    assert.equal(fim2.state, ESTADOS_JOB.COMPLETED);
    assert.equal(picoConcorrencia, 1);
    assert.deepEqual(ordemInicio, ['rem_m1', 'rem_m2']);

    const estadosJob1 = transicoes.filter((t) => t.id === primeiro.job.localJobId).map((t) => t.para);
    assert.deepEqual(estadosJob1, ['queued', 'running', 'completed']);
});

test('2. completar depois de cancelar rejeita resultado tardio e não chama callback de cadastro', async () => {
    const liberarEstado = criarDeferred();
    let chamadasObterResultado = 0;

    const cliente = criarClienteMock({
        iniciarJob: async () => ({ jobId: 'rem_cancel_tardio', state: 'running' }),
        estado: async (jobId) => {
            await liberarEstado.promise;
            // Backend responde completed tarde, depois do cancelamento
            return { jobId, state: 'completed', progress: 1 };
        },
        cancelar: async (jobId) => ({ jobId, state: 'cancelling' }),
        obterResultado: async (jobId) => {
            chamadasObterResultado += 1;
            return { jobId, complete: true, outputs: [{ role: 'piano', hash: 'h1', complete: true }] };
        },
    });

    const fila = criarFilaJobs(cliente, { intervaloPollMs: 0 });
    const { job } = fila.enfileirar({ operation: 'separate', mediaId: 'm_cancel', idempotencyKey: 'k_cancel' });

    await Promise.resolve();
    const promCancel = fila.cancelar(job.localJobId);
    assert.equal(fila.obterJob(job.localJobId)?.state, ESTADOS_JOB.CANCELLING);

    // Agora o backend devolve completed tarde
    liberarEstado.resolver();
    const final = await promCancel;

    assert.equal(final.state, ESTADOS_JOB.CANCELLED);
    assert.equal(final.lateResultIgnored, true);
    assert.equal(final.result, null);
    assert.equal(final.error?.code, CODIGOS_ERRO_JOB.RESULTADO_TARDIO_IGNORADO);
    assert.equal(chamadasObterResultado, 0);

    let cadastros = 0;
    const reg = fila.registrarResultadoConfirmado(job.localJobId, () => {
        cadastros += 1;
    });
    assert.equal(reg.registrado, false);
    assert.equal(cadastros, 0);
});

test('3. repetir pedido idêntico (idempotencyKey) não duplica execução nem cadastra resultado duas vezes', async () => {
    let inicios = 0;
    const cliente = criarClienteMock({
        iniciarJob: async () => {
            inicios += 1;
            return { jobId: `rem_idem_${inicios}`, state: 'running' };
        },
        estado: async (jobId) => ({ jobId, state: 'completed', progress: 1 }),
    });

    const fila = criarFilaJobs(cliente, { intervaloPollMs: 0 });
    const pedido = { operation: 'transcribe', mediaId: 'm_idem', idempotencyKey: 'chave-unica-1' };

    const primeiro = fila.enfileirar(pedido);
    const repetidoAtivo = fila.enfileirar(pedido);

    assert.equal(primeiro.deduplicado, false);
    assert.equal(repetidoAtivo.deduplicado, true);
    assert.equal(repetidoAtivo.job.localJobId, primeiro.job.localJobId);

    const concluido = await fila.aguardar(primeiro.job.localJobId);
    assert.equal(concluido.state, ESTADOS_JOB.COMPLETED);
    assert.equal(inicios, 1);

    // Repetir após conclusão também retorna o mesmo job sem reexecutar
    const repetidoAposFim = fila.enfileirar(pedido);
    assert.equal(repetidoAposFim.deduplicado, true);
    assert.equal(repetidoAposFim.job.localJobId, primeiro.job.localJobId);
    assert.equal(inicios, 1);

    // Cadastro do resultado ocorre no máximo uma vez
    let cadastros = 0;
    const r1 = fila.registrarResultadoConfirmado(primeiro.job.localJobId, () => {
        cadastros += 1;
    });
    const r2 = fila.registrarResultadoConfirmado(primeiro.job.localJobId, () => {
        cadastros += 1;
    });
    assert.equal(r1.registrado, true);
    assert.equal(r2.registrado, false);
    assert.equal(r2.motivo, 'ja_registrado');
    assert.equal(cadastros, 1);
});

test('4. perda de conexão / processo auxiliar parado gera erro estruturado e fila segue funcional quando volta', async () => {
    let offline = true;
    const cliente = criarClienteMock({
        iniciarJob: async (req) => {
            if (offline) {
                const err = Object.assign(new Error('Processo auxiliar parado inesperadamente'), { code: 'PROCESSADOR_PARADO' });
                throw err;
            }
            return { jobId: `rem_${req.mediaId}`, state: 'running' };
        },
        estado: async (jobId) => ({ jobId, state: 'completed', progress: 1 }),
    });

    const fila = criarFilaJobs(cliente, { intervaloPollMs: 0 });
    const primeiro = fila.enfileirar({ operation: 'separate', mediaId: 'm_fail', idempotencyKey: 'k_fail' });

    const fim1 = await fila.aguardar(primeiro.job.localJobId);
    assert.equal(fim1.state, ESTADOS_JOB.FAILED);
    assert.equal(fim1.error?.code, CODIGOS_ERRO_JOB.PROCESSADOR_PARADO);
    assert.equal(fim1.error?.retryable, true);

    // Processador volta; novo job funciona normalmente na mesma fila
    offline = false;
    const segundo = fila.enfileirar({ operation: 'separate', mediaId: 'm_ok', idempotencyKey: 'k_ok' });
    const fim2 = await fila.aguardar(segundo.job.localJobId);
    assert.equal(fim2.state, ESTADOS_JOB.COMPLETED);
    assert.equal(fim2.error, null);
});

test('5. reinício com reconciliação: concluído sem duplicar, desconhecido/offline -> uncertain, parcial recusado', async () => {
    // 5a. Job que já terminou no backend é reconciliado e não duplica cadastro após novo reinício
    const snapshotConcluido = {
        version: /** @type {const} */ (1),
        maxConcurrent: 1,
        jobs: [
            {
                localJobId: 'job_a',
                remoteJobId: 'rem_a',
                attemptToken: 'att_a',
                idempotencyKey: 'idem_a',
                request: { operation: 'separate', mediaId: 'm_a' },
                state: ESTADOS_JOB.RUNNING,
                progress: 0.5,
                cancelRequested: false,
                lateResultIgnored: false,
                resultRegistered: false,
                result: null,
                error: null,
                createdAt: 100,
                updatedAt: 100,
            },
        ],
    };

    const clienteOk = criarClienteMock({
        estado: async (jobId) => ({ jobId, state: 'completed', progress: 1 }),
        obterResultado: async (jobId) => ({
            jobId,
            complete: true,
            outputs: [{ role: 'piano', hash: 'hash_a', complete: true }],
        }),
    });

    const { fila: fila1 } = await reconciliarAposReinicio(snapshotConcluido, clienteOk, { intervaloPollMs: 0 });
    const jobA = fila1.obterJob('job_a');
    assert.equal(jobA?.state, ESTADOS_JOB.COMPLETED);

    let cadastros = 0;
    assert.equal(fila1.registrarResultadoConfirmado('job_a', () => { cadastros += 1; }).registrado, true);
    assert.equal(cadastros, 1);

    // Novo reinício com snapshot já registrado não pode cadastrar novamente
    const snapshotPosRegistro = fila1.exportarEstadoFila();
    const { fila: fila2 } = await reconciliarAposReinicio(snapshotPosRegistro, clienteOk, { intervaloPollMs: 0 });
    assert.equal(fila2.registrarResultadoConfirmado('job_a', () => { cadastros += 1; }).registrado, false);
    assert.equal(cadastros, 1);

    // 5b. Job desconhecido ou backend offline vira `uncertain` (nunca `completed` presumido) e impede dupla submissão
    const snapshotIncerto = {
        version: /** @type {const} */ (1),
        maxConcurrent: 1,
        jobs: [
            {
                ...snapshotConcluido.jobs[0],
                localJobId: 'job_desconhecido',
                remoteJobId: 'rem_desconhecido',
                idempotencyKey: 'idem_desc',
            },
            {
                ...snapshotConcluido.jobs[0],
                localJobId: 'job_offline',
                remoteJobId: 'rem_offline',
                idempotencyKey: 'idem_off',
            },
        ],
    };

    const clienteIncerto = criarClienteMock({
        estado: async (jobId) => {
            if (jobId === 'rem_desconhecido') return { jobId, state: 'not_found' };
            throw Object.assign(new Error('Conexão recusada'), { code: 'ECONNREFUSED' });
        },
    });

    const { fila: filaIncerta } = await reconciliarAposReinicio(snapshotIncerto, clienteIncerto, { intervaloPollMs: 0 });
    assert.equal(filaIncerta.obterJob('job_desconhecido')?.state, ESTADOS_JOB.UNCERTAIN);
    assert.equal(filaIncerta.obterJob('job_desconhecido')?.error?.code, CODIGOS_ERRO_JOB.ESTADO_INCERTO);
    assert.equal(filaIncerta.obterJob('job_offline')?.state, ESTADOS_JOB.UNCERTAIN);
    assert.equal(filaIncerta.obterJob('job_offline')?.error?.code, CODIGOS_ERRO_JOB.ESTADO_INCERTO);

    // Repetir pedido com mesma idempotencyKey de job uncertain não dispara nova execução silenciosa
    const dupIncerto = filaIncerta.enfileirar({ operation: 'separate', mediaId: 'm_a', idempotencyKey: 'idem_desc' });
    assert.equal(dupIncerto.deduplicado, true);
    assert.equal(dupIncerto.job.state, ESTADOS_JOB.UNCERTAIN);

    // 5c. Resultado parcial/incompleto é recusado
    const clienteParcial = criarClienteMock({
        estado: async (jobId) => ({ jobId, state: 'completed', progress: 1 }),
        obterResultado: async (jobId) => ({
            jobId,
            partial: true,
            outputs: [{ role: 'piano', hash: 'incompleto', complete: false }],
        }),
    });

    const { fila: filaParcial } = await reconciliarAposReinicio(snapshotConcluido, clienteParcial, { intervaloPollMs: 0 });
    const jobParcial = filaParcial.obterJob('job_a');
    assert.equal(jobParcial?.state, ESTADOS_JOB.FAILED);
    assert.equal(jobParcial?.error?.code, CODIGOS_ERRO_JOB.RESULTADO_PARCIAL_RECUSADO);
    assert.equal(jobParcial?.result, null);
    assert.equal(filaParcial.registrarResultadoConfirmado('job_a', () => { cadastros += 1; }).registrado, false);
    assert.equal(cadastros, 1);
});

test('integração IN05+IN06: cliente HTTP loopback real + fila de jobs + cache verificável', async () => {
    const fs = await import('node:fs');
    const os = await import('node:os');
    const path = await import('node:path');
    const { iniciarServidorProcessador } = await import('../scripts/processador-instrumentos.mjs');
    const { criarClienteProcessadorHttp } = await import('../studio/instrumentos/processador.js');
    const { sha256Hex } = await import('../studio/instrumentos/derivados.mjs');
    const { calcularChaveCacheProcessador, criarCacheResultados } = await import('../studio/instrumentos/cache.js');

    const dirTemp = fs.mkdtempSync(path.join(os.tmpdir(), 'jukebox-in05-in06-'));
    const servidor = await iniciarServidorProcessador({
        porta: 0,
        diretorioDados: dirTemp,
        token: 'tok-integracao-in05-in06',
        origensPermitidas: ['http://127.0.0.1:5500'],
    });

    try {
        const cliente = criarClienteProcessadorHttp({
            baseUrl: servidor.baseUrl,
            token: 'tok-integracao-in05-in06',
            fetchImpl: (url, init) => fetch(url, {
                ...init,
                headers: { ...(init?.headers ?? {}), Origin: 'http://127.0.0.1:5500' },
            }),
        });

        const bytesFonte = new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]);
        const hashFonte = sha256Hex(bytesFonte);
        const reg = await cliente.registrarMidia(new Blob([bytesFonte]), hashFonte);

        const fila = criarFilaJobs(cliente, { intervaloPollMs: 5 });
        const { job } = fila.enfileirar({
            mediaId: reg.mediaId,
            operation: 'ecoa-teste',
            sampleRate: 48000,
            interval: { startFrame: 0, endFrame: 48000 },
            tool: 'processador-local',
            model: 'mock-ecoa',
            version: '0.1.0',
            parameters: { modo: 'teste' },
        });

        const concluido = await fila.aguardar(job.localJobId);
        assert.equal(concluido.state, ESTADOS_JOB.COMPLETED);
        assert.ok(concluido.result);

        // Publica resultado no cache verificável e gera tomada válida
        const cache = criarCacheResultados();
        const chave = calcularChaveCacheProcessador({
            sourceHash: hashFonte,
            startFrame: 0,
            endFrame: 48000,
            sampleRate: 48000,
            operation: 'ecoa-teste',
            protocolVersion: '1',
            tool: 'processador-local',
            model: 'mock-ecoa',
            weightsHash: sha256Hex('mock-ecoa:0.1.0'),
            parameters: { modo: 'teste' },
        });

        const saidaBytes = new TextEncoder().encode(JSON.stringify(concluido.result.outputs[0]));
        const saidaHash = sha256Hex(saidaBytes);
        const stg = cache.prepararStaging(chave, {
            sampleRate: 48000,
            channels: 2,
            durationFrames: 48000,
            outputs: [{
                id: 'ecoa',
                name: 'ecoa',
                hash: saidaHash,
                expectedBytes: saidaBytes.byteLength,
                bytes: saidaBytes,
            }],
        });
        assert.equal(stg.ok, true);
        if (stg.ok) {
            const pub = cache.publicarStaging(stg.stagingId, { sampleRate: 48000, channels: 2, durationFrames: 48000 });
            assert.equal(pub.ok, true);
        }

        const tomadaRes = cache.converterParaTomadaVerificada(chave, {
            id: 'tomada-in06-1',
            sourceId: 'src-1',
            sourceHash: hashFonte,
            startFrame: 0,
            endFrame: 48000,
            sampleRate: 48000,
            protocolVersion: '1',
            tool: 'processador-local',
            model: 'mock-ecoa',
            weightsHash: sha256Hex('mock-ecoa:0.1.0'),
            parameters: { modo: 'teste' },
        });
        assert.equal(tomadaRes.ok, true);
    } finally {
        await servidor.fechar();
        fs.rmSync(dirTemp, { recursive: true, force: true });
    }
});
