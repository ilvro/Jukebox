export function hasValidDuration(duration) {
    return Number.isFinite(duration) && duration > 0;
}

export function formatTime(timeInSeconds, { showMilliseconds = false, includeHours = false, fallback = '--:--' } = {}) {
    if (!Number.isFinite(timeInSeconds) || timeInSeconds < 0) {
        return fallback;
    }

    const totalSeconds = Math.floor(timeInSeconds);
    const hours = includeHours ? Math.floor(totalSeconds / 3600) : 0;
    const minutes = includeHours ? Math.floor((totalSeconds % 3600) / 60) : Math.floor(totalSeconds / 60);
    const seconds = totalSeconds % 60;
    const milliseconds = Math.floor((timeInSeconds % 1) * 1000);
    const preciseSuffix = showMilliseconds ? `.${milliseconds.toString().padStart(3, '0')}` : '';

    if (includeHours && hours > 0) {
        return `${hours}:${minutes.toString().padStart(2, '0')}:${seconds.toString().padStart(2, '0')}${preciseSuffix}`;
    }
    return `${minutes.toString().padStart(2, '0')}:${seconds.toString().padStart(2, '0')}${preciseSuffix}`;
}

export function computeProgressRatio(currentTime, duration) {
    if (!hasValidDuration(duration) || !Number.isFinite(currentTime) || currentTime <= 0) {
        return 0;
    }
    return Math.min(1, currentTime / duration);
}

export function computeTimeFromRatio(ratio, duration) {
    if (!hasValidDuration(duration) || !Number.isFinite(ratio)) {
        return null;
    }
    return Math.max(0, Math.min(duration, ratio * duration));
}

export function clampSeekTime(targetTime, duration) {
    if (!Number.isFinite(targetTime) || targetTime < 0) {
        return 0;
    }
    if (hasValidDuration(duration)) {
        return Math.min(targetTime, Math.max(0, duration - 0.001));
    }
    return targetTime;
}

export function snapRegionBoundary(time, { markers = [], duration = NaN, tolerance = 0, bypass = false } = {}) {
    if (!Number.isFinite(time)) return 0;
    const clamped = hasValidDuration(duration)
        ? Math.max(0, Math.min(duration, time))
        : Math.max(0, time);
    if (bypass || !Number.isFinite(tolerance) || tolerance <= 0) {
        return clamped;
    }

    let bestTarget = null;
    let bestDistance = tolerance;

    for (const marker of markers) {
        if (!Number.isFinite(marker)) continue;
        const distance = Math.abs(marker - clamped);
        if (distance <= bestDistance) {
            bestTarget = marker;
            bestDistance = distance;
        }
    }

    // Also snap to track start/end if closer than any marker (or no marker matched).
    const edges = hasValidDuration(duration) ? [0, duration] : [0];
    for (const edge of edges) {
        const distance = Math.abs(edge - clamped);
        if (distance < bestDistance) {
            bestTarget = edge;
            bestDistance = distance;
        }
    }

    return bestTarget ?? clamped;
}

export function buildSampleAssetUrls(currentTitle, sampleFolderPath = './sample/') {
    const rawTitle = String(currentTitle || '');
    let decodedTitle = rawTitle;
    try {
        decodedTitle = decodeURIComponent(rawTitle);
    } catch {
        decodedTitle = rawTitle;
    }
    const fixedTitle = rawTitle.replace(/%/g, '%25');
    return {
        decodedTitle,
        fixedTitle,
        audioStaticUrl: `${sampleFolderPath}${fixedTitle}.mp3`,
        thumbnailStaticUrl: `${sampleFolderPath}${fixedTitle}.jpg`
    };
}

export function computeWheelZoomFactor(deltaY, deltaX = 0, deltaMode = 0) {
    const rawDelta = Number.isFinite(deltaY) && deltaY !== 0
        ? deltaY
        : (Number.isFinite(deltaX) && deltaX !== 0 ? deltaX : 0);
    if (rawDelta === 0) return 1;

    // Discrete mouse wheel notches (line mode or large pixel steps) use a crisp
    // fixed multiplier; small smooth/trackpad deltas scale exponentially so
    // high-frequency pinch/smooth-scroll events stay controllable.
    if (deltaMode === 1 || Math.abs(rawDelta) >= 40) {
        return rawDelta < 0 ? 1.4 : (1 / 1.4);
    }
    return Math.min(2, Math.max(0.5, Math.exp(-rawDelta * 0.012)));
}

export function createZoomModifierTracker() {
    let keyboardDown = false;
    let pointerDown = false;

    const isModifierKey = (key) => key === 'Control' || key === 'Meta';

    return {
        onKeyDown(event) {
            if (isModifierKey(event?.key) || event?.ctrlKey || event?.metaKey) {
                keyboardDown = true;
            }
        },
        onKeyUp(event) {
            if (isModifierKey(event?.key) || (!event?.ctrlKey && !event?.metaKey)) {
                keyboardDown = false;
                pointerDown = false;
            }
        },
        onPointer(event) {
            pointerDown = Boolean(
                event?.ctrlKey ||
                event?.metaKey ||
                event?.getModifierState?.('Control') ||
                event?.getModifierState?.('Meta')
            );
        },
        reset() {
            keyboardDown = false;
            pointerDown = false;
        },
        isActive(event) {
            return Boolean(
                event?.ctrlKey ||
                event?.metaKey ||
                event?.getModifierState?.('Control') ||
                event?.getModifierState?.('Meta') ||
                keyboardDown ||
                pointerDown
            );
        }
    };
}
