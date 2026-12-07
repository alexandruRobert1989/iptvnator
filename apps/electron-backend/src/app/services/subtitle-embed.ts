import { spawn } from 'child_process';
import { copyFileSync, existsSync, renameSync, rmSync, statSync, unlinkSync } from 'fs';
import os from 'os';
import path from 'path';

/**
 * Puts the subtitles saved for a video into a downloaded copy of it, as
 * subtitle tracks, with the bundled ffmpeg tool. Nothing is re-encoded:
 * picture and sound are copied as they are, so it takes seconds. The
 * download is replaced only by a complete copy; any failure leaves it as
 * it was.
 */

export interface SubtitleToEmbed {
    /** The saved copy on disk. */
    path: string;
    /** The name the user loaded it under, e.g. "Film.fr.srt". */
    name: string;
}

export interface SubtitleEmbedPlan {
    args: string[];
    outputPath: string;
}

/** Containers that can hold text subtitles, and the subtitle format used. */
const CONTAINERS: Record<string, 'matroska' | 'mp4'> = {
    '.mkv': 'matroska',
    '.mp4': 'mp4',
    '.m4v': 'mp4',
    '.mov': 'mp4',
};

/** ISO 639-1 -> the ISO 639-2 code containers store. */
const LANGUAGES: Record<string, string> = {
    ar: 'ara',
    de: 'ger',
    en: 'eng',
    es: 'spa',
    fr: 'fre',
    it: 'ita',
    ja: 'jpn',
    ko: 'kor',
    nl: 'dut',
    pl: 'pol',
    pt: 'por',
    ro: 'rum',
    ru: 'rus',
    tr: 'tur',
    uk: 'ukr',
    zh: 'chi',
};

/** "Film.fr.srt" -> "fre"; no recognisable language part -> null. */
export function subtitleLanguage(name: string): string | null {
    const parts = path.parse(name).name.toLowerCase().split('.');
    if (parts.length < 2) {
        return null;
    }
    const code = parts[parts.length - 1];
    if (LANGUAGES[code]) {
        return LANGUAGES[code];
    }
    return Object.values(LANGUAGES).includes(code) ? code : null;
}

function subtitleCodec(
    container: 'matroska' | 'mp4',
    subtitleName: string
): string {
    if (container === 'mp4') {
        return 'mov_text';
    }
    return /\.(ass|ssa)$/i.test(subtitleName) ? 'ass' : 'srt';
}

/**
 * The ffmpeg command for one download, or null when its container cannot
 * hold subtitles or there is nothing to add. The added tracks come right
 * after the picture and sound, before any subtitle the file already had.
 */
export function planSubtitleEmbed(
    videoPath: string,
    subtitles: SubtitleToEmbed[],
    workDir: string = os.tmpdir()
): SubtitleEmbedPlan | null {
    const extension = path.extname(videoPath).toLowerCase();
    const container = CONTAINERS[extension];
    if (!container || subtitles.length === 0) {
        return null;
    }
    // ffmpeg writes in the app's own temporary folder: macOS refuses it
    // folders such as Downloads (privacy protection), where the app itself
    // may write. The app then moves the finished copy in place.
    const outputPath = path.join(
        workDir,
        `iptvnator-subtitles-${process.pid}-${Date.now()}${extension}`
    );
    const args = ['-nostdin', '-v', 'error', '-y', '-i', videoPath];
    for (const subtitle of subtitles) {
        args.push('-i', subtitle.path);
    }
    args.push('-map', '0:v?', '-map', '0:a?');
    subtitles.forEach((_, index) => args.push('-map', `${index + 1}:0`));
    args.push('-map', '0:s?');
    if (container === 'matroska') {
        // Fonts carried by .ass subtitles of the original file.
        args.push('-map', '0:t?');
    }
    args.push('-c', 'copy');
    subtitles.forEach((subtitle, index) => {
        args.push(
            `-c:s:${index}`,
            subtitleCodec(container, subtitle.name),
            `-metadata:s:s:${index}`,
            `title=${path.parse(subtitle.name).name}`
        );
        const language = subtitleLanguage(subtitle.name);
        if (language) {
            args.push(`-metadata:s:s:${index}`, `language=${language}`);
        }
    });
    args.push('-f', container === 'matroska' ? 'matroska' : 'mp4', outputPath);
    return { args, outputPath };
}

export type FfmpegRunner = (
    ffmpegPath: string,
    args: string[],
    timeoutMs: number
) => Promise<{ code: number | null; stderr: string }>;

export const runFfmpeg: FfmpegRunner = (ffmpegPath, args, timeoutMs) =>
    new Promise((resolve) => {
        const child = spawn(ffmpegPath, args, {
            stdio: ['ignore', 'ignore', 'pipe'],
        });
        let stderr = '';
        child.stderr?.on('data', (chunk: Buffer) => {
            stderr = (stderr + chunk.toString()).slice(-4000);
        });
        const timer = setTimeout(() => child.kill('SIGKILL'), timeoutMs);
        child.on('error', (error) => {
            clearTimeout(timer);
            resolve({ code: null, stderr: error.message });
        });
        child.on('close', (code) => {
            clearTimeout(timer);
            resolve({ code, stderr });
        });
    });

const TIMEOUT_MS = 20 * 60 * 1000;

/** Replaces `target` with `source`; another disk = copy, then remove. */
function moveOver(source: string, target: string): void {
    try {
        renameSync(source, target);
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EXDEV') {
            throw error;
        }
        const staged = `${target}.subtitles-partial`;
        try {
            copyFileSync(source, staged);
            renameSync(staged, target);
        } finally {
            rmSync(staged, { force: true });
            unlinkSync(source);
        }
    }
}

export interface EmbedOutcome {
    /** Tracks added; 0 = the file was left as it was. */
    added: number;
    /** The file's size afterwards. */
    size: number;
    /** Why nothing was added, when something should have been. */
    error?: string;
}

/**
 * Adds the subtitles to the finished download in place. Never throws: on
 * any failure the download stays as it was and `error` says why.
 */
export async function embedSubtitles(
    videoPath: string,
    subtitles: SubtitleToEmbed[],
    ffmpegPath: string | null,
    run: FfmpegRunner = runFfmpeg,
    workDir: string = os.tmpdir()
): Promise<EmbedOutcome> {
    const sizeOf = (filePath: string) => statSync(filePath).size;
    let originalSize = 0;
    try {
        originalSize = sizeOf(videoPath);
    } catch (error) {
        return { added: 0, size: 0, error: String(error) };
    }
    const available = subtitles.filter((subtitle) => existsSync(subtitle.path));
    const plan = planSubtitleEmbed(videoPath, available, workDir);
    if (!plan) {
        return { added: 0, size: originalSize };
    }
    if (!ffmpegPath) {
        return {
            added: 0,
            size: originalSize,
            error: 'ffmpeg is not bundled with this build',
        };
    }
    const cleanUp = () => rmSync(plan.outputPath, { force: true });
    try {
        const result = await run(ffmpegPath, plan.args, TIMEOUT_MS);
        if (result.code !== 0) {
            cleanUp();
            return {
                added: 0,
                size: originalSize,
                error: `ffmpeg exited with ${result.code}: ${result.stderr.trim()}`,
            };
        }
        // Copying every packet keeps the size; a much smaller file means
        // ffmpeg stopped early.
        const outputSize = sizeOf(plan.outputPath);
        if (outputSize < originalSize * 0.98) {
            cleanUp();
            return {
                added: 0,
                size: originalSize,
                error: `the copy is incomplete (${outputSize} of ${originalSize} bytes)`,
            };
        }
        moveOver(plan.outputPath, videoPath);
        return { added: available.length, size: outputSize };
    } catch (error) {
        cleanUp();
        return { added: 0, size: originalSize, error: String(error) };
    }
}
