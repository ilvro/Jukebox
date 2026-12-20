import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import {
    criarClipe,
    criarEnvelopeExtensao,
    criarFonte,
    criarPista,
    criarProjeto,
} from '../studio/projeto.mjs';
import { criarArmazenamentoMemoria, criarRepositorioStudio } from '../studio/repositorio.js';
import { calcularSha256Bytes, criarRegistroMidias } from '../studio/midias.js';
import { codificarWavPcm16 } from '../studio/wav.mjs';
import { criarServicoPublicacoes } from '../studio/publicacao.js';
import {
    CODIGOS_ZIP,
    METODO_ZIP,
    calcularCrc32,
    criarZip,
    inspecionarZip,
} from '../studio/zip.mjs';
import {
    CAMINHO_MANIFESTO,
    CAMINHO_PROJETO,
    CODIGOS_PACOTE,
    FORMATO_PACOTE_STUDIO,
    VERSAO_PACOTE_STUDIO,
} from '../studio/pacote.mjs';
import { exportarPacoteProjeto, importarPacoteProjeto } from '../studio/pacote.js';

const encoder = new TextEncoder();

/** Cria um WAV PCM 16-bit válido pequeno para testes determinísticos. */
function criarWavFixture(quadros = 480, valor = 0.25) {
    const canal = new Float32Array(quadros);
    for (let i = 0; i < quadros; i += 1) canal[i] = valor * Math.sin((2 * Math.PI * i) / 32);
    const res = codificarWavPcm16({ canais: [canal], sampleRate: 48000 });
    assert.equal(res.ok, true);
    return res.bytes;
}

/** Cria bytes com assinatura ID3 (MP3) determinísticos. */
function criarMp3Fixture(tamanho = 256) {
    const bytes = new Uint8Array(tamanho);
    bytes[0] = 0x49; // I
    bytes[1] = 0x44; // D
    bytes[2] = 0x33; // 3
    for (let i = 3; i < tamanho; i += 1) bytes[i] = (i * 31) & 0xff;
    return bytes;
}

/** Monta um ZIP bruto customizado (permite testar caminhos inválidos, duplicados e DEFLATE mentiroso). */
function montarZipBruto(entradas) {
    const partes = [];
    const cd = [];
    let offset = 0;

    for (const e of entradas) {
        const nomeBytes = encoder.encode(e.caminho);
        const metodo = e.metodo ?? METODO_ZIP.STORE;
        const dadosComp = e.dadosComprimidos ?? e.dados;
        const tamComp = e.tamanhoComprimido ?? dadosComp.byteLength;
        const tamDescomp = e.tamanhoDescomprimido ?? (e.dados ? e.dados.byteLength : tamComp);
        const crc = e.crc32 ?? calcularCrc32(e.dados ?? dadosComp);

        const lfh = new Uint8Array(30 + nomeBytes.byteLength);
        const lv = new DataView(lfh.buffer);
        lv.setUint32(0, 0x04034b50, true);
        lv.setUint16(4, 20, true);
        lv.setUint16(6, 0x0800, true);
        lv.setUint16(8, metodo, true);
        lv.setUint32(14, crc, true);
        lv.setUint32(18, tamComp, true);
        lv.setUint32(22, tamDescomp, true);
        lv.setUint16(26, nomeBytes.byteLength, true);
        lfh.set(nomeBytes, 30);

        const cdh = new Uint8Array(46 + nomeBytes.byteLength);
        const cv = new DataView(cdh.buffer);
        cv.setUint32(0, 0x02014b50, true);
        cv.setUint16(4, 20, true);
        cv.setUint16(6, 20, true);
        cv.setUint16(8, 0x0800, true);
        cv.setUint16(10, metodo, true);
        cv.setUint32(16, crc, true);
        cv.setUint32(20, tamComp, true);
        cv.setUint32(24, tamDescomp, true);
        cv.setUint16(28, nomeBytes.byteLength, true);
        cv.setUint32(42, offset, true);
        cdh.set(nomeBytes, 46);

        partes.push(lfh, dadosComp);
        cd.push(cdh);
        offset += lfh.byteLength + dadosComp.byteLength;
    }

    const tamCd = cd.reduce((s, b) => s + b.byteLength, 0);
    const eocd = new Uint8Array(22);
    const ev = new DataView(eocd.buffer);
    ev.setUint32(0, 0x06054b50, true);
    ev.setUint16(8, entradas.length, true);
    ev.setUint16(10, entradas.length, true);
    ev.setUint32(12, tamCd, true);
    ev.setUint32(16, offset, true);

    const total = offset + tamCd + 22;
    const out = new Uint8Array(total);
    let pos = 0;
    for (const p of [...partes, ...cd, eocd]) {
        out.set(p, pos);
        pos += p.byteLength;
    }
    return out;
}

/** Comprime bytes via Web Streams `CompressionStream('deflate-raw')`. */
async function comprimirDeflateRaw(dados) {
    const cs = new CompressionStream('deflate-raw');
    const writer = cs.writable.getWriter();
    const reader = cs.readable.getReader();
    const escrita = (async () => {
        await writer.write(dados);
        await writer.close();
    })();
    const chunks = [];
    let total = 0;
    while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        chunks.push(value);
        total += value.byteLength;
    }
    await escrita;
    const out = new Uint8Array(total);
    let o = 0;
    for (const c of chunks) { out.set(c, o); o += c.byteLength; }
    return out;
}

/** Cria um repositório populado com projeto completo (2 fontes, extensões IN/MA, derivados e publicação). */
async function criarCenarioOrigem() {
    const mem = criarArmazenamentoMemoria();
    const repo = criarRepositorioStudio({ armazenamento: mem, agora: () => '2026-12-13T12:00:00.000Z' });
    const wavBytes = criarWavFixture(960, 0.3);
    const mp3Bytes = criarMp3Fixture(512);
    const hashWav = await calcularSha256Bytes(wavBytes);
    const hashMp3 = await calcularSha256Bytes(mp3Bytes);

    await repo.salvarMidia({
        hash: hashWav,
        blob: new Blob([wavBytes], { type: 'audio/wav' }),
        nome: 'bateria.wav',
        mimeType: 'audio/wav',
    });
    await repo.salvarMidia({
        hash: hashMp3,
        blob: new Blob([mp3Bytes], { type: 'audio/mpeg' }),
        nome: 'clima.mp3',
        mimeType: 'audio/mpeg',
    });

    const f1 = criarFonte({
        id: 'src-wav',
        hash: hashWav,
        name: 'bateria.wav',
        mimeType: 'audio/wav',
        originalSampleRate: 48000,
        channels: 1,
        originalFrames: 960,
        projectFrames: 960,
    });
    const f2 = criarFonte({
        id: 'src-mp3',
        hash: hashMp3,
        name: 'clima.mp3',
        mimeType: 'audio/mpeg',
        originalSampleRate: 44100,
        channels: 2,
        originalFrames: 44100,
        projectFrames: 48000,
    });
    const t1 = criarPista({ id: 'trk-1', name: 'Base' });
    const c1 = criarClipe({ id: 'clp-1', trackId: 'trk-1', sourceId: 'src-wav', startFrame: 0, durationFrames: 960 });
    const c2 = criarClipe({ id: 'clp-2', trackId: 'trk-1', sourceId: 'src-mp3', startFrame: 960, durationFrames: 4800 });

    const projeto = criarProjeto({
        id: 'prj-taverna',
        name: 'Taverna da Neblina',
        sampleRate: 48000,
        sources: [f1, f2],
        tracks: [t1],
        clips: [c1, c2],
        extensions: {
            instrumentos: criarEnvelopeExtensao(1, { notas: [{ pitch: 60, frame: 0, dur: 480 }], timbre: 'alaude' }),
            musicaAdaptativa: criarEnvelopeExtensao(1, { estados: ['calmo', 'combate'], matriz: [[0, 1], [1, 0]] }),
        },
    }, { agora: () => '2026-12-13T12:00:00.000Z' });

    await repo.salvar(projeto, 0);

    // Derivados reconstruíveis / efêmeros (NÃO podem entrar no pacote)
    await repo.salvarDerivado({ key: `pcm:${hashWav}@48000`, hash: hashWav, kind: 'pcm', data: [0.1, 0.2] });
    await repo.salvarDerivado({ key: `picos:${hashWav}@48000`, hash: hashWav, kind: 'picos', data: [[-1, 1]] });
    await repo.salvarDerivado({ key: `historico:${hashWav}`, hash: hashWav, kind: 'historico', data: ['cmd1'] });

    // Derivado NÃO reconstruível (DEVE entrar no pacote e ser restaurado)
    await repo.salvarDerivado({
        key: `impulso-custom:${hashWav}`,
        hash: hashWav,
        kind: 'impulso-nao-reconstruivel',
        /** @type {any} */
        ...({ reconstruivel: false }),
        data: { seed: 42, decay: 1.8 },
    });

    // Publicação do projeto
    const pubSvc = criarServicoPublicacoes({
        repositorio: repo,
        agora: () => '2026-12-13T12:05:00.000Z',
        gerarId: () => 'pub-taverna-1',
    });
    const pubRes = await pubSvc.publicarWav({
        bytes: criarWavFixture(240, 0.5),
        projectId: 'prj-taverna',
        projectRevision: 1,
        nome: 'Taverna Final',
        destino: 'faixa',
        picoAmostra: 0.5,
    });
    assert.equal(pubRes.ok, true);

    return { repo, mem, hashWav, hashMp3, wavBytes, mp3Bytes, pubManifesto: pubRes.ok ? pubRes.manifesto : null };
}

test('ST14a: round-trip completo em repositório vazio ("outro perfil") preserva fontes, extensões IN/MA e exclui PCM/picos/histórico', async () => {
    const origem = await criarCenarioOrigem();

    const exp = await exportarPacoteProjeto({
        repositorio: origem.repo,
        projectId: 'prj-taverna',
        agora: () => '2026-12-13T13:00:00.000Z',
    });
    assert.equal(exp.ok, true);
    if (!exp.ok) return;

    assert.equal(exp.nomeArquivo, 'Taverna-da-Neblina.jukebox-studio');
    assert.equal(exp.manifesto.formato, FORMATO_PACOTE_STUDIO);
    assert.equal(exp.manifesto.versao, VERSAO_PACOTE_STUDIO);
    assert.equal(exp.resumo.totalMidias, 2);
    assert.equal(exp.resumo.totalDerivados, 1);
    assert.equal(exp.resumo.totalPublicacoes, 0);

    // Verifica que PCM, picos, histórico e publicações NÃO entraram no ZIP
    const indice = inspecionarZip(exp.bytes);
    const caminhos = [...indice.porCaminho.keys()];
    assert.ok(caminhos.includes(CAMINHO_MANIFESTO));
    assert.ok(caminhos.includes(CAMINHO_PROJETO));
    assert.equal(caminhos.some((c) => c.includes('pcm') || c.includes('picos') || c.includes('historico')), false);
    assert.equal(caminhos.some((c) => c.startsWith('publicacoes/')), false);

    // Importa em um repositório completamente vazio ("outro perfil")
    const memDestino = criarArmazenamentoMemoria();
    const repoDestino = criarRepositorioStudio({ armazenamento: memDestino, agora: () => '2026-12-13T14:00:00.000Z' });
    const regDestino = criarRegistroMidias();

    const imp = await importarPacoteProjeto({
        bytes: exp.bytes,
        repositorio: repoDestino,
        registroMidias: regDestino,
    });
    assert.equal(imp.ok, true);
    if (!imp.ok) return;

    assert.equal(imp.projeto.id, 'prj-taverna');
    assert.equal(imp.projeto.name, 'Taverna da Neblina');
    assert.equal(imp.revisao, 1);
    assert.equal(imp.midiasImportadas, 2);
    assert.equal(imp.derivadosImportados, 1);
    assert.equal(imp.publicacoesImportadas, 0);

    // Extensões opacas IN/MA preservadas integralmente
    assert.deepEqual(imp.projeto.extensions.instrumentos, {
        schemaVersion: 1,
        data: { notas: [{ pitch: 60, frame: 0, dur: 480 }], timbre: 'alaude' },
    });
    assert.deepEqual(imp.projeto.extensions.musicaAdaptativa, {
        schemaVersion: 1,
        data: { estados: ['calmo', 'combate'], matriz: [[0, 1], [1, 0]] },
    });

    // Mídias disponíveis no repositório e hidratadas no registro
    const mWav = await repoDestino.obterMidia(origem.hashWav);
    const mMp3 = await repoDestino.obterMidia(origem.hashMp3);
    assert.ok(mWav?.blob);
    assert.ok(mMp3?.blob);
    assert.equal(regDestino.possuiHash(origem.hashWav), true);
    assert.equal(regDestino.possuiHash(origem.hashMp3), true);

    // Apenas o derivado não reconstruível foi restaurado
    const dersDestino = await repoDestino.listarDerivados();
    assert.equal(dersDestino.length, 1);
    assert.equal(dersDestino[0].key, `impulso-custom:${origem.hashWav}`);
    assert.deepEqual(dersDestino[0].data, { seed: 42, decay: 1.8 });

    // Nenhuma publicação restaurada por padrão
    assert.equal((await repoDestino.listarPublicacoes()).length, 0);
});

test('ST14a: publicações só entram no pacote e são restauradas quando incluirPublicacoes: true', async () => {
    const origem = await criarCenarioOrigem();

    const exp = await exportarPacoteProjeto({
        repositorio: origem.repo,
        projectId: 'prj-taverna',
        incluirPublicacoes: true,
        agora: () => '2026-12-13T13:10:00.000Z',
    });
    assert.equal(exp.ok, true);
    if (!exp.ok) return;

    assert.equal(exp.resumo.totalPublicacoes, 1);
    assert.equal(exp.manifesto.publicacoes.length, 1);
    assert.equal(exp.manifesto.publicacoes[0].id, 'pub-taverna-1');
    assert.equal(exp.manifesto.publicacoes[0].versao, 1);

    const repoDestino = criarRepositorioStudio({ armazenamento: criarArmazenamentoMemoria() });
    const imp = await importarPacoteProjeto({ bytes: exp.bytes, repositorio: repoDestino });
    assert.equal(imp.ok, true);
    if (!imp.ok) return;

    assert.equal(imp.publicacoesImportadas, 1);
    const pubSvcDestino = criarServicoPublicacoes({ repositorio: repoDestino });
    const resolvida = await pubSvcDestino.resolver({ publicacaoId: 'pub-taverna-1', versao: 1, comUrl: false });
    assert.equal(resolvida.ok, true);
    if (resolvida.ok) {
        assert.equal(resolvida.manifesto.hash, origem.pubManifesto?.hash);
    }
});

test('ST14a: rejeição defensiva sem projeto parcial (ZIP corrompido, CRC inválido, versão futura, órfão)', async () => {
    const origem = await criarCenarioOrigem();
    const exp = await exportarPacoteProjeto({ repositorio: origem.repo, projectId: 'prj-taverna' });
    assert.equal(exp.ok, true);
    if (!exp.ok) return;

    const checarRepoVazio = async (bytes, codigoEsperado, detalheZipEsperado = undefined) => {
        const mem = criarArmazenamentoMemoria();
        const repo = criarRepositorioStudio({ armazenamento: mem });
        const res = await importarPacoteProjeto({ bytes, repositorio: repo });
        assert.equal(res.ok, false);
        if (!res.ok) {
            assert.equal(res.codigo, codigoEsperado);
            if (detalheZipEsperado) assert.equal(res.detalheZip, detalheZipEsperado);
        }
        const snap = mem.inspecionar();
        assert.equal(snap.projects.length, 0);
        assert.equal(snap.revisions.length, 0);
        assert.equal(snap.media.length, 0);
    };

    // 1. ZIP corrompido / truncado
    await checarRepoVazio(new Uint8Array([1, 2, 3, 4, 5]), CODIGOS_PACOTE.PACOTE_INVALIDO, CODIGOS_ZIP.ZIP_TRUNCADO);
    await checarRepoVazio(exp.bytes.slice(0, exp.bytes.byteLength - 10), CODIGOS_PACOTE.PACOTE_INVALIDO, CODIGOS_ZIP.EOCD_NAO_ENCONTRADO);

    // 2. CRC-32 inválido (corrompe 1 byte no conteúdo de projeto.json)
    const corrompidoCrc = new Uint8Array(exp.bytes);
    const idx = inspecionarZip(corrompidoCrc);
    const entProj = idx.porCaminho.get(CAMINHO_PROJETO);
    assert.ok(entProj);
    corrompidoCrc[entProj.dataStart + 2] ^= 0xff;
    await checarRepoVazio(corrompidoCrc, CODIGOS_PACOTE.PACOTE_INVALIDO, CODIGOS_ZIP.CRC_DIVERGENTE);

    // 3. Versão de pacote não suportada (v2)
    const manV2 = { ...exp.manifesto, versao: 2 };
    const zipV2 = criarZip([
        { caminho: CAMINHO_MANIFESTO, dados: encoder.encode(JSON.stringify(manV2)) },
        { caminho: CAMINHO_PROJETO, dados: encoder.encode('{}') },
    ]);
    await checarRepoVazio(zipV2, CODIGOS_PACOTE.VERSAO_PACOTE_NAO_SUPORTADA);

    // 4. Entrada órfã não declarada no manifesto
    const zipOrfao = criarZip([
        { caminho: CAMINHO_MANIFESTO, dados: encoder.encode(JSON.stringify(exp.manifesto)) },
        { caminho: CAMINHO_PROJETO, dados: exp.bytes.slice(entProj.dataStart, entProj.dataEnd) },
        ...exp.manifesto.midias.map((m) => {
            const e = idx.porCaminho.get(m.caminho);
            return { caminho: m.caminho, dados: exp.bytes.slice(e.dataStart, e.dataEnd) };
        }),
        ...exp.manifesto.derivadosNaoReconstruiveis.map((d) => {
            const e = idx.porCaminho.get(d.caminho);
            return { caminho: d.caminho, dados: exp.bytes.slice(e.dataStart, e.dataEnd) };
        }),
        { caminho: 'extra/intruso.txt', dados: encoder.encode('oi') },
    ]);
    await checarRepoVazio(zipOrfao, CODIGOS_PACOTE.ENTRADA_ORFA);
});

test('ST14a: rejeita entradas duplicadas, path traversal e limites/quota (incluindo zip bomb DEFLATE)', async () => {
    const mem = criarArmazenamentoMemoria();
    const repo = criarRepositorioStudio({ armazenamento: mem });

    // 1. Entradas duplicadas no ZIP
    const zipDup = montarZipBruto([
        { caminho: CAMINHO_MANIFESTO, dados: encoder.encode('{}') },
        { caminho: CAMINHO_MANIFESTO, dados: encoder.encode('{}') },
    ]);
    const rDup = await importarPacoteProjeto({ bytes: zipDup, repositorio: repo });
    assert.equal(rDup.ok, false);
    if (!rDup.ok) assert.equal(rDup.detalheZip, CODIGOS_ZIP.ENTRADA_DUPLICADA);

    // 2. Path traversal e caminhos proibidos
    for (const caminhoRuim of ['../evil.json', '/etc/passwd', 'midia\\..\\x.wav', 'C:evil.wav', 'a\u0000b.wav']) {
        const zipTrav = montarZipBruto([{ caminho: caminhoRuim, dados: encoder.encode('x') }]);
        const rTrav = await importarPacoteProjeto({ bytes: zipTrav, repositorio: repo });
        assert.equal(rTrav.ok, false, `deveria rejeitar caminho "${caminhoRuim}"`);
        if (!rTrav.ok) assert.equal(rTrav.detalheZip, CODIGOS_ZIP.CAMINHO_INVALIDO);
    }

    // 3. Contagem de entradas acima do teto
    const zipMuitas = criarZip([
        { caminho: 'a.txt', dados: encoder.encode('1') },
        { caminho: 'b.txt', dados: encoder.encode('2') },
        { caminho: 'c.txt', dados: encoder.encode('3') },
    ]);
    const rCont = await importarPacoteProjeto({ bytes: zipMuitas, repositorio: repo, limiteEntradas: 2 });
    assert.equal(rCont.ok, false);
    if (!rCont.ok) {
        assert.equal(rCont.codigo, CODIGOS_PACOTE.LIMITE_EXCEDIDO);
        assert.equal(rCont.detalheZip, CODIGOS_ZIP.LIMITE_ENTRADAS_EXCEDIDO);
    }

    // 4. Quota disponível insuficiente
    const origem = await criarCenarioOrigem();
    const exp = await exportarPacoteProjeto({ repositorio: origem.repo, projectId: 'prj-taverna' });
    assert.equal(exp.ok, true);
    if (!exp.ok) return;

    const rQuota = await importarPacoteProjeto({ bytes: exp.bytes, repositorio: repo, quotaDisponivelBytes: 128 });
    assert.equal(rQuota.ok, false);
    if (!rQuota.ok) assert.equal(rQuota.codigo, CODIGOS_PACOTE.QUOTA_INSUFICIENTE);

    // 5. Zip bomb DEFLATE com cabeçalho mentiroso (declara 64 B mas descomprime 512 KiB!)
    const bombaReal = new Uint8Array(512 * 1024); // zeros comprimem para ~500 bytes
    const bombaComp = await comprimirDeflateRaw(bombaReal);
    assert.ok(bombaComp.byteLength < 2048);

    const zipBomba = montarZipBruto([
        {
            caminho: CAMINHO_MANIFESTO,
            metodo: METODO_ZIP.DEFLATE,
            dadosComprimidos: bombaComp,
            tamanhoComprimido: bombaComp.byteLength,
            tamanhoDescomprimido: 64, // cabeçalho mentiroso!
            crc32: calcularCrc32(bombaReal),
        },
        { caminho: CAMINHO_PROJETO, dados: encoder.encode('{}') },
    ]);
    const rBomba = await importarPacoteProjeto({
        bytes: zipBomba,
        repositorio: repo,
        limiteBytesEntrada: 8 * 1024,
        limiteBytesTotal: 16 * 1024,
    });
    assert.equal(rBomba.ok, false);
    if (!rBomba.ok) {
        assert.equal(rBomba.codigo, CODIGOS_PACOTE.LIMITE_EXCEDIDO);
        assert.equal(rBomba.detalheZip, CODIGOS_ZIP.LIMITE_ENTRADA_EXCEDIDO);
    }

    // Nada foi criado no repositório após todas as tentativas rejeitadas
    assert.equal(mem.inspecionar().projects.length, 0);
    assert.equal(mem.inspecionar().media.length, 0);
});

test('ST14a: rejeita mídia com hash divergente, mídia obrigatória ausente e cancelamento via AbortSignal', async () => {
    const origem = await criarCenarioOrigem();
    const exp = await exportarPacoteProjeto({ repositorio: origem.repo, projectId: 'prj-taverna' });
    assert.equal(exp.ok, true);
    if (!exp.ok) return;

    const idx = inspecionarZip(exp.bytes);
    const entProj = idx.porCaminho.get(CAMINHO_PROJETO);
    const projBytes = exp.bytes.slice(entProj.dataStart, entProj.dataEnd);

    // 1. Hash de mídia divergente do declarado no manifesto (CRC válido no ZIP, mas conteúdo trocado)
    const m0 = exp.manifesto.midias[0];
    const m1 = exp.manifesto.midias[1];
    const entM1 = idx.porCaminho.get(m1.caminho);
    const entDer = idx.porCaminho.get(exp.manifesto.derivadosNaoReconstruiveis[0].caminho);
    const bytesAlterados = new Uint8Array(m0.byteLength).fill(0x55);

    const zipHashRuim = criarZip([
        { caminho: CAMINHO_MANIFESTO, dados: encoder.encode(JSON.stringify(exp.manifesto)) },
        { caminho: CAMINHO_PROJETO, dados: projBytes },
        { caminho: m0.caminho, dados: bytesAlterados },
        { caminho: m1.caminho, dados: exp.bytes.slice(entM1.dataStart, entM1.dataEnd) },
        { caminho: entDer.caminho, dados: exp.bytes.slice(entDer.dataStart, entDer.dataEnd) },
    ]);
    const mem1 = criarArmazenamentoMemoria();
    const resHash = await importarPacoteProjeto({ bytes: zipHashRuim, repositorio: criarRepositorioStudio({ armazenamento: mem1 }) });
    assert.equal(resHash.ok, false);
    if (!resHash.ok) assert.equal(resHash.codigo, CODIGOS_PACOTE.MIDIA_HASH_DIVERGENTE);
    assert.equal(mem1.inspecionar().projects.length, 0);
    assert.equal(mem1.inspecionar().media.length, 0);

    // 2. Mídia obrigatória do projeto ausente no ZIP e no manifesto
    const manSemM0 = {
        ...exp.manifesto,
        midias: [m1],
    };
    const zipSemM0 = criarZip([
        { caminho: CAMINHO_MANIFESTO, dados: encoder.encode(JSON.stringify(manSemM0)) },
        { caminho: CAMINHO_PROJETO, dados: projBytes },
        { caminho: m1.caminho, dados: exp.bytes.slice(entM1.dataStart, entM1.dataEnd) },
        { caminho: entDer.caminho, dados: exp.bytes.slice(entDer.dataStart, entDer.dataEnd) },
    ]);
    const mem2 = criarArmazenamentoMemoria();
    const resAus = await importarPacoteProjeto({ bytes: zipSemM0, repositorio: criarRepositorioStudio({ armazenamento: mem2 }) });
    assert.equal(resAus.ok, false);
    if (!resAus.ok) assert.equal(resAus.codigo, CODIGOS_PACOTE.MIDIA_AUSENTE);
    assert.equal(mem2.inspecionar().projects.length, 0);

    // 3. Cancelamento via AbortSignal
    const ac = new AbortController();
    ac.abort();
    const mem3 = criarArmazenamentoMemoria();
    const resAbort = await importarPacoteProjeto({
        bytes: exp.bytes,
        repositorio: criarRepositorioStudio({ armazenamento: mem3 }),
        signal: ac.signal,
    });
    assert.equal(resAbort.ok, false);
    if (!resAbort.ok) assert.equal(resAbort.codigo, CODIGOS_PACOTE.ABORTADO);
    assert.equal(mem3.inspecionar().projects.length, 0);
});

test('ST14a: conflito por ID existente recusa por padrão, copia com novo ID ou substitui com confirmação explícita', async () => {
    const origem = await criarCenarioOrigem();
    const exp = await exportarPacoteProjeto({ repositorio: origem.repo, projectId: 'prj-taverna' });
    assert.equal(exp.ok, true);
    if (!exp.ok) return;

    // Altera o projeto original no repositório para comprovar preservação
    const atual = await origem.repo.abrir('prj-taverna');
    assert.ok(atual);
    const editado = { ...atual.projeto, name: 'Taverna Original Local' };
    await origem.repo.salvar(editado, 1);

    // 1. Padrão ('recusar'): NÃO sobrescreve
    const rRecusa = await importarPacoteProjeto({ bytes: exp.bytes, repositorio: origem.repo });
    assert.equal(rRecusa.ok, false);
    if (!rRecusa.ok) {
        assert.equal(rRecusa.codigo, CODIGOS_PACOTE.PROJETO_JA_EXISTE);
        assert.equal(rRecusa.projetoExistente?.id, 'prj-taverna');
        assert.equal(rRecusa.projetoExistente?.revision, 2);
    }
    const aposRecusa = await origem.repo.abrir('prj-taverna');
    assert.equal(aposRecusa?.projeto.name, 'Taverna Original Local');
    assert.equal(aposRecusa?.revisao, 2);

    // 2. Estratégia 'copia': cria novo ID preservando o original
    const rCopia = await importarPacoteProjeto({
        bytes: exp.bytes,
        repositorio: origem.repo,
        estrategiaConflito: 'copia',
        gerarId: () => 'prj-taverna-copia',
    });
    assert.equal(rCopia.ok, true);
    if (rCopia.ok) {
        assert.equal(rCopia.estrategiaAplicada, 'copia');
        assert.equal(rCopia.projeto.id, 'prj-taverna-copia');
        assert.equal(rCopia.revisao, 1);
    }
    const originalIntacto = await origem.repo.abrir('prj-taverna');
    assert.equal(originalIntacto?.projeto.name, 'Taverna Original Local');
    assert.equal(originalIntacto?.revisao, 2);

    // 3. Estratégia 'substituir' (explícita): salva nova revisão sobre a atual
    const rSubst = await importarPacoteProjeto({
        bytes: exp.bytes,
        repositorio: origem.repo,
        estrategiaConflito: 'substituir',
    });
    assert.equal(rSubst.ok, true);
    if (rSubst.ok) {
        assert.equal(rSubst.estrategiaAplicada, 'substituir');
        assert.equal(rSubst.projeto.id, 'prj-taverna');
        assert.equal(rSubst.projeto.name, 'Taverna da Neblina');
        assert.equal(rSubst.revisao, 3);
    }
});

test('ST14a: pacote.js e zip.mjs não são importados estaticamente no boot nem no topo de editor.js', () => {
    const editorSrc = readFileSync(new URL('../studio/editor.js', import.meta.url), 'utf8');
    const cascaSrc = readFileSync(new URL('../casca.js', import.meta.url), 'utf8');
    const indexSrc = readFileSync(new URL('../index.html', import.meta.url), 'utf8');

    assert.equal(/^\s*import\s+.*['"]\.\/(pacote|zip)\.(js|mjs)['"]/m.test(editorSrc), false);
    assert.equal(editorSrc.includes("import('./pacote.js')"), true);
    assert.equal(cascaSrc.includes('pacote'), false);
    assert.equal(indexSrc.includes('pacote'), false);
});
