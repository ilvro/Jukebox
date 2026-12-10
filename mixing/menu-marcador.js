// @ts-check
import { setupAudioEffects } from './index.js';
import {
    DEFAULT_MARKER_COLOR,
    MARKER_JUMP_EVENT_TYPES,
    MARKER_TIME_EPSILON,
    findMarkerAtTime,
    getMarkerDisplayName,
    getMarkerEvent,
    hexToHsl,
    hslToHex,
    isValidMarkerColor,
    markerLabelKey,
    setMarkerEvent,
    wouldCreateMarkerEventCycle
} from './marcadores.mjs';
import { loadDecodedAudioBuffer } from './effects/playback-effects.js';
import { clearStaleLoopRegionsForTarget, performSmoothSkip } from './smooth-skip.js';
import { updateWaveformProgress } from './waveform.js';
import { formatTime as formatSafeTime } from '../playback-guards.mjs';
import { getFadeDuration } from '../settings.js';
import {
    songMarkerColorsView as songMarkerColors,
    songMarkerLabelsView as songMarkerLabels,
    songMarkersView as songMarkers
} from '../song-state.mjs';

/**
 * @typedef {HTMLElement & { _destroyMarkerMenu?: () => void }} MarkerMenuElement
 * @typedef {HTMLElement & { _syncRegionAudioEffects?: (force?: boolean) => void }} MarkerProgressBar
 * @typedef {HTMLDivElement & { value: string, closeDropdown?: () => void }} MarkerEventDropdown
 * @typedef {HTMLCanvasElement & { waveformData?: { average: number, peak: number }[] }} WaveformCanvas
 *
 * @typedef {{
 *   audioEditApiUrl: string,
 *   longAudioServerEditDuration: number,
 *   ensureSharedAudioContext: () => AudioContext,
 *   encodeMp3: (audioBuffer: AudioBuffer) => Blob,
 *   activeSmoothSkips: WeakSet<HTMLAudioElement>,
 *   smoothSkipSecundarios: Map<HTMLAudioElement, unknown>,
 *   mixMudou: (motivo: string, songId?: string | null) => void
 * }} MenuMarcadorContext
 */

/**
 * @param {MenuMarcadorContext} ctx
 */
export function criarMenuMarcador(ctx) {
    /**
     * @param {number} selectedDuration
     * @param {(seconds: number) => string} formatTime
     * @returns {Promise<boolean>}
     */
    function confirmRegionDeletion(selectedDuration, formatTime) {
        return new Promise(resolve => {
            const previousModal = document.querySelector('.jukebox-confirm-overlay');
            previousModal?.remove();

            const overlay = document.createElement('div');
            overlay.className = 'jukebox-confirm-overlay';
            overlay.setAttribute('role', 'presentation');

            const dialog = document.createElement('div');
            dialog.className = 'jukebox-confirm-dialog mc-dialogo';
            dialog.setAttribute('role', 'alertdialog');
            dialog.setAttribute('aria-modal', 'true');
            dialog.setAttribute('aria-labelledby', 'delete-region-title');
            dialog.setAttribute('aria-describedby', 'delete-region-description');

            const header = document.createElement('header');
            header.className = 'mc-dialogo__cab';

            const title = document.createElement('h2');
            title.id = 'delete-region-title';
            title.className = 'mc-dialogo__titulo';
            title.textContent = 'Excluir a região selecionada?';

            const closeBtn = document.createElement('button');
            closeBtn.type = 'button';
            closeBtn.className = 'mc-dialogo__fechar';
            closeBtn.textContent = '×';
            closeBtn.setAttribute('aria-label', 'Fechar');
            header.append(title, closeBtn);

            const body = document.createElement('div');
            body.className = 'mc-dialogo__corpo';

            const description = document.createElement('p');
            description.id = 'delete-region-description';
            description.className = 'mc-dialogo__texto';
            description.textContent =
                `Isto remove ${formatTime(selectedDuration)} da música e une o áudio de antes e de depois. ` +
                'Não dá para desfazer dentro do Jukebox, e músicas longas podem demorar para processar.';

            const actions = document.createElement('div');
            actions.className = 'jukebox-confirm-actions mc-dialogo__acoes';

            const cancelButton = document.createElement('button');
            cancelButton.type = 'button';
            cancelButton.className = 'jukebox-confirm-cancel mc-botao-leve';
            cancelButton.textContent = 'Cancelar';

            const deleteButton = document.createElement('button');
            deleteButton.type = 'button';
            deleteButton.className = 'jukebox-confirm-delete mc-botao mc-botao--perigo';
            deleteButton.textContent = 'Excluir região';

            let settled = false;
            /** @param {boolean} confirmed */
            const finish = confirmed => {
                if (settled) return;
                settled = true;
                document.removeEventListener('keydown', handleKeydown);
                overlay.classList.remove('visible');
                overlay.addEventListener('transitionend', () => overlay.remove(), { once: true });
                setTimeout(() => overlay.remove(), 250);
                resolve(confirmed);
            };
            /** @param {KeyboardEvent} event */
            const handleKeydown = event => {
                if (event.key === 'Escape') finish(false);
            };

            closeBtn.addEventListener('click', () => finish(false));
            cancelButton.addEventListener('click', () => finish(false));
            deleteButton.addEventListener('click', () => finish(true));
            overlay.addEventListener('mousedown', event => {
                if (event.target === overlay) finish(false);
            });
            dialog.addEventListener('mousedown', event => event.stopPropagation());
            document.addEventListener('keydown', handleKeydown);

            actions.append(cancelButton, deleteButton);
            body.append(description, actions);
            dialog.append(header, body);
            overlay.appendChild(dialog);
            document.body.appendChild(overlay);
            requestAnimationFrame(() => {
                overlay.classList.add('visible');
                cancelButton.focus();
            });
        });
    }

    /**
     * @param {string} audioUrl
     * @param {number} startTime
     * @param {number} endTime
     * @param {number} duration
     * @param {((message: string) => void)=} onStatus
     * @param {Blob | null=} sourceFile
     */
    async function encodeAudioWithoutRegionViaServer(audioUrl, startTime, endTime, duration, onStatus, sourceFile) {
        onStatus?.('Verificando o servidor FFmpeg local…');
        try {
            const statusResponse = await fetch(`${ctx.audioEditApiUrl}/edit/audio/status`);
            if (!statusResponse.ok) throw new Error('O serviço de edição de áudio não está disponível');
            const status = await statusResponse.json();
            if (status.editVersion !== 3) throw new Error('O servidor de edição de áudio está desatualizado');
        } catch (error) {
            throw new Error(
                'Editar áudio longo exige o servidor local do Jukebox atualizado. Reinicie com "node server.js" e tente de novo.'
            );
        }

        const serverResultPrefix = `${ctx.audioEditApiUrl}/edit/audio/result/`;
        const isExistingServerResult = audioUrl.startsWith(serverResultPrefix);
        let sourceBlob = null;
        let sourceResult = '';
        if (isExistingServerResult) {
            sourceResult = decodeURIComponent(new URL(audioUrl).pathname.split('/').pop() || '');
        } else {
            onStatus?.('Preparando o áudio longo para o FFmpeg…');
            if (!(sourceFile instanceof Blob)) {
                throw new Error('O arquivo de áudio original não está disponível. Recarregue o preset e tente de novo.');
            }
            // A File/Blob request body is streamed from its backing storage. Do
            // not fetch(blobUrl).blob() here: that can duplicate a multi-hour
            // file inside the renderer before the upload even begins.
            sourceBlob = sourceFile;
        }

        onStatus?.('Copiando e editando o áudio longo em disco com o FFmpeg…');
        let response;
        try {
            response = await fetch(`${ctx.audioEditApiUrl}/edit/audio/delete-region`, {
                method: 'POST',
                headers: {
                    'Content-Type': sourceBlob?.type || 'application/octet-stream',
                    'X-Edit-Start': String(startTime),
                    'X-Edit-End': String(endTime),
                    'X-Audio-Duration': String(duration),
                    ...(sourceResult ? { 'X-Source-Result': sourceResult } : {})
                },
                body: sourceBlob || new Blob([])
            });
        } catch (error) {
            throw new Error(
                'A edição local com FFmpeg foi interrompida. Confirme que o servidor do Jukebox continua rodando e tente de novo.'
            );
        }

        if (!response.ok) {
            const message = await response.text();
            throw new Error(message || `A edição com FFmpeg falhou (${response.status})`);
        }

        onStatus?.('Carregando o áudio editado…');
        const result = await response.json();
        if (!result.url) throw new Error('O FFmpeg não devolveu o endereço do áudio editado.');

        const start = Math.max(0, Math.min(startTime, duration));
        const end = Math.max(start, Math.min(endTime, duration));
        return {
            audioUrl: result.url,
            duration: Number(result.duration) || Math.max(0, duration - (end - start)),
            removedDuration: end - start,
            start,
            end
        };
    }

    /**
     * @param {string} audioUrl
     * @param {number} startTime
     * @param {number} endTime
     * @param {((message: string) => void)=} onStatus
     * @param {number=} sourceDuration
     * @param {Blob | null=} sourceFile
     */
    async function encodeAudioWithoutRegion(audioUrl, startTime, endTime, onStatus, sourceDuration, sourceFile) {
        if (Number.isFinite(sourceDuration) && /** @type {number} */ (sourceDuration) > ctx.longAudioServerEditDuration) {
            return encodeAudioWithoutRegionViaServer(
                audioUrl,
                startTime,
                endTime,
                /** @type {number} */ (sourceDuration),
                onStatus,
                sourceFile
            );
        }

        onStatus?.('Decodificando o áudio…');
        const audioContext = ctx.ensureSharedAudioContext();

        const response = await fetch(audioUrl);
        if (!response.ok) throw new Error(`Não foi possível ler o áudio (${response.status})`);
        const sourceBuffer = await audioContext.decodeAudioData(await response.arrayBuffer());

        const start = Math.max(0, Math.min(startTime, sourceBuffer.duration));
        const end = Math.max(start, Math.min(endTime, sourceBuffer.duration));
        const startFrame = Math.floor(start * sourceBuffer.sampleRate);
        const endFrame = Math.floor(end * sourceBuffer.sampleRate);
        const outputFrames = sourceBuffer.length - (endFrame - startFrame);
        if (outputFrames < sourceBuffer.sampleRate * 0.05) {
            throw new Error('A seleção apagaria a música inteira. Deixe ao menos um trecho pequeno fora dela.');
        }

        onStatus?.('Removendo a região selecionada…');
        const editedBuffer = audioContext.createBuffer(
            sourceBuffer.numberOfChannels,
            outputFrames,
            sourceBuffer.sampleRate
        );
        for (let channel = 0; channel < sourceBuffer.numberOfChannels; channel++) {
            const source = sourceBuffer.getChannelData(channel);
            const target = editedBuffer.getChannelData(channel);
            target.set(source.subarray(0, startFrame), 0);
            target.set(source.subarray(endFrame), startFrame);
        }

        if (!(/** @type {Window & { lamejs?: unknown }} */ (window).lamejs)) {
            throw new Error('O codificador de MP3 não está disponível. Recarregue a página com a internet ligada e tente de novo.');
        }

        // Let the progress message paint before the synchronous MP3 encoder runs.
        onStatus?.('Codificando o MP3 editado…');
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        return {
            blob: ctx.encodeMp3(editedBuffer),
            duration: editedBuffer.duration,
            removedDuration: end - start,
            start,
            end
        };
    }

    /**
     * @param {HTMLAudioElement} audio
     * @param {number} targetTime
     * @param {MarkerProgressBar} progressBar
     * @param {unknown} audioEffects
     * @param {{ duration?: number, completeAtSourceTime?: number }} [options]
     */
    async function smoothSkipToMarker(audio, targetTime, progressBar, audioEffects, options = {}) {
        if (ctx.activeSmoothSkips.has(audio)) return;
        if (audio.paused) {
            clearStaleLoopRegionsForTarget(progressBar, targetTime);
            audio.currentTime = targetTime;
            progressBar?._syncRegionAudioEffects?.(true);
            return;
        }

        ctx.activeSmoothSkips.add(audio);
        try {
            await performSmoothSkip(audio, targetTime, progressBar, audioEffects, {
                duration: options.duration ?? getFadeDuration(),
                completeAtSourceTime: options.completeAtSourceTime,
                onDestinationSeeked: () => {
                    progressBar?._syncRegionAudioEffects?.(true);
                },
                setupFallbackEffects: (
                    /** @type {HTMLAudioElement} */ fallbackAudio,
                    /** @type {MarkerProgressBar} */ bar,
                    /** @type {{ settings: Record<string, unknown>, keys: string[] }} */ destinationState
                ) => {
                    const tempEffects = setupAudioEffects(fallbackAudio, bar);
                    tempEffects.setEffectSettings(destinationState.settings);
                    tempEffects.setActiveEffectKeys(
                        destinationState.keys.filter(key => tempEffects.hasEffect(key))
                    );
                    return tempEffects;
                },
                onSecondaryStart: (/** @type {unknown} */ secondary) => {
                    ctx.smoothSkipSecundarios.set(audio, secondary);
                    ctx.mixMudou('crossfade', null);
                },
                onSecondaryEnd: () => {
                    ctx.smoothSkipSecundarios.delete(audio);
                    ctx.mixMudou('crossfade', null);
                }
            });
        } finally {
            ctx.activeSmoothSkips.delete(audio);
            ctx.smoothSkipSecundarios.delete(audio);
        }
    }

    /**
     * @param {number} x
     * @param {number} y
     * @param {string} songId
     * @param {number} markerTime
     * @param {HTMLAudioElement} audio
     * @param {MarkerProgressBar} progressBar
     * @param {unknown} audioEffects
     * @returns {MarkerMenuElement}
     */
    function createMarkerContextMenu(x, y, songId, markerTime, audio, progressBar, audioEffects) {
        // Pre-warm decoded AudioBuffer while the user reads the marker menu so
        // clicking Smooth Skip starts crossfading immediately with zero decode lag.
        if (audio?.src) {
            void loadDecodedAudioBuffer(audio.src);
        }
        const existingMenu = /** @type {MarkerMenuElement | null} */ (document.querySelector('.marker-context-menu'));
        if (existingMenu) {
            existingMenu._destroyMarkerMenu?.();
            existingMenu.remove();
        }

        const menu = /** @type {MarkerMenuElement} */ (document.createElement('div'));
        menu.className = 'marker-context-menu mc-menu mc-rolagem';
        menu.setAttribute('role', 'menu');

        /** @param {number} timeInSeconds */
        const formatTime = (timeInSeconds) => formatSafeTime(timeInSeconds, { fallback: '--:--' });

        const header = document.createElement('div');
        header.className = 'context-menu-section-header';
        header.textContent = `Marcador em ${formatTime(markerTime)}`;
        menu.appendChild(header);

        const smoothSkipItem = document.createElement('button');
        smoothSkipItem.type = 'button';
        smoothSkipItem.className = 'context-menu-item mc-menu__item';
        smoothSkipItem.textContent = 'Salto suave';

        smoothSkipItem.addEventListener('click', () => {
            smoothSkipToMarker(audio, markerTime, progressBar, audioEffects);
            menu.style.opacity = '0';
            menu.style.transform = 'translateY(-6px)';
            menu.style.visibility = 'hidden';
            setTimeout(() => destroyMenu(), 220);
        });

        menu.appendChild(smoothSkipItem);

        const cutToItem = document.createElement('button');
        cutToItem.type = 'button';
        cutToItem.className = 'context-menu-item mc-menu__item';
        cutToItem.textContent = 'Cortar para';

        cutToItem.addEventListener('click', () => {
            clearStaleLoopRegionsForTarget(progressBar, markerTime);
            audio.currentTime = markerTime;
            progressBar?._syncRegionAudioEffects?.(true);
            menu.style.opacity = '0';
            menu.style.transform = 'translateY(-6px)';
            menu.style.visibility = 'hidden';
            setTimeout(() => destroyMenu(), 220);
        });

        menu.appendChild(cutToItem);

        const labelHeader = document.createElement('div');
        labelHeader.className = 'context-menu-section-header';
        labelHeader.textContent = 'Texto do marcador';
        menu.appendChild(labelHeader);

        const labelInput = document.createElement('input');
        labelInput.type = 'text';
        labelInput.className = 'marker-label-input mc-campo';
        labelInput.placeholder = 'Adicione uma nota…';
        labelInput.maxLength = 80;
        labelInput.value = songMarkerLabels[songId]?.[markerLabelKey(markerTime)] || '';
        labelInput.addEventListener('input', () => {
            songMarkerLabels[songId] ||= {};
            const value = labelInput.value.trim();
            if (value) {
                songMarkerLabels[songId][markerLabelKey(markerTime)] = value;
            } else {
                delete songMarkerLabels[songId][markerLabelKey(markerTime)];
            }
            updateWaveformProgress(audio, /** @type {WaveformCanvas} */ (progressBar.previousElementSibling), progressBar);
        });
        labelInput.addEventListener('keydown', event => {
            if (event.key === 'Enter') labelInput.blur();
            event.stopPropagation();
        });
        menu.appendChild(labelInput);

        const colorHeader = document.createElement('div');
        colorHeader.textContent = 'Cor do marcador';
        colorHeader.className = 'marker-option-header';
        menu.appendChild(colorHeader);

        const colorControl = document.createElement('div');
        colorControl.className = 'marker-color-control';

        const initialColor = songMarkerColors[songId]?.[markerLabelKey(markerTime)] || DEFAULT_MARKER_COLOR;
        const colorButton = document.createElement('button');
        colorButton.type = 'button';
        colorButton.className = 'marker-color-swatch';
        colorButton.title = 'Escolher a cor do marcador';
        colorButton.setAttribute('aria-label', 'Escolher a cor do marcador');
        colorButton.setAttribute('aria-expanded', 'false');
        colorButton.style.backgroundColor = initialColor;

        const colorValue = document.createElement('span');
        colorValue.className = 'marker-color-value';
        colorValue.textContent = initialColor.toUpperCase();

        const resetColorButton = document.createElement('button');
        resetColorButton.type = 'button';
        resetColorButton.className = 'marker-color-reset';
        resetColorButton.textContent = 'Padrão';

        const colorPicker = document.createElement('div');
        colorPicker.className = 'marker-color-picker';
        colorPicker.hidden = true;

        /**
         * @param {string} labelText
         * @param {number} min
         * @param {number} max
         */
        const createColorSlider = (labelText, min, max) => {
            const row = document.createElement('label');
            row.className = 'marker-color-slider-row';
            const label = document.createElement('span');
            label.textContent = labelText;
            const slider = document.createElement('input');
            slider.type = 'range';
            slider.className = 'marker-color-slider';
            slider.min = String(min);
            slider.max = String(max);
            slider.step = '1';
            row.append(label, slider);
            colorPicker.appendChild(row);
            return slider;
        };

        const hueSlider = createColorSlider('Matiz', 0, 359);
        hueSlider.classList.add('marker-color-hue');
        const saturationSlider = createColorSlider('Saturação', 0, 100);
        const lightnessSlider = createColorSlider('Luminosidade', 0, 100);

        const hexRow = document.createElement('label');
        hexRow.className = 'marker-color-hex-row';
        const hexLabel = document.createElement('span');
        hexLabel.textContent = 'Hex';
        const hexInput = document.createElement('input');
        hexInput.type = 'text';
        hexInput.className = 'marker-color-hex';
        hexInput.maxLength = 7;
        hexInput.spellcheck = false;
        hexRow.append(hexLabel, hexInput);
        colorPicker.appendChild(hexRow);

        const updateSliderBackgrounds = () => {
            const h = hueSlider.value;
            const s = saturationSlider.value;
            const l = lightnessSlider.value;
            saturationSlider.style.background =
                `linear-gradient(to right, hsl(${h} 0% ${l}%), hsl(${h} 100% ${l}%))`;
            lightnessSlider.style.background =
                `linear-gradient(to right, #000, hsl(${h} ${s}% 50%), #fff)`;
        };

        /** @param {string} color */
        const syncColorControls = color => {
            const hsl = hexToHsl(color);
            hueSlider.value = String(hsl.h);
            saturationSlider.value = String(hsl.s);
            lightnessSlider.value = String(hsl.l);
            hexInput.value = color.toUpperCase();
            updateSliderBackgrounds();
        };

        let currentMarkerColor = initialColor;
        /**
         * @param {string} color
         * @param {boolean} [syncControls]
         */
        const applyMarkerColor = (color, syncControls = true) => {
            songMarkerColors[songId] ||= {};
            const key = markerLabelKey(markerTime);
            const normalized = color.toLowerCase();
            if (normalized === DEFAULT_MARKER_COLOR) {
                delete songMarkerColors[songId][key];
            } else {
                songMarkerColors[songId][key] = normalized;
            }
            currentMarkerColor = normalized;
            colorButton.style.backgroundColor = normalized;
            colorValue.textContent = normalized.toUpperCase();
            if (syncControls) syncColorControls(normalized);
            else hexInput.value = normalized.toUpperCase();
            header.style.color = normalized;
            updateWaveformProgress(audio, /** @type {WaveformCanvas} */ (progressBar.previousElementSibling), progressBar);
        };

        colorButton.addEventListener('click', event => {
            event.stopPropagation();
            colorPicker.hidden = !colorPicker.hidden;
            colorButton.setAttribute('aria-expanded', String(!colorPicker.hidden));
        });
        [hueSlider, saturationSlider, lightnessSlider].forEach(slider => {
            slider.addEventListener('input', () => {
                updateSliderBackgrounds();
                applyMarkerColor(
                    hslToHex(Number(hueSlider.value), Number(saturationSlider.value), Number(lightnessSlider.value)),
                    false
                );
            });
        });
        hexInput.addEventListener('input', () => {
            const value = hexInput.value.startsWith('#') ? hexInput.value : `#${hexInput.value}`;
            if (isValidMarkerColor(value)) applyMarkerColor(value);
        });
        hexInput.addEventListener('blur', () => {
            if (!isValidMarkerColor(hexInput.value)) {
                hexInput.value = currentMarkerColor.toUpperCase();
            }
        });
        hexInput.addEventListener('keydown', event => event.stopPropagation());
        resetColorButton.addEventListener('click', event => {
            event.stopPropagation();
            applyMarkerColor(DEFAULT_MARKER_COLOR);
        });

        syncColorControls(initialColor);
        colorControl.append(colorButton, colorValue, resetColorButton);
        menu.append(colorControl, colorPicker);
        const eventHeader = document.createElement('div');
        eventHeader.textContent = 'Evento do marcador';
        eventHeader.className = 'marker-option-header';

        const eventPanel = document.createElement('div');
        eventPanel.className = 'marker-event-panel';
        const savedMarkerEvent = getMarkerEvent(songId, markerTime);

        /**
         * @param {[string, string][]} choices
         * @param {string} initialValue
         * @param {string} ariaLabel
         * @returns {MarkerEventDropdown}
         */
        const createMarkerEventDropdown = (choices, initialValue, ariaLabel) => {
            const dropdown = /** @type {MarkerEventDropdown} */ (document.createElement('div'));
            dropdown.className = 'marker-event-dropdown';

            const button = document.createElement('button');
            button.type = 'button';
            button.className = 'marker-event-dropdown-button';
            button.setAttribute('aria-label', ariaLabel);
            button.setAttribute('aria-haspopup', 'listbox');
            button.setAttribute('aria-expanded', 'false');

            const valueText = document.createElement('span');
            const arrow = document.createElement('span');
            arrow.className = 'marker-event-dropdown-arrow';
            arrow.textContent = '▼';
            button.append(valueText, arrow);

            const optionsMenu = document.createElement('div');
            optionsMenu.className = 'marker-event-dropdown-options';
            optionsMenu.setAttribute('role', 'listbox');
            optionsMenu.hidden = true;

            let currentValue = '';
            /** @type {Map<string, HTMLButtonElement>} */
            const optionButtons = new Map();
            const closeDropdown = () => {
                dropdown.classList.remove('open');
                optionsMenu.hidden = true;
                button.setAttribute('aria-expanded', 'false');
            };
            /**
             * @param {string} value
             * @param {boolean} [emit]
             */
            const setValue = (value, emit = false) => {
                const normalizedValue = String(value ?? '');
                if (!optionButtons.has(normalizedValue)) return false;
                currentValue = normalizedValue;
                optionButtons.forEach((optionButton, optionValue) => {
                    const selected = optionValue === currentValue;
                    optionButton.classList.toggle('selected', selected);
                    optionButton.setAttribute('aria-selected', String(selected));
                });
                valueText.textContent = optionButtons.get(currentValue)?.textContent ?? '';
                if (emit) dropdown.dispatchEvent(new Event('change'));
                return true;
            };

            choices.forEach(([value, text]) => {
                const normalizedValue = String(value);
                const optionButton = document.createElement('button');
                optionButton.type = 'button';
                optionButton.className = 'marker-event-dropdown-option';
                optionButton.textContent = text;
                optionButton.setAttribute('role', 'option');
                optionButton.addEventListener('click', event => {
                    event.stopPropagation();
                    setValue(normalizedValue, true);
                    closeDropdown();
                    button.focus();
                });
                optionButtons.set(normalizedValue, optionButton);
                optionsMenu.appendChild(optionButton);
            });

            Object.defineProperty(dropdown, 'value', {
                get: () => currentValue,
                set: value => { setValue(value); }
            });
            dropdown.closeDropdown = closeDropdown;

            button.addEventListener('click', event => {
                event.stopPropagation();
                const willOpen = Boolean(optionsMenu.hidden);
                /** @type {NodeListOf<MarkerEventDropdown>} */ (eventPanel.querySelectorAll('.marker-event-dropdown.open')).forEach(openDropdown => {
                    if (openDropdown !== dropdown) openDropdown.closeDropdown?.();
                });
                dropdown.classList.toggle('open', willOpen);
                optionsMenu.hidden = !willOpen;
                button.setAttribute('aria-expanded', String(willOpen));
            });
            button.addEventListener('keydown', event => {
                if (event.key === 'ArrowDown') {
                    event.preventDefault();
                    if (optionsMenu.hidden) button.click();
                    (optionButtons.get(currentValue) || optionButtons.values().next().value)?.focus();
                }
            });
            optionsMenu.addEventListener('keydown', event => {
                if (event.key === 'Escape') {
                    event.preventDefault();
                    closeDropdown();
                    button.focus();
                }
            });

            dropdown.append(button, optionsMenu);
            setValue(initialValue) || setValue(choices[0]?.[0] ?? '');
            return dropdown;
        };

        const eventTypeLabel = document.createElement('div');
        eventTypeLabel.className = 'marker-event-field';
        eventTypeLabel.append('Ao chegar');
        const eventTypeSelect = createMarkerEventDropdown([
            ['', 'Não fazer nada'],
            ['fadeOut', 'Esmaecer saída'],
            ['stop', 'Parar'],
            ['jump', 'Pular para'],
            ['smoothJump', 'Esmaecer para']
        ], savedMarkerEvent?.type || '', 'Evento do marcador');
        eventTypeLabel.appendChild(eventTypeSelect);

        const targetLabel = document.createElement('div');
        targetLabel.className = 'marker-event-field';
        targetLabel.append('Destino');
        /** @type {[string, string][]} */
        const targetChoices = /** @type {number[]} */ (songMarkers[songId] || [])
            .filter(time => Math.abs(time - markerTime) > MARKER_TIME_EPSILON)
            .map(time => [String(time), getMarkerDisplayName(songId, time)]);
        const savedTarget = savedMarkerEvent && MARKER_JUMP_EVENT_TYPES.has(savedMarkerEvent.type)
            ? String(findMarkerAtTime(songId, savedMarkerEvent.targetTime ?? NaN) ?? '')
            : '';
        const targetSelect = createMarkerEventDropdown(
            targetChoices.length ? targetChoices : [['', 'Nenhum outro marcador']],
            savedTarget,
            'Marcador de destino'
        );
        targetLabel.appendChild(targetSelect);

        const toggleRow = document.createElement('div');
        toggleRow.className = 'marker-event-toggles';
        /**
         * @param {string} text
         * @param {boolean} checked
         */
        const createEventCheckbox = (text, checked) => {
            const label = document.createElement('label');
            label.className = 'marker-event-checkbox';
            const input = document.createElement('input');
            input.type = 'checkbox';
            input.checked = checked;
            label.append(input, document.createTextNode(text));
            return { label, input };
        };
        const enabledControl = createEventCheckbox('Ativado', savedMarkerEvent?.enabled !== false);
        const onceControl = createEventCheckbox('Uma vez por reprodução', savedMarkerEvent?.once !== false);
        toggleRow.append(enabledControl.label, onceControl.label);

        const eventWarning = document.createElement('div');
        eventWarning.className = 'marker-event-warning';
        eventWarning.hidden = true;

        let lastValidTarget = savedMarkerEvent?.targetTime;
        const syncMarkerEventControls = () => {
            const type = eventTypeSelect.value;
            const requiresTarget = MARKER_JUMP_EVENT_TYPES.has(type);
            targetLabel.hidden = !requiresTarget;
            eventWarning.hidden = true;

            if (!type) {
                setMarkerEvent(songId, markerTime, null);
            } else {
                /** @type {{ type: string, enabled: boolean, once: boolean, targetTime?: number }} */
                const nextEvent = {
                    type,
                    enabled: enabledControl.input.checked,
                    once: onceControl.input.checked
                };
                if (requiresTarget) {
                    const targetTime = Number(targetSelect.value);
                    if (targetSelect.value === '' || !Number.isFinite(targetTime)) {
                        setMarkerEvent(songId, markerTime, null);
                        eventWarning.textContent = 'Adicione outro marcador para usar como destino.';
                        eventWarning.hidden = false;
                        updateWaveformProgress(audio, /** @type {WaveformCanvas} */ (progressBar.previousElementSibling), progressBar);
                        return;
                    }
                    if (wouldCreateMarkerEventCycle(songId, markerTime, targetTime)) {
                        eventWarning.textContent = 'Este salto criaria um ciclo entre marcadores.';
                        eventWarning.hidden = false;
                        if (Number.isFinite(lastValidTarget)) targetSelect.value = String(lastValidTarget);
                        return;
                    }
                    nextEvent.targetTime = targetTime;
                    lastValidTarget = targetTime;
                }
                setMarkerEvent(songId, markerTime, nextEvent);
            }
            updateWaveformProgress(audio, /** @type {WaveformCanvas} */ (progressBar.previousElementSibling), progressBar);
        };

        eventTypeSelect.addEventListener('change', syncMarkerEventControls);
        targetSelect.addEventListener('change', syncMarkerEventControls);
        enabledControl.input.addEventListener('change', syncMarkerEventControls);
        onceControl.input.addEventListener('change', syncMarkerEventControls);
        eventPanel.append(eventTypeLabel, targetLabel, toggleRow, eventWarning);
        menu.append(eventHeader, eventPanel);
        syncMarkerEventControls();

        document.body.appendChild(menu);

        const openingRect = progressBar.getBoundingClientRect();
        const anchor = {
            offsetX: x - window.scrollX - openingRect.left,
            offsetY: y - window.scrollY - openingRect.top,
            adjustX: 0,
            adjustY: 0
        };
        const positionMenu = (setViewportAdjustment = false) => {
            if (!progressBar.isConnected || !menu.isConnected) return;
            const anchorRect = progressBar.getBoundingClientRect();
            const desiredLeft = anchorRect.left + anchor.offsetX;
            const desiredTop = anchorRect.top + anchor.offsetY;

            if (setViewportAdjustment) {
                const menuRect = menu.getBoundingClientRect();
                const margin = 8;
                const clampedLeft = Math.max(margin, Math.min(desiredLeft, window.innerWidth - menuRect.width - margin));
                const clampedTop = Math.max(margin, Math.min(desiredTop, window.innerHeight - menuRect.height - margin));
                anchor.adjustX = clampedLeft - desiredLeft;
                anchor.adjustY = clampedTop - desiredTop;
            }

            menu.style.left = `${desiredLeft + anchor.adjustX}px`;
            menu.style.top = `${desiredTop + anchor.adjustY}px`;
        };
        const handleAnchorScroll = () => positionMenu();
        const handleAnchorResize = () => positionMenu(true);
        window.addEventListener('scroll', handleAnchorScroll, { capture: true, passive: true });
        window.addEventListener('resize', handleAnchorResize);
        positionMenu(true);

        requestAnimationFrame(() => {
            menu.style.opacity = '1';
            menu.style.visibility = 'visible';
            menu.style.transform = 'translateY(0)';
        });

        /** @type {((event: MouseEvent) => void) | null} */
        let closeMenu = null;
        const destroyMenu = () => {
            window.removeEventListener('scroll', handleAnchorScroll, true);
            window.removeEventListener('resize', handleAnchorResize);
            if (closeMenu) document.removeEventListener('click', closeMenu);
            menu.remove();
        };
        menu._destroyMarkerMenu = destroyMenu;

        closeMenu = (event) => {
            if (!menu.contains(/** @type {Node | null} */ (event.target))) {
                menu.style.opacity = '0';
                menu.style.transform = 'translateY(-10px)';
                menu.style.visibility = 'hidden';

                setTimeout(() => {
                    destroyMenu();
                }, 300);
            }
        };

        setTimeout(() => {
            if (menu.isConnected && closeMenu) document.addEventListener('click', closeMenu);
        }, 0);

        menu.addEventListener('contextmenu', (event) => {
            event.preventDefault();
        });

        return menu;
    }

    return {
        confirmRegionDeletion,
        encodeAudioWithoutRegion,
        smoothSkipToMarker,
        createMarkerContextMenu
    };
}
