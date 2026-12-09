const FILTER_CONTROL_CONFIG = {
    highpass: {
        min: 40,
        max: 4000,
        presets: [
            ['Sutil', 180, 0.7],
            ['Fino', 500, 0.9],
            ['Minúsculo', 1400, 1.1]
        ]
    },
    lowpass: {
        min: 250,
        max: 16000,
        presets: [
            ['Quente', 5000, 0.5],
            ['Parede', 1500, 0.8],
            ['Submerso', 650, 1.1]
        ]
    }
};

const isSpeedEffectKey = key => key.startsWith('speed');

function frequencyToSlider(frequency, min, max) {
    return Math.log(Math.max(min, Math.min(max, frequency)) / min) / Math.log(max / min) * 1000;
}

function sliderToFrequency(value, min, max) {
    return min * Math.pow(max / min, Number(value) / 1000);
}

function formatFrequency(frequency) {
    return frequency >= 1000
        ? `${(frequency / 1000).toFixed(frequency >= 10000 ? 0 : 1)} kHz`
        : `${Math.round(frequency)} Hz`;
}
function isValidHexColor(color) {
    return typeof color === 'string' && /^#[0-9a-f]{6}$/i.test(color);
}

function hexToHsl(color) {
    const value = Number.parseInt(color.slice(1), 16);
    const r = (value >> 16) / 255;
    const g = ((value >> 8) & 255) / 255;
    const b = (value & 255) / 255;
    const max = Math.max(r, g, b);
    const min = Math.min(r, g, b);
    const lightness = (max + min) / 2;
    const delta = max - min;
    let hue = 0;
    let saturation = 0;

    if (delta !== 0) {
        saturation = delta / (1 - Math.abs(2 * lightness - 1));
        if (max === r) hue = 60 * (((g - b) / delta) % 6);
        else if (max === g) hue = 60 * ((b - r) / delta + 2);
        else hue = 60 * ((r - g) / delta + 4);
    }

    return {
        h: Math.round((hue + 360) % 360),
        s: Math.round(saturation * 100),
        l: Math.round(lightness * 100)
    };
}

function hslToHex(hue, saturation, lightness) {
    const h = ((Number(hue) % 360) + 360) % 360;
    const s = Number(saturation) / 100;
    const l = Number(lightness) / 100;
    const chroma = (1 - Math.abs(2 * l - 1)) * s;
    const section = h / 60;
    const secondary = chroma * (1 - Math.abs((section % 2) - 1));
    let [r, g, b] = section < 1 ? [chroma, secondary, 0]
        : section < 2 ? [secondary, chroma, 0]
        : section < 3 ? [0, chroma, secondary]
        : section < 4 ? [0, secondary, chroma]
        : section < 5 ? [secondary, 0, chroma]
        : [chroma, 0, secondary];
    const offset = l - chroma / 2;
    return `#${[r, g, b]
        .map(channel => Math.round((channel + offset) * 255).toString(16).padStart(2, '0'))
        .join('')}`;
}

function createRegionColorControls(initialColor, defaultColor, onChange, repositionMenu) {
    const normalizedDefault = isValidHexColor(defaultColor) ? defaultColor.toLowerCase() : '#4a9eff';
    let currentColor = isValidHexColor(initialColor) ? initialColor.toLowerCase() : normalizedDefault;

    const control = document.createElement('div');
    control.className = 'marker-color-control region-color-control';

    const swatch = document.createElement('button');
    swatch.type = 'button';
    swatch.className = 'marker-color-swatch';
    swatch.title = 'Escolher a cor da região';
    swatch.setAttribute('aria-label', 'Escolher a cor da região');
    swatch.setAttribute('aria-expanded', 'false');

    const valueLabel = document.createElement('span');
    valueLabel.className = 'marker-color-value';

    const resetButton = document.createElement('button');
    resetButton.type = 'button';
    resetButton.className = 'marker-color-reset';
    resetButton.textContent = 'Padrão';

    const picker = document.createElement('div');
    picker.className = 'marker-color-picker region-color-picker';
    picker.hidden = true;

    const createSlider = (labelText, min, max) => {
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
        picker.appendChild(row);
        return slider;
    };

    const hueSlider = createSlider('Matiz', 0, 359);
    hueSlider.classList.add('marker-color-hue');
    const saturationSlider = createSlider('Saturação', 0, 100);
    const lightnessSlider = createSlider('Luminosidade', 0, 100);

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
    picker.appendChild(hexRow);

    const updateSliderBackgrounds = () => {
        const h = hueSlider.value;
        const s = saturationSlider.value;
        const l = lightnessSlider.value;
        saturationSlider.style.background =
            `linear-gradient(to right, hsl(${h} 0% ${l}%), hsl(${h} 100% ${l}%))`;
        lightnessSlider.style.background =
            `linear-gradient(to right, #000, hsl(${h} ${s}% 50%), #fff)`;
    };

    const syncControls = color => {
        const hsl = hexToHsl(color);
        hueSlider.value = String(hsl.h);
        saturationSlider.value = String(hsl.s);
        lightnessSlider.value = String(hsl.l);
        hexInput.value = color.toUpperCase();
        updateSliderBackgrounds();
    };

    const applyColor = (color, sync = true) => {
        if (!isValidHexColor(color)) return;
        currentColor = color.toLowerCase();
        swatch.style.backgroundColor = currentColor;
        valueLabel.textContent = currentColor.toUpperCase();
        if (sync) syncControls(currentColor);
        else hexInput.value = currentColor.toUpperCase();
        onChange(currentColor);
    };

    swatch.addEventListener('click', event => {
        event.stopPropagation();
        picker.hidden = !picker.hidden;
        swatch.setAttribute('aria-expanded', String(!picker.hidden));
        requestAnimationFrame(repositionMenu);
    });
    [hueSlider, saturationSlider, lightnessSlider].forEach(slider => {
        slider.addEventListener('input', () => {
            updateSliderBackgrounds();
            applyColor(hslToHex(hueSlider.value, saturationSlider.value, lightnessSlider.value), false);
        });
    });
    hexInput.addEventListener('input', () => {
        const value = hexInput.value.startsWith('#') ? hexInput.value : `#${hexInput.value}`;
        if (isValidHexColor(value)) applyColor(value);
    });
    hexInput.addEventListener('blur', () => {
        if (!isValidHexColor(hexInput.value)) hexInput.value = currentColor.toUpperCase();
    });
    hexInput.addEventListener('keydown', event => event.stopPropagation());
    resetButton.addEventListener('click', event => {
        event.stopPropagation();
        applyColor(normalizedDefault);
    });

    [control, picker].forEach(element => {
        element.addEventListener('click', event => event.stopPropagation());
        element.addEventListener('pointerdown', event => event.stopPropagation());
    });
    syncControls(currentColor);
    swatch.style.backgroundColor = currentColor;
    valueLabel.textContent = currentColor.toUpperCase();
    control.append(swatch, valueLabel, resetButton);
    return { control, picker };
}


function createFilterControls(effect, key, repositionMenu, onChange) {
    const config = FILTER_CONTROL_CONFIG[key];
    const controls = document.createElement('div');
    controls.className = 'filter-effect-controls';

    const cutoffRow = document.createElement('label');
    cutoffRow.className = 'filter-control-row';
    const cutoffHeader = document.createElement('span');
    cutoffHeader.className = 'filter-control-header';
    const cutoffName = document.createElement('span');
    cutoffName.textContent = 'Frequência de corte';
    const cutoffValue = document.createElement('output');
    const cutoffSlider = document.createElement('input');
    cutoffSlider.type = 'range';
    cutoffSlider.min = '0';
    cutoffSlider.max = '1000';
    cutoffSlider.step = '1';
    cutoffHeader.append(cutoffName, cutoffValue);
    cutoffRow.append(cutoffHeader, cutoffSlider);

    const resonanceRow = document.createElement('label');
    resonanceRow.className = 'filter-control-row';
    const resonanceHeader = document.createElement('span');
    resonanceHeader.className = 'filter-control-header';
    const resonanceName = document.createElement('span');
    resonanceName.textContent = 'Ressonância';
    const resonanceValue = document.createElement('output');
    const resonanceSlider = document.createElement('input');
    resonanceSlider.type = 'range';
    resonanceSlider.min = '0.1';
    resonanceSlider.max = '12';
    resonanceSlider.step = '0.1';
    resonanceHeader.append(resonanceName, resonanceValue);
    resonanceRow.append(resonanceHeader, resonanceSlider);

    const presetRow = document.createElement('div');
    presetRow.className = 'filter-preset-row';

    const refresh = () => {
        const settings = effect.getSettings();
        cutoffSlider.value = String(frequencyToSlider(settings.frequency, config.min, config.max));
        resonanceSlider.value = String(settings.Q);
        cutoffValue.textContent = formatFrequency(settings.frequency);
        resonanceValue.textContent = settings.Q.toFixed(1);
        onChange?.(settings);
    };

    cutoffSlider.addEventListener('input', event => {
        effect.setFrequency(sliderToFrequency(event.target.value, config.min, config.max));
        refresh();
    });
    resonanceSlider.addEventListener('input', event => {
        effect.setQ(event.target.value);
        refresh();
    });

    config.presets.forEach(([name, frequency, Q]) => {
        const button = document.createElement('button');
        button.type = 'button';
        button.textContent = name;
        button.addEventListener('click', event => {
            event.stopPropagation();
            effect.applySettings({ frequency, Q });
            refresh();
        });
        presetRow.appendChild(button);
    });

    controls.append(cutoffRow, resonanceRow, presetRow);
    controls.addEventListener('click', event => event.stopPropagation());
    controls.addEventListener('pointerdown', event => event.stopPropagation());
    refresh();
    requestAnimationFrame(repositionMenu);
    return controls;
}

function createSpeedControls(effect, repositionMenu, onChange) {
    const controls = document.createElement('div');
    controls.className = 'filter-effect-controls speed-effect-controls';

    const speedRow = document.createElement('label');
    speedRow.className = 'filter-control-row';
    const speedHeader = document.createElement('span');
    speedHeader.className = 'filter-control-header';
    const speedName = document.createElement('span');
    speedName.textContent = 'Velocidade de reprodução';
    const speedValue = document.createElement('output');
    const speedSlider = document.createElement('input');
    speedSlider.type = 'range';
    speedSlider.min = '0.5';
    speedSlider.max = '2';
    speedSlider.step = '0.01';
    speedHeader.append(speedName, speedValue);
    speedRow.append(speedHeader, speedSlider);

    const presetRow = document.createElement('div');
    presetRow.className = 'filter-preset-row speed-preset-row';

    const refresh = () => {
        speedSlider.value = String(effect.speedFactor);
        speedValue.textContent = `${effect.speedFactor.toFixed(2)}x`;
        onChange?.();
    };

    speedSlider.addEventListener('input', event => {
        effect.setSpeedFactor(event.target.value);
        refresh();
    });

    [0.5, 0.75, 0.9, 1, 1.1, 1.25, 1.5, 2].forEach(speed => {
        const button = document.createElement('button');
        button.type = 'button';
        button.textContent = `${speed}x`;
        button.addEventListener('click', event => {
            event.stopPropagation();
            effect.setSpeedFactor(speed);
            refresh();
        });
        presetRow.appendChild(button);
    });

    controls.append(speedRow, presetRow);
    controls.addEventListener('click', event => event.stopPropagation());
    controls.addEventListener('pointerdown', event => event.stopPropagation());
    refresh();
    requestAnimationFrame(repositionMenu);
    return controls;
}

function createSmoothLoopControls(effect, repositionMenu, onChange, actions = {}) {
    const controls = document.createElement('div');
    controls.className = 'filter-effect-controls smooth-loop-controls';

    const fadeRow = document.createElement('label');
    fadeRow.className = 'filter-control-row';
    const fadeHeader = document.createElement('span');
    fadeHeader.className = 'filter-control-header';
    const fadeName = document.createElement('span');
    fadeName.textContent = 'Fusão (crossfade)';
    const fadeValue = document.createElement('output');
    const fadeSlider = document.createElement('input');
    fadeSlider.type = 'range';
    fadeSlider.min = '0.05';
    fadeSlider.max = '6';
    fadeSlider.step = '0.05';
    fadeHeader.append(fadeName, fadeValue);
    fadeRow.append(fadeHeader, fadeSlider);

    const presetRow = document.createElement('div');
    presetRow.className = 'filter-preset-row';

    const formatSeconds = value => {
        const num = Number(value) || 0;
        return num < 1 ? `${num.toFixed(2)}s` : `${num.toFixed(1)}s`;
    };

    const refresh = (notify = true) => {
        const duration = effect.crossfadeDuration ?? 2;
        fadeSlider.value = String(duration);
        fadeValue.textContent = formatSeconds(duration);
        if (notify) {
            onChange?.({ crossfadeDuration: duration });
        }
    };

    fadeSlider.addEventListener('input', event => {
        effect.setCrossfadeDuration(event.target.value);
        refresh(true);
    });

    [0.2, 0.5, 1, 2, 4].forEach(seconds => {
        const button = document.createElement('button');
        button.type = 'button';
        button.textContent = seconds < 1 ? `${seconds}s` : `${seconds}s`;
        button.addEventListener('click', event => {
            event.stopPropagation();
            effect.setCrossfadeDuration(seconds);
            refresh(true);
        });
        presetRow.appendChild(button);
    });

    controls.append(fadeRow, presetRow);

    if (typeof actions.previewLoopSeam === 'function' || typeof actions.refineLoopSeam === 'function') {
        const actionRow = document.createElement('div');
        actionRow.className = 'filter-preset-row';
        actionRow.style.marginTop = '4px';

        if (typeof actions.previewLoopSeam === 'function') {
            const previewBtn = document.createElement('button');
            previewBtn.type = 'button';
            previewBtn.textContent = '▶ Preview Seam';
            previewBtn.title = 'Pula para perto do fim da região para ouvir a fusão ao vivo';
            previewBtn.addEventListener('click', event => {
                event.stopPropagation();
                actions.previewLoopSeam(true);
            });
            actionRow.appendChild(previewBtn);
        }

        if (typeof actions.refineLoopSeam === 'function') {
            const refineBtn = document.createElement('button');
            refineBtn.type = 'button';
            refineBtn.textContent = '✦ Refine Seam';
            refineBtn.title = 'Procura o ponto final mais parecido perto do limite atual';
            refineBtn.addEventListener('click', async event => {
                event.stopPropagation();
                const originalText = refineBtn.textContent;
                refineBtn.disabled = true;
                refineBtn.textContent = 'Refinando…';
                try {
                    const result = await actions.refineLoopSeam({ preview: true });
                    if (result && Number.isFinite(result.delta)) {
                        const sign = result.delta >= 0 ? '+' : '';
                        refineBtn.textContent = `${sign}${result.delta.toFixed(2)}s`;
                        setTimeout(() => { refineBtn.textContent = originalText; }, 1600);
                    } else {
                        refineBtn.textContent = originalText;
                    }
                } finally {
                    refineBtn.disabled = false;
                }
            });
            actionRow.appendChild(refineBtn);
        }

        controls.appendChild(actionRow);
    }

    controls.addEventListener('click', event => event.stopPropagation());
    controls.addEventListener('pointerdown', event => event.stopPropagation());
    refresh(false);
    requestAnimationFrame(repositionMenu);
    return controls;
}

export function createContextMenu(x, y, effectsRegistry, progressBar, updateProgressBarGradient, updateWaveformProgress, actions = {}) {
    const existingMenu = document.querySelector('.waveform-context-menu');
    if (existingMenu) {
        existingMenu._destroyWaveformMenu?.();
        existingMenu.remove();
    }

    const audio = effectsRegistry.audio;

    // clear effects if no selection
    if (progressBar.selectedStartTime === undefined || progressBar.selectedEndTime === undefined) {
        effectsRegistry.deactivateAllEffects();
        audio.playbackRate = 1.0;
        return;
    }

    const menu = document.createElement('div');
    menu.className = 'waveform-context-menu';
    menu.id = 'waveform-context-menu';
    Object.assign(menu.style, {
        position: 'fixed',
        backgroundColor: 'rgba(0, 0, 0, 0.3)',
        borderRadius: '5px',
        padding: '10px',
        zIndex: '1000',
        opacity: '0',
        visibility: 'hidden',
        transform: 'translateY(-10px)',
        transition: 'opacity 0.3s ease, transform 0.5s ease, visibility 0.3s',
        minWidth: '150px'
    });

    const categories = effectsRegistry.getEffectsByCategory();
    let repositionMenu = () => {};

    if (typeof actions.togglePlayAndFadeOut === 'function') {
        const categoryHeader = document.createElement('div');
        categoryHeader.textContent = 'Seleção';
        categoryHeader.style.color = '#2bdba0';
        categoryHeader.style.fontSize = '0.8em';
        categoryHeader.style.textTransform = 'uppercase';
        categoryHeader.style.padding = '5px';
        menu.appendChild(categoryHeader);

        const playAndFadeItem = document.createElement('div');
        playAndFadeItem.className = 'context-menu-item';
        const updatePlayAndFadeLabel = () => {
            const active = Boolean(actions.isPlayAndFadeOutActive?.());
            playAndFadeItem.textContent = `${active ? '✓ ' : ''}Tocar e esmaecer saída`;
            playAndFadeItem.style.color = active ? '#2bdba0' : '#fff';
        };
        Object.assign(playAndFadeItem.style, {
            cursor: 'default',
            padding: '5px 5px 5px 15px',
            transition: 'all 0.3s ease',
            borderLeft: '2px solid transparent',
            color: '#fff'
        });
        updatePlayAndFadeLabel();
        playAndFadeItem.addEventListener('mouseover', () => {
            playAndFadeItem.style.borderLeft = '2px solid #2bdba0';
            playAndFadeItem.style.backgroundColor = 'rgba(43, 219, 160, 0.1)';
        });
        playAndFadeItem.addEventListener('mouseout', () => {
            playAndFadeItem.style.borderLeft = '2px solid transparent';
            playAndFadeItem.style.backgroundColor = 'transparent';
        });
        playAndFadeItem.addEventListener('click', () => {
            actions.togglePlayAndFadeOut();
            updatePlayAndFadeLabel();
            menu.style.opacity = '0';
            menu.style.transform = 'translateY(-10px)';
            menu.style.visibility = 'hidden';
            setTimeout(() => destroyMenu(), 300);
        });
        menu.appendChild(playAndFadeItem);

        if (typeof actions.togglePlayAndStop === 'function') {
            const playAndStopItem = document.createElement('div');
            playAndStopItem.className = 'context-menu-item';
            const updatePlayAndStopLabel = () => {
                const active = Boolean(actions.isPlayAndStopActive?.());
                playAndStopItem.textContent = `${active ? '✓ ' : ''}Tocar e parar`;
                playAndStopItem.style.color = active ? '#2bdba0' : '#fff';
            };
            Object.assign(playAndStopItem.style, {
                cursor: 'default',
                padding: '5px 5px 5px 15px',
                transition: 'all 0.3s ease',
                borderLeft: '2px solid transparent',
                color: '#fff'
            });
            updatePlayAndStopLabel();
            playAndStopItem.addEventListener('mouseover', () => {
                playAndStopItem.style.borderLeft = '2px solid #2bdba0';
                playAndStopItem.style.backgroundColor = 'rgba(43, 219, 160, 0.1)';
            });
            playAndStopItem.addEventListener('mouseout', () => {
                playAndStopItem.style.borderLeft = '2px solid transparent';
                playAndStopItem.style.backgroundColor = 'transparent';
            });
            playAndStopItem.addEventListener('click', () => {
                actions.togglePlayAndStop();
                updatePlayAndStopLabel();
                menu.style.opacity = '0';
                menu.style.transform = 'translateY(-10px)';
                menu.style.visibility = 'hidden';
                setTimeout(() => destroyMenu(), 300);
            });
            menu.appendChild(playAndStopItem);
        }

        const hasLoopOnRegion = Boolean(
            actions.isRegionEffectActive?.('loop') || actions.isRegionEffectActive?.('smoothLoop')
        );
        if (typeof actions.previewLoopSeam === 'function' && hasLoopOnRegion) {
            const previewSeamItem = document.createElement('div');
            previewSeamItem.className = 'context-menu-item';
            previewSeamItem.textContent = 'Ouvir a emenda do loop';
            Object.assign(previewSeamItem.style, {
                cursor: 'default',
                padding: '5px 5px 5px 15px',
                transition: 'all 0.3s ease',
                borderLeft: '2px solid transparent',
                color: '#7ed8ff'
            });
            previewSeamItem.addEventListener('mouseover', () => {
                previewSeamItem.style.borderLeft = '2px solid #4a9eff';
                previewSeamItem.style.backgroundColor = 'rgba(74, 158, 255, 0.14)';
            });
            previewSeamItem.addEventListener('mouseout', () => {
                previewSeamItem.style.borderLeft = '2px solid transparent';
                previewSeamItem.style.backgroundColor = 'transparent';
            });
            previewSeamItem.addEventListener('click', () => {
                actions.previewLoopSeam();
                destroyMenu();
            });
            menu.appendChild(previewSeamItem);
        }

        if (typeof actions.refineLoopSeam === 'function' && hasLoopOnRegion) {
            const refineSeamItem = document.createElement('div');
            refineSeamItem.className = 'context-menu-item';
            refineSeamItem.textContent = 'Refinar a emenda do loop';
            Object.assign(refineSeamItem.style, {
                cursor: 'default',
                padding: '5px 5px 5px 15px',
                transition: 'all 0.3s ease',
                borderLeft: '2px solid transparent',
                color: '#7ed8ff'
            });
            refineSeamItem.addEventListener('mouseover', () => {
                refineSeamItem.style.borderLeft = '2px solid #4a9eff';
                refineSeamItem.style.backgroundColor = 'rgba(74, 158, 255, 0.14)';
            });
            refineSeamItem.addEventListener('mouseout', () => {
                refineSeamItem.style.borderLeft = '2px solid transparent';
                refineSeamItem.style.backgroundColor = 'transparent';
            });
            refineSeamItem.addEventListener('click', () => {
                actions.refineLoopSeam({ preview: true });
                destroyMenu();
            });
            menu.appendChild(refineSeamItem);
        }

        if (typeof actions.removeSelectedRegion === 'function') {
            const removeSelectionItem = document.createElement('div');
            removeSelectionItem.className = 'context-menu-item';
            removeSelectionItem.textContent = 'Remover esta seleção';
            Object.assign(removeSelectionItem.style, {
                cursor: 'default',
                padding: '5px 5px 5px 15px',
                transition: 'all 0.3s ease',
                borderLeft: '2px solid transparent',
                color: '#ffc46b'
            });
            removeSelectionItem.addEventListener('mouseover', () => {
                removeSelectionItem.style.borderLeft = '2px solid #ffaa00';
                removeSelectionItem.style.backgroundColor = 'rgba(255, 170, 0, 0.12)';
            });
            removeSelectionItem.addEventListener('mouseout', () => {
                removeSelectionItem.style.borderLeft = '2px solid transparent';
                removeSelectionItem.style.backgroundColor = 'transparent';
            });
            removeSelectionItem.addEventListener('click', () => {
                actions.removeSelectedRegion();
                destroyMenu();
            });
            menu.appendChild(removeSelectionItem);
        }

        const hasPermanentActions =
            typeof actions.exportExtendedLoop === 'function' ||
            typeof actions.deleteSelectedRegion === 'function';
        if (hasPermanentActions) {
            const editDropdownToggle = document.createElement('button');
            editDropdownToggle.type = 'button';
            editDropdownToggle.className = 'context-menu-item';
            editDropdownToggle.setAttribute('aria-expanded', 'false');
            Object.assign(editDropdownToggle.style, {
                display: 'flex',
                alignItems: 'center',
                gap: '6px',
                width: '100%',
                textAlign: 'left',
                background: 'transparent',
                border: 'none',
                borderLeft: '2px solid transparent',
                font: 'inherit',
                fontSize: '0.9em',
                cursor: 'pointer',
                padding: '5px 8px 5px 15px',
                marginTop: '2px',
                transition: 'all 0.2s ease',
                color: 'rgba(255, 255, 255, 0.68)'
            });

            const arrow = document.createElement('span');
            arrow.textContent = '▸';
            arrow.style.display = 'inline-block';
            arrow.style.width = '10px';
            arrow.style.fontSize = '0.85em';

            const label = document.createElement('span');
            label.textContent = 'Edição e exportação de áudio';
            editDropdownToggle.append(arrow, label);

            const editDropdownContent = document.createElement('div');
            editDropdownContent.hidden = true;
            Object.assign(editDropdownContent.style, {
                marginLeft: '10px',
                borderLeft: '1px solid rgba(255, 255, 255, 0.14)',
                paddingLeft: '4px'
            });

            editDropdownToggle.addEventListener('mouseover', () => {
                editDropdownToggle.style.color = '#fff';
                editDropdownToggle.style.backgroundColor = 'rgba(255, 255, 255, 0.06)';
            });
            editDropdownToggle.addEventListener('mouseout', () => {
                const open = !editDropdownContent.hidden;
                editDropdownToggle.style.color = open ? '#fff' : 'rgba(255, 255, 255, 0.68)';
                editDropdownToggle.style.backgroundColor = 'transparent';
            });
            editDropdownToggle.addEventListener('click', event => {
                event.stopPropagation();
                const willOpen = editDropdownContent.hidden;
                editDropdownContent.hidden = !willOpen;
                arrow.textContent = willOpen ? '▾' : '▸';
                editDropdownToggle.setAttribute('aria-expanded', String(willOpen));
                editDropdownToggle.style.color = willOpen ? '#fff' : 'rgba(255, 255, 255, 0.68)';
                requestAnimationFrame(() => repositionMenu());
            });

            if (typeof actions.exportExtendedLoop === 'function') {
                const exportLoopItem = document.createElement('div');
                exportLoopItem.className = 'context-menu-item';
                exportLoopItem.textContent = 'Exportar loop estendido…';
                Object.assign(exportLoopItem.style, {
                    cursor: 'default',
                    padding: '5px 5px 5px 12px',
                    transition: 'all 0.3s ease',
                    borderLeft: '2px solid transparent',
                    color: '#2bdba0'
                });
                exportLoopItem.addEventListener('mouseover', () => {
                    exportLoopItem.style.borderLeft = '2px solid #2bdba0';
                    exportLoopItem.style.backgroundColor = 'rgba(43, 219, 160, 0.14)';
                });
                exportLoopItem.addEventListener('mouseout', () => {
                    exportLoopItem.style.borderLeft = '2px solid transparent';
                    exportLoopItem.style.backgroundColor = 'transparent';
                });
                exportLoopItem.addEventListener('click', () => {
                    actions.exportExtendedLoop();
                    destroyMenu();
                });
                editDropdownContent.appendChild(exportLoopItem);
            }

            if (typeof actions.deleteSelectedRegion === 'function') {
                const deleteRegionItem = document.createElement('div');
                deleteRegionItem.className = 'context-menu-item';
                deleteRegionItem.textContent = 'Excluir região selecionada…';
                Object.assign(deleteRegionItem.style, {
                    cursor: 'default',
                    padding: '5px 5px 5px 12px',
                    transition: 'all 0.3s ease',
                    borderLeft: '2px solid transparent',
                    color: '#ff8a72'
                });
                deleteRegionItem.addEventListener('mouseover', () => {
                    deleteRegionItem.style.borderLeft = '2px solid #ee420e';
                    deleteRegionItem.style.backgroundColor = 'rgba(238, 66, 14, 0.12)';
                });
                deleteRegionItem.addEventListener('mouseout', () => {
                    deleteRegionItem.style.borderLeft = '2px solid transparent';
                    deleteRegionItem.style.backgroundColor = 'transparent';
                });
                deleteRegionItem.addEventListener('click', () => {
                    actions.deleteSelectedRegion();
                    destroyMenu();
                });
                editDropdownContent.appendChild(deleteRegionItem);
            }

            menu.append(editDropdownToggle, editDropdownContent);
        }
    }

    if (typeof actions.setRegionColor === 'function') {
        const colorHeader = document.createElement('div');
        colorHeader.textContent = 'Cor da região';
        colorHeader.className = 'marker-option-header';
        const { control, picker } = createRegionColorControls(
            actions.getRegionColor?.(),
            actions.defaultRegionColor,
            color => actions.setRegionColor(color),
            repositionMenu
        );
        menu.append(colorHeader, control, picker);
    }


    Object.entries(categories).forEach(([categoryName, effectKeys]) => {
        const categoryHeader = document.createElement('div');
        categoryHeader.textContent = categoryName;
        categoryHeader.style.color = '#2bdba0';
        categoryHeader.style.fontSize = '0.8em';
        categoryHeader.style.textTransform = 'uppercase';
        categoryHeader.style.padding = '5px';
        categoryHeader.style.marginTop = '5px';
        menu.appendChild(categoryHeader);

        effectKeys.forEach(key => {
            const effect = effectsRegistry.effects[key];
            if (!effect) return;
            const isRegionEffectActive = () =>
                actions.isRegionEffectActive?.(key) ?? effect.active;
            actions.loadRegionEffectSettings?.(key, effect);

            const menuItem = document.createElement('div');
            menuItem.className = 'context-menu-item';
            menuItem.dataset.effectKey = key;
            menuItem.textContent = `${isRegionEffectActive() ? '✓ ' : ''}${effect.name}`;
            Object.assign(menuItem.style, {
                cursor: 'default',
                padding: '5px 5px 5px 15px',
                transition: 'all 0.3s ease',
                borderLeft: '2px solid transparent',
                color: isRegionEffectActive() ? '#2bdba0' : '#fff'
            });

            menuItem.addEventListener('mouseover', () => {
                menuItem.style.borderLeft = '2px solid #2bdba0';
                menuItem.style.backgroundColor = 'rgba(43, 219, 160, 0.1)';
            });

            menuItem.addEventListener('mouseout', () => {
                menuItem.style.borderLeft = '2px solid transparent';
                menuItem.style.backgroundColor = 'transparent';
            });

            menuItem.addEventListener('click', () => {
                const isNowActive = actions.toggleRegionEffect
                    ? actions.toggleRegionEffect(key) : effectsRegistry.activateEffect(key);
                menuItem.textContent = `${isNowActive ? '✓ ' : ''}${effect.name}`;
                menuItem.style.color = isNowActive ? '#2bdba0' : '#fff';

                if (FILTER_CONTROL_CONFIG[key]) {
                    const oldControls = menuItem.nextElementSibling?.classList.contains('filter-effect-controls')
                        ? menuItem.nextElementSibling
                        : null;
                    oldControls?.remove();
                    if (isNowActive) {
                        menuItem.after(createFilterControls(effect, key, repositionMenu, settings => {
                            actions.saveRegionEffectSettings?.(key, settings);
                        }));
                    }
                    requestAnimationFrame(repositionMenu);
                    return;
                }

                if (isSpeedEffectKey(key)) {
                    menu.querySelectorAll('.context-menu-item[data-effect-key^="speed"]').forEach(speedItem => {
                        const speedKey = speedItem.dataset.effectKey;
                        const speedEffect = effectsRegistry.effects[speedKey];
                        const active = actions.isRegionEffectActive?.(speedKey) ?? Boolean(speedEffect?.active);
                        speedItem.textContent = `${active ? '✓ ' : ''}${speedEffect.name}`;
                        speedItem.style.color = active ? '#2bdba0' : '#fff';
                        if (!active && speedItem.nextElementSibling?.classList.contains('speed-effect-controls')) {
                            speedItem.nextElementSibling.remove();
                        }
                    });

                    if (isNowActive && !menuItem.nextElementSibling?.classList.contains('speed-effect-controls')) {
                        menuItem.after(createSpeedControls(effect, repositionMenu, () => {
                            menuItem.textContent = `✓ ${effect.name}`;
                            actions.saveRegionEffectSettings?.(key, effect.getSettings?.() || {});
                        }));
                    }
                    requestAnimationFrame(repositionMenu);
                    return;
                }
                
                // special handling for loop effects
                if (key === 'loop' || key === 'smoothLoop') {
                    // Sync mutually exclusive loop / smoothLoop labels
                    ['loop', 'smoothLoop'].forEach(loopKey => {
                        const loopItem = menu.querySelector(`.context-menu-item[data-effect-key="${loopKey}"]`);
                        const loopEffect = effectsRegistry.effects[loopKey];
                        if (!loopItem || !loopEffect) return;
                        const active = actions.isRegionEffectActive?.(loopKey) ?? Boolean(loopEffect.active);
                        loopItem.textContent = `${active ? '✓ ' : ''}${loopEffect.name}`;
                        loopItem.style.color = active ? '#2bdba0' : '#fff';
                        if (loopKey === 'smoothLoop' && !active && loopItem.nextElementSibling?.classList.contains('smooth-loop-controls')) {
                            loopItem.nextElementSibling.remove();
                        }
                    });

                    if (!isNowActive) {
                        progressBar.style.background = '#333';
                    } else {
                        updateProgressBarGradient(progressBar, audio);
                    }
                    updateWaveformProgress();

                    if (key === 'smoothLoop') {
                        if (isNowActive && !menuItem.nextElementSibling?.classList.contains('smooth-loop-controls')) {
                            const savedSettings = actions.getRegionEffectSettings?.('smoothLoop');
                            if (savedSettings) effect.applySettings?.(savedSettings);
                            menuItem.after(createSmoothLoopControls(
                                effect,
                                repositionMenu,
                                settings => {
                                    actions.saveRegionEffectSettings?.('smoothLoop', settings);
                                },
                                actions
                            ));
                        }
                        requestAnimationFrame(repositionMenu);
                        return;
                    }
                }

                menu.style.opacity = '0';
                menu.style.transform = 'translateY(-10px)';
                menu.style.visibility = 'hidden';
                setTimeout(() => destroyMenu(), 300);
            });

            menu.appendChild(menuItem);
            if (isRegionEffectActive() && FILTER_CONTROL_CONFIG[key]) {
                menu.appendChild(createFilterControls(effect, key, repositionMenu, settings => {
                    actions.saveRegionEffectSettings?.(key, settings);
                }));
            } else if (isRegionEffectActive() && isSpeedEffectKey(key)) {
                menu.appendChild(createSpeedControls(effect, repositionMenu, () => {
                    menuItem.textContent = `✓ ${effect.name}`;
                    actions.saveRegionEffectSettings?.(key, effect.getSettings?.() || {});
                }));
            } else if (isRegionEffectActive() && key === 'smoothLoop') {
                const savedSettings = actions.getRegionEffectSettings?.('smoothLoop');
                if (savedSettings) effect.applySettings?.(savedSettings);
                menu.appendChild(createSmoothLoopControls(
                    effect,
                    repositionMenu,
                    settings => {
                        actions.saveRegionEffectSettings?.('smoothLoop', settings);
                    },
                    actions
                ));
            }
        });
    });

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
    repositionMenu = () => positionMenu(true);
    const handleAnchorScroll = () => positionMenu();
    const handleAnchorResize = () => positionMenu(true);
    window.addEventListener('scroll', handleAnchorScroll, { capture: true, passive: true });
    window.addEventListener('resize', handleAnchorResize);
    positionMenu(true);

    // animate menu appearance
    requestAnimationFrame(() => {
        menu.style.opacity = '1';
        menu.style.visibility = 'visible';
        menu.style.transform = 'translateY(0)';
    });

    let closeMenu = null;
    const destroyMenu = () => {
        window.removeEventListener('scroll', handleAnchorScroll, true);
        window.removeEventListener('resize', handleAnchorResize);
        if (closeMenu) document.removeEventListener('click', closeMenu);
        menu.remove();
    };
    menu._destroyWaveformMenu = destroyMenu;

    closeMenu = (event) => {
        if (!menu.contains(event.target)) {
            menu.style.opacity = '0';
            menu.style.transform = 'translateY(-10px)';
            menu.style.visibility = 'hidden';
            
            setTimeout(() => {
                destroyMenu();
            }, 300);
        }
    };
    
    setTimeout(() => {
        if (menu.isConnected) document.addEventListener('click', closeMenu);
    }, 0);

    menu.addEventListener('contextmenu', (event) => {
        event.preventDefault();
    });

    return menu;
}
