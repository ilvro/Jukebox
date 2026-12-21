import test from 'node:test';
import assert from 'node:assert/strict';

import { criarChaveDerivadoPcm } from '../studio/recursos.mjs';
import { converterQuadrosEntreTaxas } from '../studio/tempo.mjs';
import { CODIGOS_INSTRUMENTOS, validarDadosInstrumentos } from '../studio/instrumentos/documento.mjs';
import {
    CODIGOS_ALINHAMENTO,
    adicionarMembro,
    avaliarDeriva,
    comprimentoComum,
    converterDeslocamentoParaProjeto,
    criarGrupoAlinhado,
    criarMembroAlinhado,
    definirOrigem,
    definirPadding,
    deslocarMembro,
    medirAtraso,
    normalizarGrupo,
    recortarGrupo,
    removerMembro,
    somarGrupoAlinhado,
} from '../studio/instrumentos/alinhamento.mjs';
import { dadosExemplo } from './instrumentos-exemplos.mjs';

const membro = (sourceId, offsetFrames, lengthFrames, extra = {}) => ({ sourceId, role: sourceId, offsetFrames, lengthFrames, ...extra });
const grupoDe = (members, extra = {}) => {
    const r = criarGrupoAlinhado({ id: 'g', composition: 'stems', members, originSourceId: members[0].sourceId, sampleRate: 48000, ...extra });
    assert.equal(r.ok, true, JSON.stringify(r.erro));
    return r;
};
/** Sinal pseudoaleatório determinístico. */
function ruido(n, semente = 1) {
    const x = new Float32Array(n);
    let s = semente;
    for (let i = 0; i < n; i++) { s = (s * 1664525 + 1013904223) >>> 0; x[i] = (s / 0xffffffff) * 2 - 1; }
    return x;
}
const maxDif = (a, b) => a.reduce((m, v, i) => Math.max(m, Math.abs(v - b[i])), 0);

test('união dos intervalos: início mais cedo vira 0 e o deslocamento aplicado é registrado', () => {
    const r = grupoDe([membro('a', 100, 1000), membro('b', -50, 500), membro('c', 300, 2000)]);
    assert.equal(r.deslocamentoAplicado, 50);
    assert.deepEqual(r.grupo.members.map((m) => m.offsetFrames), [150, 0, 350]);
    assert.equal(r.grupo.lengthFrames, 2350 - 0);
    assert.equal(comprimentoComum(r.grupo), 2350);
    // idempotente
    const de_novo = normalizarGrupo(r.grupo);
    assert.equal(de_novo.deslocamentoAplicado, 0);
    assert.deepEqual(de_novo.grupo, r.grupo);
});

test('padding explícito inicial/final entra no comprimento e não se acumula ao repetir', () => {
    const base = grupoDe([membro('a', 0, 1000), membro('b', 200, 500)]).grupo;
    const p = definirPadding(base, { inicioFrames: 480, fimFrames: 96 });
    assert.deepEqual(p.grupo.members.map((m) => m.offsetFrames), [480, 680]);
    assert.equal(p.grupo.lengthFrames, 1000 + 480 + 96);
    const dois = definirPadding(p.grupo, { inicioFrames: 480, fimFrames: 96 });
    assert.deepEqual(dois.grupo, p.grupo);
    assert.equal(definirPadding(base, { inicioFrames: -1 }).ok, false);
});

test('origem, deslocar (com sinal), adicionar e remover membros', () => {
    const base = grupoDe([membro('a', 0, 1000), membro('b', 0, 1000)]).grupo;
    assert.equal(definirOrigem(base, 'b').grupo.originSourceId, 'b');
    assert.equal(definirOrigem(base, 'z').erro.codigo, CODIGOS_ALINHAMENTO.MEMBRO_INEXISTENTE);
    const atrasado = deslocarMembro(base, 'b', 25);
    assert.deepEqual(atrasado.grupo.members.map((m) => m.offsetFrames), [0, 25]);
    assert.equal(atrasado.grupo.lengthFrames, 1025);
    const adiantado = deslocarMembro(atrasado.grupo, 'b', -40);
    assert.deepEqual(adiantado.grupo.members.map((m) => m.offsetFrames), [15, 0]);
    assert.equal(adiantado.deslocamentoAplicado, 40 - 25 + 0);
    assert.equal(deslocarMembro(base, 'b', 0.5).ok, false);
    assert.equal(removerMembro(base, 'a').erro.codigo, CODIGOS_ALINHAMENTO.ORIGEM_REMOVIDA);
    const sem = removerMembro(base, 'b');
    assert.deepEqual(sem.grupo.members.map((m) => m.sourceId), ['a']);
    assert.equal(adicionarMembro(base, membro('a', 0, 5)).erro.codigo, CODIGOS_ALINHAMENTO.MEMBRO_DUPLICADO);
    assert.equal(adicionarMembro(base, membro('c', 2000, 10)).grupo.lengthFrames, 2010);
    assert.equal(base.lengthFrames, 1000, 'não muta');
});

test('soma PCM conhecida: sinal separado em partes deslocadas, alinhado e somado reconstrói o original (1e-6)', () => {
    const n = 20000;
    const original = ruido(n, 7);
    const original2 = ruido(n, 9);
    // parte A: [0, 8000) ; parte B: [8000, n) com 300 quadros de silêncio inicial à frente
    const partes = [
        { id: 'a', ini: 0, fim: 8000 },
        { id: 'b', ini: 8000, fim: n },
    ];
    const pcm = new Map();
    const membros = [];
    for (const p of partes) {
        // cada stem é gravado com silêncio inicial próprio (atraso) que o grupo compensa por trim negativo -> offset
        const atraso = p.id === 'a' ? 0 : 300;
        const stem = [new Float32Array(atraso + p.fim - p.ini), new Float32Array(atraso + p.fim - p.ini)];
        stem[0].set(original.subarray(p.ini, p.fim), atraso);
        stem[1].set(original2.subarray(p.ini, p.fim), atraso);
        pcm.set(p.id, stem);
        // o membro mostra a mídia inteira (silêncio incluído) a partir de p.ini - atraso
        membros.push(membro(p.id, p.ini - atraso, stem[0].length));
    }
    const g = grupoDe(membros);
    // membro b começa em 7700 e a em 0: nada negativo; comprimento = união
    assert.equal(g.grupo.lengthFrames, n);
    const soma = somarGrupoAlinhado(g.grupo, pcm);
    assert.equal(soma.ok, true, JSON.stringify(soma.erro));
    assert.ok(maxDif(soma.canais[0], original) <= 1e-6);
    assert.ok(maxDif(soma.canais[1], original2) <= 1e-6);
});

test('soma com silêncio inicial, padding e membros sobrepostos', () => {
    const x = ruido(1000, 3);
    const y = ruido(600, 4);
    const g = definirPadding(grupoDe([membro('x', 0, 1000), membro('y', 250, 600)]).grupo, { inicioFrames: 100, fimFrames: 50 }).grupo;
    const soma = somarGrupoAlinhado(g, new Map([['x', [x]], ['y', [y]]]));
    assert.equal(soma.canais[0].length, 1150);
    assert.ok(soma.canais[0].subarray(0, 100).every((v) => v === 0));
    assert.ok(soma.canais[0].subarray(1100).every((v) => v === 0));
    for (let i = 0; i < 1000; i++) {
        const esperado = x[i] + (i >= 250 && i < 850 ? y[i - 250] : 0);
        assert.ok(Math.abs(soma.canais[0][100 + i] - esperado) <= 1e-6);
    }
    assert.equal(somarGrupoAlinhado(g, new Map()).erro.codigo, CODIGOS_ALINHAMENTO.PCM_AUSENTE);
    const torto = { ...g, members: g.members.map((m) => ({ ...m, offsetFrames: m.offsetFrames + 5 })) };
    assert.equal(somarGrupoAlinhado(torto, new Map([['x', [x]], ['y', [y]]])).erro.codigo, CODIGOS_ALINHAMENTO.GRUPO_NAO_NORMALIZADO);
});

test('recorte preserva o alinhamento relativo e a soma do trecho', () => {
    const x = ruido(5000, 11);
    const y = ruido(3000, 12);
    const pcm = new Map([['x', [x]], ['y', [y]]]);
    const g = grupoDe([membro('x', 0, 5000), membro('y', 700, 3000), membro('z', 4500, 400)]).grupo;
    const pcmZ = new Map([...pcm, ['z', [ruido(400, 13)]]]);
    const inteiro = somarGrupoAlinhado(g, pcmZ).canais[0];
    const r = recortarGrupo(g, 1200, 4600);
    assert.equal(r.ok, true, JSON.stringify(r.erro));
    assert.equal(r.grupo.lengthFrames, 3400);
    const [mx, my, mz] = r.grupo.members;
    assert.deepEqual([mx.offsetFrames, mx.lengthFrames, mx.trimStartFrames], [0, 3400, 1200]);
    assert.deepEqual([my.offsetFrames, my.lengthFrames, my.trimStartFrames], [0, 2500, 500]);
    assert.deepEqual([mz.offsetFrames, mz.lengthFrames, mz.trimStartFrames], [3300, 100, undefined]);
    assert.ok(maxDif(somarGrupoAlinhado(r.grupo, pcmZ).canais[0], inteiro.subarray(1200, 4600)) <= 1e-6);
    // alinhamento relativo preservado: (offset - trim) de cada membro é a posição da mídia no tempo do grupo
    const r2 = recortarGrupo(g, 100, 3000);
    const pos = (m) => m.offsetFrames - (m.trimStartFrames ?? 0);
    assert.equal(pos(r2.grupo.members[1]) - pos(r2.grupo.members[0]), 700);
    assert.deepEqual(r2.descartados, ['z']);
    assert.equal(r2.grupo.paddingStartFrames, 0);
    const par = grupoDe([membro('a', 0, 100), membro('b', 400, 100)]).grupo;
    assert.equal(recortarGrupo(par, 150, 450).erro.codigo, CODIGOS_ALINHAMENTO.ORIGEM_FORA_DO_RECORTE);
    // silêncio antes/depois dos membros vira padding explícito
    const r4 = recortarGrupo(definirPadding(definirOrigem(par, 'b').grupo, { fimFrames: 20 }).grupo, 150, 520);
    assert.deepEqual([r4.grupo.paddingStartFrames, r4.grupo.paddingEndFrames, r4.grupo.lengthFrames], [250, 20, 370]);
    assert.equal(recortarGrupo(g, 10, 10).ok, false);
    assert.equal(recortarGrupo(g, 0, 99999).ok, false);
});

test('44,1 kHz contra 48 kHz: conversão absoluta, chave da variante e sem deriva em muitos cortes', () => {
    const taxaProjeto = 48000;
    const originalFrames = 1001000; // 1000 cortes de 1001 quadros originais
    const m44 = criarMembroAlinhado({ sourceId: 'm44', role: 'piano', hash: 'abc', originalSampleRate: 44100, originalFrames, offsetOriginalFrames: -441 }, taxaProjeto);
    assert.equal(m44.offsetFrames, -480);
    assert.equal(m44.lengthFrames, converterQuadrosEntreTaxas(originalFrames, 44100, taxaProjeto));
    assert.equal(m44.variantKey, criarChaveDerivadoPcm({ hash: 'abc', sampleRate: taxaProjeto }));
    assert.equal(converterDeslocamentoParaProjeto(-3, 44100, 48000), -3);
    assert.equal(converterDeslocamentoParaProjeto(-441, 44100, 48000), -converterDeslocamentoParaProjeto(441, 44100, 48000));
    const m48 = criarMembroAlinhado({ sourceId: 'm48', role: 'baixo', originalSampleRate: 48000, originalFrames: m44.lengthFrames + 2000, offsetOriginalFrames: 0 }, taxaProjeto);
    const g = grupoDe([m48, m44]).grupo;
    assert.deepEqual(g.members.map((m) => m.offsetFrames), [480, 0]);

    // cortes cujas fronteiras são convertidas SEMPRE do valor absoluto original (m44 começa no quadro 0 do grupo)
    const limites = [];
    for (let k = 0; k <= 1000; k++) limites.push(converterQuadrosEntreTaxas(k * 1001, 44100, taxaProjeto));
    let somaLen = 0;
    for (let k = 0; k < 1000; k++) {
        const r = recortarGrupo(g, limites[k], limites[k + 1]);
        assert.equal(r.ok, true, JSON.stringify(r.erro));
        const m = r.grupo.members.find((x) => x.sourceId === 'm44');
        assert.equal(m.offsetFrames, 0);
        assert.equal(m.trimStartFrames ?? 0, limites[k]);
        assert.ok([1089, 1090].includes(m.lengthFrames));
        somaLen += m.lengthFrames;
    }
    assert.equal(somaLen, m44.lengthFrames);
    // encadear conversões de cada pedaço acumularia deriva visível
    const ingenuo = 1000 * converterQuadrosEntreTaxas(1001, 44100, taxaProjeto);
    assert.ok(Math.abs(ingenuo - m44.lengthFrames) > 100, `deriva ingênua = ${ingenuo - m44.lengthFrames}`);
    assert.equal(limites[1000], m44.lengthFrames);
});

test('medição de atraso: positivo, negativo, zero, janela e empate', () => {
    const n = 2000;
    const impulso = (pos, amp = 1) => { const x = new Float32Array(n); x[pos] = amp; return x; };
    const ref = impulso(500);
    for (const atraso of [0, 37, -37, 480, -1]) {
        const r = medirAtraso(ref, impulso(500 + atraso, 0.5), { janelaMaxima: 600 });
        assert.equal(r.atrasoFrames, atraso);
        assert.equal(r.confianca, 1);
    }
    // fora da janela: não acha pico válido
    assert.equal(medirAtraso(ref, impulso(900), { janelaMaxima: 100 }).atrasoFrames, null);
    assert.equal(medirAtraso(ref, new Float32Array(n), { janelaMaxima: 10 }).confianca, null);
    // dois cliques iguais equidistantes: empate resolvido pelo menor |atraso|
    const dois = new Float32Array(n); dois[500] = 1; dois[510] = 1;
    const r = medirAtraso(impulso(505), dois, { janelaMaxima: 20 });
    assert.equal(Math.abs(r.atrasoFrames), 5);
    // empate real entre +5 e -5: positivo; confiança < 1 e derivada do segundo pico
    const par = medirAtraso(impulso(505), dois, { janelaMaxima: 20 });
    assert.equal(par.atrasoFrames, 5);
    assert.equal(par.confianca, 0.5);
    // sinal real: ruído deslocado
    const base = ruido(4000, 21);
    const desloc = new Float32Array(4000);
    desloc.set(base.subarray(0, 3900), 100);
    assert.equal(medirAtraso(base, desloc, { janelaMaxima: 200 }).atrasoFrames, 100);
    assert.throws(() => medirAtraso(ref, ref, { janelaMaxima: -1 }), RangeError);
});

test('deriva: início versus fim contra tolerância, sem corrigir', () => {
    assert.deepEqual(avaliarDeriva(10, 10), { derivaFrames: 0, excede: false, tolerancia: 1 });
    assert.deepEqual(avaliarDeriva(10, 11), { derivaFrames: 1, excede: false, tolerancia: 1 });
    assert.deepEqual(avaliarDeriva(10, 8), { derivaFrames: -2, excede: true, tolerancia: 1 });
    assert.equal(avaliarDeriva(10, 12, { tolerancia: 2 }).excede, false);
    assert.deepEqual(avaliarDeriva(null, 3), { derivaFrames: null, excede: null, tolerancia: 1 });
    // fim a partir de medições reais
    const imp = (p) => { const x = new Float32Array(100000); x[p] = 1; return x; };
    const ini = medirAtraso(imp(100), imp(100), { janelaMaxima: 50 }).atrasoFrames;
    const fim = medirAtraso(imp(90000), imp(90003), { janelaMaxima: 50 }).atrasoFrames;
    assert.deepEqual(avaliarDeriva(ini, fim), { derivaFrames: 3, excede: true, tolerancia: 1 });
});

test('validação acusa grupo curto demais e aceita o normalizado', () => {
    const dados = dadosExemplo();
    dados.groups[0].lengthFrames = 600000; // membro b ocupa 700000 quadros
    const problemas = validarDadosInstrumentos(dados);
    assert.deepEqual(problemas.map((p) => [p.codigo, p.caminho]), [[CODIGOS_INSTRUMENTOS.GRUPO_NAO_COBRE_MEMBROS, 'extensions.instrumentos.data.groups[0].lengthFrames']]);
    const padding = dadosExemplo();
    padding.groups[0].paddingStartFrames = 80000;
    padding.groups[0].lengthFrames = 700000 + 60000;
    assert.equal(validarDadosInstrumentos(padding).length, 1);
    padding.groups[0].lengthFrames = 780000;
    assert.deepEqual(validarDadosInstrumentos(padding), []);
    // grupo produzido pelas operações é sempre válido
    const g = grupoDe([criarMembroAlinhado({ sourceId: 'src-a', role: 'piano', originalSampleRate: 48000, originalFrames: 768000 }, 48000), criarMembroAlinhado({ sourceId: 'src-b', role: 'baixo', hash: 'hash-b', originalSampleRate: 44100, originalFrames: 700000, offsetOriginalFrames: 441 }, 48000)], { id: 'grp-2' }).grupo;
    const ok = dadosExemplo();
    ok.groups = [g];
    assert.deepEqual(validarDadosInstrumentos(ok), []);
    ok.groups[0].members[1].trimStartFrames = -1;
    ok.groups[0].members[1].originalFrames = 0;
    assert.deepEqual(validarDadosInstrumentos(ok).map((p) => p.caminho), ['extensions.instrumentos.data.groups[0].members[1].trimStartFrames', 'extensions.instrumentos.data.groups[0].members[1].originalFrames']);
});
