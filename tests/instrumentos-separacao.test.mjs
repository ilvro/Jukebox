// @ts-check
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
    CODIGOS_SEPARACAO,
    combinarJanelasSobrepostas,
    DURACAO_AMOSTRA_MAX_SEG,
    DURACAO_AMOSTRA_MIN_SEG,
    estimarCustoSeparacao,
    montarSaidaSeparacao,
    planejarAmpliacaoCompleta,
    planejarAmostraSeparacao,
    validarAlinhamentoGrupoSeparacao,
} from '../studio/instrumentos/separacao.mjs';
import {
    CODIGOS_EXECUCAO_SEPARACAO,
    criarExecutorSeparacao,
    ETAPAS_SEPARACAO,
} from '../studio/instrumentos/separacao-execucao.js';
import { criarClienteProcessadorMock } from '../studio/instrumentos/processador.js';
import { criarFilaJobs } from '../studio/instrumentos/jobs.mjs';
import { criarCacheResultados } from '../studio/instrumentos/cache.js';
import { sha256Hex } from '../studio/instrumentos/derivados.mjs';
import { medirAtraso } from '../studio/instrumentos/alinhamento.mjs';
import { LIMITE_BYTES_ARQUIVO_DECODE, LIMITE_BYTES_TRABALHO_PCM } from '../studio/recursos.mjs';

const SR = 48000;

/**
 * Cria um Blob determinístico e seu hash SHA-256 para testes de execução.
 * @param {number} tamanhoBytes
 * @param {number} [semente=42]
 */
function criarFonteTeste(tamanhoBytes, semente = 42) {
    const bytes = new Uint8Array(tamanhoBytes);
    for (let i = 0; i < tamanhoBytes; i++) {
        bytes[i] = (i * 31 + semente) & 0xff;
    }
    return {
        bytesOriginais: new Uint8Array(bytes),
        blob: new Blob([bytes], { type: 'audio/wav' }),
        hash: sha256Hex(bytes),
    };
}

describe('IN07a — Planejamento de amostra, contexto, montagem e alinhamento', () => {
    it('valida faixa 10–30 s, aceita fonte menor inteira com aviso e rejeita fora da faixa', () => {
        assert.equal(DURACAO_AMOSTRA_MIN_SEG, 10);
        assert.equal(DURACAO_AMOSTRA_MAX_SEG, 30);

        const fonte60s = 60 * SR;

        // Seleção curta (< 10 s) em fonte longa -> rejeita
        const curta = planejarAmostraSeparacao({
            selecao: { startFrame: 5 * SR, endFrame: 12 * SR },
            duracaoFonteFrames: fonte60s,
            sampleRate: SR,
            channels: 2,
        });
        assert.equal(curta.ok, false);
        assert.equal(curta.erro.codigo, CODIGOS_SEPARACAO.SELECAO_FORA_DA_FAIXA);

        // Seleção longa (> 30 s) -> rejeita
        const longa = planejarAmostraSeparacao({
            selecao: { startFrame: 0, endFrame: 35 * SR },
            duracaoFonteFrames: fonte60s,
            sampleRate: SR,
            channels: 2,
        });
        assert.equal(longa.ok, false);
        assert.equal(longa.erro.codigo, CODIGOS_SEPARACAO.SELECAO_FORA_DA_FAIXA);

        // Fonte inteira menor que 10 s (6 s) -> aceita com aviso explícito
        const fonte6s = 6 * SR;
        const pequena = planejarAmostraSeparacao({
            selecao: { startFrame: 0, endFrame: fonte6s },
            duracaoFonteFrames: fonte6s,
            sampleRate: SR,
            channels: 2,
            origemProjetoFrame: 2 * SR,
        });
        assert.equal(pequena.ok, true);
        assert.equal(pequena.plano.fonteMenorQueMinimo, true);
        assert.ok(pequena.plano.avisos.length >= 1);
        assert.deepEqual(pequena.plano.origemIntervalo, {
            startFrame: 0,
            endFrame: fonte6s,
            durationFrames: fonte6s,
        });
        assert.deepEqual(pequena.plano.projetoIntervalo, {
            startFrame: 2 * SR,
            endFrame: 8 * SR,
            durationFrames: fonte6s,
        });
    });

    it('trata seleção colada no início (frame 0) e no fim da fonte clampeando contexto', () => {
        const fonte40s = 40 * SR;
        const modelo = { id: 'demucs-ref', windowFrames: 8 * SR, overlapFrames: 2 * SR };

        // Colada no início (frame 0)
        const inicio = planejarAmostraSeparacao({
            selecao: { startFrame: 0, endFrame: 15 * SR },
            duracaoFonteFrames: fonte40s,
            sampleRate: SR,
            channels: 2,
            origemProjetoFrame: 1000,
            modelo,
        });
        assert.equal(inicio.ok, true);
        assert.equal(inicio.plano.coladaNoInicio, true);
        assert.equal(inicio.plano.coladaNoFim, false);
        assert.equal(inicio.plano.contextBeforeFrames, 0);
        assert.equal(inicio.plano.contextAfterFrames, 2 * SR);
        assert.deepEqual(inicio.plano.janelaComContexto, {
            startFrame: 0,
            endFrame: 17 * SR,
            durationFrames: 17 * SR,
        });
        assert.deepEqual(inicio.plano.projetoIntervalo, {
            startFrame: 1000,
            endFrame: 1000 + 15 * SR,
            durationFrames: 15 * SR,
        });

        // Colada no fim da fonte
        const fim = planejarAmostraSeparacao({
            selecao: { startFrame: 25 * SR, endFrame: fonte40s },
            duracaoFonteFrames: fonte40s,
            sampleRate: SR,
            channels: 2,
            origemProjetoFrame: 500,
            modelo,
        });
        assert.equal(fim.ok, true);
        assert.equal(fim.plano.coladaNoInicio, false);
        assert.equal(fim.plano.coladaNoFim, true);
        assert.equal(fim.plano.contextBeforeFrames, 2 * SR);
        assert.equal(fim.plano.contextAfterFrames, 0);
        assert.deepEqual(fim.plano.janelaComContexto, {
            startFrame: 23 * SR,
            endFrame: fonte40s,
            durationFrames: 17 * SR,
        });
        assert.deepEqual(fim.plano.projetoIntervalo, {
            startFrame: 500 + 25 * SR,
            endFrame: 500 + fonte40s,
            durationFrames: 15 * SR,
        });
    });

    it('preserva silêncio inicial, remove contexto e compensa latência validada sem deriva', () => {
        const srTeste = 1000; // 1 kHz para buffers leves e exatos
        const silencioInicial = 2000; // 2 s de silêncio inicial
        const duracaoFonte = 25 * srTeste; // 25 s
        const selecao = { startFrame: 0, endFrame: 12 * srTeste }; // inclui silêncio inicial no frame 0
        const latencyFrames = 37;

        const planRes = planejarAmostraSeparacao({
            selecao,
            duracaoFonteFrames: duracaoFonte,
            sampleRate: srTeste,
            channels: 2,
            origemProjetoFrame: 500,
            modelo: { windowFrames: 4000, overlapFrames: 500, maxLatencyFrames: 128 },
        });
        assert.equal(planRes.ok, true);
        const plano = planRes.plano;

        // Sinal original na janela com contexto: silêncio em [0, 2000) e impulso + onda após 2000
        const lenJanela = plano.janelaComContexto.durationFrames;
        const referencia = new Float32Array(plano.origemIntervalo.durationFrames);
        for (let i = silencioInicial; i < referencia.length; i++) {
            referencia[i] = i === silencioInicial + 100 ? 1.0 : 0.25 * Math.sin((2 * Math.PI * 5 * i) / srTeste);
        }

        // Saída bruta do modelo atrasada por `latencyFrames`
        const brutoL = new Float32Array(lenJanela + latencyFrames);
        const brutoR = new Float32Array(lenJanela + latencyFrames);
        for (let i = 0; i < referencia.length; i++) {
            brutoL[plano.contextBeforeFrames + i + latencyFrames] = referencia[i];
            brutoR[plano.contextBeforeFrames + i + latencyFrames] = referencia[i] * 0.5;
        }

        const montagem = montarSaidaSeparacao({
            canaisBrutos: [brutoL, brutoR],
            plano,
            latencyFrames,
        });
        assert.equal(montagem.ok, true);
        assert.equal(montagem.durationFrames, plano.origemIntervalo.durationFrames);
        assert.equal(montagem.sampleRate, srTeste);
        assert.equal(montagem.channels, 2);
        assert.equal(montagem.quadrosPreenchidosSilencio, 0);
        assert.deepEqual(montagem.projetoIntervalo, plano.projetoIntervalo);

        // Silêncio inicial preservado integralmente
        for (let i = 0; i < silencioInicial; i++) {
            assert.equal(montagem.canais[0][i], 0);
            assert.equal(montagem.canais[1][i], 0);
        }

        // Alinhamento residual medido por correlação cruzada deve ser 0 quadros
        const medicao = medirAtraso(referencia, montagem.canais[0], { janelaMaxima: 64 });
        assert.equal(medicao.atrasoFrames, 0);

        const validacaoAlinhamento = validarAlinhamentoGrupoSeparacao({
            erroQuadrosAposCompensacao: medicao.atrasoFrames,
        });
        assert.equal(validacaoAlinhamento.ok, true);
        assert.equal(validacaoAlinhamento.aceito, true);
    });

    it('rejeita conversão estéreo→mono não declarada e aceita quando declarada', () => {
        const srTeste = 1000;
        const planRes = planejarAmostraSeparacao({
            selecao: { startFrame: 0, endFrame: 10 * srTeste },
            duracaoFonteFrames: 15 * srTeste,
            sampleRate: srTeste,
            channels: 2,
            modelo: { windowFrames: 2000, overlapFrames: 200 },
        });
        assert.equal(planRes.ok, true);
        const monoBruto = [new Float32Array(planRes.plano.janelaComContexto.durationFrames)];

        const recusado = montarSaidaSeparacao({
            canaisBrutos: monoBruto,
            plano: planRes.plano,
            latencyFrames: 0,
            channelsDeclarados: 2,
            conversaoMonoDeclarada: false,
        });
        assert.equal(recusado.ok, false);
        assert.equal(recusado.erro.codigo, CODIGOS_SEPARACAO.CONVERSAO_CANAIS_NAO_DECLARADA);

        const aceito = montarSaidaSeparacao({
            canaisBrutos: monoBruto,
            plano: planRes.plano,
            latencyFrames: 0,
            channelsDeclarados: 2,
            conversaoMonoDeclarada: true,
        });
        assert.equal(aceito.ok, true);
        assert.equal(aceito.channels, 1);
        assert.equal(aceito.conversaoMonoAplicada, true);
    });

    it('impede aceitação do grupo quando erro após compensação excede 1 quadro ou está ausente', () => {
        const okZero = validarAlinhamentoGrupoSeparacao({ erroQuadrosAposCompensacao: 0 });
        assert.equal(okZero.ok, true);
        assert.equal(okZero.aceito, true);

        const okUm = validarAlinhamentoGrupoSeparacao({ erroQuadrosAposCompensacao: -1 });
        assert.equal(okUm.ok, true);
        assert.equal(okUm.aceito, true);

        const falhaDois = validarAlinhamentoGrupoSeparacao({ erroQuadrosAposCompensacao: 2 });
        assert.equal(falhaDois.ok, false);
        assert.equal(falhaDois.aceito, false);
        assert.equal(falhaDois.erro.codigo, CODIGOS_SEPARACAO.ERRO_ALINHAMENTO_EXCEDIDO);

        const falhaNeg = validarAlinhamentoGrupoSeparacao({ erroQuadrosAposCompensacao: -3 });
        assert.equal(falhaNeg.ok, false);
        assert.equal(falhaNeg.erro.codigo, CODIGOS_SEPARACAO.ERRO_ALINHAMENTO_EXCEDIDO);

        const falhaAusente = validarAlinhamentoGrupoSeparacao({ erroQuadrosAposCompensacao: null });
        assert.equal(falhaAusente.ok, false);
        assert.equal(falhaAusente.erro.codigo, CODIGOS_SEPARACAO.ERRO_ALINHAMENTO_EXCEDIDO);
    });
});

describe('IN07b — Estimativa CPU/GPU, orçamento ST03, ampliação e emendas sobrepostas', () => {
    it('estima custo diferente para CPU vs GPU e bloqueia sugerindo trecho menor quando excede ST03', () => {
        const duracao20s = 20 * SR;
        const cpu = estimarCustoSeparacao({
            duracaoFrames: duracao20s,
            sampleRate: SR,
            channels: 2,
            hardware: { cpu: true, gpu: false },
        });
        const gpu = estimarCustoSeparacao({
            duracaoFrames: duracao20s,
            sampleRate: SR,
            channels: 2,
            hardware: { cpu: true, gpu: true },
        });
        assert.equal(cpu.ok, true);
        assert.equal(gpu.ok, true);
        assert.equal(cpu.dispositivo, 'cpu');
        assert.equal(gpu.dispositivo, 'gpu');
        assert.equal(cpu.cabeNoOrcamento, true);
        assert.equal(gpu.cabeNoOrcamento, true);
        assert.ok(gpu.tempoEstimadoMs < cpu.tempoEstimadoMs);

        // Arquivo longo (200 s em 48 kHz estéreo => ~76,8 MB PCM entrada * 4 = ~307 MB > 128 MiB)
        const duracao200s = 200 * SR;
        const excedePcm = estimarCustoSeparacao({
            duracaoFrames: duracao200s,
            sampleRate: SR,
            channels: 2,
            hardware: { cpu: true, gpu: false },
        });
        assert.equal(excedePcm.ok, true);
        assert.equal(excedePcm.cabeNoOrcamento, false);
        assert.equal(excedePcm.codigoBloqueio, CODIGOS_SEPARACAO.ORCAMENTO_EXCEDIDO);
        assert.ok(excedePcm.bytesPcmTrabalhoTotal > LIMITE_BYTES_TRABALHO_PCM);
        assert.ok(typeof excedePcm.trechoSugeridoFrames === 'number');
        assert.ok(excedePcm.trechoSugeridoFrames > 0 && excedePcm.trechoSugeridoFrames < duracao200s);

        // Trecho sugerido deve caber no orçamento ST03
        const sugerido = estimarCustoSeparacao({
            duracaoFrames: excedePcm.trechoSugeridoFrames,
            sampleRate: SR,
            channels: 2,
            hardware: { cpu: true, gpu: false },
        });
        assert.equal(sugerido.ok, true);
        assert.equal(sugerido.cabeNoOrcamento, true);

        // Arquivo acima de LIMITE_BYTES_ARQUIVO_DECODE também bloqueia
        const excedeArquivo = estimarCustoSeparacao({
            duracaoFrames: duracao20s,
            sampleRate: SR,
            channels: 2,
            bytesArquivo: LIMITE_BYTES_ARQUIVO_DECODE + 1024,
        });
        assert.equal(excedeArquivo.ok, true);
        assert.equal(excedeArquivo.cabeNoOrcamento, false);
        assert.equal(excedeArquivo.codigoBloqueio, CODIGOS_SEPARACAO.ORCAMENTO_EXCEDIDO);
        assert.ok(excedeArquivo.trechoSugeridoFrames !== null && excedeArquivo.trechoSugeridoFrames < duracao20s);
    });

    it('bloqueia ampliação completa antes de revisão/autorização e gera janelas sobrepostas após aprovação', () => {
        const semRevisao = planejarAmpliacaoCompleta({
            duracaoFonteFrames: 45 * SR,
            sampleRate: SR,
            channels: 2,
            amostraRevisada: false,
            autorizacaoAmpliar: true,
        });
        assert.equal(semRevisao.ok, false);
        assert.equal(semRevisao.erro.codigo, CODIGOS_SEPARACAO.AMPLIACAO_SEM_REVISAO);

        const semAutorizacao = planejarAmpliacaoCompleta({
            duracaoFonteFrames: 45 * SR,
            sampleRate: SR,
            channels: 2,
            amostraRevisada: true,
            autorizacaoAmpliar: false,
        });
        assert.equal(semAutorizacao.ok, false);
        assert.equal(semAutorizacao.erro.codigo, CODIGOS_SEPARACAO.AMPLIACAO_SEM_REVISAO);

        const aprovado = planejarAmpliacaoCompleta({
            duracaoFonteFrames: 25 * SR,
            sampleRate: SR,
            channels: 2,
            modelo: { windowFrames: 10 * SR, overlapFrames: 2 * SR },
            amostraRevisada: true,
            autorizacaoAmpliar: true,
            politicaJanela: 'hann-overlap-add',
        });
        assert.equal(aprovado.ok, true);
        assert.equal(aprovado.plano.politicaJanela, 'hann-overlap-add');
        assert.ok(aprovado.plano.janelas.length >= 3);
        assert.equal(aprovado.plano.janelas[0].startFrame, 0);
        assert.equal(aprovado.plano.janelas[aprovado.plano.janelas.length - 1].endFrame, 25 * SR);
        assert.equal(aprovado.plano.janelas[1].overlapAntesFrames, 2 * SR);
    });

    it('preserva continuidade sem degrau/clique quando uma nota cruza emendas de janelas sobrepostas', () => {
        const duracao = 4096;
        const windowFrames = 1536;
        const overlapFrames = 512;
        const srTeste = 4096;

        // Nota senoidal contínua atravessando todas as emendas
        const originalL = new Float32Array(duracao);
        const originalR = new Float32Array(duracao);
        for (let n = 0; n < duracao; n++) {
            originalL[n] = Math.sin((2 * Math.PI * 110 * n) / srTeste);
            originalR[n] = Math.cos((2 * Math.PI * 220 * n) / srTeste);
        }

        for (const politicaJanela of /** @type {const} */ (['hann-overlap-add', 'crossfade-linear'])) {
            const plan = planejarAmpliacaoCompleta({
                duracaoFonteFrames: duracao,
                sampleRate: srTeste,
                channels: 2,
                modelo: { windowFrames, overlapFrames },
                amostraRevisada: true,
                autorizacaoAmpliar: true,
                politicaJanela,
            });
            assert.equal(plan.ok, true);

            const janelasComAudio = plan.plano.janelas.map((j) => ({
                startFrame: j.startFrame,
                endFrame: j.endFrame,
                canais: [
                    originalL.slice(j.startFrame, j.endFrame),
                    originalR.slice(j.startFrame, j.endFrame),
                ],
            }));

            const combinado = combinarJanelasSobrepostas(janelasComAudio, {
                duracaoFinalFrames: duracao,
                channels: 2,
                overlapFrames,
                politicaJanela,
            });
            assert.equal(combinado.ok, true);
            assert.equal(combinado.canais.length, 2);
            assert.equal(combinado.canais[0].length, duracao);

            let erroMax = 0;
            for (let n = 0; n < duracao; n++) {
                erroMax = Math.max(
                    erroMax,
                    Math.abs(combinado.canais[0][n] - originalL[n]),
                    Math.abs(combinado.canais[1][n] - originalR[n]),
                );
            }
            assert.ok(erroMax < 1e-5, `Erro máximo na emenda (${politicaJanela}) foi ${erroMax}`);
        }
    });
});

describe('IN07b — Executor de separação (mock + fila + cache)', () => {
    it('executa amostra por etapas reais, reutiliza cache, preserva original e não publica automaticamente', async () => {
        const cliente = criarClienteProcessadorMock({
            operations: ['separacao'],
            targets: ['baixo', 'piano'],
            hardware: { cpu: true, gpu: false },
            models: [
                {
                    id: 'sep-mock-v1',
                    version: '1.0.0',
                    operation: 'separacao',
                    sha256: sha256Hex('sep-mock-v1:1.0.0'),
                    targets: ['baixo', 'piano'],
                },
            ],
        });
        const fila = criarFilaJobs(cliente, { intervaloPollMs: 0 });
        const cache = criarCacheResultados();
        const executor = criarExecutorSeparacao({ cliente, fila, cache });

        const { blob, hash, bytesOriginais } = criarFonteTeste(4096);
        const fonte = {
            id: 'src_musica_1',
            blob,
            hash,
            sampleRate: SR,
            channels: 2,
            duracaoFrames: 45 * SR,
            origemProjetoFrame: 4 * SR,
        };

        // Alvo não suportado deve ser rejeitado antes de enfileirar
        const alvoInvalido = await executor.executarAmostra({
            fonte,
            selecao: { startFrame: 10 * SR, endFrame: 22 * SR },
            alvo: 'harpa',
        });
        assert.equal(alvoInvalido.ok, false);
        assert.equal(alvoInvalido.codigo, CODIGOS_EXECUCAO_SEPARACAO.ALVO_NAO_SUPORTADO);
        assert.equal(fila.listarJobs().length, 0);

        // Execução válida da amostra
        /** @type {string[]} */
        const etapas = [];
        const res1 = await executor.executarAmostra({
            fonte,
            selecao: { startFrame: 10 * SR, endFrame: 22 * SR },
            alvo: 'baixo',
            aoProgresso: (ev) => etapas.push(ev.etapa),
        });

        assert.equal(res1.ok, true);
        assert.equal(res1.reutilizadoCache, false);
        assert.equal(res1.publicadoAutomaticamente, false);
        assert.equal(res1.fonteOriginalAlterada, false);
        assert.deepEqual(etapas, [...ETAPAS_SEPARACAO]);
        // Volta ao quadro correto do projeto (4s + 10s = 14s .. 4s + 22s = 26s)
        assert.deepEqual(res1.projetoIntervalo, {
            startFrame: 14 * SR,
            endFrame: 26 * SR,
            durationFrames: 12 * SR,
        });

        // Fonte original intocada byte a byte
        const bytesApos = new Uint8Array(await fonte.blob.arrayBuffer());
        assert.deepEqual(bytesApos, bytesOriginais);

        // Repetição idempotente reutiliza cache sem enfileirar novo job
        const totalJobsAntes = fila.listarJobs().length;
        const res2 = await executor.executarAmostra({
            fonte,
            selecao: { startFrame: 10 * SR, endFrame: 22 * SR },
            alvo: 'baixo',
        });
        assert.equal(res2.ok, true);
        assert.equal(res2.reutilizadoCache, true);
        assert.equal(res2.publicadoAutomaticamente, false);
        assert.equal(fila.listarJobs().length, totalJobsAntes);
        assert.deepEqual(res2.projetoIntervalo, res1.projetoIntervalo);
    });

    it('permite cancelar amostra em andamento, repetir e ampliar apenas após revisão e autorização', async () => {
        const cliente = criarClienteProcessadorMock({
            operations: ['separacao'],
            targets: ['baixo'],
            atrasoMs: 40,
            models: [
                {
                    id: 'sep-mock-v1',
                    version: '1.0.0',
                    operation: 'separacao',
                    sha256: sha256Hex('sep-mock-v1:1.0.0'),
                    targets: ['baixo'],
                },
            ],
        });
        const fila = criarFilaJobs(cliente, { intervaloPollMs: 5 });
        const cache = criarCacheResultados();
        const executor = criarExecutorSeparacao({ cliente, fila, cache });

        const { blob, hash, bytesOriginais } = criarFonteTeste(4096, 99);
        const fonte = {
            id: 'src_musica_2',
            blob,
            hash,
            sampleRate: SR,
            channels: 2,
            duracaoFrames: 24 * SR,
            origemProjetoFrame: 2 * SR,
        };

        // 1. Cancelar durante execução da amostra
        const abortCtrl = new AbortController();
        const cancelada = await executor.executarAmostra({
            fonte,
            selecao: { startFrame: 0, endFrame: 12 * SR },
            alvo: 'baixo',
            signal: abortCtrl.signal,
            aoEnfileirar: () => {
                abortCtrl.abort();
            },
        });
        assert.equal(cancelada.ok, false);
        assert.equal(cancelada.cancelado, true);
        assert.equal(cancelada.codigo, CODIGOS_EXECUCAO_SEPARACAO.CANCELADO);
        assert.equal(cancelada.publicadoAutomaticamente, false);
        assert.equal(cancelada.fonteOriginalAlterada, false);

        // 2. Repetir amostra após cancelamento conclui com sucesso
        const repetida = await executor.executarAmostra({
            fonte,
            selecao: { startFrame: 0, endFrame: 12 * SR },
            alvo: 'baixo',
        });
        assert.equal(repetida.ok, true);
        assert.equal(repetida.publicadoAutomaticamente, false);
        assert.deepEqual(repetida.projetoIntervalo, {
            startFrame: 2 * SR,
            endFrame: 14 * SR,
            durationFrames: 12 * SR,
        });

        // 3. Tentar ampliar antes de revisão/autorização é bloqueado
        const bloqueada = await executor.ampliarParaArquivoCompleto({
            fonte,
            alvo: 'baixo',
            amostraRevisada: false,
            autorizacaoAmpliar: false,
        });
        assert.equal(bloqueada.ok, false);
        assert.equal(bloqueada.codigo, CODIGOS_SEPARACAO.AMPLIACAO_SEM_REVISAO);

        // 4. Ampliar após revisão e autorização explícita em janelas sobrepostas
        /** @type {string[]} */
        const etapasAmpliacao = [];
        const ampliada = await executor.ampliarParaArquivoCompleto({
            fonte,
            alvo: 'baixo',
            modelo: { windowFrames: 10 * SR, overlapFrames: 2 * SR },
            amostraRevisada: true,
            autorizacaoAmpliar: true,
            aoProgresso: (ev) => etapasAmpliacao.push(ev.etapa),
        });
        assert.equal(ampliada.ok, true);
        assert.equal(ampliada.reutilizadoCache, false);
        assert.equal(ampliada.publicadoAutomaticamente, false);
        assert.equal(ampliada.fonteOriginalAlterada, false);
        assert.ok(ampliada.plano.janelas.length >= 3);
        assert.equal(ampliada.resultadosJanelas.length, ampliada.plano.janelas.length);
        assert.ok(etapasAmpliacao.includes('verificando-capacidades'));
        assert.ok(etapasAmpliacao.includes('concluido'));
        assert.deepEqual(ampliada.projetoIntervalo, {
            startFrame: 2 * SR,
            endFrame: 26 * SR,
            durationFrames: 24 * SR,
        });

        // 5. Repetição idempotente da ampliação reutiliza cache
        const jobsAntes = fila.listarJobs().length;
        const ampliadaCache = await executor.ampliarParaArquivoCompleto({
            fonte,
            alvo: 'baixo',
            modelo: { windowFrames: 10 * SR, overlapFrames: 2 * SR },
            amostraRevisada: true,
            autorizacaoAmpliar: true,
        });
        assert.equal(ampliadaCache.ok, true);
        assert.equal(ampliadaCache.reutilizadoCache, true);
        assert.equal(fila.listarJobs().length, jobsAntes);

        // Fonte original continua exatamente igual
        const bytesApos = new Uint8Array(await fonte.blob.arrayBuffer());
        assert.deepEqual(bytesApos, bytesOriginais);
    });
});
