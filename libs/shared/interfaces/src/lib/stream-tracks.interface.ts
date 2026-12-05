/**
 * The audio and subtitle tracks of a stream, read from the start of its file
 * (ffprobe in the main process) before anything is played.
 */
export interface StreamTrack {
    /** ISO 639 code as the file states it (« fre », « por »), or null. */
    language: string | null;
    title: string | null;
    codec: string | null;
}

export interface StreamSubtitleTrack extends StreamTrack {
    /** Text subtitles (SRT, mov_text, ASS…); false for pictures (PGS, DVD). */
    text: boolean;
    forced: boolean;
}

export interface StreamTracksResult {
    ok: boolean;
    audio: StreamTrack[];
    subtitles: StreamSubtitleTrack[];
    latencyMs?: number;
    /** ffprobe-missing | timeout | unreadable | bad-url */
    error?: string;
}
