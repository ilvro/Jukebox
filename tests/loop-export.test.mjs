import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { planExtendedLoop, buildLoopFilterComplex } from '../loop-export.mjs';

const execFileAsync = promisify(execFile);

test('planExtendedLoop calculates repetitions and total duration for hard loop', () => {
    const plan = planExtendedLoop({
        audioDuration: 240,
        regionStart: 120,
        regionEnd: 180,
        targetDuration: 600,
        crossfade: 0,
        fadeOut: 4
    });

    assert.equal(plan.regionDuration, 60);
    assert.equal(plan.crossfade, 0);
    assert.equal(plan.repetitions, 10);
    assert.equal(plan.totalDuration, 600);
    assert.equal(plan.includeIntro, false);
    assert.equal(plan.fadeOut, 4);
    assert.equal(plan.format, 'mp3');
});

test('planExtendedLoop accounts for crossfade overlap and optional intro', () => {
    const plan = planExtendedLoop({
        audioDuration: 200,
        regionStart: 30,
        regionEnd: 90,
        includeIntro: true,
        introStart: 0,
        targetDuration: 600,
        crossfade: 2,
        fadeIn: 1,
        fadeOut: 5,
        format: 'mp4'
    });

    // intro = 30s, first loop = 60s, each additional loop adds 58s
    // 30 + 60 + 9 * 58 = 612s (repetitions = 10)
    assert.equal(plan.includeIntro, true);
    assert.equal(plan.introDuration, 30);
    assert.equal(plan.repetitions, 10);
    assert.equal(plan.totalDuration, 612);
    assert.equal(plan.fadeIn, 1);
    assert.equal(plan.fadeOut, 5);
    assert.equal(plan.format, 'mp4');
});

test('planExtendedLoop clamps crossfade to 40% of region duration', () => {
    const plan = planExtendedLoop({
        audioDuration: 60,
        regionStart: 10,
        regionEnd: 14,
        repetitions: 3,
        crossfade: 5
    });

    assert.equal(plan.crossfade, 1.6);
    // 4 + 2 * (4 - 1.6) = 8.8
    assert.equal(plan.totalDuration, 8.8);
});

test('planExtendedLoop rejects invalid or too-short regions', () => {
    assert.throws(() => planExtendedLoop({ regionStart: 10, regionEnd: 10 }), /Região de loop inválida/);
    assert.throws(() => planExtendedLoop({ regionStart: 10, regionEnd: 10.1 }), /ao menos 0,25/);
});

test('buildLoopFilterComplex executes cleanly in FFmpeg for hard, crossfade, and intro+crossfade loops', async () => {
    const tmpDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'jukebox-loop-test-'));
    const inputPath = path.join(tmpDir, 'tone.wav');

    try {
        // Generate a 12-second stereo 48kHz test wav
        await execFileAsync('ffmpeg', [
            '-hide_banner', '-loglevel', 'error', '-y',
            '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000:duration=12',
            '-ac', '2', inputPath
        ]);

        const cases = [
            {
                name: 'hard-loop',
                options: { audioDuration: 12, regionStart: 2, regionEnd: 6, repetitions: 3, crossfade: 0, fadeOut: 1 }
            },
            {
                name: 'crossfade-loop',
                options: { audioDuration: 12, regionStart: 2, regionEnd: 6, repetitions: 4, crossfade: 1, fadeOut: 1 }
            },
            {
                name: 'intro-crossfade-loop',
                options: {
                    audioDuration: 12,
                    regionStart: 3,
                    regionEnd: 7,
                    includeIntro: true,
                    introStart: 1,
                    repetitions: 3,
                    crossfade: 0.8,
                    fadeIn: 0.5,
                    fadeOut: 1
                }
            }
        ];

        for (const testCase of cases) {
            const plan = planExtendedLoop(testCase.options);
            const { filterComplex, audioOutLabel } = buildLoopFilterComplex(plan, 48000);
            const outPath = path.join(tmpDir, `${testCase.name}.mp3`);

            await execFileAsync('ffmpeg', [
                '-hide_banner', '-loglevel', 'error', '-y',
                '-i', inputPath,
                '-filter_complex', filterComplex,
                '-map', audioOutLabel,
                '-c:a', 'libmp3lame', '-b:a', '128k',
                outPath
            ]);

            const probe = await execFileAsync('ffprobe', [
                '-v', 'error', '-show_entries', 'format=duration',
                '-of', 'default=nw=1:nk=1', outPath
            ]);
            const actualDuration = Number(probe.stdout.trim());
            assert.ok(
                Math.abs(actualDuration - plan.totalDuration) < 0.25,
                `${testCase.name}: expected ~${plan.totalDuration}s, got ${actualDuration}s`
            );
        }
    } finally {
        await fs.promises.rm(tmpDir, { recursive: true, force: true });
    }
});
