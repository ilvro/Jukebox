// @ts-check
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import {
    CODIGOS_PROCESSADOR,
    ErroProcessador,
    VERSAO_PROTOCOLO_PROCESSADOR,
    criarClienteIndisponivel,
    criarClienteProcessadorHttp,
    criarClienteProcessadorMock,
    criarSha256Incremental,
    validarPedidoJob,
} from '../studio/instrumentos/processador.js';
import {
    AMBIENTES_SUPORTADOS,
    CODIGOS_INSTALADOR,
    planejarInstalacao,
    planejarRemocaoPreservandoPublicacoes,
    transicionarEstadoInstalacao,
} from '../studio/instrumentos/instalador.mjs';
import {
    DIRETORIO_REPO_PADRAO,
    atualizarPacoteLocal,
    calcularSha256Arquivo,
    desinstalarProcessadorLocal,
    iniciarServidorProcessador,
    instalarPacoteLocal,
    verificarInstalacaoLocal,
} from '../scripts/processador-instrumentos.mjs';

/**
 * Cria um Blob grande composto por múltiplas fatias (sem alocar um único ArrayBuffer gigante)
 * e calcula seu SHA-256 em streaming.
 * @param {number} totalMb
 */
function criarBlobGrandeEHash(totalMb) {
    const bloco1Mb = new Uint8Array(1024 * 1024);
    for (let i = 0; i < bloco1Mb.length; i++) {
        bloco1Mb[i] = (i * 31 + 17) & 0xff;
    }
    const partes = [];
    const hasher = crypto.createHash('sha256');
    for (let m = 0; m < totalMb; m++) {
        // Varia o primeiro byte de cada megabyte para evitar blocos idênticos triviais
        const copia = new Uint8Array(bloco1Mb);
        copia[0] = m & 0xff;
        partes.push(copia);
        hasher.update(copia);
    }
    return {
        blob: new Blob(partes, { type: 'audio/wav' }),
        hash: hasher.digest('hex'),
        bytes: totalMb * 1024 * 1024,
    };
}

/**
 * Cria um pacote local offline (runtime + modelo) em `pacoteDir` e retorna o manifesto pronto.
 * @param {string} pacoteDir
 * @param {{ version: string, modelContent?: string, runtimeContent?: string, corromperHashModelo?: boolean }} opts
 */
async function criarPacoteOffline(pacoteDir, opts) {
    const runtimeRel = 'runtime/runner.bin';
    const modelRel = 'models/separador-cpu.bin';
    const runtimeBytes = Buffer.from(opts.runtimeContent ?? `runtime-cpu-${opts.version}`, 'utf8');
    const modelBytes = Buffer.from(opts.modelContent ?? `pesos-teste-cpu-${opts.version}`, 'utf8');

    await fsp.mkdir(path.join(pacoteDir, 'runtime'), { recursive: true });
    await fsp.mkdir(path.join(pacoteDir, 'models'), { recursive: true });
    await fsp.writeFile(path.join(pacoteDir, runtimeRel), runtimeBytes);
    await fsp.writeFile(path.join(pacoteDir, modelRel), modelBytes);

    const runtimeHash = crypto.createHash('sha256').update(runtimeBytes).digest('hex');
    const modelHashReal = crypto.createHash('sha256').update(modelBytes).digest('hex');
    const modelHashManifesto = opts.corromperHashModelo
        ? `${modelHashReal.slice(0, 63)}${modelHashReal.endsWith('0') ? '1' : '0'}`
        : modelHashReal;

    /** @type {import('../studio/instrumentos/instalador.mjs').ManifestoProcessador} */
    const manifesto = {
        schemaVersion: 1,
        version: opts.version,
        environment: 'linux-x64-cpu',
        offlineCapable: true,
        runtime: {
            id: 'runtime-cpu-local',
            version: opts.version,
            sha256: runtimeHash,
            relativePath: runtimeRel,
            bytes: runtimeBytes.length,
        },
        models: [
            {
                id: 'modelo-separacao-teste',
                version: opts.version,
                operation: 'separacao',
                sha256: modelHashManifesto,
                relativePath: modelRel,
                bytes: modelBytes.length,
                targets: ['baixo'],
            },
        ],
    };

    return { manifesto, modelRel, runtimeRel };
}

// ---------------------------------------------------------------------------
// IN05a — Contrato cliente, segurança de transporte e streaming de mídia grande
// ---------------------------------------------------------------------------

test('IN05a: SHA-256 incremental coincide com node:crypto em múltiplos chunks', () => {
    const partes = [
        new Uint8Array([1, 2, 3, 4, 5]),
        new Uint8Array(1000).fill(0xab),
        new Uint8Array([0xff, 0x00, 0x42]),
    ];
    const inc = criarSha256Incremental();
    const nodeHash = crypto.createHash('sha256');
    for (const p of partes) {
        inc.update(p);
        nodeHash.update(p);
    }
    assert.equal(inc.digestHex(), nodeHash.digest('hex'));
});

test('IN05a: cliente mock cumpre contrato completo (capacidades, registro, job, cancelamento idempotente e resultado)', async () => {
    const mock = criarClienteProcessadorMock({ atrasoMs: 25, limits: { chunkBytes: 1024 } });
    const cap = await mock.capacidades();
    assert.equal(cap.available, true);
    assert.equal(cap.protocolVersion, VERSAO_PROTOCOLO_PROCESSADOR);
    assert.ok(cap.operations.includes('ecoa-teste'));
    assert.equal(cap.hardware.cpu, true);

    const payload = new Uint8Array(4096).fill(7);
    const hash = crypto.createHash('sha256').update(payload).digest('hex');
    const blob = new Blob([payload], { type: 'audio/wav' });

    const reg1 = await mock.registrarMidia(blob, hash);
    assert.equal(reg1.reused, false);
    assert.equal(reg1.hash, hash);
    assert.equal(reg1.bytes, 4096);

    const reg2 = await mock.registrarMidia(blob, hash);
    assert.equal(reg2.reused, true);
    assert.equal(reg2.mediaId, reg1.mediaId);

    // Hash divergente deve falhar
    const hashErrado = '0'.repeat(64);
    await assert.rejects(
        () => mock.registrarMidia(new Blob([new Uint8Array([9, 8, 7])]), hashErrado),
        (err) => err instanceof ErroProcessador && err.codigo === CODIGOS_PROCESSADOR.HASH_DIVERGENTE
    );

    // Job com cancelamento idempotente antes de concluir
    const jobCancelado = await mock.iniciarJob({
        mediaId: reg1.mediaId,
        operation: 'ecoa-teste',
        sampleRate: 48000,
        interval: { startFrame: 0, endFrame: 48000 },
        tool: 'mock-tool',
        model: 'mock-ecoa',
        version: '0.1.0',
    });
    const st1 = await mock.cancelar(jobCancelado.jobId);
    const st2 = await mock.cancelar(jobCancelado.jobId);
    assert.equal(st1.status, 'cancelled');
    assert.equal(st2.status, 'cancelled');

    // Aguarda além do atraso para garantir que conclusão tardia não sobrescreve cancelamento
    await new Promise((r) => setTimeout(r, 45));
    const stDepois = await mock.estado(jobCancelado.jobId);
    assert.equal(stDepois.status, 'cancelled');

    // Job concluído com resultado verificável
    const mockRapido = criarClienteProcessadorMock({ atrasoMs: 0 });
    const regRapido = await mockRapido.registrarMidia(blob, hash);
    const jobOk = await mockRapido.iniciarJob({
        mediaId: regRapido.mediaId,
        operation: 'ecoa-teste',
        sampleRate: 48000,
        interval: { startFrame: 0, endFrame: 24000 },
        tool: 'mock-tool',
        model: 'mock-ecoa',
        version: '0.1.0',
    });
    const stOk = await mockRapido.estado(jobOk.jobId);
    assert.equal(stOk.status, 'completed');
    const resultado = await mockRapido.obterResultado(jobOk.jobId);
    assert.equal(resultado.outputs.length, 1);
    assert.match(resultado.outputs[0].sha256, /^[0-9a-f]{64}$/);
});

test('IN05a: cliente HTTP recusa qualquer host remoto ou protocolo fora de http loopback', () => {
    const urlsProibidas = [
        'https://processador.remoto.example:8080',
        'http://192.168.1.10:3000',
        'http://10.0.0.5:3000',
        'http://example.com:3000',
        'https://127.0.0.1:3000',
        'ws://127.0.0.1:3000',
    ];
    for (const url of urlsProibidas) {
        assert.throws(
            () => criarClienteProcessadorHttp({ baseUrl: url, token: 'token-sessao-seguro-1234' }),
            (err) => err instanceof ErroProcessador && err.codigo === CODIGOS_PROCESSADOR.HOST_REMOTO_RECUSADO,
            `Esperava recusa para ${url}`
        );
    }

    // Loopbacks válidos são aceitos
    assert.doesNotThrow(() => criarClienteProcessadorHttp({ baseUrl: 'http://127.0.0.1:4321', token: 'token-sessao-seguro-1234' }));
    assert.doesNotThrow(() => criarClienteProcessadorHttp({ baseUrl: 'http://localhost:4321', token: 'token-sessao-seguro-1234' }));
    assert.doesNotThrow(() => criarClienteProcessadorHttp({ baseUrl: 'http://[::1]:4321', token: 'token-sessao-seguro-1234' }));
});

test('IN05a: validação de pedido rejeita comandos de shell, caminhos de filesystem e operações fora da allowlist', () => {
    const base = {
        mediaId: 'med_1_abcdef012345',
        operation: 'ecoa-teste',
        sampleRate: 48000,
        interval: { startFrame: 0, endFrame: 48000 },
        tool: 'proc',
        model: 'mock-ecoa',
        version: '0.1.0',
    };

    assert.throws(
        () => validarPedidoJob({ ...base, cmd: 'rm -rf /' }),
        (err) => err instanceof ErroProcessador && err.codigo === CODIGOS_PROCESSADOR.CAMPO_PROIBIDO_NO_PEDIDO
    );
    assert.throws(
        () => validarPedidoJob({ ...base, parameters: { filePath: '/etc/passwd' } }),
        (err) => err instanceof ErroProcessador && err.codigo === CODIGOS_PROCESSADOR.CAMPO_PROIBIDO_NO_PEDIDO
    );
    assert.throws(
        () => validarPedidoJob({ ...base, parameters: { alvo: '../../../etc/passwd' } }),
        (err) => err instanceof ErroProcessador && err.codigo === CODIGOS_PROCESSADOR.CAMINHO_PROIBIDO_NO_PEDIDO
    );
    assert.throws(
        () => validarPedidoJob({ ...base, parameters: { extra: 'baixo; whoami' } }),
        (err) => err instanceof ErroProcessador && err.codigo === CODIGOS_PROCESSADOR.CAMINHO_PROIBIDO_NO_PEDIDO
    );
    assert.throws(
        () => validarPedidoJob({ ...base, operation: 'executar-script' }),
        (err) => err instanceof ErroProcessador && err.codigo === CODIGOS_PROCESSADOR.OPERACAO_NAO_PERMITIDA
    );
});

test('IN05a: servidor loopback real valida Origin (403), token Bearer (401), handshake e transfere 16 MiB em chunks', async () => {
    const tmpDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'jukebox-in05a-'));
    const srv = await iniciarServidorProcessador({
        porta: 0,
        diretorioDados: tmpDir,
        chunkBytes: 1024 * 1024,
    });

    try {
        // 1. Origem externa bloqueada com 403
        const respOrigem = await fetch(`${srv.baseUrl}/v1/capacidades`, {
            headers: {
                Origin: 'https://pagina-maliciosa.example',
                Authorization: `Bearer ${srv.token}`,
                'X-Jukebox-Protocol': '1',
            },
        });
        assert.equal(respOrigem.status, 403);

        // 2. Token inválido bloqueado com 401
        const respToken = await fetch(`${srv.baseUrl}/v1/capacidades`, {
            headers: {
                Origin: 'http://127.0.0.1:5500',
                Authorization: 'Bearer token-errado-nao-autorizado',
                'X-Jukebox-Protocol': '1',
            },
        });
        assert.equal(respToken.status, 401);

        // 3. Cliente HTTP autenticado com origem loopback permitida
        let maiorChunkEnviado = 0;
        let chunksEnviados = 0;
        /** @type {typeof fetch} */
        const fetchInstrumentado = async (input, init) => {
            if (init?.method === 'PUT' && init.body instanceof ArrayBuffer) {
                chunksEnviados += 1;
                if (init.body.byteLength > maiorChunkEnviado) {
                    maiorChunkEnviado = init.body.byteLength;
                }
            }
            return fetch(input, init);
        };

        const cliente = criarClienteProcessadorHttp({
            baseUrl: srv.baseUrl,
            token: srv.token,
            origin: 'http://127.0.0.1:5500',
            chunkBytes: 1024 * 1024,
            fetchImpl: fetchInstrumentado,
        });

        const cap = await cliente.capacidades();
        assert.equal(cap.available, true);
        assert.equal(cap.protocolVersion, 1);

        // 4. Transferência em streaming de fonte grande (16 MiB em 16 chunks de 1 MiB)
        const { blob, hash, bytes } = criarBlobGrandeEHash(16);
        const reg = await cliente.registrarMidia(blob, hash);
        assert.equal(reg.reused, false);
        assert.equal(reg.hash, hash);
        assert.equal(reg.bytes, bytes);
        assert.equal(chunksEnviados, 16);
        assert.equal(maiorChunkEnviado, 1024 * 1024);

        // Confirma arquivo íntegro em disco fora do repositório
        const arquivoGravado = path.join(tmpDir, 'media', `${hash}.bin`);
        const infoDisco = await calcularSha256Arquivo(arquivoGravado);
        assert.equal(infoDisco.exists, true);
        assert.equal(infoDisco.bytes, bytes);
        assert.equal(infoDisco.sha256, hash);

        // 5. Reenvio da mesma mídia reutiliza sem reenviar chunks
        chunksEnviados = 0;
        const regReuso = await cliente.registrarMidia(blob, hash);
        assert.equal(regReuso.reused, true);
        assert.equal(regReuso.mediaId, reg.mediaId);
        assert.equal(chunksEnviados, 0);

        // 6. Execução de job mínimo ecoa-teste ponta a ponta
        const job = await cliente.iniciarJob({
            mediaId: reg.mediaId,
            operation: 'ecoa-teste',
            sampleRate: 48000,
            interval: { startFrame: 0, endFrame: 48000 },
            tool: 'processador-local',
            model: 'ecoa',
            version: '1.0.0',
        });
        const st = await cliente.estado(job.jobId);
        assert.equal(st.status, 'completed');
        const res = await cliente.obterResultado(job.jobId);
        assert.equal(res.outputs.length, 1);
        assert.match(res.outputs[0].sha256, /^[0-9a-f]{64}$/);
    } finally {
        await srv.fechar();
        await fsp.rm(tmpDir, { recursive: true, force: true });
    }
});

// ---------------------------------------------------------------------------
// IN05b — Instalação consentida offline, integridade, rollback e desinstalação
// ---------------------------------------------------------------------------

test('IN05b: recusa instalação dentro da árvore de Jukebox/, sem consentimento ou em ambiente não testado', async () => {
    const tmpBase = await fsp.mkdtemp(path.join(os.tmpdir(), 'jukebox-in05b-regras-'));
    try {
        const pacoteDir = path.join(tmpBase, 'pacote-v1');
        const { manifesto } = await criarPacoteOffline(pacoteDir, { version: '1.0.0' });
        const consentimentoValido = {
            accepted: true,
            confirmedVersion: '1.0.0',
            acceptedAt: new Date().toISOString(),
        };

        // 1. Diretório dentro de Jukebox/ deve ser recusado
        const dentroRepo = path.join(DIRETORIO_REPO_PADRAO, 'modelos-proibidos');
        const planoProibido = planejarInstalacao({
            manifesto,
            consentimento: consentimentoValido,
            diretorioDados: dentroRepo,
            diretorioRepo: DIRETORIO_REPO_PADRAO,
        });
        assert.equal(planoProibido.ok, false);
        assert.ok(planoProibido.erros.some((e) => e.codigo === CODIGOS_INSTALADOR.CAMINHO_PROIBIDO_NO_REPO));

        // 2. Servidor também recusa iniciar dentro de Jukebox/
        await assert.rejects(
            () => iniciarServidorProcessador({ porta: 0, diretorioDados: dentroRepo }),
            (err) => err instanceof ErroProcessador && err.codigo === CODIGOS_INSTALADOR.CAMINHO_PROIBIDO_NO_REPO
        );

        // 3. Sem consentimento explícito deve falhar
        const semConsentimento = planejarInstalacao({
            manifesto,
            consentimento: { accepted: false, confirmedVersion: '1.0.0', acceptedAt: new Date().toISOString() },
            diretorioDados: path.join(tmpBase, 'dados'),
            diretorioRepo: DIRETORIO_REPO_PADRAO,
        });
        assert.equal(semConsentimento.ok, false);
        assert.ok(semConsentimento.erros.some((e) => e.codigo === CODIGOS_INSTALADOR.CONSENTIMENTO_AUSENTE));

        // 4. Ambiente não testado (ex.: win32-x64-cuda) deve ser recusado
        assert.deepEqual([...AMBIENTES_SUPORTADOS], ['linux-x64-cpu']);
        const manifestoAmbienteNaoTestado = { ...manifesto, environment: 'win32-x64-cuda' };
        const planoAmb = planejarInstalacao({
            manifesto: manifestoAmbienteNaoTestado,
            consentimento: consentimentoValido,
            diretorioDados: path.join(tmpBase, 'dados'),
            diretorioRepo: DIRETORIO_REPO_PADRAO,
        });
        assert.equal(planoAmb.ok, false);
        assert.ok(planoAmb.erros.some((e) => e.codigo === CODIGOS_INSTALADOR.AMBIENTE_NAO_SUPORTADO));

        // 5. Máquina de estados valida transições
        assert.equal(transicionarEstadoInstalacao('nao-instalado', 'INICIAR_INSTALACAO').estado, 'instalando');
        assert.equal(transicionarEstadoInstalacao('nao-instalado', 'CONCLUIR_ATUALIZACAO').ok, false);
    } finally {
        await fsp.rm(tmpBase, { recursive: true, force: true });
    }
});

test('IN05b: ciclo de vida completo — instalação offline CPU, corrupção/ausência, rollback de update falho e desinstalação preservando publicações', async () => {
    const tmpBase = await fsp.mkdtemp(path.join(os.tmpdir(), 'jukebox-in05b-ciclo-'));
    const dirDados = path.join(tmpBase, 'dados-processador');
    const dirPublicacoes = path.join(tmpBase, 'publicacoes-usuario');
    const dirPacoteV1 = path.join(tmpBase, 'pacote-v1');
    const dirPacoteV2Ruim = path.join(tmpBase, 'pacote-v2-ruim');
    const dirPacoteV2Bom = path.join(tmpBase, 'pacote-v2-bom');

    try {
        // Cria arquivo publicado do usuário separado do processador
        await fsp.mkdir(dirPublicacoes, { recursive: true });
        const audioPublicado = path.join(dirPublicacoes, 'cena-taverna-substituida.wav');
        const conteudoPublicado = Buffer.from('RIFF-audio-publicado-intocavel-123456', 'utf8');
        await fsp.writeFile(audioPublicado, conteudoPublicado);
        const hashPublicadoAntes = (await calcularSha256Arquivo(audioPublicado)).sha256;

        // 1. Instalação consentida offline v1.0.0 em linux-x64-cpu (sem rede)
        const { manifesto: manV1, modelRel } = await criarPacoteOffline(dirPacoteV1, { version: '1.0.0' });
        const instV1 = await instalarPacoteLocal({
            pacoteDir: dirPacoteV1,
            manifesto: manV1,
            consentimento: {
                accepted: true,
                confirmedVersion: '1.0.0',
                acceptedAt: new Date().toISOString(),
            },
            diretorioDados: dirDados,
            diretorioPublicacoes: dirPublicacoes,
            ambienteAtual: 'linux-x64-cpu',
        });
        assert.equal(instV1.ok, true);
        assert.equal(instV1.registro?.version, '1.0.0');

        const checkV1 = await verificarInstalacaoLocal({ diretorioDados: dirDados });
        assert.equal(checkV1.instalado, true);
        assert.equal(checkV1.estado, 'instalado');

        // 2. Atualização falha (pacote v2.0.0 com hash divergente) faz rollback preservando v1.0.0 funcional
        const { manifesto: manV2Ruim } = await criarPacoteOffline(dirPacoteV2Ruim, {
            version: '2.0.0',
            corromperHashModelo: true,
        });
        const updFalho = await atualizarPacoteLocal({
            pacoteDir: dirPacoteV2Ruim,
            novoManifesto: manV2Ruim,
            consentimento: {
                accepted: true,
                confirmedVersion: '2.0.0',
                acceptedAt: new Date().toISOString(),
            },
            diretorioDados: dirDados,
            diretorioPublicacoes: dirPublicacoes,
        });
        assert.equal(updFalho.ok, false);
        assert.equal(updFalho.rolledBack, true);
        assert.equal(updFalho.versaoAtiva, '1.0.0');
        assert.ok(updFalho.erros.some((e) => e.codigo === CODIGOS_INSTALADOR.HASH_DIVERGENTE));

        const checkAposRollback = await verificarInstalacaoLocal({ diretorioDados: dirDados });
        assert.equal(checkAposRollback.instalado, true);
        assert.equal(checkAposRollback.registro?.version, '1.0.0');

        // 3. Atualização válida promove para v2.0.0
        const { manifesto: manV2Bom } = await criarPacoteOffline(dirPacoteV2Bom, { version: '2.0.0' });
        const updOk = await atualizarPacoteLocal({
            pacoteDir: dirPacoteV2Bom,
            novoManifesto: manV2Bom,
            consentimento: {
                accepted: true,
                confirmedVersion: '2.0.0',
                acceptedAt: new Date().toISOString(),
            },
            diretorioDados: dirDados,
            diretorioPublicacoes: dirPublicacoes,
        });
        assert.equal(updOk.ok, true);
        assert.equal(updOk.versaoAtiva, '2.0.0');

        // 4. Detecção de corrupção de modelo em disco (altera 1 byte do modelo v2.0.0)
        const caminhoModeloV2 = path.join(dirDados, 'versions', '2.0.0', modelRel);
        const bytesOriginais = await fsp.readFile(caminhoModeloV2);
        const bytesCorrompidos = Buffer.from(bytesOriginais);
        bytesCorrompidos[0] ^= 0xff;
        await fsp.writeFile(caminhoModeloV2, bytesCorrompidos);

        const checkCorrompido = await verificarInstalacaoLocal({ diretorioDados: dirDados });
        assert.equal(checkCorrompido.instalado, false);
        assert.equal(checkCorrompido.estado, 'corrompido');
        assert.equal(checkCorrompido.integridade?.corrompidos[0]?.codigo, CODIGOS_INSTALADOR.HASH_DIVERGENTE);

        // 5. Detecção de modelo ausente em disco
        await fsp.rm(caminhoModeloV2);
        const checkAusente = await verificarInstalacaoLocal({ diretorioDados: dirDados });
        assert.equal(checkAusente.instalado, false);
        assert.equal(checkAusente.estado, 'corrompido');
        assert.equal(checkAusente.integridade?.ausentes[0]?.codigo, CODIGOS_INSTALADOR.ARTEFATO_AUSENTE);

        // 6. Plano de remoção recusa se diretorioPublicacoes estiver dentro de diretorioDados
        const planoSobreposicao = planejarRemocaoPreservandoPublicacoes({
            diretorioDados: dirDados,
            diretorioRepo: DIRETORIO_REPO_PADRAO,
            diretorioPublicacoes: path.join(dirDados, 'publicacoes'),
        });
        assert.equal(planoSobreposicao.ok, false);
        assert.ok(planoSobreposicao.erros.some((e) => e.codigo === CODIGOS_INSTALADOR.SOBREPOSICAO_PUBLICACOES));

        // 7. Desinstalação limpa remove processador e mantém arquivo publicado intacto
        const desinst = await desinstalarProcessadorLocal({
            diretorioDados: dirDados,
            diretorioPublicacoes: dirPublicacoes,
        });
        assert.equal(desinst.ok, true);

        const checkFinal = await verificarInstalacaoLocal({ diretorioDados: dirDados });
        assert.equal(checkFinal.instalado, false);
        assert.equal(checkFinal.estado, 'nao-instalado');

        const infoPublicadoDepois = await calcularSha256Arquivo(audioPublicado);
        assert.equal(infoPublicadoDepois.exists, true);
        assert.equal(infoPublicadoDepois.sha256, hashPublicadoAntes);
    } finally {
        await fsp.rm(tmpBase, { recursive: true, force: true });
    }
});

test('IN05b: comportamento degradado sem processador instalado mantém importação manual habilitada', async () => {
    const indisponivel = criarClienteIndisponivel('Processador não instalado pelo usuário.');
    const cap = await indisponivel.capacidades();
    assert.equal(cap.available, false);
    assert.equal(cap.manualFallbackAvailable, true);
    assert.deepEqual(cap.operations, []);
    assert.deepEqual(cap.models, []);

    await assert.rejects(
        () => indisponivel.iniciarJob({
            mediaId: 'med_1',
            operation: 'separacao',
            sampleRate: 48000,
            interval: { startFrame: 0, endFrame: 48000 },
            tool: 'x',
            model: 'y',
            version: '1.0.0',
        }),
        (err) => err instanceof ErroProcessador && err.codigo === CODIGOS_PROCESSADOR.PROCESSADOR_INDISPONIVEL
    );
});
