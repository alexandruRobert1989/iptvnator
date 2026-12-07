import { app } from 'electron';
import { appendFileSync, mkdirSync } from 'fs';
import path from 'path';
import { resolveBundledFfmpegPath } from '../../services/embedded-mpv-frame-copy-platform.util';
import { SavedSubtitleStore } from '../../services/saved-subtitles.store';
import {
    embedSubtitles,
    type EmbedOutcome,
} from '../../services/subtitle-embed';

/**
 * What the subtitle step did, one line per event, in the app's log folder
 * (macOS: ~/Library/Logs/<app>/downloads.log): the console of a packaged
 * app is not kept anywhere. Never the stream address (it may carry
 * credentials); file names only.
 */
function logLine(message: string): void {
    const line = `${new Date().toISOString()} ${message}\n`;
    try {
        const dir = app.getPath('logs');
        mkdirSync(dir, { recursive: true });
        appendFileSync(path.join(dir, 'downloads.log'), line);
    } catch {
        // Logging must never stop a download from completing.
    }
    console.log(`[Downloads] ${message}`);
}

/**
 * A finished download gets the subtitles the user saved for that video
 * (« Saved for this video »: the same stream address) as subtitle tracks.
 * Never throws; the download stays as it was when this fails.
 */
export async function embedSavedSubtitlesInDownload(
    streamUrl: string,
    filePath: string
): Promise<EmbedOutcome | null> {
    const fileName = path.basename(filePath);
    try {
        const store = new SavedSubtitleStore(
            path.join(app.getPath('userData'), 'saved-subtitles')
        );
        const subtitles = store.list(streamUrl).map((entry) => ({
            path: store.pathOf(entry),
            name: entry.name,
        }));
        if (subtitles.length === 0) {
            logLine(`${fileName}: no saved subtitles for this video`);
            return null;
        }
        const ffmpegPath = resolveBundledFfmpegPath();
        logLine(
            `${fileName}: adding ${subtitles.length} saved subtitle(s) (${subtitles
                .map((subtitle) => subtitle.name)
                .join(', ')}) with ${ffmpegPath ?? 'no bundled ffmpeg'}`
        );
        const started = Date.now();
        const outcome = await embedSubtitles(filePath, subtitles, ffmpegPath);
        const seconds = ((Date.now() - started) / 1000).toFixed(1);
        if (outcome.error) {
            logLine(
                `${fileName}: subtitles NOT added after ${seconds} s: ${outcome.error}`
            );
        } else if (outcome.added > 0) {
            logLine(
                `${fileName}: added ${outcome.added} subtitle track(s) in ${seconds} s (${outcome.size} bytes)`
            );
        } else {
            logLine(
                `${fileName}: nothing added (this file type cannot hold subtitles, or the saved files are missing)`
            );
        }
        return outcome;
    } catch (error) {
        logLine(
            `${fileName}: subtitles NOT added: ${
                error instanceof Error ? error.stack ?? error.message : String(error)
            }`
        );
        return null;
    }
}
