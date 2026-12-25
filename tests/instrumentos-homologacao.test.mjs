import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
    diretorioSaidaPadraoHomologacao,
    validarDiretorioSaidaHomologacao,
    executarEnsaiosHomologacao,
} from '../scripts/homologar-instrumentos.mjs';

const RAIZ_REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('validarDiretorioSaidaHomologacao recusa caminhos dentro de Jukebox/ e aceita caminhos externos', () => {
    assert.throws(
        () => validarDiretorioSaidaHomologacao(RAIZ_REPO, RAIZ_REPO),
        /recusado dentro do repositório/i,
    );
    assert.throws(
        () => validarDiretorioSaidaHomologacao(path.join(RAIZ_REPO, 'saida-homologacao'), RAIZ_REPO),
        /recusado dentro do repositório/i,
    );
    assert.throws(
        () => validarDiretorioSaidaHomologacao('', RAIZ_REPO),
        /não vazia/i,
    );

    const externo = path.join(os.tmpdir(), 'jukebox-homologacao-teste-externo');
    assert.equal(validarDiretorioSaidaHomologacao(externo, RAIZ_REPO), path.resolve(externo));

    const padrao = diretorioSaidaPadraoHomologacao();
    assert.equal(validarDiretorioSaidaHomologacao(padrao, RAIZ_REPO), path.resolve(padrao));
});

test('executarEnsaiosHomologacao valida integridade, robustez, publicação estéreo/stems MA02 e limites honestos', async () => {
    const rel = await executarEnsaiosHomologacao();

    // Separação clara entre caminho manual aprovado tecnicamente vs automação experimental
    assert.equal(rel.ensaiosTecnicosAprovados, true);
    assert.equal(rel.caminhoManualAprovadoTecnicamente, true);
    assert.equal(rel.automacaoAprovadaParaUsoPadrao, false);

    // 1. Integridade e sincronismo
    assert.equal(rel.integridadeESincronismo.ok, true);
    assert.equal(rel.integridadeESincronismo.cenaSha256.length, 64);
    assert.equal(rel.integridadeESincronismo.pianoMidSha256.length, 64);
    assert.equal(rel.integridadeESincronismo.alinhamento.aprovado, true);
    assert.ok(rel.integridadeESincronismo.alinhamento.erroQuadros <= 1);

    // 2. Separação e transcrição (honesto: GPU não testada, nenhum alvo automático aprovado)
    assert.equal(rel.separacaoETranscricao.ambiente.gpu, 'nao-testada');
    assert.equal(rel.separacaoETranscricao.pesosNeuraisInstalados, false);
    assert.deepEqual(rel.separacaoETranscricao.alvosAutomaticosAprovados, []);
    assert.equal(rel.separacaoETranscricao.modoManualAprovadoTecnicamente, true);
    assert.deepEqual(
        rel.separacaoETranscricao.alvos.map((a) => a.alvo),
        ['piano', 'baixo', 'bateria', 'sobreposicao'],
    );
    for (const alvo of rel.separacaoETranscricao.alvos) {
        assert.equal(alvo.estado, 'experimental-bloqueado');
        assert.equal(alvo.usoPadraoPermitido, false);
        assert.equal(alvo.candidatoHomologado, null);
    }

    // 3. Todos os blocos de robustez
    assert.equal(rel.robustez.ok, true);
    assert.equal(rel.robustez.ausenciaModeloProcessador.ok, true);
    assert.equal(rel.robustez.ausenciaModeloProcessador.available, false);
    assert.equal(rel.robustez.ausenciaModeloProcessador.manualFallbackAvailable, true);

    assert.equal(rel.robustez.ausenciaBancoReabertura.ok, true);
    assert.equal(rel.robustez.ausenciaBancoReabertura.notasEditaveis, true);
    assert.equal(rel.robustez.ausenciaBancoReabertura.receitasSemBanco, 1);
    assert.equal(rel.robustez.ausenciaBancoReabertura.acaoDisponivel, 'religar');

    assert.equal(rel.robustez.quotaDiscoCheio.ok, true);
    assert.equal(rel.robustez.quotaDiscoCheio.codigoErro, 'DISCO_CHEIO');
    assert.equal(rel.robustez.quotaDiscoCheio.entradaAnteriorIntacta, true);

    assert.equal(rel.robustez.hashErradoEArquivoIncompleto.ok, true);
    assert.equal(rel.robustez.hashErradoEArquivoIncompleto.codigoHashErrado, 'HASH_DIVERGENTE');
    assert.equal(rel.robustez.hashErradoEArquivoIncompleto.codigoIncompleto, 'ARQUIVO_INCOMPLETO');

    assert.equal(rel.robustez.cancelamentoEReinicio.ok, true);
    assert.equal(rel.robustez.cancelamentoEReinicio.estadoAposConclusaoTardia, 'cancelled');
    assert.equal(rel.robustez.cancelamentoEReinicio.estadoAposReinicio, 'uncertain');

    // 4. Publicação independente estéreo e stems MA02
    assert.equal(rel.publicacaoEPortabilidade.ok, true);
    assert.equal(rel.publicacaoEPortabilidade.independeDeBancoEProcessador, true);
    assert.equal(rel.publicacaoEPortabilidade.tocaComStudioFechadoEProcessadorRemovido, true);
    assert.equal(rel.publicacaoEPortabilidade.estereo.ok, true);
    assert.equal(rel.publicacaoEPortabilidade.estereo.channels, 2);
    assert.equal(rel.publicacaoEPortabilidade.stemsMa02.ok, true);
    assert.equal(rel.publicacaoEPortabilidade.stemsMa02.quantidade, 3);
    for (const stem of rel.publicacaoEPortabilidade.stemsMa02.stems) {
        assert.equal(stem.ok, true);
        assert.equal(stem.channels, 2);
        assert.ok(typeof stem.hash === 'string' && stem.hash.length === 64);
    }

    // 5. Escuta musical humana pendente (não inventada)
    assert.equal(rel.escutaMusicalHumana.status, 'pendente-escuta-humana');
    assert.equal(rel.escutaMusicalHumana.realizada, false);
    assert.equal(rel.escutaMusicalHumana.ouvintesNecessarios, 3);
    assert.equal(rel.escutaMusicalHumana.metaMediana, '4/5');
});
