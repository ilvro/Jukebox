import test from 'node:test';
import assert from 'node:assert/strict';

import {
    CODIGOS_DESCRITOR,
    bytesDoBanco,
    hashDescritorInstrumento,
    hashesDeAmostras,
    validarDescritorInstrumento,
} from '../studio/instrumentos/instrumentos.mjs';
import {
    CODIGOS_SINTESE,
    bendEmSemitons,
    camposDeReceita,
    compilarPlanoSintese,
    escolherZona,
    razaoDeReproducao,
} from '../studio/instrumentos/sintese-plano.mjs';

const SR = 48000;
const hash = (c) => c.repeat(64);

function descritor(sobre = {}) {
    return {
        format: 'sampler-wav-v1',
        name: 'teste',
        zones: [
            { id: 'z-grave', pitchRange: [21, 59], velocityRange: [1, 127], rootPitch: 48, sampleHash: hash('a'), sampleRate: SR, sampleFrames: SR * 4, sampleBytes: 1000, gain: 1 },
            { id: 'z-agudo', pitchRange: [60, 108], velocityRange: [1, 127], rootPitch: 72, sampleHash: hash('b'), sampleRate: SR, sampleFrames: SR * 4, sampleBytes: 1000, gain: 0.5 },
        ],
        envelope: { attackSeconds: 0.01, decaySeconds: 0.1, sustainLevel: 0.5, releaseSeconds: 0.5 },
        capabilities: { minPitch: 21, maxPitch: 108, maxPolyphony: 4, pedal: true, pitchBendRangeSemitones: 2, latencySeconds: 0.01, maxTailSeconds: 5, maxBytes: 10_000 },
        ...sobre,
    };
}
const comCap = (extra, base = descritor()) => descritor({ capabilities: { ...base.capabilities, ...extra } });
const semBend = () => {
    const d = descritor();
    delete d.capabilities.pitchBendRangeSemitones;
    return d;
};

const nota = (id, pitch, startFrame, durationFrames, extra = {}) => ({ id, pitch, startFrame, durationFrames, velocity: 100, channel: 0, origin: 'manual', ...extra });
const ctl = (id, type, frame, value, extra = {}) => ({ id, type, frame, channel: 0, value, ...extra });
const pedal = (id, frame, value, canal = 0) => ctl(id, 'controle', frame, value, { controller: 64, channel: canal });
const partitura = (notes, controls = []) => ({ id: 's1', revision: 1, sampleRate: SR, notes, controls });

function ok(r) {
    assert.equal(r.ok, true, JSON.stringify(r.erros));
    return r.plano;
}
const codigos = (r) => r.erros.map((e) => e.codigo);

test('descritor válido; hash estável e sensível ao conteúdo', () => {
    assert.deepEqual(validarDescritorInstrumento(descritor()), []);
    const h = hashDescritorInstrumento(descritor());
    assert.match(h, /^[0-9a-f]{64}$/);
    const reordenado = JSON.parse(JSON.stringify(descritor()));
    reordenado.capabilities = Object.fromEntries(Object.entries(reordenado.capabilities).reverse());
    assert.equal(hashDescritorInstrumento(reordenado), h);
    assert.notEqual(hashDescritorInstrumento(comCap({ maxPolyphony: 5 })), h);
    assert.equal(bytesDoBanco(descritor()), 2000);
    assert.deepEqual(hashesDeAmostras(descritor()), [hash('a'), hash('b')]);
});

test('descritor inválido: formato, zonas, loop, hash, tamanho e extensão', () => {
    const cod = (d) => validarDescritorInstrumento(d).map((p) => p.codigo);
    assert.ok(cod(descritor({ format: 'sf2' })).includes(CODIGOS_DESCRITOR.FORMATO_NAO_SUPORTADO));
    const d = descritor();
    d.zones[0].loop = { startFrame: 10, endFrame: d.zones[0].sampleFrames + 1 };
    d.zones[1].sampleHash = 'xyz';
    d.zones[1].id = d.zones[0].id;
    const c = cod(d);
    for (const esperado of [CODIGOS_DESCRITOR.LOOP_INVALIDO, CODIGOS_DESCRITOR.HASH_INVALIDO, CODIGOS_DESCRITOR.ZONA_DUPLICADA]) assert.ok(c.includes(esperado), esperado);
    assert.ok(cod(comCap({ maxBytes: 1500 })).includes(CODIGOS_DESCRITOR.TAMANHO_EXCEDIDO));
    assert.ok(cod(comCap({ minPitch: 100, maxPitch: 90 })).includes(CODIGOS_DESCRITOR.CAPACIDADE_INVALIDA));
    assert.ok(cod(comCap({ pitchBendRangeSemitones: 0 })).includes(CODIGOS_DESCRITOR.CAPACIDADE_INVALIDA));
    const sem = descritor({ zones: [{ ...descritor().zones[0], pitchRange: [0, 10] }] });
    assert.ok(cod(sem).includes(CODIGOS_DESCRITOR.ZONA_FORA_DA_EXTENSAO));
    const dupHash = descritor();
    dupHash.zones[1].sampleHash = dupHash.zones[0].sampleHash;
    assert.ok(cod(dupHash).includes(CODIGOS_DESCRITOR.AMOSTRA_INCONSISTENTE) === false); // mesmos metadados: permitido
    dupHash.zones[1].sampleFrames += 1;
    assert.ok(cod(dupHash).includes(CODIGOS_DESCRITOR.AMOSTRA_INCONSISTENTE));
    assert.deepEqual(validarDescritorInstrumento(null).map((p) => p.codigo), [CODIGOS_DESCRITOR.DESCRITOR_INVALIDO]);
});

test('zona: desempate por largura de altura, de velocidade, distância à raiz e id', () => {
    const base = { sampleHash: hash('a'), sampleRate: SR, sampleFrames: 100, sampleBytes: 1, gain: 1, velocityRange: [1, 127] };
    const d = descritor({
        zones: [
            { ...base, id: 'larga', pitchRange: [21, 108], rootPitch: 60 },
            { ...base, id: 'estreita', pitchRange: [58, 62], rootPitch: 60 },
        ],
    });
    assert.equal(escolherZona(d, 60, 100).id, 'estreita');
    assert.equal(escolherZona(d, 30, 100).id, 'larga');
    const e = descritor({
        zones: [
            { ...base, id: 'b', pitchRange: [50, 70], rootPitch: 60 },
            { ...base, id: 'a', pitchRange: [50, 70], rootPitch: 60 },
            { ...base, id: 'c', pitchRange: [50, 70], rootPitch: 62, velocityRange: [1, 64] },
        ],
    });
    assert.equal(escolherZona(e, 60, 100).id, 'a'); // empate total: menor id
    assert.equal(escolherZona(e, 62, 30).id, 'c'); // faixa de velocidade mais estreita
    assert.equal(escolherZona(e, 40, 100), null);
});

test('razão de reprodução e bend em semitons', () => {
    assert.equal(razaoDeReproducao(60, 60), 1);
    assert.equal(razaoDeReproducao(72, 60), 2);
    assert.equal(razaoDeReproducao(60, 72), 0.5);
    assert.equal(razaoDeReproducao(60, 60, 12), 2);
    assert.equal(bendEmSemitons(8191, 2), 2);
    assert.equal(bendEmSemitons(-8192, 2), -2);
    assert.equal(bendEmSemitons(0, 2), 0);
});

test('acorde: vozes ordenadas por (startFrame, pitch, id), zonas e razões', () => {
    const notes = [nota('c', 67, 1000, 24000), nota('a', 60, 1000, 24000), nota('b', 64, 1000, 24000), nota('z', 48, 0, 24000)];
    const plano = ok(compilarPlanoSintese(partitura(notes), descritor()));
    assert.deepEqual(plano.voices.map((v) => v.noteId), ['z', 'a', 'b', 'c']);
    const [z, a] = plano.voices;
    assert.equal(z.zoneId, 'z-grave');
    assert.equal(z.rateSegments[0].playbackRate, 1);
    assert.equal(a.zoneId, 'z-agudo');
    assert.equal(a.rateSegments[0].playbackRate, razaoDeReproducao(60, 72));
    assert.equal(plano.peakPolyphony, 4);
    assert.equal(a.gain, Number((0.5 * (100 / 127)).toPrecision(12)));
});

test('ordem estável: ids iguais de tempo/altura desempatam por id; entrada embaralhada dá o mesmo plano', () => {
    const notes = [nota('n2', 60, 0, 1000), nota('n1', 60, 0, 1000), nota('n0', 62, 0, 1000), nota('n3', 60, 500, 1000)];
    const p1 = ok(compilarPlanoSintese(partitura(notes), descritor()));
    const p2 = ok(compilarPlanoSintese(partitura([...notes].reverse()), descritor()));
    assert.deepEqual(p1.voices.map((v) => v.noteId), ['n1', 'n2', 'n0', 'n3']);
    assert.equal(p1.planHash, p2.planHash);
});

test('envelope, latência e cauda: comprimento = maior fim audível; cauda = comprimento - última liberação', () => {
    const plano = ok(compilarPlanoSintese(partitura([nota('n', 60, 1000, 24000)]), descritor()));
    const v = plano.voices[0];
    assert.equal(plano.latencyFrames, 480);
    assert.equal(v.soundStartFrame, 1480);
    assert.equal(v.noteOffFrame, 25000);
    assert.equal(v.releaseFrame, 25480);
    assert.equal(v.endFrame, 25480 + 24000);
    assert.equal(plano.lengthFrames, 49480);
    assert.equal(plano.tailFrames, 24000);
    assert.equal(plano.lastReleaseFrame, 25480);
    assert.deepEqual(plano.envelope, { attackFrames: 480, decayFrames: 4800, sustainLevel: 0.5, releaseFrames: 24000 });
    assert.deepEqual(camposDeReceita(plano), { instrument: { bankHash: hashDescritorInstrumento(descritor()) }, sampleRate: SR, latencyFrames: 480, tailFrames: 24000 });
});

test('cauda: nota curta e longa; a maior cauda manda no comprimento', () => {
    const plano = ok(compilarPlanoSintese(partitura([nota('a', 60, 0, 48000), nota('b', 62, 0, 1000)]), descritor()));
    assert.equal(plano.lastReleaseFrame, 48480);
    assert.equal(plano.lengthFrames, 48480 + 24000);
    assert.equal(plano.tailFrames, 24000);
    const vazio = ok(compilarPlanoSintese(partitura([]), descritor()));
    assert.deepEqual([vazio.lengthFrames, vazio.tailFrames, vazio.voices.length], [0, 0, 0]);
});

test('amostra sem loop acaba antes do release; com loop não acaba', () => {
    const curta = descritor();
    curta.zones[1].sampleFrames = 2400; // 50 ms na raiz
    const plano = ok(compilarPlanoSintese(partitura([nota('n', 72, 0, 48000)]), curta));
    const v = plano.voices[0];
    assert.equal(v.endedBySample, true);
    assert.equal(v.endFrame, 480 + 2400);
    assert.equal(v.releaseFrame, v.endFrame);
    assert.equal(v.tailFrames, 0);
    const looped = descritor();
    looped.zones[1].sampleFrames = 2400;
    looped.zones[1].loop = { startFrame: 100, endFrame: 2400 };
    const pl = ok(compilarPlanoSintese(partitura([nota('n', 72, 0, 48000)]), looped));
    assert.equal(pl.voices[0].endedBySample, false);
    assert.equal(pl.voices[0].endFrame, 48000 + 480 + 24000);
    // uma oitava acima consome a amostra na metade do tempo
    const alta = ok(compilarPlanoSintese(partitura([nota('n', 84, 0, 48000)]), curta));
    assert.equal(alta.voices[0].endFrame, 480 + 1200);
});

test('pedal: nota solta durante o pedal continua até soltar; fora do pedal não', () => {
    const notes = [nota('presa', 60, 0, 1000), nota('livre', 62, 20000, 1000)];
    const controls = [pedal('p1', 500, 127), pedal('p2', 10000, 0), pedal('p3', 30000, 127), pedal('p4', 40000, 0)];
    const plano = ok(compilarPlanoSintese(partitura(notes, controls), descritor()));
    const presa = plano.voices.find((v) => v.noteId === 'presa');
    const livre = plano.voices.find((v) => v.noteId === 'livre');
    assert.equal(presa.noteOffFrame, 10000);
    assert.equal(presa.heldByPedal, true);
    assert.equal(presa.releaseFrame, 10480);
    assert.equal(livre.noteOffFrame, 21000);
    assert.equal(livre.heldByPedal, false);
});

test('pedal: estado no quadro do note-off inclui controles daquele quadro; pedal é por canal', () => {
    // pedal pressionado no mesmo quadro do note-off segura; solto no mesmo quadro não segura
    const n = nota('n', 60, 0, 1000);
    const segura = ok(compilarPlanoSintese(partitura([n], [pedal('p1', 1000, 127), pedal('p2', 5000, 0)]), descritor())).voices[0];
    assert.equal(segura.noteOffFrame, 5000);
    const solta = ok(compilarPlanoSintese(partitura([n], [pedal('p1', 0, 127), pedal('p2', 1000, 0)]), descritor())).voices[0];
    assert.equal(solta.noteOffFrame, 1000);
    const outroCanal = ok(compilarPlanoSintese(partitura([n], [pedal('p1', 0, 127, 1), pedal('p2', 5000, 0, 1)]), descritor())).voices[0];
    assert.equal(outroCanal.noteOffFrame, 1000);
});

test('pedal nunca solto segura até o fim da partitura, com aviso', () => {
    const r = compilarPlanoSintese(partitura([nota('a', 60, 0, 1000), nota('b', 62, 5000, 1000)], [pedal('p', 100, 127)]), descritor());
    const plano = ok(r);
    assert.equal(plano.voices[0].noteOffFrame, 6000);
    assert.deepEqual(r.avisos.map((a) => a.codigo), [CODIGOS_SINTESE.PEDAL_SEM_SOLTAR]);
});

test('pedal sem suporte: recusa por padrão; com "ignorar" avisa e solta a nota no tempo', () => {
    const d = comCap({ pedal: false });
    const p = partitura([nota('n', 60, 0, 1000)], [pedal('p1', 0, 127), pedal('p2', 9000, 0)]);
    const r = compilarPlanoSintese(p, d);
    assert.equal(r.ok, false);
    assert.deepEqual(codigos(r), [CODIGOS_SINTESE.PEDAL_NAO_SUPORTADO]);
    const ig = compilarPlanoSintese(p, d, { politicaControleNaoSuportado: 'ignorar' });
    assert.equal(ok(ig).voices[0].noteOffFrame, 1000);
    assert.deepEqual(ig.avisos.map((a) => a.codigo), [CODIGOS_SINTESE.PEDAL_IGNORADO]);
});

test('pitch bend dentro da faixa declarada vira segmentos de razão por canal', () => {
    const notes = [nota('n', 72, 0, 48000), nota('outro', 72, 0, 48000, { channel: 1 })];
    const controls = [ctl('b1', 'pitch-bend', 0, 8191), ctl('b2', 'pitch-bend', 12000, -8192), ctl('b3', 'pitch-bend', 24000, 0)];
    const plano = ok(compilarPlanoSintese(partitura(notes, controls), descritor()));
    const v = plano.voices.find((x) => x.noteId === 'n');
    assert.deepEqual(v.rateSegments.map((s) => s.frame), [480, 12480, 24480]);
    assert.deepEqual(v.rateSegments.map((s) => s.playbackRate), [razaoDeReproducao(72, 72, 2), razaoDeReproducao(72, 72, -2), 1]);
    const outro = plano.voices.find((x) => x.noteId === 'outro');
    assert.equal(outro.rateSegments.length, 1); // canal 1 não tem bend
    assert.equal(outro.rateSegments[0].playbackRate, 1);
});

test('bend anterior à nota vale desde o início; bend com razão alta antecipa o fim da amostra', () => {
    const curta = descritor();
    curta.zones[1].sampleFrames = 4800;
    const plano = ok(compilarPlanoSintese(partitura([nota('n', 72, 1000, 48000)], [ctl('b', 'pitch-bend', 100, -8192)]), curta));
    const v = plano.voices[0];
    assert.equal(v.rateSegments.length, 1);
    assert.equal(v.rateSegments[0].playbackRate, razaoDeReproducao(72, 72, -2));
    assert.equal(v.endFrame, 1480 + Math.ceil(4800 / razaoDeReproducao(72, 72, -2)));
});

test('pitch bend sem faixa declarada: recusado por padrão, avisado ao ignorar; bend zero não conta', () => {
    const d = semBend();
    const p = partitura([nota('n', 72, 0, 1000)], [ctl('b', 'pitch-bend', 10, 4000)]);
    const r = compilarPlanoSintese(p, d);
    assert.equal(r.ok, false);
    assert.deepEqual(codigos(r), [CODIGOS_SINTESE.BEND_NAO_SUPORTADO]);
    assert.equal(r.erros[0].detalhes.primeiroControleId, 'b');
    const ig = compilarPlanoSintese(p, d, { politicaControleNaoSuportado: 'ignorar' });
    assert.equal(ok(ig).voices[0].rateSegments.length, 1);
    assert.deepEqual(ig.avisos.map((a) => a.codigo), [CODIGOS_SINTESE.BEND_IGNORADO]);
    ok(compilarPlanoSintese(partitura([nota('n', 72, 0, 1000)], [ctl('b', 'pitch-bend', 10, 0)]), d));
});

test('outros controles geram aviso, sem efeito', () => {
    const r = compilarPlanoSintese(partitura([nota('n', 60, 0, 1000)], [ctl('c', 'controle', 5, 90, { controller: 7 }), ctl('p', 'programa', 0, 3)]), descritor());
    ok(r);
    assert.deepEqual(r.avisos.map((a) => a.detalhes.tipo), ['controle 7', 'programa']);
});

test('extensão: erro explícito por nota, em ordem determinística', () => {
    const r = compilarPlanoSintese(partitura([nota('baixa', 10, 500, 100), nota('ok', 60, 0, 100), nota('alta', 120, 0, 100)]), descritor());
    assert.equal(r.ok, false);
    assert.deepEqual(codigos(r), [CODIGOS_SINTESE.NOTA_FORA_DA_EXTENSAO, CODIGOS_SINTESE.NOTA_FORA_DA_EXTENSAO]);
    assert.deepEqual(r.erros.map((e) => e.detalhes.noteId), ['alta', 'baixa']);
    assert.deepEqual(r.erros.map((e) => e.caminho), ['notes[2]', 'notes[0]']);
});

test('zona inexistente (velocidade fora de qualquer zona) é erro por nota', () => {
    const d = descritor();
    d.zones = d.zones.map((z) => ({ ...z, velocityRange: [1, 50] }));
    const r = compilarPlanoSintese(partitura([nota('n', 60, 0, 100)]), d);
    assert.deepEqual(codigos(r), [CODIGOS_SINTESE.ZONA_INEXISTENTE]);
});

test('polifonia excedida: erro reproduzível com quadro e contagem; sem roubo de voz', () => {
    const notes = [60, 62, 64, 65, 67].map((p, i) => nota(`n${i}`, p, 1000, 10000));
    const d = descritor();
    const execucoes = Array.from({ length: 3 }, () => compilarPlanoSintese(partitura(notes), d));
    for (const r of execucoes) {
        assert.equal(r.ok, false);
        assert.deepEqual(codigos(r), [CODIGOS_SINTESE.POLIFONIA_EXCEDIDA]);
        assert.equal(r.erros[0].detalhes.frame, 1480);
        assert.equal(r.erros[0].detalhes.contagem, 5);
        assert.equal(r.erros[0].detalhes.limite, 4);
        assert.deepEqual(r.erros[0].detalhes.noteIds, ['n0', 'n1', 'n2', 'n3', 'n4']);
    }
    assert.deepEqual(execucoes[0], execucoes[1]);
    assert.deepEqual(execucoes[1], execucoes[2]);
});

test('polifonia: o release conta; fim e início no mesmo quadro não somam; pedal prolonga', () => {
    // 4 vozes ocupando [0, 1000+480+24000); a quinta só cabe depois do fim delas
    const quatro = [60, 62, 64, 65].map((p, i) => nota(`n${i}`, p, 0, 1000));
    const d = descritor();
    const fim = 480 + 1000 + 24000;
    const dentroDoRelease = compilarPlanoSintese(partitura([...quatro, nota('x', 67, 5000, 100)]), d);
    assert.equal(dentroDoRelease.erros[0].detalhes.frame, 5480);
    assert.equal(dentroDoRelease.erros[0].detalhes.contagem, 5);
    // começa exatamente no quadro em que as quatro terminam: sem excesso
    const noFim = ok(compilarPlanoSintese(partitura([...quatro, nota('x', 67, fim - 480, 100)]), d));
    assert.equal(noFim.peakPolyphony, 4);
    // pedal estica as vozes presas e antecipa o excesso
    const comPedal = compilarPlanoSintese(partitura([...quatro, nota('x', 67, fim - 480, 100)], [pedal('p', 0, 127), pedal('q', 90000, 0)]), d);
    assert.equal(comPedal.ok, false);
    assert.equal(comPedal.erros[0].codigo, CODIGOS_SINTESE.POLIFONIA_EXCEDIDA);
});

test('limites: vozes totais, duração e cauda são erros; política de excesso desconhecida é recusada', () => {
    const notes = [nota('a', 60, 0, 100), nota('b', 62, 0, 100)];
    assert.deepEqual(codigos(compilarPlanoSintese(partitura(notes), descritor(), { maxVozes: 1 })), [CODIGOS_SINTESE.LIMITE_VOZES_EXCEDIDO]);
    assert.deepEqual(codigos(compilarPlanoSintese(partitura(notes), descritor(), { maxDuracaoFrames: 1000 })), [CODIGOS_SINTESE.LIMITE_DURACAO_EXCEDIDO]);
    assert.deepEqual(codigos(compilarPlanoSintese(partitura(notes), comCap({ maxTailSeconds: 0.1 }))), [CODIGOS_SINTESE.CAUDA_EXCEDIDA]);
    assert.deepEqual(codigos(compilarPlanoSintese(partitura(notes), descritor(), { politicaExcesso: 'roubar-voz' })), [CODIGOS_SINTESE.POLITICA_EXCESSO_NAO_SUPORTADA]);
    ok(compilarPlanoSintese(partitura(notes), descritor(), { politicaExcesso: 'recusar' }));
});

test('entradas inválidas viram erros, nunca exceção', () => {
    const rd = compilarPlanoSintese(partitura([nota('n', 60, 0, 100)]), descritor({ format: 'sf2' }));
    assert.equal(rd.erros[0].codigo, CODIGOS_SINTESE.DESCRITOR_INVALIDO);
    const rp = compilarPlanoSintese({ ...partitura([nota('n', 60, 0, 0)]) }, descritor());
    assert.equal(rp.erros[0].codigo, CODIGOS_SINTESE.PARTITURA_INVALIDA);
});

test('revisão com tomada e partitura de origem compila isolada; referências não mudam o plano', () => {
    const notes = [nota('a', 60, 0, 1000)];
    const base = ok(compilarPlanoSintese(partitura(notes), descritor()));
    const revisao = { ...partitura(notes), sourceTakeId: 'tomada-1', derivedFromScoreId: 's0' };
    assert.equal(ok(compilarPlanoSintese(revisao, descritor())).planHash, base.planHash);
    // A estrutura das referências continua conferida.
    const torta = compilarPlanoSintese({ ...partitura(notes), sourceTakeId: 7 }, descritor());
    assert.equal(torta.erros[0].codigo, CODIGOS_SINTESE.PARTITURA_INVALIDA);
});

test('determinismo: mesma entrada, mesmo planHash; mudar nota, descritor ou taxa muda o hash', () => {
    const notes = [nota('a', 60, 0, 1000), nota('b', 64, 200, 3000)];
    const base = ok(compilarPlanoSintese(partitura(notes), descritor()));
    assert.equal(ok(compilarPlanoSintese(partitura(structuredClone(notes)), descritor())).planHash, base.planHash);
    assert.notEqual(ok(compilarPlanoSintese(partitura([...notes, nota('c', 67, 0, 10)]), descritor())).planHash, base.planHash);
    assert.notEqual(ok(compilarPlanoSintese(partitura(notes), comCap({ maxPolyphony: 8 }))).planHash, base.planHash);
    assert.equal(base.descriptorHash, hashDescritorInstrumento(descritor()));
});
