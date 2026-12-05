/**
 * Which audio and subtitle tracks a film's file carries, read from the start
 * of the file with ffprobe — before anything is played.
 *
 * Xtream panels rarely say it themselves (`get_vod_info` leaves `audio` and
 * `subtitles` empty on most providers), and a category name such as
 * "Movies Spanish" is no proof: the dub is in the file. ffprobe reads only
 * the container’s header (a few hundred KB, usually 2 to 7 s, slow panels up to 30 s), with the playlist's own
 * headers. ffprobe comes from the system (Homebrew); without it the answer
 * says so instead of guessing. The URL carries the account's credentials:
 * it is never logged.
 */

import { execFile } from 'child_process';
import { existsSync } from 'fs';
import { ipcMain } from 'electron';
import {
    StreamTracksResult,
    XTREAM_CLIENT_USER_AGENT,
} from '@iptvnator/shared/interfaces';

const PROBE_TIMEOUT_MS = 45000;

export interface StreamTracksPayload {
    url: string;
    userAgent?: string | null;
    referer?: string | null;
    origin?: string | null;
}


export interface StreamTracksPayload {
    url: string;
    userAgent?: string | null;
    referer?: string | null;
    origin?: string | null;
}

const PICTURE_SUBTITLES = new Set([
    'hdmv_pgs_subtitle',
    'dvd_subtitle',
    'dvb_subtitle',
    'xsub',
    'dvb_teletext',
]);

const FFPROBE_CANDIDATES = [
    '/opt/homebrew/bin/ffprobe',
    '/usr/local/bin/ffprobe',
    '/usr/bin/ffprobe',
];

export function findFfprobe(exists: (path: string) => boolean = existsSync): string | null {
    return FFPROBE_CANDIDATES.find((path) => exists(path)) ?? null;
}

interface FfprobeStream {
    codec_type?: string;
    codec_name?: string;
    tags?: { language?: string; title?: string };
    disposition?: { forced?: number };
}

/** ffprobe's JSON → the tracks (pure, tested). */
export function parseTracks(json: string): Pick<StreamTracksResult, 'audio' | 'subtitles'> {
    const streams: FfprobeStream[] = (JSON.parse(json)?.streams ?? []) as FfprobeStream[];
    const language = (s: FfprobeStream) => {
        const tag = s.tags?.language?.trim().toLowerCase();
        return tag && tag !== 'und' ? tag : null;
    };
    return {
        audio: streams
            .filter((s) => s.codec_type === 'audio')
            .map((s) => ({ language: language(s), title: s.tags?.title ?? null, codec: s.codec_name ?? null })),
        subtitles: streams
            .filter((s) => s.codec_type === 'subtitle')
            .map((s) => ({
                language: language(s),
                title: s.tags?.title ?? null,
                codec: s.codec_name ?? null,
                text: !PICTURE_SUBTITLES.has(s.codec_name ?? ''),
                forced: s.disposition?.forced === 1,
            })),
    };
}

/** ffprobe's arguments: the playlist's headers, the header only, JSON. */
export function ffprobeArgs(payload: StreamTracksPayload): string[] {
    const headers = [
        payload.referer?.trim() ? `Referer: ${payload.referer.trim()}` : '',
        payload.origin?.trim() ? `Origin: ${payload.origin.trim()}` : '',
    ].filter(Boolean);
    return [
        '-v', 'error',
        '-user_agent', payload.userAgent?.trim() || XTREAM_CLIENT_USER_AGENT,
        ...(headers.length ? ['-headers', headers.join('\r\n') + '\r\n'] : []),
        '-rw_timeout', String((PROBE_TIMEOUT_MS - 5000) * 1000),
        '-show_entries', 'stream=codec_type,codec_name:stream_tags=language,title:stream_disposition=forced',
        '-of', 'json',
        payload.url,
    ];
}

export async function probeStreamTracks(
    payload: StreamTracksPayload,
    ffprobe: string | null = findFfprobe()
): Promise<StreamTracksResult> {
    const empty = { audio: [], subtitles: [] };
    if (!/^https?:\/\//i.test(payload.url ?? '')) {
        return { ok: false, ...empty, error: 'bad-url' };
    }
    if (!ffprobe) {
        return { ok: false, ...empty, error: 'ffprobe-missing' };
    }
    const startedAt = performance.now();
    return new Promise((resolve) => {
        execFile(
            ffprobe,
            ffprobeArgs(payload),
            { timeout: PROBE_TIMEOUT_MS, maxBuffer: 1024 * 1024 },
            (error, stdout) => {
                const latencyMs = Math.round(performance.now() - startedAt);
                if (error) {
                    const timedOut = (error as { killed?: boolean }).killed === true;
                    resolve({ ok: false, ...empty, latencyMs, error: timedOut ? 'timeout' : 'unreadable' });
                    return;
                }
                try {
                    resolve({ ok: true, ...parseTracks(stdout), latencyMs });
                } catch {
                    resolve({ ok: false, ...empty, latencyMs, error: 'unreadable' });
                }
            }
        );
    });
}

export function registerStreamTracksHandlers(): void {
    ipcMain.handle(
        'STREAM_PROBE_TRACKS',
        async (_event, payload: StreamTracksPayload) => probeStreamTracks(payload)
    );
}
