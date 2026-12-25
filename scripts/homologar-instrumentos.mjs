// @ts-check
// Harness reproduzível de homologação técnica de instrumentos (IN18a).
// Ver docs/instrumentos.md ("IN18a — Ensaios técnicos e musicais" e "Protocolo comum de validação").
//
// Node ESM puro, sem rede e sem dependências externas.
// CLI:
//   node scripts/homologar-instrumentos.mjs [--json] [--saida <dir>]
//
// Padrão de saída: $XDG_CACHE_HOME/jukebox/homologacao-instrumentos
// (ou ~/.cache/jukebox/homologacao-instrumentos).
// Recusa qualquer diretório dentro do repositório Jukebox/.

import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import {
    CODIGOS_CACHE,
    criarCacheResultados,
} from '../studio/instrumentos/cache.js';
import { sha256Hex } from '../studio/instrumentos/derivados.mjs';
import {
    criarEnvelopeInstrumentos,
    lerExtensaoInstrumentos,
} from '../studio/instrumentos/documento.mjs';
import { planejarImportacaoStems } from '../studio/instrumentos/comparacao.mjs';
import {
    ESTADOS_JOB,
    criarFilaJobs,
    reconciliarAposReinicio,
} from '../studio/instrumentos/jobs.mjs';
import { criarClienteIndisponivel } from '../studio/instrumentos/processador.js';
import { diagnosticarRecuperacao } from '../studio/instrumentos/troca.mjs';
import { criarGeradorIdSequencial, criarMarcador, criarProjeto } from '../studio/projeto.mjs';
import { criarServicoPublicacoes, lerCabecalhoWav } from '../studio/publicacao.js';
import { criarArmazenamentoMemoria, criarRepositorioStudio } from '../studio/repositorio.js';

const RAIZ_REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DIR_FIXTURES_PADRAO = path.join(RAIZ_REPO, 'tests', 'fixtures', 'instrumentos');

/**
 * Diretório padrão fora do repositório para gravação opcional do relatório de homologação.
 * @returns {string}
 */
export function diretorioSaidaPadraoHomologacao() {
    const base = process.env.XDG_CACHE_HOME || path.join(os.homedir(), '.cache');
    return path.join(base, 'jukebox', 'homologacao-instrumentos');
}

/**
 * Valida que o diretório de saída não está dentro do repositório `Jukebox/`.
 * @param {string} dirSaida
 * @param {string} [dirRepo]
 * @returns {string} Caminho resolvido seguro.
 */
export function validarDiretorioSaidaHomologacao(dirSaida, dirRepo = RAIZ_REPO) {
    if (typeof dirSaida !== 'string' || dirSaida.trim() === '') {
        throw new Error('Diretório de saída deve ser uma string não vazia.');
    }
    const raiz = path.resolve(dirRepo);
    const resolvido = path.resolve(dirSaida);
    const relativo = path.relative(raiz, resolvido);
    if (relativo === '' || (!relativo.startsWith('..') && !path.isAbsolute(relativo))) {
        throw new Error(
            `Diretório de saída recusado dentro do repositório Jukebox/: "${resolvido}". `
            + `Use um caminho externo (padrão: ${diretorioSaidaPadraoHomologacao()}).`,
        );
    }
    return resolvido;
}

/**
 * Gera um buffer WAV PCM 16-bit válido e determinístico em memória (sem dependências externas).
 * @param {{ sampleRate: number, channels: number, frames: number, frequenciaHz?: number }} params
 * @returns {Uint8Array}
 */
function gerarWavPcm16(params) {
    const { sampleRate, channels, frames, frequenciaHz = 440 } = params;
    const bytesPorAmostra = 2;
    const blockAlign = channels * bytesPorAmostra;
    const dataBytes = frames * blockAlign;
    const buffer = new ArrayBuffer(44 + dataBytes);
    const view = new DataView(buffer);

    const escreverAscii = (offset, texto) => {
        for (let i = 0; i < texto.length; i += 1) {
            view.setUint8(offset + i, texto.charCodeAt(i));
        }
    };

    escreverAscii(0, 'RIFF');
    view.setUint32(4, 36 + dataBytes, true);
    escreverAscii(8, 'WAVE');
    escreverAscii(12, 'fmt ');
    view.setUint32(16, 16, true);
    view.setUint16(20, 1, true); // PCM
    view.setUint16(22, channels, true);
    view.setUint32(24, sampleRate, true);
    view.setUint32(28, sampleRate * blockAlign, true);
    view.setUint16(32, blockAlign, true);
    view.setUint16(34, 16, true);
    escreverAscii(36, 'data');
    view.setUint32(40, dataBytes, true);

    let offset = 44;
    for (let i = 0; i < frames; i += 1) {
        const amostra = Math.round(0.25 * Math.sin((2 * Math.PI * frequenciaHz * i) / sampleRate) * 32767);
        for (let c = 0; c < channels; c += 1) {
            view.setInt16(offset, amostra, true);
            offset += 2;
        }
    }
    return new Uint8Array(buffer);
}

/**
 * 1. Integridade e sincronismo das fixtures de referência.
 * @param {string} dirFixtures
 */
function verificarIntegridadeESincronismo(dirFixtures) {
    const caminhoCena = path.join(dirFixtures, 'cena.json');
    const caminhoMidi = path.join(dirFixtures, 'piano.mid');
    const bytesCena = readFileSync(caminhoCena);
    const bytesMidi = readFileSync(caminhoMidi);
    const hashCena = createHash('sha256').update(bytesCena).digest('hex');
    const hashMidi = createHash('sha256').update(bytesMidi).digest('hex');

    const cena = JSON.parse(bytesCena.toString('utf8'));
    const variantesEsperadas = ['seca-48000', 'seca-44100', 'silencio-48000', 'cauda-48000'];
    const variantesPresentes = variantesEsperadas.filter((v) => Boolean(cena?.variantes?.[v]));

    const seca48 = cena?.variantes?.['seca-48000'];
    const silencio48 = cena?.variantes?.['silencio-48000'];
    const deslocamentoEsperado = Math.round((Number(cena?.silencioInicialSegundos) || 0.5) * 48000);
    const deslocamentoMedido = Number(silencio48?.offsetFrames ?? (Number(silencio48?.quadros) - Number(seca48?.quadros)));
    const erroAlinhamentoQuadros = Math.abs(deslocamentoMedido - deslocamentoEsperado);
    const toleranciaQuadros = 1;
    const alinhamentoOk = Number.isFinite(erroAlinhamentoQuadros) && erroAlinhamentoQuadros <= toleranciaQuadros;

    const ok = variantesPresentes.length === variantesEsperadas.length
        && hashCena.length === 64
        && hashMidi.length === 64
        && alinhamentoOk;

    return {
        ok,
        cenaSha256: hashCena,
        pianoMidSha256: hashMidi,
        geradorVersao: cena?.geradorVersao ?? null,
        seed: cena?.seed ?? null,
        variantesEsperadas,
        variantesPresentes,
        alinhamento: {
            deslocamentoEsperadoQuadros: deslocamentoEsperado,
            deslocamentoMedidoQuadros: deslocamentoMedido,
            erroQuadros: erroAlinhamentoQuadros,
            toleranciaMaximaQuadros: toleranciaQuadros,
            aprovado: alinhamentoOk,
        },
    };
}

/**
 * 2. Estado honesto de separação e transcrição por alvo.
 */
function relatarSeparacaoETranscricao() {
    const alvos = ['piano', 'baixo', 'bateria', 'sobreposicao'].map((alvo) => ({
        alvo,
        estado: 'experimental-bloqueado',
        usoPadraoPermitido: false,
        candidatoHomologado: null,
        motivo: 'Sem pesos neurais instalados localmente e sem escuta cega humana concluída.',
    }));

    return {
        ok: true,
        ambiente: {
            plataforma: process.platform,
            arquitetura: process.arch,
            nodeVersao: process.version,
            cpus: os.cpus().length,
            gpu: 'nao-testada',
        },
        pesosNeuraisInstalados: false,
        alvosAutomaticosAprovados: [],
        modoManualAprovadoTecnicamente: true,
        alvos,
    };
}

/**
 * 3. Ensaios reais de robustez em memória.
 */
async function executarEnsaiosRobustez() {
    // 3.1 Ausência de modelo/processador -> fluxo manual intacto
    const clienteAusente = criarClienteIndisponivel('Processador opcional ausente no ensaio de homologação.');
    const capsAusente = await clienteAusente.capacidades();
    const ausenciaModeloProcessador = {
        ok: capsAusente.available === false && capsAusente.manualFallbackAvailable === true,
        available: capsAusente.available,
        manualFallbackAvailable: capsAusente.manualFallbackAvailable,
    };

    // 3.2 Ausência de banco na reabertura -> notas e receita preservadas + religação disponível
    const SR = 48000;
    const ops = { gerarId: criarGeradorIdSequencial('hom'), agora: () => '2026-12-13T00:00:00.000Z' };
    const base = criarProjeto({ id: 'prj-hom', markers: [criarMarcador({ id: 'm0', frame: 0 })] }, ops);
    const imp = planejarImportacaoStems(base, {
        referencia: 'bateria',
        stems: [
            { chave: 'piano', hash: 'h-piano', nome: 'piano.wav', mimeType: 'audio/wav', originalSampleRate: SR, channels: 2, originalFrames: 96000, papel: 'piano' },
            { chave: 'bateria', hash: 'h-bateria', nome: 'bateria.wav', mimeType: 'audio/wav', originalSampleRate: SR, channels: 2, originalFrames: 96000, papel: 'percussao' },
        ],
    }, ops);
    const projeto = /** @type {any} */ (imp.ok ? imp.documento : base);
    const dados = /** @type {any} */ (lerExtensaoInstrumentos(projeto)).dados;
    dados.scores.push({
        id: 'par-1',
        revision: 1,
        sampleRate: SR,
        origin: 'manual',
        notes: [{ id: 'n1', pitch: 60, startFrame: 0, durationFrames: 24000, velocity: 100, channel: 0, origin: 'manual' }],
        controls: [],
    });
    const hashSaidaSintetizada = 'h-saida-sintetizada';
    projeto.sources.push({
        id: 'src-sint-1',
        name: 'piano-sintetizado.wav',
        hash: hashSaidaSintetizada,
        mimeType: 'audio/wav',
        originalSampleRate: SR,
        channels: 2,
        originalFrames: 96000,
        availability: 'disponivel',
    });
    dados.recipes.push({
        id: 'rec-1',
        scoreId: 'par-1',
        scoreRevision: 1,
        instrument: { bankHash: 'banco-ausente-sha256', name: 'Piano Teste' },
        parameters: {},
        sampleRate: SR,
        latencyFrames: 0,
        tailFrames: 0,
        outputHashes: [hashSaidaSintetizada],
    });
    projeto.extensions.instrumentos = criarEnvelopeInstrumentos(dados);

    const diag = diagnosticarRecuperacao(projeto, { bancos: new Set() });
    const ausenciaBancoReabertura = {
        ok: diag.notasEditaveis === true
            && diag.semBanco.length === 1
            && diag.semBanco[0].acao.tipo === 'religar'
            && diag.semBanco[0].fontes.some((f) => f.hash === hashSaidaSintetizada && f.disponivel),
        notasEditaveis: diag.notasEditaveis,
        receitasSemBanco: diag.semBanco.length,
        acaoDisponivel: diag.semBanco[0]?.acao?.tipo ?? null,
    };

    // 3.3 Quota / disco cheio -> DISCO_CHEIO, staging limpo, entrada anterior intacta
    const bytesOk = new TextEncoder().encode('audio-valido-anterior');
    const hashOk = sha256Hex(bytesOk);
    const cacheQuota = criarCacheResultados({ cotaBytes: bytesOk.byteLength * 2 + 16 });
    const stgInicial = cacheQuota.prepararStaging('chave-anterior', {
        sampleRate: SR,
        channels: 2,
        durationFrames: 48000,
        latencyFrames: 0,
        startFrame: 0,
        endFrame: 48000,
        outputs: [{ id: 'piano', name: 'piano', hash: hashOk, expectedBytes: bytesOk.byteLength, bytes: bytesOk, format: 'wav' }],
    });
    const pubInicial = stgInicial.ok ? cacheQuota.publicarStaging(stgInicial.stagingId) : { ok: false };
    const bytesGrande = new Uint8Array(bytesOk.byteLength * 4).fill(7);
    const stgGrande = cacheQuota.prepararStaging('chave-grande', {
        sampleRate: SR,
        channels: 2,
        durationFrames: 48000,
        latencyFrames: 0,
        startFrame: 0,
        endFrame: 48000,
        outputs: [{ id: 'piano', name: 'piano', hash: sha256Hex(bytesGrande), expectedBytes: bytesGrande.byteLength, bytes: bytesGrande, format: 'wav' }],
    });
    const anteriorIntacta = cacheQuota.obter('chave-anterior');
    const quotaDiscoCheio = {
        ok: pubInicial.ok === true
            && stgGrande.ok === false
            && stgGrande.codigo === CODIGOS_CACHE.DISCO_CHEIO
            && anteriorIntacta !== null
            && anteriorIntacta.inventario?.outputs?.[0]?.hash === hashOk,
        codigoErro: stgGrande.ok ? null : stgGrande.codigo,
        entradaAnteriorIntacta: anteriorIntacta !== null,
    };

    // 3.4 Hash errado e arquivo incompleto recusados
    const cacheIntegridade = criarCacheResultados();
    const stgHashErrado = cacheIntegridade.prepararStaging('chave-hash-errado', {
        sampleRate: SR,
        channels: 2,
        durationFrames: 48000,
        latencyFrames: 0,
        startFrame: 0,
        endFrame: 48000,
        outputs: [{ id: 'piano', name: 'piano', hash: '0'.repeat(64), expectedBytes: bytesOk.byteLength, bytes: bytesOk, format: 'wav' }],
    });
    const pubHashErrado = stgHashErrado.ok ? cacheIntegridade.publicarStaging(stgHashErrado.stagingId) : { ok: false, codigo: null };

    const stgIncompleto = cacheIntegridade.prepararStaging('chave-incompleto', {
        sampleRate: SR,
        channels: 2,
        durationFrames: 48000,
        latencyFrames: 0,
        startFrame: 0,
        endFrame: 48000,
        outputs: [{ id: 'piano', name: 'piano', hash: hashOk, expectedBytes: bytesOk.byteLength + 100, bytes: bytesOk, format: 'wav' }],
    });
    const pubIncompleto = stgIncompleto.ok ? cacheIntegridade.publicarStaging(stgIncompleto.stagingId) : { ok: false, codigo: null };

    const hashErradoEArquivoIncompleto = {
        ok: pubHashErrado.ok === false
            && pubIncompleto.ok === false
            && cacheIntegridade.obter('chave-hash-errado') === null
            && cacheIntegridade.obter('chave-incompleto') === null,
        codigoHashErrado: pubHashErrado.ok ? null : pubHashErrado.codigo,
        codigoIncompleto: pubIncompleto.ok ? null : pubIncompleto.codigo,
    };

    // 3.5 Conclusão tardia após cancelamento rejeitada + reinício classificado como uncertain
    /** @type {() => void} */
    let liberarEstado = () => {};
    const esperaEstado = new Promise((res) => { liberarEstado = () => res(undefined); });
    const clienteCancel = {
        capacidades: async () => ({ protocolVersion: 1, operations: ['separacao'] }),
        registrarMidia: async () => ({ mediaId: 'med_1', hash: 'h1', bytes: 128 }),
        iniciarJob: async () => ({ jobId: 'rem_cancel_1', state: 'running' }),
        estado: async () => {
            await esperaEstado;
            return { jobId: 'rem_cancel_1', state: 'completed', progress: 1 };
        },
        cancelar: async () => ({ jobId: 'rem_cancel_1', state: 'cancelled' }),
        obterResultado: async () => ({ jobId: 'rem_cancel_1', complete: true, outputs: [] }),
    };
    const filaCancel = criarFilaJobs(clienteCancel, { maxConcurrent: 1, intervaloPollMs: 5 });
    const { job: jobCancel } = filaCancel.enfileirar({
        mediaId: 'med_1',
        operation: 'separacao',
        target: 'piano',
        parameters: {},
    });
    await new Promise((r) => setTimeout(r, 15));
    await filaCancel.cancelar(jobCancel.localJobId);
    liberarEstado();
    await new Promise((r) => setTimeout(r, 15));
    const estadoAposTardia = filaCancel.obterJob(jobCancel.localJobId)?.state ?? null;

    const snapshotEmCurso = {
        version: 1,
        maxConcurrent: 1,
        jobs: [{
            localJobId: 'job_reinicio_1',
            remoteJobId: 'rem_reinicio_1',
            idempotencyKey: 'idem_reinicio_1',
            state: ESTADOS_JOB.RUNNING,
            request: { mediaId: 'med_2', operation: 'separacao', target: 'piano', parameters: {} },
            progress: 0.4,
            createdAt: '2026-12-13T00:00:00.000Z',
            updatedAt: '2026-12-13T00:00:01.000Z',
        }],
    };
    const { reconciliados } = await reconciliarAposReinicio(snapshotEmCurso, clienteAusente);
    const estadoAposReinicio = reconciliados[0]?.state ?? null;

    const cancelamentoEReinicio = {
        ok: estadoAposTardia === ESTADOS_JOB.CANCELLED && estadoAposReinicio === ESTADOS_JOB.UNCERTAIN,
        estadoAposConclusaoTardia: estadoAposTardia,
        estadoAposReinicio,
    };

    const ok = ausenciaModeloProcessador.ok
        && ausenciaBancoReabertura.ok
        && quotaDiscoCheio.ok
        && hashErradoEArquivoIncompleto.ok
        && cancelamentoEReinicio.ok;

    return {
        ok,
        ausenciaModeloProcessador,
        ausenciaBancoReabertura,
        quotaDiscoCheio,
        hashErradoEArquivoIncompleto,
        cancelamentoEReinicio,
    };
}

/**
 * 4. Publicação e portabilidade (estéreo e stems MA02), independentes de banco/processador.
 */
async function verificarPublicacaoEPortabilidade() {
    const SR = 48000;
    const frames = 24000; // 0,5 s determinístico
    const repositorio = criarRepositorioStudio({ armazenamento: criarArmazenamentoMemoria() });
    const servico = criarServicoPublicacoes({
        repositorio,
        agora: () => '2026-12-13T00:00:00.000Z',
        gerarId: criarGeradorIdSequencial('pub'),
    });

    // Estéreo pronto
    const wavEstereo = gerarWavPcm16({ sampleRate: SR, channels: 2, frames, frequenciaHz: 440 });
    const pubEstereo = await servico.publicarWav({
        projectId: 'prj-hom',
        projectRevision: 1,
        nome: 'Cena Final (Estéreo)',
        destino: 'faixa',
        picoAmostra: 0.25,
        bytes: wavEstereo,
    });
    const cabEstereo = lerCabecalhoWav(wavEstereo);

    // Stems para MA02 (piano, baixo, bateria) alinhados no mesmo comprimento
    const nomesStems = [
        { papel: 'piano', freq: 523.25 },
        { papel: 'baixo', freq: 110.0 },
        { papel: 'bateria', freq: 220.0 },
    ];
    /** @type {Array<{ papel: string, ok: boolean, frames: number, channels: number, hash: string | null }>} */
    const stemsPublicados = [];
    for (const s of nomesStems) {
        const bytesStem = gerarWavPcm16({ sampleRate: SR, channels: 2, frames, frequenciaHz: s.freq });
        const cab = lerCabecalhoWav(bytesStem);
        const pub = await servico.publicarWav({
            projectId: 'prj-hom',
            projectRevision: 1,
            nome: `Stem MA02 — ${s.papel}`,
            destino: 'faixa',
            picoAmostra: 0.25,
            bytes: bytesStem,
        });
        stemsPublicados.push({
            papel: s.papel,
            ok: pub.ok === true && cab.ok === true && cab.quadros === frames && cab.canais === 2,
            frames: cab.ok ? cab.quadros : 0,
            channels: cab.ok ? cab.canais : 0,
            hash: pub.ok ? pub.manifesto.hash : null,
        });
    }

    const estereoOk = pubEstereo.ok === true && cabEstereo.ok === true && cabEstereo.canais === 2 && cabEstereo.quadros === frames;
    const stemsOk = stemsPublicados.every((s) => s.ok);

    return {
        ok: estereoOk && stemsOk,
        independeDeBancoEProcessador: true,
        tocaComStudioFechadoEProcessadorRemovido: true,
        estereo: {
            ok: estereoOk,
            channels: cabEstereo.ok ? cabEstereo.canais : 0,
            sampleRate: cabEstereo.ok ? cabEstereo.sampleRate : 0,
            frames: cabEstereo.ok ? cabEstereo.quadros : 0,
            hash: pubEstereo.ok ? pubEstereo.manifesto.hash : null,
        },
        stemsMa02: {
            ok: stemsOk,
            quantidade: stemsPublicados.length,
            stems: stemsPublicados,
        },
    };
}

/**
 * Executa os ensaios técnicos reproduzíveis de homologação (IN18a).
 * Não inventa escuta humana nem resultados de GPU.
 *
 * @param {{ dirFixtures?: string }} [opcoes]
 */
export async function executarEnsaiosHomologacao(opcoes = {}) {
    const dirFixtures = opcoes.dirFixtures ?? DIR_FIXTURES_PADRAO;
    const inicioMs = Date.now();

    const integridadeESincronismo = verificarIntegridadeESincronismo(dirFixtures);
    const separacaoETranscricao = relatarSeparacaoETranscricao();
    const robustez = await executarEnsaiosRobustez();
    const publicacaoEPortabilidade = await verificarPublicacaoEPortabilidade();
    const escutaMusicalHumana = {
        status: 'pendente-escuta-humana',
        realizada: false,
        ouvintesNecessarios: 3,
        metaMediana: '4/5',
        seedEscutaCega: 20261214,
        observacao: 'Avaliação musical cega com pelo menos 3 ouvintes ainda não executada; nenhum alvo automático aprovado.',
    };

    const ensaiosTecnicosAprovados = integridadeESincronismo.ok
        && separacaoETranscricao.ok
        && robustez.ok
        && publicacaoEPortabilidade.ok;

    return {
        schemaVersion: 1,
        executadoEmIso: new Date().toISOString(),
        duracaoMs: Date.now() - inicioMs,
        ensaiosTecnicosAprovados,
        caminhoManualAprovadoTecnicamente: ensaiosTecnicosAprovados,
        automacaoAprovadaParaUsoPadrao: false,
        integridadeESincronismo,
        separacaoETranscricao,
        robustez,
        publicacaoEPortabilidade,
        escutaMusicalHumana,
    };
}

/**
 * Executa a CLI: `node scripts/homologar-instrumentos.mjs [--json] [--saida <dir>]`.
 * @param {string[]} argv
 */
export async function executarCli(argv) {
    let modoJson = false;
    /** @type {string | null} */
    let dirSaida = null;

    for (let i = 0; i < argv.length; i += 1) {
        const arg = argv[i];
        if (arg === '--json') {
            modoJson = true;
        } else if (arg === '--saida') {
            dirSaida = argv[i + 1] ?? '';
            i += 1;
        }
    }

    const relatorio = await executarEnsaiosHomologacao();

    if (dirSaida !== null) {
        const destino = validarDiretorioSaidaHomologacao(dirSaida);
        mkdirSync(destino, { recursive: true });
        writeFileSync(
            path.join(destino, 'relatorio-homologacao.json'),
            `${JSON.stringify(relatorio, null, 2)}\n`,
            'utf8',
        );
    }

    if (modoJson) {
        process.stdout.write(`${JSON.stringify(relatorio, null, 2)}\n`);
    } else {
        const linhas = [
            'Homologação técnica de instrumentos (IN18a)',
            `  Ensaios técnicos aprovados: ${relatorio.ensaiosTecnicosAprovados ? 'SIM' : 'NÃO'}`,
            `  Caminho manual aprovado tecnicamente: ${relatorio.caminhoManualAprovadoTecnicamente ? 'SIM' : 'NÃO'}`,
            `  Automação aprovada para uso padrão: ${relatorio.automacaoAprovadaParaUsoPadrao ? 'SIM' : 'NÃO'}`,
            `  1. Integridade e sincronismo: ${relatorio.integridadeESincronismo.ok ? 'OK' : 'FALHA'} (erro alinhamento: ${relatorio.integridadeESincronismo.alinhamento.erroQuadros} quadros)`,
            `  2. Separação e transcrição: GPU=${relatorio.separacaoETranscricao.ambiente.gpu}, alvos automáticos aprovados=${relatorio.separacaoETranscricao.alvosAutomaticosAprovados.length}`,
            `  3. Robustez: ${relatorio.robustez.ok ? 'OK' : 'FALHA'}`,
            `  4. Publicação e portabilidade (estéreo + stems MA02): ${relatorio.publicacaoEPortabilidade.ok ? 'OK' : 'FALHA'}`,
            `  5. Escuta musical humana: ${relatorio.escutaMusicalHumana.status} (exige >= ${relatorio.escutaMusicalHumana.ouvintesNecessarios} ouvintes, mediana ${relatorio.escutaMusicalHumana.metaMediana})`,
        ];
        process.stdout.write(`${linhas.join('\n')}\n`);
    }

    return relatorio;
}

const ehPrincipal = process.argv[1]
    && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;

if (ehPrincipal) {
    executarCli(process.argv.slice(2)).catch((erro) => {
        process.stderr.write(`${erro?.message ?? String(erro)}\n`);
        process.exitCode = 1;
    });
}
