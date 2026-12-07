import {
    DEFAULT_SECONDARY_SUBTITLE_LAYOUT,
    normalizeSecondarySubtitleLayout,
} from './secondary-subtitle.util';

describe('normalizeSecondarySubtitleLayout', () => {
    it('defaults to just above the first subtitle, normal size', () => {
        expect(normalizeSecondarySubtitleLayout(undefined)).toEqual(
            DEFAULT_SECONDARY_SUBTITLE_LAYOUT
        );
        expect(normalizeSecondarySubtitleLayout('85')).toEqual({
            positionPercent: 85,
            sizePercent: 100,
            color: null,
        });
    });

    it('keeps a #rrggbb colour, else the first subtitle colour', () => {
        expect(
            normalizeSecondarySubtitleLayout({ color: '#FFE94F' }).color
        ).toBe('#ffe94f');
        expect(normalizeSecondarySubtitleLayout({ color: 'red' }).color).toBe(
            null
        );
    });

    it('keeps the position between the top (0) and the bottom (100)', () => {
        expect(
            normalizeSecondarySubtitleLayout({ positionPercent: -5 })
                .positionPercent
        ).toBe(0);
        expect(
            normalizeSecondarySubtitleLayout({ positionPercent: 140 })
                .positionPercent
        ).toBe(100);
        expect(
            normalizeSecondarySubtitleLayout({ positionPercent: 72.6 })
                .positionPercent
        ).toBe(73);
    });

    it('keeps the size within the first subtitle limits', () => {
        expect(
            normalizeSecondarySubtitleLayout({ sizePercent: 10 }).sizePercent
        ).toBe(25);
        expect(
            normalizeSecondarySubtitleLayout({ sizePercent: 900 }).sizePercent
        ).toBe(400);
        expect(
            normalizeSecondarySubtitleLayout({ sizePercent: Number.NaN })
                .sizePercent
        ).toBe(100);
    });
});
