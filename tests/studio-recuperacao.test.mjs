// @ts-check
import test from 'node:test';
import assert from 'node:assert/strict';

import {
    DISPONIBILIDADE_FONTE,
    criarClipe,
    criarFonte,
    criarGeradorIdSequencial,
    criarPista,
    criarProjeto,
} from '../studio/projeto.mjs';
import {
    CODIGOS_RELIGACAO,
    criarRegistroMidias,
} from '../studio/midias.js';
import {
    criarArmazenamentoMemoria,
    criarRepositorioStudio,
} from '../studio/repositorio.js';
import {
    FORMATO_BACKUP_STUDIO,
    abrirProjetoComDiagnostico,
    gerarBackupProjeto,
    religarFonteNoProjeto,
    verificarProntidaoRender,
} from '../studio/recuperacao.js';

function criarRelogioIso(inicioMs = Date.parse('2026-12-13T14:00:00.000Z')) {
    let atual = inicioMs;
    return () => {
        const iso = new Date(atual).toISOString();
        atual += 1000;
        return iso;
    };
}

/**
 * Gera bytes sintéticos com cabeçalho RIFF/WAVE mínimo e conteúdo distinto por semente.
 * @param {number} semente
 */
function criarBytesWavFake(semente) {
    return new Uint8Array([
        0x52, 0x49, 0x46, 0x46, 0x24, 0x00, 0x00, 0x00,
        0x57, 0x41, 0x56, 0x45, semente & 0xff, (semente >> 8) & 0xff, 0x11, 0x22,
    ]);
}

/**
 * Monta um projeto recuperável com duas fontes alinhadas a 48 kHz (768.000 quadros = 16 s).
 */
async function criarFixtureDuasFontes({ registroMidias, id = 'prj-duas-fontes', name = 'Cena Completa' }) {
    const bytesA = criarBytesWavFake(101);
    const bytesB = criarBytesWavFake(202);

    const regA = await registroMidias.registrarMidia({ nome: 'chuva.wav', mimeType: 'audio/wav', bytes: bytesA });
    const regB = await registroMidias.registrarMidia({ nome: 'lareira.wav', mimeType: 'audio/wav', bytes: bytesB });
    const hashA = /** @type {string} */ (regA.entrada.hash);
    const hashB = /** @type {string} */ (regB.entrada.hash);

    const gerarId = criarGeradorIdSequencial('rec');
    const agora = () => '2026-12-13T13:00:00.000Z';

    const fonteA = criarFonte(
        {
            id: 'src-chuva',
            hash: hashA,
            name: 'chuva.wav',
            mimeType: 'audio/wav',
            originalSampleRate: 48000,
            channels: 2,
            originalFrames: 768000,
            projectFrames: 768000,
        },
        { gerarId, agora }
    );
    const fonteB = criarFonte(
        {
            id: 'src-lareira',
            hash: hashB,
            name: 'lareira.wav',
            mimeType: 'audio/wav',
            originalSampleRate: 44100,
            channels: 2,
            originalFrames: 705600,
            projectFrames: 768000,
        },
        { gerarId, agora }
    );

    const pistaA = criarPista({ id: 'trk-a', name: 'Chuva' }, { gerarId, agora });
    const pistaB = criarPista({ id: 'trk-b', name: 'Lareira' }, { gerarId, agora });

    const clipeA = criarClipe(
        {
            id: 'clp-a',
            trackId: pistaA.id,
            sourceId: fonteA.id,
            startFrame: 0,
            sourceOffsetFrame: 0,
            durationFrames: 768000,
        },
        { gerarId, agora }
    );
    const clipeB = criarClipe(
        {
            id: 'clp-b',
            trackId: pistaB.id,
            sourceId: fonteB.id,
            startFrame: 48000,
            sourceOffsetFrame: 0,
            durationFrames: 384000,
        },
        { gerarId, agora }
    );

    const projeto = criarProjeto(
        {
            id,
            name,
            sampleRate: 48000,
            sources: [fonteA, fonteB],
            tracks: [pistaA, pistaB],
            clips: [clipeA, clipeB],
        },
        { gerarId, agora }
    );

    return { projeto, bytesA, bytesB, hashA, hashB };
}

test('ST04c: projeto recuperável com duas fontes alinhadas em 48 kHz salva e reabre hidratando blobs', async () => {
    const armazenamento = criarArmazenamentoMemoria();
    const registro1 = criarRegistroMidias();
    const repo = criarRepositorioStudio({
        armazenamento,
        registroMidias: registro1,
        agora: criarRelogioIso(),
    });

    const { projeto, hashA, hashB } = await criarFixtureDuasFontes({ registroMidias: registro1 });
    const salvo = await repo.salvar(projeto, 0);
    assert.equal(salvo.revisao, 1);

    // Simula reinício: novo registro em memória vazio reabrindo o projeto do mesmo banco
    const registro2 = criarRegistroMidias();
    const aberto = await abrirProjetoComDiagnostico(repo, projeto.id, { registroMidias: registro2 });

    assert.ok(aberto);
    assert.equal(aberto.aberturaParcial, false);
    assert.equal(aberto.fontesAusentes.length, 0);
    assert.equal(aberto.clipesIndisponiveis.length, 0);
    assert.equal(aberto.prontidaoRender.pronto, true);
    assert.equal(aberto.prontidaoRender.bloqueado, false);
    assert.equal(aberto.projeto.sampleRate, 48000);
    assert.equal(aberto.projeto.clips[0].durationFrames, 768000);
    assert.equal(registro2.possuiHash(hashA), true);
    assert.equal(registro2.possuiHash(hashB), true);
});

test('ST04c: blob faltante abre parcialmente, bloqueia render sem impedir correção e religação valida estritamente o hash', async () => {
    const armazenamento = criarArmazenamentoMemoria();
    const registro1 = criarRegistroMidias();
    const repo = criarRepositorioStudio({
        armazenamento,
        registroMidias: registro1,
        agora: criarRelogioIso(),
    });

    const { projeto, bytesB, hashB } = await criarFixtureDuasFontes({ registroMidias: registro1 });
    await repo.salvar(projeto, 0);

    // Simula perda do blob da fonte B no store `media`
    await repo.removerMidia(hashB);

    const registroPosReinicio = criarRegistroMidias();
    const aberto = await abrirProjetoComDiagnostico(repo, projeto.id, { registroMidias: registroPosReinicio });
    assert.ok(aberto);
    assert.equal(aberto.aberturaParcial, true);
    assert.equal(aberto.fontesAusentes.length, 1);
    assert.equal(aberto.fontesAusentes[0].sourceId, 'src-lareira');
    assert.equal(aberto.clipesIndisponiveis.length, 1);
    assert.equal(aberto.clipesIndisponiveis[0].clipId, 'clp-b');

    // Render fica bloqueado, mas edição/religação continua permitida
    assert.equal(aberto.prontidaoRender.bloqueado, true);
    assert.equal(aberto.prontidaoRender.pronto, false);
    assert.equal(aberto.prontidaoRender.podeEditar, true);
    assert.equal(verificarProntidaoRender(aberto.projeto).bloqueado, true);

    // 1. Candidato ERRADO (mesmo nome `lareira.wav`, mas bytes diferentes) -> recusado por hash!
    const bytesErrados = criarBytesWavFake(999);
    const tentativaErrada = await religarFonteNoProjeto({
        projeto: aberto.projeto,
        sourceId: 'src-lareira',
        arquivoOuBytes: bytesErrados,
        nome: 'lareira.wav',
        mimeType: 'audio/wav',
        registroMidias: registroPosReinicio,
        repositorio: repo,
    });
    assert.equal(tentativaErrada.ok, false);
    assert.equal(tentativaErrada.codigo, CODIGOS_RELIGACAO.HASH_INCOMPATIVEL);
    assert.equal(tentativaErrada.hashEsperado, hashB);
    assert.notEqual(tentativaErrada.hashCalculado, hashB);
    assert.equal(await repo.obterMidia(hashB), null);
    assert.equal(registroPosReinicio.possuiHash(hashB), false);

    // 2. Candidato CORRETO (nome diferente `fogueira-backup.wav`, mesmos bytes) -> religado!
    const religado = await religarFonteNoProjeto({
        projeto: aberto.projeto,
        sourceId: 'src-lareira',
        arquivoOuBytes: bytesB,
        nome: 'fogueira-backup.wav',
        mimeType: 'audio/wav',
        registroMidias: registroPosReinicio,
        repositorio: repo,
    });
    assert.equal(religado.ok, true);
    assert.equal(religado.hash, hashB);
    assert.equal(religado.prontidaoRender.pronto, true);
    assert.equal(religado.prontidaoRender.bloqueado, false);
    assert.equal(
        religado.projeto.sources.find((s) => s.id === 'src-lareira')?.availability,
        DISPONIBILIDADE_FONTE.DISPONIVEL
    );
    assert.ok(await repo.obterMidia(hashB));
    assert.equal(registroPosReinicio.possuiHash(hashB), true);
});

test('ST04c: recuperar revisão anterior cria nova revisão preservando histórico íntegro', async () => {
    const registro = criarRegistroMidias();
    const repo = criarRepositorioStudio({
        armazenamento: criarArmazenamentoMemoria(),
        registroMidias: registro,
        agora: criarRelogioIso(),
    });

    const { projeto } = await criarFixtureDuasFontes({ registroMidias: registro, name: 'Versão 1' });
    const r1 = await repo.salvar(projeto, 0);
    const r2 = await repo.salvar({ ...r1.projeto, name: 'Versão 2 (com erro)' }, 1);
    assert.equal(r2.revisao, 2);

    const recuperado = await repo.recuperarRevisaoAnterior(projeto.id, 1);
    assert.equal(recuperado.revisaoOrigem, 1);
    assert.equal(recuperado.revisao, 3);
    assert.equal(recuperado.projeto.name, 'Versão 1');

    // Todas as revisões (1, 2 e 3) seguem conservadas e íntegras
    const todas = await repo.listarRevisoes(projeto.id);
    assert.deepEqual(
        todas.map((r) => ({ rev: r.revision, name: r.projeto.name })),
        [
            { rev: 1, name: 'Versão 1' },
            { rev: 2, name: 'Versão 2 (com erro)' },
            { rev: 3, name: 'Versão 1' },
        ]
    );
});

test('ST04c: backup inicial exporta manifesto, inventário e arquivos individuais suficientes para recuperação em banco limpo', async () => {
    const registro = criarRegistroMidias();
    const repoOrigem = criarRepositorioStudio({
        armazenamento: criarArmazenamentoMemoria(),
        registroMidias: registro,
        agora: criarRelogioIso(),
    });

    const { projeto, hashA, hashB } = await criarFixtureDuasFontes({ registroMidias: registro });
    const salvo = await repoOrigem.salvar(projeto, 0);

    const backup = await gerarBackupProjeto({
        projeto: salvo.projeto,
        repositorio: repoOrigem,
        registroMidias: registro,
        agora: () => '2026-12-13T15:00:00.000Z',
    });

    assert.equal(backup.manifesto.formato, FORMATO_BACKUP_STUDIO);
    assert.equal(backup.manifesto.projectId, projeto.id);
    assert.equal(backup.manifesto.projectRevision, 1);
    assert.equal(backup.manifesto.inventario.length, 2);
    assert.equal(backup.arquivos.length, 2);
    assert.deepEqual(backup.fontesAusentes, []);

    // Restaura em um repositório completamente limpo usando apenas o manifesto + arquivos do backup
    const repoDestino = criarRepositorioStudio({
        armazenamento: criarArmazenamentoMemoria(),
        agora: criarRelogioIso(),
    });
    const registroDestino = criarRegistroMidias();
    const manifestoLido = JSON.parse(backup.manifestoJson);
    let docRecuperado = manifestoLido.documento;

    for (const arq of backup.arquivos) {
        const res = await religarFonteNoProjeto({
            projeto: docRecuperado,
            hashEsperado: arq.hash,
            arquivoOuBytes: arq.blob,
            nome: arq.nomeArquivo,
            mimeType: arq.mimeType,
            registroMidias: registroDestino,
            repositorio: repoDestino,
        });
        assert.equal(res.ok, true);
        docRecuperado = res.projeto;
    }

    const salvoDestino = await repoDestino.salvar(docRecuperado, 0);
    assert.equal(salvoDestino.revisao, 1);
    assert.ok(await repoDestino.obterMidia(hashA));
    assert.ok(await repoDestino.obterMidia(hashB));
});

test('ST04c: limpeza segura remove derivados sem afetar projeto, preserva mídia de publicação após excluir projeto e respeita abas ativas e concorrência', async () => {
    const armazenamento = criarArmazenamentoMemoria();
    const registro = criarRegistroMidias();
    const repo = criarRepositorioStudio({
        armazenamento,
        registroMidias: registro,
        agora: criarRelogioIso(),
    });

    const { projeto, hashA, hashB } = await criarFixtureDuasFontes({
        registroMidias: registro,
        id: 'prj-limpeza',
    });
    await repo.salvar(projeto, 0);

    // Grava derivados reconstruíveis para hashA e para um hash órfão
    const hashOrfao = 'c'.repeat(64);
    const hashAbaAtiva = 'd'.repeat(64);
    await repo.salvarMidia({ hash: hashOrfao, blob: new Blob([new Uint8Array([1, 2])]), nome: 'orfao.wav' });
    await repo.salvarMidia({ hash: hashAbaAtiva, blob: new Blob([new Uint8Array([3, 4])]), nome: 'aba.wav' });
    await repo.salvarDerivado({ key: `${hashA}@48000@v1`, hash: hashA, data: { picos: [0.5] } });
    await repo.salvarDerivado({ key: `${hashOrfao}@48000@v1`, hash: hashOrfao, data: { picos: [0.2] } });

    // 1. Limpeza é adiada se houver operação concorrente ativa
    const adiada = await repo.limparOrfaosSeguros({ operacaoConcorrenteAtiva: true });
    assert.equal(adiada.adiada, true);
    assert.equal(adiada.motivo, 'OPERACAO_CONCORRENTE_ATIVA');
    assert.ok(await repo.obterMidia(hashOrfao));

    // 2. Limpeza com `hashesAtivosEmAbas` protege hashAbaAtiva e remove apenas hashOrfao + derivados
    const limpeza1 = await repo.limparOrfaosSeguros({
        hashesAtivosEmAbas: [hashAbaAtiva],
        limparTodosDerivados: true,
    });
    assert.equal(limpeza1.adiada, false);
    assert.deepEqual(limpeza1.midiasRemovidas, [hashOrfao]);
    assert.equal(limpeza1.derivadosRemovidos.length, 2);
    assert.equal(await repo.obterMidia(hashOrfao), null);
    assert.ok(await repo.obterMidia(hashAbaAtiva), 'Hash ativo em outra aba deve ser protegido');
    assert.ok(await repo.obterMidia(hashA), 'Blob original do projeto deve permanecer intacto');
    assert.ok(await repo.obterMidia(hashB), 'Blob original do projeto deve permanecer intacto');
    assert.equal((await repo.listarDerivados()).length, 0);

    // Projeto segue abrindo normalmente mesmo após todos os derivados serem removidos
    const abertoSemDerivados = await abrirProjetoComDiagnostico(repo, 'prj-limpeza');
    assert.ok(abertoSemDerivados);
    assert.equal(abertoSemDerivados.aberturaParcial, false);

    // 3. Publicação referencia hashA; excluir projeto + limpar órfãos preserva hashA e remove hashB
    await repo.salvarPublicacao({
        id: 'pub-preservada',
        projectId: 'prj-limpeza',
        projectRevision: 1,
        hash: hashA,
        formato: 'wav',
        mimeType: 'audio/wav',
        blob: new Blob([new Uint8Array([9, 8, 7])], { type: 'audio/wav' }),
        manifesto: { hash: hashA, sourceHashes: [hashA] },
    });

    await repo.excluirProjeto('prj-limpeza');
    assert.equal(await repo.abrir('prj-limpeza'), null);

    const limpeza2 = await repo.limparOrfaosSeguros();
    assert.equal(limpeza2.adiada, false);
    assert.ok(await repo.obterMidia(hashA), 'Mídia referenciada por publicação NÃO pode ser removida ao excluir projeto');
    assert.equal(await repo.obterMidia(hashB), null, 'Mídia sem referência em projeto/publicação/aba deve ser removida');
    assert.equal((await repo.listarPublicacoes()).length, 1);
});
