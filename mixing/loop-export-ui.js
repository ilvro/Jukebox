import { planExtendedLoop } from '../loop-export.mjs';
import { formatTime } from '../playback-guards.mjs';

const DURATION_PRESETS = [
    { label: '1x (trecho)', mode: 'reps', value: 1 },
    { label: '5 min', mode: 'duration', value: 300 },
    { label: '10 min', mode: 'duration', value: 600 },
    { label: '12 min', mode: 'duration', value: 720 },
    { label: '15 min', mode: 'duration', value: 900 },
    { label: '30 min', mode: 'duration', value: 1800 }
];

const CROSSFADE_PRESETS = [
    { label: '0s (seco)', value: 0 },
    { label: '1s', value: 1 },
    { label: '2s (suave)', value: 2 }
];

function normalizeMarkersBefore(markers, limitSeconds) {
    return (Array.isArray(markers) ? markers : [])
        .map(marker => (typeof marker === 'number'
            ? { time: marker, text: '' }
            : { time: Number(marker?.time), text: String(marker?.text || '').trim() }))
        .filter(marker => Number.isFinite(marker.time) && marker.time > 0.2 && marker.time < limitSeconds - 0.2)
        .sort((a, b) => a.time - b.time);
}

export function promptExtendedLoopExport({
    songTitle = 'Faixa',
    audioDuration = 0,
    region,
    markers = [],
    defaultCrossfade = 0,
    onPreviewSeam = null
}) {
    return new Promise(resolve => {
        const previousModal = document.querySelector('.jukebox-confirm-overlay');
        previousModal?.remove();

        const regionStart = Number(region?.start) || 0;
        const regionEnd = Number(region?.end) || 0;
        const regionDuration = Math.max(0.25, regionEnd - regionStart);
        const maxCrossfade = Math.min(5, Math.round(regionDuration * 0.4 * 10) / 10);

        const state = {
            title: `${songTitle} (Estendido - Loop)`,
            mode: 'duration',
            targetDuration: 720, // 12 min default (Fungi Link sweet spot)
            repetitions: 1,
            crossfade: Math.min(maxCrossfade, Number(defaultCrossfade) || 0),
            includeIntro: false,
            introStart: 0,
            fadeIn: 0,
            fadeOut: 4,
            format: 'mp3'
        };

        const overlay = document.createElement('div');
        overlay.className = 'jukebox-confirm-overlay';
        overlay.setAttribute('role', 'presentation');

        const dialog = document.createElement('div');
        dialog.className = 'jukebox-confirm-dialog jukebox-loop-export-dialog mc-dialogo';
        dialog.setAttribute('role', 'dialog');
        dialog.setAttribute('aria-modal', 'true');
        dialog.setAttribute('aria-labelledby', 'export-loop-title');

        const header = document.createElement('header');
        header.className = 'mc-dialogo__cab';

        const heading = document.createElement('h2');
        heading.id = 'export-loop-title';
        heading.className = 'mc-dialogo__titulo';
        heading.textContent = 'Exportar loop estendido';

        const closeBtn = document.createElement('button');
        closeBtn.type = 'button';
        closeBtn.className = 'mc-dialogo__fechar';
        closeBtn.textContent = '×';
        closeBtn.setAttribute('aria-label', 'Fechar');
        header.append(heading, closeBtn);

        const body = document.createElement('div');
        body.className = 'mc-dialogo__corpo mc-rolagem';

        const subtitle = document.createElement('p');
        subtitle.className = 'jukebox-loop-export-subtitle';
        subtitle.textContent = `Região ${formatTime(regionStart)} → ${formatTime(regionEnd)} (${formatTime(regionDuration)})`;

        // Title field
        const titleField = document.createElement('div');
        titleField.className = 'jukebox-loop-export-field';
        const titleLabel = document.createElement('label');
        titleLabel.htmlFor = 'loop-export-title-input';
        titleLabel.textContent = 'Nome do arquivo de saída';
        const titleInput = document.createElement('input');
        titleInput.id = 'loop-export-title-input';
        titleInput.type = 'text';
        titleInput.className = 'jukebox-loop-export-input mc-campo';
        titleInput.value = state.title;
        titleInput.addEventListener('input', () => {
            state.title = titleInput.value;
        });
        titleField.append(titleLabel, titleInput);

        // Target duration field
        const durationField = document.createElement('div');
        durationField.className = 'jukebox-loop-export-field';
        const durationLabel = document.createElement('div');
        durationLabel.className = 'jukebox-loop-export-label';
        durationLabel.innerHTML = '<span>Duração desejada</span>';
        const durationChips = document.createElement('div');
        durationChips.className = 'jukebox-loop-export-chips';

        const customMinutesInput = document.createElement('input');
        customMinutesInput.type = 'number';
        customMinutesInput.min = '1';
        customMinutesInput.max = '60';
        customMinutesInput.step = '1';
        customMinutesInput.value = String(Math.round(state.targetDuration / 60));
        customMinutesInput.className = 'jukebox-loop-export-input mc-campo jukebox-loop-export-custom-min';
        customMinutesInput.title = 'Duração própria, em minutos';
        customMinutesInput.setAttribute('aria-label', 'Duração própria, em minutos');

        const durationPresetButtons = DURATION_PRESETS.map(preset => {
            const btn = document.createElement('button');
            btn.type = 'button';
            btn.className = 'jukebox-loop-export-chip';
            btn.textContent = preset.label;
            btn.addEventListener('click', () => {
                state.mode = preset.mode;
                if (preset.mode === 'reps') {
                    state.repetitions = preset.value;
                    if (state.fadeOut === 4) {
                        state.fadeOut = 0;
                        fadeOutInput.value = '0';
                    }
                } else {
                    state.targetDuration = preset.value;
                    customMinutesInput.value = String(Math.round(preset.value / 60));
                    if (state.fadeOut === 0) {
                        state.fadeOut = 4;
                        fadeOutInput.value = '4';
                    }
                }
                syncUI();
            });
            durationChips.appendChild(btn);
            return { preset, btn };
        });

        customMinutesInput.addEventListener('input', () => {
            const mins = Number(customMinutesInput.value);
            if (Number.isFinite(mins) && mins > 0) {
                state.mode = 'duration';
                state.targetDuration = Math.min(3600, Math.max(10, mins * 60));
                syncUI();
            }
        });
        durationChips.appendChild(customMinutesInput);
        durationField.append(durationLabel, durationChips);

        // Crossfade field
        const crossfadeField = document.createElement('div');
        crossfadeField.className = 'jukebox-loop-export-field';
        const crossfadeLabel = document.createElement('div');
        crossfadeLabel.className = 'jukebox-loop-export-label';
        const crossfadeTitle = document.createElement('span');
        crossfadeTitle.textContent = 'Fusão da emenda do loop';
        const crossfadeReadout = document.createElement('span');
        crossfadeLabel.append(crossfadeTitle, crossfadeReadout);

        const crossfadeSlider = document.createElement('input');
        crossfadeSlider.type = 'range';
        crossfadeSlider.min = '0';
        crossfadeSlider.max = String(maxCrossfade);
        crossfadeSlider.step = '0.1';
        crossfadeSlider.value = String(state.crossfade);
        crossfadeSlider.className = 'filter-slider';
        crossfadeSlider.addEventListener('input', () => {
            state.crossfade = Number(crossfadeSlider.value) || 0;
            syncUI();
        });

        const crossfadeChips = document.createElement('div');
        crossfadeChips.className = 'jukebox-loop-export-chips';
        const crossfadePresetButtons = CROSSFADE_PRESETS.map(preset => {
            const btn = document.createElement('button');
            btn.type = 'button';
            btn.className = 'jukebox-loop-export-chip';
            btn.textContent = preset.label;
            btn.disabled = preset.value > maxCrossfade;
            btn.addEventListener('click', () => {
                state.crossfade = Math.min(maxCrossfade, preset.value);
                crossfadeSlider.value = String(state.crossfade);
                syncUI();
            });
            crossfadeChips.appendChild(btn);
            return { preset, btn };
        });
        crossfadeField.append(crossfadeLabel, crossfadeSlider, crossfadeChips);

        // Intro option
        const introField = document.createElement('div');
        introField.className = 'jukebox-loop-export-field';
        const introCheckboxLabel = document.createElement('label');
        introCheckboxLabel.className = 'jukebox-loop-export-checkbox';
        const introCheckbox = document.createElement('input');
        introCheckbox.type = 'checkbox';
        introCheckbox.disabled = regionStart <= 0.2;
        const introText = document.createElement('span');
        introText.textContent = regionStart <= 0.2
            ? 'Incluir a introdução antes do loop (a região já começa em 0:00)'
            : 'Incluir a introdução antes de entrar no loop';
        introCheckboxLabel.append(introCheckbox, introText);

        const introSelect = document.createElement('select');
        introSelect.className = 'jukebox-loop-export-select';
        introSelect.hidden = true;
        const startOpt = document.createElement('option');
        startOpt.value = '0';
        startOpt.textContent = `Do início da faixa (0:00 → ${formatTime(regionStart)})`;
        introSelect.appendChild(startOpt);

        normalizeMarkersBefore(markers, regionStart).forEach(marker => {
            const opt = document.createElement('option');
            opt.value = String(marker.time);
            const label = marker.text ? `${marker.text} (${formatTime(marker.time)})` : `Marcador em ${formatTime(marker.time)}`;
            opt.textContent = `De ${label}`;
            introSelect.appendChild(opt);
        });

        introCheckbox.addEventListener('change', () => {
            state.includeIntro = introCheckbox.checked;
            introSelect.hidden = !state.includeIntro;
            syncUI();
        });
        introSelect.addEventListener('change', () => {
            state.introStart = Number(introSelect.value) || 0;
            syncUI();
        });
        introField.append(introCheckboxLabel, introSelect);

        // Fade In / Fade Out row
        const fadesRow = document.createElement('div');
        fadesRow.className = 'jukebox-loop-export-row';

        const fadeInField = document.createElement('div');
        fadeInField.className = 'jukebox-loop-export-field';
        const fadeInLabel = document.createElement('label');
        fadeInLabel.htmlFor = 'loop-export-fadein';
        fadeInLabel.textContent = 'Esmaecer entrada (s)';
        const fadeInInput = document.createElement('input');
        fadeInInput.id = 'loop-export-fadein';
        fadeInInput.type = 'number';
        fadeInInput.min = '0';
        fadeInInput.max = '15';
        fadeInInput.step = '0.5';
        fadeInInput.value = String(state.fadeIn);
        fadeInInput.className = 'jukebox-loop-export-input mc-campo';
        fadeInInput.addEventListener('input', () => {
            state.fadeIn = Math.max(0, Number(fadeInInput.value) || 0);
            syncUI();
        });
        fadeInField.append(fadeInLabel, fadeInInput);

        const fadeOutField = document.createElement('div');
        fadeOutField.className = 'jukebox-loop-export-field';
        const fadeOutLabel = document.createElement('label');
        fadeOutLabel.htmlFor = 'loop-export-fadeout';
        fadeOutLabel.textContent = 'Esmaecer saída (s)';
        const fadeOutInput = document.createElement('input');
        fadeOutInput.id = 'loop-export-fadeout';
        fadeOutInput.type = 'number';
        fadeOutInput.min = '0';
        fadeOutInput.max = '20';
        fadeOutInput.step = '0.5';
        fadeOutInput.value = String(state.fadeOut);
        fadeOutInput.className = 'jukebox-loop-export-input mc-campo';
        fadeOutInput.addEventListener('input', () => {
            state.fadeOut = Math.max(0, Number(fadeOutInput.value) || 0);
            syncUI();
        });
        fadeOutField.append(fadeOutLabel, fadeOutInput);

        fadesRow.append(fadeInField, fadeOutField);

        // Format toggle
        const formatField = document.createElement('div');
        formatField.className = 'jukebox-loop-export-field';
        const formatLabel = document.createElement('div');
        formatLabel.className = 'jukebox-loop-export-label';
        formatLabel.textContent = 'Formato';
        const formatChips = document.createElement('div');
        formatChips.className = 'jukebox-loop-export-chips';

        const formatButtons = [
            { value: 'mp3', label: 'MP3 (áudio · Discord / Jukebox)' },
            { value: 'mp4', label: 'MP4 (vídeo + capa · YouTube)' }
        ].map(fmt => {
            const btn = document.createElement('button');
            btn.type = 'button';
            btn.className = 'jukebox-loop-export-chip';
            btn.textContent = fmt.label;
            btn.addEventListener('click', () => {
                state.format = fmt.value;
                syncUI();
            });
            formatChips.appendChild(btn);
            return { fmt, btn };
        });
        formatField.append(formatLabel, formatChips);

        // Live summary bar
        const summary = document.createElement('div');
        summary.className = 'jukebox-loop-export-summary';
        const summaryLeft = document.createElement('span');
        const summaryRight = document.createElement('strong');
        summary.append(summaryLeft, summaryRight);

        // Footer actions
        const actions = document.createElement('div');
        actions.className = 'jukebox-confirm-actions jukebox-loop-export-actions mc-dialogo__acoes';

        const previewBtn = document.createElement('button');
        previewBtn.type = 'button';
        previewBtn.className = 'mc-botao-leve';
        previewBtn.textContent = 'Ouvir a emenda';
        if (typeof onPreviewSeam === 'function') {
            previewBtn.addEventListener('click', () => {
                onPreviewSeam(state.crossfade > 0.05);
            });
        } else {
            previewBtn.hidden = true;
        }

        const rightActions = document.createElement('div');
        rightActions.className = 'jukebox-loop-export-actions-right';

        const cancelButton = document.createElement('button');
        cancelButton.type = 'button';
        cancelButton.className = 'jukebox-confirm-cancel mc-botao-leve';
        cancelButton.textContent = 'Cancelar';

        const exportButton = document.createElement('button');
        exportButton.type = 'button';
        exportButton.className = 'jukebox-confirm-primary mc-botao mc-botao--cheio';
        exportButton.textContent = 'Exportar';

        rightActions.append(cancelButton, exportButton);
        actions.append(previewBtn, rightActions);

        const buildOptions = () => ({
            audioDuration,
            regionStart,
            regionEnd,
            includeIntro: state.includeIntro,
            introStart: state.introStart,
            crossfade: state.crossfade,
            fadeIn: state.fadeIn,
            fadeOut: state.fadeOut,
            format: state.format,
            ...(state.mode === 'reps'
                ? { repetitions: state.repetitions }
                : { targetDuration: state.targetDuration })
        });

        const syncUI = () => {
            durationPresetButtons.forEach(({ preset, btn }) => {
                const isActive = preset.mode === state.mode && (
                    preset.mode === 'reps'
                        ? preset.value === state.repetitions
                        : preset.value === state.targetDuration
                );
                btn.classList.toggle('active', isActive);
            });

            crossfadeReadout.textContent = state.crossfade <= 0.01
                ? '0s (corte seco)'
                : `${state.crossfade.toFixed(1)}s`;
            crossfadePresetButtons.forEach(({ preset, btn }) => {
                btn.classList.toggle('active', Math.abs(preset.value - state.crossfade) < 0.05);
            });

            formatButtons.forEach(({ fmt, btn }) => {
                btn.classList.toggle('active', fmt.value === state.format);
            });

            try {
                const plan = planExtendedLoop(buildOptions());
                const parts = [];
                if (plan.includeIntro) parts.push(`Introdução ${formatTime(plan.introDuration)}`);
                parts.push(`${plan.repetitions} ${plan.repetitions === 1 ? 'passada' : 'loops'}`);
                if (plan.crossfade > 0 && plan.repetitions > 1) {
                    parts.push(`${plan.crossfade.toFixed(1)}s de fusão`);
                }
                summaryLeft.textContent = parts.join(' · ');
                summaryRight.textContent = `Total ${formatTime(plan.totalDuration)} (.${plan.format})`;
                exportButton.disabled = false;
            } catch (error) {
                summaryLeft.textContent = error.message || 'Configurações inválidas';
                summaryRight.textContent = '';
                exportButton.disabled = true;
            }
        };

        let settled = false;
        const finish = result => {
            if (settled) return;
            settled = true;
            document.removeEventListener('keydown', handleKeydown);
            overlay.classList.remove('visible');
            overlay.addEventListener('transitionend', () => overlay.remove(), { once: true });
            setTimeout(() => overlay.remove(), 250);
            resolve(result);
        };
        const handleKeydown = event => {
            if (event.key === 'Escape') finish(null);
        };

        closeBtn.addEventListener('click', () => finish(null));
        cancelButton.addEventListener('click', () => finish(null));
        exportButton.addEventListener('click', () => {
            finish({
                title: (state.title || `${songTitle} (Estendido - Loop)`).trim(),
                options: buildOptions()
            });
        });
        overlay.addEventListener('mousedown', event => {
            if (event.target === overlay) finish(null);
        });
        dialog.addEventListener('mousedown', event => event.stopPropagation());
        document.addEventListener('keydown', handleKeydown);

        body.append(
            subtitle,
            titleField,
            durationField,
            crossfadeField,
            introField,
            fadesRow,
            formatField,
            summary,
            actions
        );
        dialog.append(header, body);
        overlay.appendChild(dialog);
        document.body.appendChild(overlay);
        syncUI();

        requestAnimationFrame(() => {
            overlay.classList.add('visible');
            titleInput.focus();
            titleInput.select();
        });
    });
}

async function resolveCoverBlob(state) {
    if (state?.thumbnailFile instanceof Blob) return state.thumbnailFile;
    const url = state?.thumbnailStaticUrl || state?.element?.querySelector('img')?.src;
    if (!url) return null;
    try {
        const res = await fetch(url);
        if (!res.ok) return null;
        return await res.blob();
    } catch {
        return null;
    }
}

export async function exportExtendedLoopViaServer({
    apiUrl,
    audioUrl,
    sourceFile,
    songState,
    title,
    options,
    onStatus
}) {
    onStatus?.('Verificando o servidor FFmpeg local…');
    try {
        const statusResponse = await fetch(`${apiUrl}/edit/audio/status`);
        if (!statusResponse.ok) throw new Error('O serviço de edição de áudio não está disponível');
        const status = await statusResponse.json();
        if (!status.loopExportVersion || status.loopExportVersion < 1) {
            throw new Error('O servidor precisa ser reiniciado');
        }
    } catch {
        throw new Error(
            'Exportar o loop estendido exige o servidor local do Jukebox atualizado. Reinicie com "node server.js" e tente de novo.'
        );
    }

    const serverResultPrefix = `${apiUrl}/edit/audio/result/`;
    const isExistingServerResult = typeof audioUrl === 'string' && audioUrl.startsWith(serverResultPrefix);
    let sourceBlob = null;
    let sourceResult = '';

    if (isExistingServerResult) {
        sourceResult = decodeURIComponent(new URL(audioUrl).pathname.split('/').pop());
    } else if (sourceFile instanceof Blob) {
        sourceBlob = sourceFile;
    } else if (audioUrl) {
        onStatus?.('Carregando o áudio de origem…');
        const audioRes = await fetch(audioUrl);
        if (!audioRes.ok) throw new Error('Não foi possível ler o áudio de origem para exportar.');
        sourceBlob = await audioRes.blob();
    } else {
        throw new Error('O arquivo de áudio de origem não está disponível.');
    }

    let coverToken = '';
    if (options.format === 'mp4') {
        onStatus?.('Enviando a capa para o MP4…');
        const coverBlob = await resolveCoverBlob(songState);
        if (coverBlob) {
            const coverRes = await fetch(`${apiUrl}/edit/audio/upload-cover`, {
                method: 'POST',
                headers: { 'Content-Type': coverBlob.type || 'image/jpeg' },
                body: coverBlob
            });
            if (coverRes.ok) {
                const coverData = await coverRes.json();
                coverToken = coverData.coverToken || '';
            }
        }
    }

    onStatus?.(
        options.format === 'mp4'
            ? 'Renderizando o vídeo MP4 estendido com o FFmpeg…'
            : 'Renderizando o loop MP3 estendido com o FFmpeg…'
    );

    let response;
    try {
        response = await fetch(`${apiUrl}/edit/audio/export-loop`, {
            method: 'POST',
            headers: {
                'Content-Type': sourceBlob?.type || 'application/octet-stream',
                'X-Loop-Options': encodeURIComponent(JSON.stringify(options)),
                'X-Export-Title': encodeURIComponent(title || 'extended-loop'),
                ...(sourceResult ? { 'X-Source-Result': sourceResult } : {}),
                ...(coverToken ? { 'X-Cover-Token': coverToken } : {})
            },
            body: sourceBlob || new Blob([])
        });
    } catch {
        throw new Error(
            'A exportação local com FFmpeg foi interrompida. Confirme que o servidor do Jukebox continua rodando e tente de novo.'
        );
    }

    if (!response.ok) {
        const message = await response.text();
        throw new Error(message || `A exportação do loop com FFmpeg falhou (${response.status})`);
    }

    const result = await response.json();
    if (!result.url) throw new Error('O FFmpeg não devolveu o endereço do arquivo exportado.');

    onStatus?.('Iniciando o download…');
    const link = document.createElement('a');
    link.href = result.url;
    link.download = result.filename || `${title || 'extended-loop'}.${options.format || 'mp3'}`;
    document.body.appendChild(link);
    link.click();
    link.remove();

    return result;
}
