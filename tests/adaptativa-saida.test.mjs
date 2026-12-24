import { test, after } from 'node:test';
import assert from 'node:assert/strict';

const janelaOriginal = globalThis.window;
const logOriginal = console.log;
console.log = () => {};

function criarNo(tipo) {
    const no = {
        tipo,
        conexoes: [],
        gain: { value: 1 },
        connect(alvo) { no.conexoes.push(alvo); return alvo; },
        disconnect(alvo) { no.conexoes = alvo ? no.conexoes.filter((c) => c !== alvo) : []; },
    };
    return no;
}

let fechado = 0;
const contexto = {
    currentTime: 0,
    state: 'running',
    destination: criarNo('destino'),
    createGain: () => criarNo('ganho'),
    createMediaStreamDestination: () => ({ ...criarNo('tap'), stream: {} }),
    createBuffer: (c, n, sr) => ({ c, n, sr, copiado: [], copyToChannel(canal, i) { this.copiado[i] = canal; } }),
    close() { fechado += 1; },
};
globalThis.window = { AudioContext: function () { return contexto; } };

const audio = await import('../mixing/audio-context.js');
const { criarGrafoComposicao } = await import('../adaptativa/grafo.js');

after(() => {
    globalThis.window = janelaOriginal;
    if (janelaOriginal === undefined) delete globalThis.window;
    console.log = logOriginal;
});

function alcanca(origem, alvo, visitados = new Set()) {
    if (origem === alvo) return true;
    if (visitados.has(origem)) return false;
    visitados.add(origem);
    return origem.conexoes.some((c) => alcanca(c, alvo, visitados));
}

test('abrirSaidaDeSessao devolve o contexto compartilhado e o mestre de setMasterVolume', () => {
    const { contexto: ctx, entrada } = audio.abrirSaidaDeSessao();
    assert.equal(ctx, contexto);
    audio.setMasterVolume(0.4);
    assert.equal(entrada.gain.value, 0.4);
    assert.equal(audio.abrirSaidaDeSessao().entrada, entrada);
    assert.ok(entrada.conexoes.includes(contexto.destination));
});

test('o grafo da composição chega ao destino do tap de gravação via mestre', () => {
    const { contexto: ctx, entrada } = audio.abrirSaidaDeSessao();
    const grafo = criarGrafoComposicao({ contexto: ctx, destino: entrada, layerIds: ['a', 'b'] });
    const tap = audio.createRecordingTap();
    const destinoTap = entrada.conexoes.find((c) => c.tipo === 'tap');
    assert.ok(destinoTap);
    assert.ok(alcanca(grafo.entradaDaCamada('a'), destinoTap));
    tap.release();
    assert.ok(!entrada.conexoes.includes(destinoTap));
    grafo.descartar();
});

test('grafo com destino privado não toca o mestre compartilhado', () => {
    const { entrada } = audio.abrirSaidaDeSessao();
    const antes = [...entrada.conexoes];
    const privado = criarNo('privado');
    const grafo = criarGrafoComposicao({ contexto, destino: privado, layerIds: ['a'] });
    assert.ok(alcanca(grafo.entradaDaCamada('a'), privado));
    assert.ok(!alcanca(grafo.entradaDaCamada('a'), entrada));
    assert.deepEqual(entrada.conexoes, antes);
    grafo.descartar();
});

test('topologia, ganhos iniciais e erros claros', () => {
    const destino = criarNo('destino-x');
    const grafo = criarGrafoComposicao({ contexto, destino, layerIds: ['a'], ganhoComposicao: 0.5 });
    assert.equal(grafo.ganhoDaCamada('a').value, 0);
    assert.equal(grafo.ganhoComposicao.value, 0.5);
    grafo.definirGanhoComposicao(0.8);
    assert.equal(grafo.ganhoComposicao.value, 0.8);
    assert.throws(() => grafo.entradaDaCamada('x'), /desconhecida/);
    const buf = grafo.criarBuffer({ canais: [new Float32Array(4)], sampleRate: 1000, frames: 4 });
    assert.equal(buf.n, 4);
    grafo.descartar();
    assert.equal(grafo.descartado(), true);
    assert.throws(() => grafo.ganhoDaCamada('a'), /descartado/);
    assert.throws(() => grafo.criarBuffer({ canais: [], sampleRate: 1, frames: 1 }), /descartado/);
});

test('descartar preserva nós de outras faixas, o mestre e o contexto; duplo descarte é seguro', () => {
    const { entrada } = audio.abrirSaidaDeSessao();
    const outraFaixa = criarNo('faixa');
    outraFaixa.connect(entrada);
    entrada.connect(contexto.destination);
    const grafo = criarGrafoComposicao({ contexto, destino: entrada, layerIds: ['a'] });
    const antes = [...entrada.conexoes];
    grafo.descartar();
    grafo.descartar();
    assert.ok(outraFaixa.conexoes.includes(entrada));
    assert.deepEqual(entrada.conexoes, antes);
    assert.equal(fechado, 0);
});
