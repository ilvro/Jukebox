const express = require('express');
const cors = require('cors');
const ytdlp = require('yt-dlp-exec');
const https = require('https');
const fs = require('fs');
const path = require('path');
const os = require('os');
const { randomUUID } = require('crypto');
const { pipeline } = require('stream/promises');
const { promisify } = require('util');
const { execSync, execFile, spawn } = require('child_process');
const { resolveLinuxGuiEnv, isDisplayInitError } = require('./linux-gui-env');
const app = express();
const port = Number(process.env.JUKEBOX_PORT) || 3000;
const ytdlpPath = execSync('which yt-dlp').toString().trim(); // force latest ytdlp version
const execFileAsync = promisify(execFile);
// Keep generated audio outside the web project. Live Server watches project
// files and would reload the page like an F5 whenever FFmpeg created a temp
// segment under ./temp.
const audioEditDirectory = path.join(os.tmpdir(), 'jukebox-audio-edits');
fs.mkdirSync(audioEditDirectory, { recursive: true });

const allowedOrigins = [
    'https://jukebox-wza8.onrender.com',
    'https://jukebox-backend-16sx.onrender.com',
    'http://127.0.0.1:5500',
    'http://localhost:5500'
];

const corsOptions = {
    origin: function (origin, callback) {
        let isLocalhost = false;
        if (origin) {
            try {
                const { hostname } = new URL(origin);
                isLocalhost = hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '[::1]' || hostname === '::1';
            } catch {}
        }
        if (allowedOrigins.indexOf(origin) !== -1 || !origin || origin === 'null' || isLocalhost) {
            callback(null, true);
        } else {
            callback(new Error('Blocked by CORS'));
        }
    },
    methods: ['POST', 'GET', 'PUT', 'DELETE', 'OPTIONS'],
    allowedHeaders: [
        'Content-Type',
        'Content-Disposition',
        'X-Edit-Start',
        'X-Edit-End',
        'X-Audio-Duration',
        'X-Source-Result',
        'X-Loop-Options',
        'X-Cover-Token',
        'X-Export-Title',
        'X-Preset-Token',
        'X-Preset-Filename'
    ],
    exposedHeaders: ['Content-Disposition'],
    credentials: true,
    optionsSuccessStatus: 200
};

app.use(cors(corsOptions));
app.use(express.json());

const sanitizeFilename = (title) => {
    if (!title) return 'audio';
    
    let sanitized = title
        .replace(/[<>:"/\\|?*]/g, '-')
        .replace(/[—–−]/g, '-')
        .trim()
        .replace(/\s+/g, ' ')
        .replace(/\.+$/g, '');
    
    const maxLength = 200;
    if (sanitized.length > maxLength) {
        const truncated = sanitized.substring(0, maxLength);
        const lastSpace = truncated.lastIndexOf(' ');
        sanitized = lastSpace > maxLength * 0.8 ? truncated.substring(0, lastSpace) : truncated;
    }
    
    return sanitized || 'audio';
};

app.get('/', (req, res) => {
    res.json({ status: 'Server is running' });
});

app.get('/test-ytdlp', async (req, res) => {
    try {
        const result = await ytdlp('https://www.youtube.com/watch?v=-xwZwEcO9R0', {
            dumpSingleJson: true,
            noWarnings: true,
            noCheckCertificates: true,
            noCacheDir: true
        }, {
            youtubeDLPath: ytdlpPath,
            cwd: audioEditDirectory
        });
        res.json({ 
            success: true, 
            title: result.title,
            formats: result.formats?.length 
        });
    } catch (error) {
        res.status(500).json({ 
            success: false, 
            error: error.message,
            stack: error.stack 
        });
    }
});
app.post('/download/youtube/audio', async (req, res) => {
    const url = req.body.message;

    if (!url || !url.startsWith('http')) {
        return res.status(400).json({ success: false, message: 'Invalid URL' });
    }

    const jobId = randomUUID();
    const rawTemplate = path.join(audioEditDirectory, `yt-${jobId}.%(ext)s`);
    const mp3Path = path.join(audioEditDirectory, `yt-${jobId}.mp3`);
    let downloadedRawPath = null;

    const cleanupJobFiles = async () => {
        const filesToRemove = [mp3Path];
        if (downloadedRawPath) {
            filesToRemove.push(downloadedRawPath);
        } else {
            try {
                const entries = await fs.promises.readdir(audioEditDirectory);
                entries
                    .filter(name => name.startsWith(`yt-${jobId}.`))
                    .forEach(name => filesToRemove.push(path.join(audioEditDirectory, name)));
            } catch {}
        }
        await removeTemporaryFiles(filesToRemove);
    };

    try {
        const info = await ytdlp(url, {
            dumpSingleJson: true,
            noWarnings: true,
            noCheckCertificates: true,
            noCacheDir: true
        }, {
            youtubeDLPath: ytdlpPath,
            cwd: audioEditDirectory
        });

        const videoTitle = sanitizeFilename(info.title || 'audio');

        // Download to a seekable local temp file first so ffmpeg reads from exact
        // sample 0 (00:00.000) without losing initial probe frames on a pipe, and
        // writes a complete MP3 with valid Xing/LAME seek headers and Content-Length.
        await ytdlp(url, {
            format: 'bestaudio[ext=m4a]/bestaudio/best',
            output: rawTemplate,
            noWarnings: true,
            noCheckCertificates: true,
            preferFreeFormats: true,
            noCacheDir: true,
            // Let yt-dlp select supported YouTube clients as the service changes.
            noPart: true
        }, {
            youtubeDLPath: ytdlpPath,
            cwd: audioEditDirectory
        });

        const entries = await fs.promises.readdir(audioEditDirectory);
        const rawMatch = entries.find(name => name.startsWith(`yt-${jobId}.`) && !name.endsWith('.mp3'));
        if (!rawMatch) {
            throw new Error('Downloaded audio file not found');
        }
        downloadedRawPath = path.join(audioEditDirectory, rawMatch);

        await runFFmpeg([
            '-i', downloadedRawPath,
            '-vn',
            '-c:a', 'libmp3lame',
            '-b:a', '192k',
            '-write_xing', '1',
            mp3Path
        ]);

        const stat = await fs.promises.stat(mp3Path);
        const encodedFilename = encodeURIComponent(videoTitle)
            .replace(/['()]/g, escape)
            .replace(/\*/g, '%2A');

        res.header('Content-Disposition', `attachment; filename*=UTF-8''${encodedFilename}.mp3`);
        res.header('Content-Type', 'audio/mpeg');
        res.header('Content-Length', String(stat.size));
        res.set('Access-Control-Expose-Headers', 'Content-Disposition');

        await pipeline(fs.createReadStream(mp3Path), res);
    } catch (error) {
        if (error?.code !== 'ERR_STREAM_PREMATURE_CLOSE') {
            console.error('Error in /download/youtube/audio:', error.message);
        }
        if (!res.headersSent) {
            res.status(500).json({ 
                success: false, 
                message: 'Error downloading YouTube audio' 
            });
        } else if (!res.writableEnded) {
            res.end();
        }
    } finally {
        await cleanupJobFiles();
    }
});

app.post('/download/youtube/thumbnail', async (req, res) => {
    const url = req.body.message;

    if (!url || !url.startsWith('http')) {
        return res.status(400).json({ success: false, message: 'Invalid URL' });
    }

    try {
        const info = await ytdlp(url, {
            dumpSingleJson: true,
            noWarnings: true,
            noCheckCertificates: true,
            noCacheDir: true
        }, {
            youtubeDLPath: ytdlpPath,
            cwd: audioEditDirectory
        });

        const thumbnails = info.thumbnails || [];
        const thumbnailUrl = thumbnails.sort((a, b) => 
            (b.width || 0) - (a.width || 0)
        )[0]?.url || info.thumbnail;

        if (!thumbnailUrl) {
            return res.status(404).json({ 
                success: false, 
                message: 'Thumbnail image not found' 
            });
        }

        https.get(thumbnailUrl, (response) => {
            res.setHeader('Content-Type', response.headers['content-type'] || 'image/jpeg');
            response.pipe(res);
        }).on('error', (err) => {
            console.error('Error when searching for thumbnail', err);
            if (!res.headersSent) {
                res.status(500).json({ 
                    success: false, 
                    message: 'Error when downloading thumbnail' 
                });
            }
        });

    } catch (error) {
        console.error('Error in /download/thumbnail:', error.message);
        if (!res.headersSent) {
            res.status(500).json({ 
                success: false, 
                message: 'Error when searching for thumbnail' 
            });
        }
    }
});

let audioEditInProgress = false;

app.get('/edit/audio/status', (req, res) => {
    res.json({ available: true, busy: audioEditInProgress, editVersion: 3, loopExportVersion: 1 });
});

async function removeTemporaryFiles(files) {
    await Promise.all(files.map(file => fs.promises.unlink(file).catch(() => {})));
}

async function runFFmpeg(args) {
    return execFileAsync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', ...args], {
        maxBuffer: 8 * 1024 * 1024
    });
}

app.get('/edit/audio/result/:filename', (req, res) => {
    if (!/^[0-9a-f-]+\.(mp3|m4a|webm|mp4)$/i.test(req.params.filename)) {
        return res.status(400).send('Invalid edited audio filename.');
    }
    const resultPath = path.join(audioEditDirectory, req.params.filename);
    if (!fs.existsSync(resultPath)) return res.status(404).send('Edited audio has expired.');
    res.setHeader('Cache-Control', 'no-store');
    if (typeof req.query.download === 'string' && req.query.download.trim()) {
        const ext = path.extname(req.params.filename);
        const safeBase = sanitizeFilename(req.query.download.replace(/\.[a-z0-9]{2,4}$/i, ''));
        const downloadName = `${safeBase}${ext}`;
        res.setHeader(
            'Content-Disposition',
            `attachment; filename="${downloadName.replace(/"/g, '')}"; filename*=UTF-8''${encodeURIComponent(downloadName)}`
        );
    }
    res.sendFile(resultPath);
});

// Long edits are staged on disk and use FFmpeg stream-copy whenever the
// source codec allows it. This avoids both multi-gigabyte PCM buffers and a
// second giant response Blob in the browser.
app.post('/edit/audio/delete-region', async (req, res) => {
    if (audioEditInProgress) {
        return res.status(429).send('Another long audio edit is already running.');
    }

    const start = Number(req.get('X-Edit-Start'));
    const end = Number(req.get('X-Edit-End'));
    const duration = Number(req.get('X-Audio-Duration'));
    if (![start, end, duration].every(Number.isFinite) ||
        start < 0 || end <= start || duration <= 0 || end > duration + 0.5) {
        return res.status(400).send('Invalid audio selection.');
    }

    audioEditInProgress = true;
    const jobId = randomUUID();
    let inputPath = path.join(audioEditDirectory, `${jobId}.input`);
    const temporaryFiles = [inputPath];
    let outputPath = null;

    try {
        const sourceResult = req.get('X-Source-Result');
        if (sourceResult) {
            if (!/^[0-9a-f-]+\.(mp3|m4a|webm)$/i.test(sourceResult)) {
                throw new Error('Invalid server audio source.');
            }
            inputPath = path.join(audioEditDirectory, sourceResult);
            await fs.promises.access(inputPath, fs.constants.R_OK);
        } else {
            await pipeline(req, fs.createWriteStream(inputPath));
        }

        const probe = await execFileAsync('ffprobe', [
            '-v', 'error', '-select_streams', 'a:0',
            '-show_entries', 'stream=codec_name',
            '-of', 'default=nw=1:nk=1', inputPath
        ]);
        const codec = probe.stdout.trim().toLowerCase();
        const outputFormat = codec === 'mp3' ? 'mp3'
            : codec === 'aac' ? 'm4a'
            : (codec === 'opus' || codec === 'vorbis') ? 'webm'
            : 'mp3';
        const codecArgs = ['mp3', 'aac', 'opus', 'vorbis'].includes(codec)
            ? ['-c:a', 'copy']
            : ['-c:a', 'libmp3lame', '-b:a', '192k'];
        const safeStart = Math.max(0, Math.min(start, duration));
        const safeEnd = Math.max(safeStart, Math.min(end, duration));
        outputPath = path.join(audioEditDirectory, `${jobId}.${outputFormat}`);

        if (safeStart <= 0.001) {
            await runFFmpeg([
                '-ss', String(safeEnd), '-i', inputPath,
                '-map', '0:a:0', '-vn', ...codecArgs, outputPath
            ]);
        } else if (safeEnd >= duration - 0.05) {
            await runFFmpeg([
                '-i', inputPath, '-t', String(safeStart),
                '-map', '0:a:0', '-vn', ...codecArgs, outputPath
            ]);
        } else {
            const beforePath = path.join(audioEditDirectory, `${jobId}-before.${outputFormat}`);
            const afterPath = path.join(audioEditDirectory, `${jobId}-after.${outputFormat}`);
            const concatPath = path.join(audioEditDirectory, `${jobId}-concat.txt`);
            temporaryFiles.push(beforePath, afterPath, concatPath);

            await runFFmpeg([
                '-i', inputPath, '-t', String(safeStart),
                '-map', '0:a:0', '-vn', ...codecArgs, beforePath
            ]);
            await runFFmpeg([
                '-ss', String(safeEnd), '-i', inputPath,
                '-map', '0:a:0', '-vn', ...codecArgs, afterPath
            ]);
            await fs.promises.writeFile(
                concatPath,
                `file '${beforePath}'\nfile '${afterPath}'\n`,
                'utf8'
            );
            await runFFmpeg([
                '-f', 'concat', '-safe', '0', '-i', concatPath,
                '-c', 'copy', outputPath
            ]);
        }

        const filename = path.basename(outputPath);
        res.json({
            url: `${req.protocol}://${req.get('host')}/edit/audio/result/${filename}`,
            duration: duration - (safeEnd - safeStart)
        });
    } catch (error) {
        console.error('FFmpeg audio edit failed:', error.stderr || error);
        if (outputPath) temporaryFiles.push(outputPath);
        if (!res.headersSent) res.status(500).send(error.stderr || 'FFmpeg audio edit failed.');
    } finally {
        await removeTemporaryFiles(temporaryFiles);
        audioEditInProgress = false;
    }
});

const loopExportModulePromise = import('./loop-export.mjs');

app.post('/edit/audio/upload-cover', async (req, res) => {
    const coverToken = `${randomUUID()}.img`;
    const coverPath = path.join(audioEditDirectory, coverToken);
    try {
        await pipeline(req, fs.createWriteStream(coverPath));
        const stat = await fs.promises.stat(coverPath);
        if (!stat.size) {
            await removeTemporaryFiles([coverPath]);
            return res.status(400).send('Empty cover image.');
        }
        // Auto-expire unused cover uploads after 10 minutes
        setTimeout(() => {
            fs.promises.unlink(coverPath).catch(() => {});
        }, 10 * 60 * 1000).unref();
        res.json({ coverToken });
    } catch (error) {
        await removeTemporaryFiles([coverPath]);
        console.error('Cover upload failed:', error);
        if (!res.headersSent) res.status(500).send('Failed to upload cover image.');
    }
});

app.post('/edit/audio/export-loop', async (req, res) => {
    if (audioEditInProgress) {
        return res.status(429).send('Another audio edit or export is already running.');
    }

    let rawOptions;
    try {
        const header = req.get('X-Loop-Options');
        if (!header) throw new Error('Missing loop options.');
        rawOptions = JSON.parse(decodeURIComponent(header));
    } catch (error) {
        return res.status(400).send('Invalid X-Loop-Options header.');
    }

    const { planExtendedLoop, buildLoopFilterComplex } = await loopExportModulePromise;
    let plan;
    try {
        plan = planExtendedLoop(rawOptions);
    } catch (error) {
        return res.status(400).send(error.message || 'Invalid loop export configuration.');
    }

    audioEditInProgress = true;
    const jobId = randomUUID();
    let inputPath = path.join(audioEditDirectory, `${jobId}.input`);
    const temporaryFiles = [inputPath];
    let outputPath = null;

    try {
        const sourceResult = req.get('X-Source-Result');
        if (sourceResult) {
            if (!/^[0-9a-f-]+\.(mp3|m4a|webm)$/i.test(sourceResult)) {
                throw new Error('Invalid server audio source.');
            }
            inputPath = path.join(audioEditDirectory, sourceResult);
            await fs.promises.access(inputPath, fs.constants.R_OK);
        } else {
            await pipeline(req, fs.createWriteStream(inputPath));
        }

        let coverPath = null;
        const coverToken = req.get('X-Cover-Token');
        if (plan.format === 'mp4' && coverToken) {
            if (/^[0-9a-f-]+\.img$/i.test(coverToken)) {
                const candidate = path.join(audioEditDirectory, coverToken);
                if (fs.existsSync(candidate)) {
                    coverPath = candidate;
                    temporaryFiles.push(coverPath);
                }
            }
        }

        const probe = await execFileAsync('ffprobe', [
            '-v', 'error', '-select_streams', 'a:0',
            '-show_entries', 'stream=sample_rate',
            '-of', 'default=nw=1:nk=1', inputPath
        ]);
        const sampleRate = Number(probe.stdout.trim()) || 48000;

        const { filterComplex, audioOutLabel } = buildLoopFilterComplex(plan, sampleRate);
        const ext = plan.format === 'mp4' ? 'mp4' : 'mp3';
        outputPath = path.join(audioEditDirectory, `${jobId}.${ext}`);

        if (plan.format === 'mp4') {
            const videoArgs = coverPath
                ? [
                    '-loop', '1', '-framerate', '1', '-i', coverPath,
                    '-filter_complex',
                    `${filterComplex};[1:v]scale=1280:720:force_original_aspect_ratio=decrease,pad=1280:720:(ow-iw)/2:(oh-ih)/2:color=black,setsar=1,format=yuv420p[outv]`,
                    '-map', '[outv]',
                    '-map', audioOutLabel
                ]
                : [
                    '-f', 'lavfi', '-i', `color=c=#121212:s=1280x720:r=1:d=${plan.totalDuration}`,
                    '-filter_complex', filterComplex,
                    '-map', '1:v',
                    '-map', audioOutLabel
                ];

            await runFFmpeg([
                '-i', inputPath,
                ...videoArgs,
                '-c:v', 'libx264', '-tune', 'stillimage', '-preset', 'veryfast',
                '-pix_fmt', 'yuv420p',
                '-c:a', 'aac', '-b:a', '192k',
                '-movflags', '+faststart',
                '-t', String(plan.totalDuration),
                '-shortest',
                outputPath
            ]);
        } else {
            await runFFmpeg([
                '-i', inputPath,
                '-filter_complex', filterComplex,
                '-map', audioOutLabel,
                '-c:a', 'libmp3lame', '-b:a', '192k',
                outputPath
            ]);
        }

        const filename = path.basename(outputPath);
        const rawTitle = req.get('X-Export-Title')
            ? decodeURIComponent(req.get('X-Export-Title'))
            : 'extended-loop';
        const downloadParam = encodeURIComponent(`${sanitizeFilename(rawTitle)}.${ext}`);

        // Clean up exported files after 15 minutes so temp storage stays tidy
        setTimeout(() => {
            fs.promises.unlink(outputPath).catch(() => {});
        }, 15 * 60 * 1000).unref();

        res.json({
            url: `${req.protocol}://${req.get('host')}/edit/audio/result/${filename}?download=${downloadParam}`,
            filename: `${sanitizeFilename(rawTitle)}.${ext}`,
            duration: plan.totalDuration,
            repetitions: plan.repetitions,
            format: plan.format
        });
    } catch (error) {
        console.error('FFmpeg loop export failed:', error.stderr || error);
        if (outputPath) temporaryFiles.push(outputPath);
        if (!res.headersSent) res.status(500).send(error.stderr || error.message || 'FFmpeg loop export failed.');
    } finally {
        await removeTemporaryFiles(temporaryFiles);
        audioEditInProgress = false;
    }
});

// ---------------- Local Preset Folder Support (Firefox / Non-Chromium) ----------------
const authorizedPresetDirectories = new Map();

function resolvePresetFilePath(token, filename) {
    const dirPath = token ? authorizedPresetDirectories.get(token) : null;
    if (!dirPath) {
        const err = new Error('Unauthorized preset directory token.');
        err.statusCode = 403;
        throw err;
    }
    if (typeof filename !== 'string' ||
        !filename ||
        path.basename(filename) !== filename ||
        filename.includes('/') ||
        filename.includes('\\') ||
        filename === '.' ||
        filename === '..' ||
        !/\.(json|mp3|jpg|jpeg|png|webp|gif|avif)$/i.test(filename)) {
        const err = new Error(`Invalid preset filename: ${filename}`);
        err.statusCode = 400;
        throw err;
    }
    return { dirPath, filePath: path.join(dirPath, filename) };
}

async function pickNativeDirectory() {
    if (process.platform === 'win32') {
        const psScript = [
            'Add-Type -AssemblyName System.Windows.Forms;',
            '$f = New-Object System.Windows.Forms.FolderBrowserDialog;',
            '$f.Description = "Select Preset Folder";',
            '$f.ShowNewFolderButton = $true;',
            'if ($f.ShowDialog() -eq [System.Windows.Forms.DialogResult]::OK) { Write-Output $f.SelectedPath }'
        ].join(' ');
        const { stdout } = await execFileAsync('powershell', ['-NoProfile', '-STA', '-Command', psScript]);
        return stdout.trim() || null;
    }

    if (process.platform === 'darwin') {
        try {
            const { stdout } = await execFileAsync('osascript', [
                '-e', 'POSIX path of (choose folder with prompt "Select Preset Folder")'
            ]);
            return stdout.trim() || null;
        } catch (err) {
            if (err.code === 1) return null;
            throw err;
        }
    }

    let systemdEnvText = '';
    try {
        const { stdout } = await execFileAsync('systemctl', ['--user', 'show-environment'], { timeout: 1500 });
        systemdEnvText = stdout;
    } catch {
        // Ignore when systemd user session is unavailable.
    }
    const guiEnv = resolveLinuxGuiEnv(process.env, { systemdEnvText });
    if (!guiEnv.WAYLAND_DISPLAY && !guiEnv.DISPLAY) {
        throw new Error('No active Linux display session available for native folder picker.');
    }

    const candidates = [
        ['zenity', ['--file-selection', '--directory', '--title=Select Preset Folder']],
        ['kdialog', ['--getexistingdirectory', os.homedir(), '--title', 'Select Preset Folder']],
        ['yad', ['--file', '--directory', '--title=Select Preset Folder']]
    ];

    let lastError = null;
    for (const [cmd, args] of candidates) {
        try {
            const { stdout } = await execFileAsync(cmd, args, { env: guiEnv });
            return stdout.trim() || null;
        } catch (err) {
            if (err.code === 1 && !err.signal && !isDisplayInitError(err.stderr || '')) {
                return null; // User cancelled the dialog
            }
            lastError = err;
        }
    }
    throw lastError || new Error('No native folder picker available.');
}

app.post('/preset/pick-directory', async (req, res) => {
    try {
        const selectedDir = await pickNativeDirectory();
        if (!selectedDir) {
            return res.json({ available: true, cancelled: true });
        }
        const resolvedDir = path.resolve(selectedDir);
        const stat = await fs.promises.stat(resolvedDir);
        if (!stat.isDirectory()) {
            return res.status(400).json({ available: true, error: 'Selected path is not a directory.' });
        }

        const entries = await fs.promises.readdir(resolvedDir, { withFileTypes: true });
        const files = entries.filter(e => e.isFile()).map(e => e.name);
        const token = randomUUID();
        authorizedPresetDirectories.set(token, resolvedDir);

        res.json({
            available: true,
            cancelled: false,
            token,
            directoryName: path.basename(resolvedDir),
            files
        });
    } catch (error) {
        console.warn('Native directory picker unavailable:', error.message);
        res.json({ available: false, error: error.message });
    }
});

app.get('/preset/file', async (req, res) => {
    try {
        const token = req.get('X-Preset-Token') || req.query.token;
        const filename = req.get('X-Preset-Filename') || req.query.name;
        const { filePath } = resolvePresetFilePath(token, filename);
        await fs.promises.access(filePath, fs.constants.R_OK);
        res.setHeader('Cache-Control', 'no-store');
        res.sendFile(filePath);
    } catch (error) {
        if (error.code === 'ENOENT') return res.status(404).json({ error: 'NotFoundError' });
        res.status(error.statusCode || 500).json({ error: error.message });
    }
});

app.put('/preset/file', async (req, res) => {
    let tempPath = null;
    try {
        const token = req.get('X-Preset-Token') || req.query.token;
        const filename = req.get('X-Preset-Filename') || req.query.name;
        const { dirPath, filePath } = resolvePresetFilePath(token, filename);
        tempPath = path.join(dirPath, `.${filename}.${randomUUID()}.tmp`);
        await pipeline(req, fs.createWriteStream(tempPath));
        await fs.promises.rename(tempPath, filePath);
        tempPath = null;
        res.json({ ok: true });
    } catch (error) {
        if (tempPath) await fs.promises.unlink(tempPath).catch(() => {});
        res.status(error.statusCode || 500).json({ error: error.message });
    }
});

app.post('/preset/copy', async (req, res) => {
    try {
        const { token, sourceName, targetName } = req.body || {};
        const source = resolvePresetFilePath(token, sourceName);
        const target = resolvePresetFilePath(token, targetName);
        await fs.promises.copyFile(source.filePath, target.filePath);
        res.json({ ok: true });
    } catch (error) {
        if (error.code === 'ENOENT') return res.status(404).json({ error: 'NotFoundError' });
        res.status(error.statusCode || 500).json({ error: error.message });
    }
});

app.delete('/preset/file', async (req, res) => {
    try {
        const token = req.get('X-Preset-Token') || req.query.token;
        const filename = req.get('X-Preset-Filename') || req.query.name;
        const { filePath } = resolvePresetFilePath(token, filename);
        await fs.promises.unlink(filePath);
        res.json({ ok: true });
    } catch (error) {
        if (error.code === 'ENOENT') return res.status(404).json({ error: 'NotFoundError' });
        res.status(error.statusCode || 500).json({ error: error.message });
    }
});

app.use((err, req, res, next) => {
    console.error('Global error:', err);
    if (!res.headersSent) {
        res.status(500).json({ 
            success: false, 
            message: 'Server internal error' 
        });
    }
});

app.listen(port, () => {
    console.log(`Running on http://localhost:${port}`);
});
