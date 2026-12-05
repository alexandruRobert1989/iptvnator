import { Injectable, inject } from '@angular/core';
import { Router } from '@angular/router';
import { PlaybackPositionService } from '@iptvnator/services';
import type { PlayerContentInfo } from '@iptvnator/shared/interfaces';

interface LiveOrigin {
    playlistId: string;
    itemId: number;
}

interface PipOrigin {
    url?: unknown;
    contentInfo?: PlayerContentInfo | null;
    live?: LiveOrigin | null;
}

/** Handled once per app, whichever copy of this module subscribed first. */
let subscribed = false;
/** `playlistId:contentId` the reopened page should start (shared by copies). */
let pendingResume: string | null = null;
/** The film / series page open last: `playlistId:id` and its own address. */
let filmPage: { key: string; url: string } | null = null;
/** Episode the reopened series page should play (shared by copies). */
let pendingEpisode: {
    key: string;
    target: {
        seriesXtreamId: number;
        contentXtreamId: number;
        seasonNumber: number;
        episodeNumber: number;
    };
} | null = null;

/** The live channel playing last: its stream, id and page address. */
let livePage: (LiveOrigin & { streamUrl: string; url: string }) | null = null;

/** A film is keyed by itself, an episode by its series. */
function pageKey(info: PlayerContentInfo): string {
    return info.contentType === 'episode' && info.seriesXtreamId
        ? `${info.playlistId}:series:${info.seriesXtreamId}`
        : `${info.playlistId}:${info.contentXtreamId}`;
}

/**
 * "Back to the app" from the picture-in-picture window after its player page
 * was left: saves where the mini window is, reopens the page the film came
 * from (sent with the window when it opened) and lets that page start the
 * film again from there.
 */
@Injectable({ providedIn: 'root' })
export class PipReturnService {
    private readonly router = inject(Router);
    private readonly positions = inject(PlaybackPositionService);

    constructor() {
        if (subscribed) {
            return;
        }
        subscribed = true;
        window.electron?.onPictureInPictureReturn?.((event) => {
            void this.returnToApp(event);
        });
    }

    /** A film's own page notes its address while it is open. */
    noteFilmPage(playlistId: string, contentId: number, url: string): void {
        filmPage = { key: `${playlistId}:${contentId}`, url };
    }

    /** The film's own page address, when that film's page was open. */
    filmPageUrl(info: PlayerContentInfo | null | undefined): string | null {
        if (!info || !filmPage) {
            return null;
        }
        return filmPage.key === pageKey(info) ? filmPage.url : null;
    }

    /** The channel page notes the channel it plays and its address. */
    noteLiveChannel(
        playlistId: string,
        itemId: number,
        streamUrl: string,
        url: string
    ): void {
        livePage = { playlistId, itemId, streamUrl, url };
    }

    /**
     * The last channel the channel page started, with its page. Live plays
     * one channel at a time and the player rewrites the stream address
     * (format), so the last noted channel is the one playing.
     */
    liveOrigin(): { url: string; live: LiveOrigin } | null {
        if (!livePage) {
            return null;
        }
        return {
            url: livePage.url,
            live: { playlistId: livePage.playlistId, itemId: livePage.itemId },
        };
    }

    /** A series page notes its address while it is open. */
    noteSeriesPage(playlistId: string, seriesId: number, url: string): void {
        filmPage = { key: `${playlistId}:series:${seriesId}`, url };
    }

    /** Once, for the series page reopened by "Back to the app". */
    consumeEpisodeResume(playlistId: string, seriesId: number) {
        if (pendingEpisode?.key !== `${playlistId}:series:${seriesId}`) {
            return null;
        }
        const target = pendingEpisode.target;
        pendingEpisode = null;
        return target;
    }

    /** True once, for the page reopened by "Back to the app". */
    consumeResume(playlistId: string, contentId: number): boolean {
        if (pendingResume !== `${playlistId}:${contentId}`) {
            return false;
        }
        pendingResume = null;
        return true;
    }

    private async returnToApp(event: {
        positionSeconds: number;
        durationSeconds: number | null;
        origin?: unknown;
    }): Promise<void> {
        const origin = (event.origin ?? null) as PipOrigin | null;
        const url = typeof origin?.url === 'string' ? origin.url : null;
        if (!url) {
            return;
        }
        // A live channel: no position to keep; the channel page opens the
        // channel itself when it finds it in the navigation state.
        const live = origin?.live;
        if (live && live.itemId > 0) {
            await this.router.navigateByUrl(url, {
                state: {
                    openXtreamLiveItemId: live.itemId,
                    openXtreamLivePlaylistId: live.playlistId,
                },
            });
            return;
        }
        const info = origin?.contentInfo ?? null;
        if (info?.playlistId && event.positionSeconds > 0) {
            await this.positions.savePlaybackPosition(info.playlistId, {
                ...info,
                positionSeconds: Math.floor(event.positionSeconds),
                ...(event.durationSeconds
                    ? { durationSeconds: Math.floor(event.durationSeconds) }
                    : {}),
            });
            if (info.contentType === 'episode' && info.seriesXtreamId) {
                pendingEpisode = {
                    key: pageKey(info),
                    target: {
                        seriesXtreamId: info.seriesXtreamId,
                        contentXtreamId: info.contentXtreamId,
                        seasonNumber: info.seasonNumber ?? 0,
                        episodeNumber: info.episodeNumber ?? 0,
                    },
                };
            } else {
                pendingResume = `${info.playlistId}:${info.contentXtreamId}`;
            }
        }
        await this.router.navigateByUrl(url);
    }
}
