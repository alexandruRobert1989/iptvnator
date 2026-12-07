/**
 * The second subtitle shown together with the first one (mpv's
 * `secondary-sid`), e.g. English at the bottom and French just above it.
 * Shared by the renderer controls and the Electron main process, which
 * re-applies the same rules to untrusted IPC payloads (see
 * `subtitle-style.util.ts`).
 */
import {
    SUBTITLE_SIZE_MAX_PERCENT,
    SUBTITLE_SIZE_MIN_PERCENT,
    normalizeSubtitleStyle,
} from './subtitle-style.util';

/**
 * `positionPercent` maps to mpv's `secondary-sub-pos`: 0 = top of the
 * picture, 100 = bottom. `sizePercent` maps to `secondary-sub-scale`
 * (100 = the default size). `color` is "#rrggbb", or null = the same colour
 * as the first subtitle (mpv draws both alike).
 */
export interface SecondarySubtitleLayout {
    positionPercent: number;
    sizePercent: number;
    color: string | null;
}

/** Just above the first subtitle, which mpv draws at the bottom. */
export const DEFAULT_SECONDARY_SUBTITLE_LAYOUT: SecondarySubtitleLayout = {
    positionPercent: 85,
    sizePercent: 100,
    color: null,
};

function clampWhole(
    value: unknown,
    min: number,
    max: number,
    fallback: number
): number {
    return typeof value === 'number' && Number.isFinite(value)
        ? Math.max(min, Math.min(max, Math.round(value)))
        : fallback;
}

export function normalizeSecondarySubtitleLayout(
    value: unknown
): SecondarySubtitleLayout {
    const candidate =
        typeof value === 'object' && value !== null
            ? (value as Partial<SecondarySubtitleLayout>)
            : {};
    return {
        positionPercent: clampWhole(
            candidate.positionPercent,
            0,
            100,
            DEFAULT_SECONDARY_SUBTITLE_LAYOUT.positionPercent
        ),
        sizePercent: clampWhole(
            candidate.sizePercent,
            SUBTITLE_SIZE_MIN_PERCENT,
            SUBTITLE_SIZE_MAX_PERCENT,
            DEFAULT_SECONDARY_SUBTITLE_LAYOUT.sizePercent
        ),
        // Same colour rule as the first subtitle's (#rrggbb, else null).
        color: normalizeSubtitleStyle({ color: candidate.color }).color,
    };
}
