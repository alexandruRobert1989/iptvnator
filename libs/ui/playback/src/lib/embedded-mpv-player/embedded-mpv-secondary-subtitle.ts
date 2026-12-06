import { signal } from '@angular/core';
import {
    DEFAULT_SECONDARY_SUBTITLE_LAYOUT,
    type EmbeddedMpvSession,
    type EmbeddedMpvSubtitleTrack,
    normalizeSecondarySubtitleLayout,
    type SecondarySubtitleLayout,
} from '@iptvnator/shared/interfaces';
import type { PlayerSecondarySubtitleState } from '../player-controls/player-controls.model';
import type { EmbeddedMpvSessionController } from './embedded-mpv-session-controller';

export const SECONDARY_SUBTITLE_LAYOUT_STORAGE_KEY = 'secondarySubtitleLayout';

export function readStoredSecondarySubtitleLayout(): SecondarySubtitleLayout {
    try {
        const raw = localStorage.getItem(SECONDARY_SUBTITLE_LAYOUT_STORAGE_KEY);
        return raw
            ? normalizeSecondarySubtitleLayout(JSON.parse(raw))
            : { ...DEFAULT_SECONDARY_SUBTITLE_LAYOUT };
    } catch {
        return { ...DEFAULT_SECONDARY_SUBTITLE_LAYOUT };
    }
}

function persistSecondarySubtitleLayout(layout: SecondarySubtitleLayout): void {
    try {
        localStorage.setItem(
            SECONDARY_SUBTITLE_LAYOUT_STORAGE_KEY,
            JSON.stringify(layout)
        );
    } catch {
        // Storage may be unavailable; the layout stays for this session.
    }
}

/**
 * Renderer-side owner of the second subtitle's position and size. mpv does
 * not report `secondary-sub-pos` / `secondary-sub-scale` back, so this keeps
 * the authoritative values: a remembered preference (like the first
 * subtitle's style), applied to every new session. Which track is the second
 * subtitle comes from the session snapshot (`secondary-sid`).
 */
export class EmbeddedMpvSecondarySubtitle {
    readonly layout = signal<SecondarySubtitleLayout>(
        readStoredSecondarySubtitleLayout()
    );

    private appliedSessionId: string | null = null;

    constructor(private readonly controller: EmbeddedMpvSessionController) {}

    /** Called from an effect whenever the active session id changes. */
    syncSession(sessionId: string | null): void {
        if (sessionId === this.appliedSessionId) {
            return;
        }
        this.appliedSessionId = sessionId;
        if (sessionId) {
            void this.controller.setSecondarySubtitleLayout(this.layout());
        }
    }

    /** What the settings panel shows; undefined when the engine cannot. */
    state(
        supported: boolean,
        session: EmbeddedMpvSession | null | undefined,
        label: (track: EmbeddedMpvSubtitleTrack, index: number) => string
    ): PlayerSecondarySubtitleState | undefined {
        if (!supported) {
            return undefined;
        }
        return {
            tracks: (session?.subtitleTracks ?? []).map((track, index) => ({
                id: track.id,
                label: label(track, index),
                selected:
                    track.id === session?.selectedSecondarySubtitleTrackId,
                ...(track.savedId ? { savedId: track.savedId } : {}),
            })),
            layout: this.layout(),
        };
    }

    setTrack(trackId: number): void {
        void this.controller.setSecondarySubtitleTrack(trackId);
    }

    addFile(): void {
        void this.controller.addSecondarySubtitle();
    }

    setLayout(layout: SecondarySubtitleLayout): void {
        const normalized = normalizeSecondarySubtitleLayout(layout);
        this.layout.set(normalized);
        persistSecondarySubtitleLayout(normalized);
        void this.controller.setSecondarySubtitleLayout(normalized);
    }
}
