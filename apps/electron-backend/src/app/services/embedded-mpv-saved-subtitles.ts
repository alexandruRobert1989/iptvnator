import { existsSync } from 'fs';
import type {
    EmbeddedMpvSavedSubtitle,
    EmbeddedMpvSession,
    EmbeddedMpvSubtitleTrack,
} from '@iptvnator/shared/interfaces';
import type {
    SavedSubtitleChoice,
    SavedSubtitleEntry,
    SavedSubtitleStore,
    SubtitleSlot,
} from './saved-subtitles.store';

/** The engine calls this needs; only the frame-copy engine has them all. */
export interface SavedSubtitleEngine {
    addSavedSubtitle?(sessionId: string, filePath: string, title: string): void;
    removeSubtitleTrack?(sessionId: string, trackId: number): void;
    setSubtitleTrack?(sessionId: string, trackId: number): void;
    setSecondarySubtitleTrack?(sessionId: string, trackId: number): void;
}

interface SessionState {
    streamUrl: string;
    phase: 'waiting' | 'adding' | 'done';
    polls: number;
    /** Re-adds for this load: a file mpv refuses is not retried forever. */
    attempts: number;
    tracks: EmbeddedMpvSubtitleTrack[];
    /**
     * Files the user just loaded: the caller adds them itself, so they are
     * not added again while mpv has not listed them yet (path -> polls).
     */
    loading: Map<string, number>;
}

/** Polls (500 ms each) to wait for added files before giving up on them. */
const ADD_WAIT_POLLS = 6;
const MAX_ATTEMPTS = 3;

/**
 * Loads the subtitles saved for a video each time it plays, then shows the
 * first/second subtitle the user last chose for it, and remembers new
 * choices. Runs in the main process from the session poll.
 */
export class EmbeddedMpvSavedSubtitles {
    private readonly sessions = new Map<string, SessionState>();

    constructor(
        private readonly store: () => SavedSubtitleStore | null,
        private readonly engine: () => SavedSubtitleEngine
    ) {}

    supported(): boolean {
        const engine = this.engine();
        return (
            this.store() !== null &&
            typeof engine.addSavedSubtitle === 'function' &&
            typeof engine.removeSubtitleTrack === 'function'
        );
    }

    /**
     * Called with every session snapshot. Marks the saved tracks and returns
     * the video's saved subtitles (undefined when the engine cannot).
     */
    observe(
        sessionId: string,
        payload: EmbeddedMpvSession
    ): EmbeddedMpvSavedSubtitle[] | undefined {
        const store = this.store();
        if (!store || !this.supported() || !payload.streamUrl) {
            return undefined;
        }
        const saved = this.available(store, payload.streamUrl);
        const state = this.stateFor(sessionId, payload);
        state.tracks = payload.subtitleTracks;
        const trackOf = (entry: SavedSubtitleEntry) =>
            payload.subtitleTracks.find(
                (track) => track.externalPath === store.pathOf(entry)
            );

        if (payload.status === 'playing' || payload.status === 'paused') {
            for (const [filePath, polls] of state.loading) {
                const listed = payload.subtitleTracks.some(
                    (track) => track.externalPath === filePath
                );
                if (listed || polls >= ADD_WAIT_POLLS) {
                    state.loading.delete(filePath);
                } else {
                    state.loading.set(filePath, polls + 1);
                }
            }
            const missing = saved.filter(
                (entry) =>
                    !trackOf(entry) && !state.loading.has(store.pathOf(entry))
            );
            if (
                state.phase === 'waiting' ||
                (state.phase === 'done' && missing.length > 0)
            ) {
                this.addMissing(sessionId, store, missing, state);
            } else if (state.phase === 'adding') {
                state.polls++;
                if (missing.length === 0 || state.polls >= ADD_WAIT_POLLS) {
                    this.applyChoices(sessionId, store, payload, saved);
                    state.phase = 'done';
                }
            }
        }

        for (const track of payload.subtitleTracks) {
            const entry = saved.find(
                (candidate) => track.externalPath === store.pathOf(candidate)
            );
            if (entry) {
                track.savedId = entry.id;
            }
        }
        return saved.map((entry) => ({
            id: entry.id,
            name: entry.name,
            trackId: trackOf(entry)?.id ?? null,
        }));
    }

    /**
     * A file the user loads: kept for this video and remembered as the
     * chosen subtitle. Returns the kept copy's path, and the track it
     * already is when it is loaded (then it is selected instead of added
     * twice), and the name to give the track.
     */
    save(
        sessionId: string,
        streamUrl: string,
        sourcePath: string,
        slot: SubtitleSlot
    ): { path: string; trackId: number | null; title: string } | null {
        const store = this.store();
        if (!store || !this.supported() || !streamUrl) {
            return null;
        }
        const entry = store.add(streamUrl, sourcePath);
        store.remember(streamUrl, slot, { saved: entry.id });
        const filePath = store.pathOf(entry);
        const state = this.sessions.get(sessionId);
        const loaded = state?.tracks.find(
            (track) => track.externalPath === filePath
        );
        if (!loaded) {
            state?.loading.set(filePath, 0);
        }
        return { path: filePath, trackId: loaded?.id ?? null, title: entry.name };
    }

    /** A track the user picked: remembered for this video. */
    remember(
        sessionId: string,
        streamUrl: string,
        slot: SubtitleSlot,
        trackId: number
    ): void {
        const store = this.store();
        if (!store || !this.supported() || !streamUrl) {
            return;
        }
        const track = this.sessions
            .get(sessionId)
            ?.tracks.find((candidate) => candidate.id === trackId);
        const saved = store
            .list(streamUrl)
            .find((entry) => track?.externalPath === store.pathOf(entry));
        const choice: SavedSubtitleChoice =
            trackId < 0
                ? 'off'
                : saved
                  ? { saved: saved.id }
                  : { track: trackId };
        store.remember(streamUrl, slot, choice);
    }

    remove(sessionId: string, streamUrl: string, savedId: string): void {
        const store = this.store();
        if (!store || !streamUrl) {
            return;
        }
        const entry = store.remove(streamUrl, savedId);
        const track = entry
            ? this.sessions
                  .get(sessionId)
                  ?.tracks.find(
                      (candidate) =>
                          candidate.externalPath === store.pathOf(entry)
                  )
            : undefined;
        if (track) {
            this.engine().removeSubtitleTrack?.(sessionId, track.id);
        }
    }

    forget(sessionId: string): void {
        this.sessions.delete(sessionId);
    }

    private available(
        store: SavedSubtitleStore,
        streamUrl: string
    ): SavedSubtitleEntry[] {
        return store
            .list(streamUrl)
            .filter((entry) => existsSync(store.pathOf(entry)));
    }

    private stateFor(
        sessionId: string,
        payload: EmbeddedMpvSession
    ): SessionState {
        let state = this.sessions.get(sessionId);
        const reloading =
            payload.status === 'loading' || payload.status === 'idle';
        if (!state || state.streamUrl !== payload.streamUrl) {
            state = {
                streamUrl: payload.streamUrl,
                phase: 'waiting',
                polls: 0,
                attempts: 0,
                tracks: [],
                loading: new Map(),
            };
            this.sessions.set(sessionId, state);
        } else if (reloading && state.phase !== 'waiting') {
            // A new load (reconnect, replay): its tracks start empty.
            state.phase = 'waiting';
            state.polls = 0;
            state.attempts = 0;
        }
        return state;
    }

    private addMissing(
        sessionId: string,
        store: SavedSubtitleStore,
        missing: SavedSubtitleEntry[],
        state: SessionState
    ): void {
        if (state.attempts >= MAX_ATTEMPTS) {
            state.phase = 'done';
            return;
        }
        state.attempts++;
        for (const entry of missing) {
            this.engine().addSavedSubtitle?.(
                sessionId,
                store.pathOf(entry),
                entry.name
            );
        }
        state.phase = 'adding';
        state.polls = 0;
    }

    private applyChoices(
        sessionId: string,
        store: SavedSubtitleStore,
        payload: EmbeddedMpvSession,
        saved: SavedSubtitleEntry[]
    ): void {
        const resolve = (choice: SavedSubtitleChoice | undefined) => {
            if (choice === undefined) {
                return undefined;
            }
            if (choice === 'off') {
                return -1;
            }
            if ('track' in choice) {
                return payload.subtitleTracks.some((t) => t.id === choice.track)
                    ? choice.track
                    : undefined;
            }
            const entry = saved.find(
                (candidate) => candidate.id === choice.saved
            );
            return entry
                ? payload.subtitleTracks.find(
                      (track) => track.externalPath === store.pathOf(entry)
                  )?.id
                : undefined;
        };
        const engine = this.engine();
        const primary = resolve(store.choice(payload.streamUrl, 'primary'));
        if (
            primary !== undefined &&
            primary !== (payload.selectedSubtitleTrackId ?? -1)
        ) {
            engine.setSubtitleTrack?.(sessionId, primary);
        }
        const secondary = resolve(store.choice(payload.streamUrl, 'secondary'));
        if (
            secondary !== undefined &&
            secondary !== (payload.selectedSecondarySubtitleTrackId ?? -1)
        ) {
            engine.setSecondarySubtitleTrack?.(sessionId, secondary);
        }
    }
}
