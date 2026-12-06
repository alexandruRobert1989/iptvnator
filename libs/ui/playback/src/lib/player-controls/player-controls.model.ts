import type { Signal } from '@angular/core';
import type {
    PlayerSubtitleStyle,
    SecondarySubtitleLayout,
} from '@iptvnator/shared/interfaces';
import type { PlayerStreamStatsSource } from './player-stream-stats.model';

export type PlayerStatus =
    'idle' | 'loading' | 'playing' | 'paused' | 'ended' | 'error';

/** Which controls an engine supports. A control is only rendered when its flag is true. */
export interface PlayerControlsCapabilities {
    seek: boolean; // scrub bar / ±10s (VOD)
    volume: boolean;
    audioTracks: boolean;
    subtitles: boolean;
    /** Loading an external subtitle file (.srt/.vtt, mpv also .ass). */
    externalSubtitles: boolean;
    /** Adjusting the subtitle timing offset for the current playback. */
    subtitleDelay: boolean;
    /** Adjusting subtitle text size and color. */
    subtitleStyle: boolean;
    /** A second subtitle shown with the first, its file, position and size. */
    secondarySubtitles?: boolean;
    /** Loaded subtitle files are kept per video and can be removed. */
    savedSubtitles?: boolean;
    /** Manifest-driven: true only when the source exposes >1 video rendition. */
    qualityLevels: boolean;
    playbackSpeed: boolean;
    aspectRatio: boolean;
    recording: boolean;
    pictureInPicture: boolean;
    fullscreen: boolean;
    seriesNavigation: boolean;
    /** Engine can report live stream data (resolution, frame rate, bitrate). */
    streamStats: boolean;
}

// Canonical shape lives in @iptvnator/shared/interfaces so the Electron main
// process validates IPC payloads against the identical contract.
export type { PlayerSubtitleStyle, SecondarySubtitleLayout };

/** The second subtitle: which track (none selected = off) and where. */
export interface PlayerSecondarySubtitleState {
    tracks: PlayerTrack[];
    layout: SecondarySubtitleLayout;
}

export interface PlayerTrack {
    id: number;
    label: string; // adapter pre-computes the display label
    selected: boolean;
    /** Subtitle tracks only: a file the app keeps for this video. */
    savedId?: string;
}

/** A subtitle file kept for the playing video. */
export interface PlayerSavedSubtitle {
    id: string;
    name: string;
}

/** One sound output the engine can play to ("auto" = the system output). */
export interface PlayerAudioDevice {
    id: string;
    label: string;
    selected: boolean;
}

/**
 * `setQualityLevel(AUTO_QUALITY_LEVEL_ID)` re-enables the engine's adaptive
 * (ABR) selection, mirroring how `setSubtitleTrack(-1)` means "off".
 */
export const AUTO_QUALITY_LEVEL_ID = -1;

/**
 * Content title lines rendered over the player while the controls are visible
 * in fullscreen. Hosts pass display-ready strings; the controls never derive
 * them from playback data.
 */
export interface PlayerMediaTitle {
    /** Movie title, channel name, or series name. */
    primary: string;
    /** Optional second line, e.g. the "S01E03" label for series episodes. */
    secondary?: string | null;
}

/**
 * One stretch of the timeline the track draws as its own segment — a chapter
 * of a film, a programme of a catch-up recording. Hosts pass display-ready
 * titles; the controls clamp, order and gap-fill the list themselves.
 */
export interface PlayerTimelineSegment {
    startSeconds: number;
    endSeconds: number;
    /** Shown in the hover label as `Title · 12:40`; null for a plain gap. */
    title: string | null;
}

/**
 * The episode after the current one, for the "Up next" card. Series hosts
 * build it from their episode list; the controls decide when to show it.
 */
export interface PlayerUpNextItem {
    /** `S01E03`. */
    label: string;
    title: string;
    thumbnailUrl: string | null;
    /** Watch progress in percent (0–100); null when never started. */
    progressPercent: number | null;
}

export interface PlayerPreset<T> {
    value: T;
    label: string;
}

export interface PlayerRecordingState {
    active: boolean;
    /** Seconds since recording started; adapter computes via a 1s tick. */
    elapsedSeconds: number;
    /** Persistent status text (e.g. "Saved to …" / error). null when none. */
    message: string | null;
    /** Changes when recording ownership moves to another playback/session. */
    transitionKey?: string | null;
}

export interface PlayerControlsState {
    status: PlayerStatus;
    /** Loading/error text for the player surface; '' when nothing to show. */
    statusMessage: string;
    stalled: boolean;
    positionSeconds: number;
    durationSeconds: number | null;
    isLive: boolean;
    canSeek: boolean;
    volume: number; // 0..1
    audioTracks: PlayerTrack[];
    /**
     * Sound outputs to choose from; absent or empty when the engine cannot
     * switch output (the "Sound output" menu is then hidden).
     */
    audioDevices?: PlayerAudioDevice[];
    subtitleTracks: PlayerTrack[];
    /** True when a subtitle track is active (selected id !== null/off). */
    subtitlesEnabled: boolean;
    /** Current subtitle timing offset; positive shows subtitles later. */
    subtitleDelaySeconds: number;
    /** Current subtitle presentation preferences. */
    subtitleStyle: PlayerSubtitleStyle;
    /** Absent when the engine cannot show a second subtitle. */
    secondarySubtitle?: PlayerSecondarySubtitleState;
    /** Subtitle files kept for this video; absent when the engine cannot. */
    savedSubtitles?: PlayerSavedSubtitle[];
    /**
     * Per-level quality options ("1080p", …). A level reports `selected` only
     * while a manual selection is active; with ABR on, none is selected.
     */
    qualityLevels: PlayerTrack[];
    /** True while the engine picks the quality level itself (ABR/auto). */
    qualityAutoEnabled: boolean;
    playbackSpeed: number;
    speedPresets: ReadonlyArray<PlayerPreset<number>>;
    aspectRatio: string;
    aspectPresets: ReadonlyArray<PlayerPreset<string>>;
    recording: PlayerRecordingState;
    pictureInPictureActive: boolean;
    canPictureInPicture: boolean;
    canPreviousEpisode: boolean;
    canNextEpisode: boolean;
}

/** Imperative command surface. All fire-and-forget (void). */
export interface PlayerControlsCommands {
    togglePlay(): void;
    seekTo(seconds: number): void;
    seekBy(deltaSeconds: number): void;
    setVolume(value: number): void; // 0..1
    setAudioTrack(id: number): void;
    /** Sends the sound to one of `state.audioDevices` (optional per engine). */
    setAudioDevice?(id: string): void;
    setSubtitleTrack(id: number): void; // -1 = off
    /** Opens the engine's subtitle file picker; loads + selects the file. */
    addExternalSubtitleFile(): void;
    setSubtitleDelay(seconds: number): void;
    setSubtitleStyle(style: PlayerSubtitleStyle): void;
    /** Second subtitle (optional per engine); -1 = off. */
    setSecondarySubtitleTrack?(id: number): void;
    /** Opens the subtitle file picker; shows the file as the second one. */
    addSecondarySubtitleFile?(): void;
    setSecondarySubtitleLayout?(layout: SecondarySubtitleLayout): void;
    /** Forgets a subtitle kept for this video and deletes the app's copy. */
    removeSavedSubtitle?(savedId: string): void;
    setQualityLevel(id: number): void; // AUTO_QUALITY_LEVEL_ID (-1) = auto
    setPlaybackSpeed(speed: number): void;
    setAspectRatio(value: string): void;
    toggleRecording(): void;
    togglePictureInPicture(): void;
}

/**
 * What any engine implements to drive the shared controls. Intentionally has NO
 * component-lifecycle assumptions — a controller may live above the router
 * (background-playback readiness, subissue 04). Episode navigation and
 * fullscreen are NOT here: they are controls-component outputs / DOM affordances.
 */
export interface PlayerController {
    readonly capabilities: Signal<PlayerControlsCapabilities>;
    readonly state: Signal<PlayerControlsState>;
    readonly commands: PlayerControlsCommands;
    /**
     * Optional live stream diagnostics behind the controls' info popover.
     * Absent (or paired with a false `streamStats` capability) means the
     * engine reports nothing and the info button is not rendered.
     */
    readonly streamStats?: PlayerStreamStatsSource;
}
