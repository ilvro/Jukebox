import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { clearSongStateRegistryForTests } from '../song-state.mjs';
import {
    DEFAULT_MARKER_COLOR,
    MAX_MARKER_SNAP_TOLERANCE,
    MARKER_HIT_RADIUS_PX,
    getMarkerTolerance,
    findClosestMarker,
    snapToMarker,
    addMarker,
    removeMarker,
    getMarkers,
    setMarkers,
    markerLabelKey,
    normalizeMarkerEvent,
    getMarkerEvent,
    setMarkerEvent,
    findMarkerAtTime,
    wouldCreateMarkerEventCycle,
    getMarkerDisplayName,
    isValidMarkerColor,
    lightenMarkerColor,
    darkenRegionColor,
    hexToHsl,
    hslToHex
} from '../mixing/marcadores.mjs';

beforeEach(() => {
    clearSongStateRegistryForTests();
});

test('getMarkerTolerance calcula tolerância proporcional à largura e limita ao máximo', () => {
    const element = { getBoundingClientRect: () => ({ width: 500 }) };
    assert.equal(getMarkerTolerance(100, element), (100 / 500) * MARKER_HIT_RADIUS_PX);
    assert.equal(getMarkerTolerance(100, element, 12), (100 / 500) * 12);
    // Acima de MAX_MARKER_SNAP_TOLERANCE (2.5) é limitado
    assert.equal(getMarkerTolerance(1000, element), MAX_MARKER_SNAP_TOLERANCE);
    // Fallback com clientWidth quando getBoundingClientRect não tem largura
    assert.equal(getMarkerTolerance(100, { clientWidth: 200, getBoundingClientRect: () => ({ width: 0 }) }, 4), 2);
    // Duração ou largura inválidas retornam MAX_MARKER_SNAP_TOLERANCE
    assert.equal(getMarkerTolerance(0, element), MAX_MARKER_SNAP_TOLERANCE);
    assert.equal(getMarkerTolerance(Number.NaN, element), MAX_MARKER_SNAP_TOLERANCE);
    assert.equal(getMarkerTolerance(100, null), MAX_MARKER_SNAP_TOLERANCE);
    assert.equal(getMarkerTolerance(100, { clientWidth: 0 }), MAX_MARKER_SNAP_TOLERANCE);
});

test('addMarker, removeMarker, findClosestMarker, snapToMarker e findMarkerAtTime gerenciam encaixe e remoção', () => {
    assert.equal(addMarker('s1', 30), true);
    assert.equal(addMarker('s1', 10), true);
    // Duplicado dentro de MARKER_TIME_EPSILON não é adicionado
    assert.equal(addMarker('s1', 10.0005), false);
    assert.deepEqual(getMarkers('s1'), [10, 30]);

    assert.equal(findClosestMarker('s1', 10.4, 0.5), 10);
    assert.equal(findClosestMarker('s1', 11.0, 0.5), null);
    assert.equal(snapToMarker('s1', 29.7, 0.5), 30);
    assert.equal(snapToMarker('s1', 20.0, 0.5), 20.0);

    assert.equal(findMarkerAtTime('s1', 10.0004), 10);
    assert.equal(findMarkerAtTime('s1', 15), null);
    assert.equal(findMarkerAtTime('s1', 'invalido'), null);

    // Remoção limpa também saltos que apontavam para o marcador removido
    setMarkerEvent('s1', 10, { type: 'jump', targetTime: 30 });
    assert.ok(getMarkerEvent('s1', 10));
    assert.equal(removeMarker('s1', 30), true);
    assert.equal(getMarkerEvent('s1', 10), null);
    assert.deepEqual(getMarkers('s1'), [10]);
    assert.equal(removeMarker('s1', 99), false);
    assert.equal(removeMarker('inexistente', 10), false);
});

test('getMarkers, setMarkers e getMarkerDisplayName preservam formato de presets e ordenação', () => {
    setMarkers('s1', [
        45,
        { time: 12.5, text: 'Refrão', color: '#AA11BB', event: { type: 'fadeOut', enabled: false, once: false } },
        { time: 'invalido' }
    ]);

    assert.deepEqual(getMarkers('s1'), [
        {
            time: 12.5,
            text: 'Refrão',
            color: '#aa11bb',
            event: { type: 'fadeOut', enabled: false, once: false }
        },
        45
    ]);

    assert.equal(markerLabelKey(12.5), '12.500');
    assert.equal(getMarkerDisplayName('s1', 12.5), 'Refrão (00:12)');
    assert.equal(getMarkerDisplayName('s1', 65), '01:05');
});

test('normalizeMarkerEvent, getMarkerEvent e setMarkerEvent validam tipos e alvos', () => {
    assert.equal(normalizeMarkerEvent(null), null);
    assert.equal(normalizeMarkerEvent({ type: 'desconhecido' }), null);
    assert.deepEqual(normalizeMarkerEvent({ type: 'stop' }), {
        type: 'stop',
        enabled: true,
        once: true
    });
    assert.deepEqual(normalizeMarkerEvent({ type: 'fadeOut', enabled: false, once: false }), {
        type: 'fadeOut',
        enabled: false,
        once: false
    });
    // Eventos de salto exigem targetTime finito
    assert.equal(normalizeMarkerEvent({ type: 'jump', targetTime: Number.NaN }), null);
    assert.deepEqual(normalizeMarkerEvent({ type: 'smoothJump', targetTime: '24.5' }), {
        type: 'smoothJump',
        enabled: true,
        once: true,
        targetTime: 24.5
    });

    setMarkerEvent('s1', 5, { type: 'jump', targetTime: 20 });
    assert.deepEqual(getMarkerEvent('s1', 5), {
        type: 'jump',
        enabled: true,
        once: true,
        targetTime: 20
    });
    setMarkerEvent('s1', 5, null);
    assert.equal(getMarkerEvent('s1', 5), null);
});

test('wouldCreateMarkerEventCycle detecta auto-ciclo, ciclo indireto e ignora eventos desativados', () => {
    setMarkers('s1', [10, 20, 30]);

    // Auto-salto
    assert.equal(wouldCreateMarkerEventCycle('s1', 10, 10), true);

    // Cadeia 20 -> 30 (sem ciclo se 10 -> 20)
    setMarkerEvent('s1', 20, { type: 'jump', targetTime: 30 });
    assert.equal(wouldCreateMarkerEventCycle('s1', 10, 20), false);

    // Fechando o ciclo: 30 -> 10 faz 10 -> 20 -> 30 -> 10
    setMarkerEvent('s1', 30, { type: 'smoothJump', targetTime: 10 });
    assert.equal(wouldCreateMarkerEventCycle('s1', 10, 20), true);

    // Evento desativado no meio quebra o ciclo
    setMarkerEvent('s1', 20, { type: 'jump', targetTime: 30, enabled: false });
    assert.equal(wouldCreateMarkerEventCycle('s1', 10, 20), false);

    // Ciclo pré-existente no alvo (20 <-> 30) também acusa ciclo
    setMarkerEvent('s1', 20, { type: 'jump', targetTime: 30, enabled: true });
    setMarkerEvent('s1', 30, { type: 'jump', targetTime: 20, enabled: true });
    assert.equal(wouldCreateMarkerEventCycle('s1', 10, 20), true);
});

test('funções de cor validam hex, clareiam, escurecem e convertem hex <-> hsl', () => {
    assert.equal(isValidMarkerColor('#ffaa00'), true);
    assert.equal(isValidMarkerColor('#FFAA00'), true);
    assert.equal(isValidMarkerColor('#fff'), false);
    assert.equal(isValidMarkerColor('red'), false);
    assert.equal(isValidMarkerColor(null), false);

    assert.equal(lightenMarkerColor('#000000', 0.5), '#808080');
    assert.equal(lightenMarkerColor('invalido', 0), DEFAULT_MARKER_COLOR);
    assert.equal(darkenRegionColor('#ffffff', 0.5), '#808080');
    assert.equal(darkenRegionColor('invalido', 0), '#4a9eff');

    assert.deepEqual(hexToHsl('#ff0000'), { h: 0, s: 100, l: 50 });
    assert.deepEqual(hexToHsl('#00ff00'), { h: 120, s: 100, l: 50 });
    assert.deepEqual(hexToHsl('#0000ff'), { h: 240, s: 100, l: 50 });
    assert.deepEqual(hexToHsl('#808080'), { h: 0, s: 0, l: 50 });

    assert.equal(hslToHex(0, 100, 50), '#ff0000');
    assert.equal(hslToHex(120, 100, 50), '#00ff00');
    assert.equal(hslToHex(240, 100, 50), '#0000ff');
    assert.equal(hslToHex(-60, 100, 50), '#ff00ff');

    const roundTrip = hexToHsl('#336699');
    assert.equal(hslToHex(roundTrip.h, roundTrip.s, roundTrip.l), '#336699');
});
