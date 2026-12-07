import { WritableSignal, signal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { TranslateModule, TranslateService } from '@ngx-translate/core';
import {
    DEFAULT_PLAYER_CAPABILITIES,
    createEmptyControlsState,
} from './player-controls-defaults';
import { PlayerControlsComponent } from './player-controls.component';
import type {
    PlayerControlsCapabilities,
    PlayerControlsCommands,
    PlayerControlsState,
    PlayerController,
} from './player-controls.model';

function createFakeController() {
    const capabilities: WritableSignal<PlayerControlsCapabilities> = signal({
        ...DEFAULT_PLAYER_CAPABILITIES,
        subtitles: true,
        externalSubtitles: true,
    });
    const state: WritableSignal<PlayerControlsState> = signal(
        createEmptyControlsState()
    );
    const commands: jest.Mocked<PlayerControlsCommands> = {
        togglePlay: jest.fn(),
        seekTo: jest.fn(),
        seekBy: jest.fn(),
        setVolume: jest.fn(),
        setAudioTrack: jest.fn(),
        setSubtitleTrack: jest.fn(),
        addExternalSubtitleFile: jest.fn(),
        setSubtitleDelay: jest.fn(),
        setSubtitleStyle: jest.fn(),
        setSecondarySubtitleTrack: jest.fn(),
        addSecondarySubtitleFile: jest.fn(),
        setSecondarySubtitleLayout: jest.fn(),
        removeSavedSubtitle: jest.fn(),
        setQualityLevel: jest.fn(),
        setPlaybackSpeed: jest.fn(),
        setAspectRatio: jest.fn(),
        toggleRecording: jest.fn(),
        togglePictureInPicture: jest.fn(),
    };
    const controller: PlayerController = { capabilities, state, commands };
    return { controller, capabilities, state, commands };
}

const TRACKS = [
    { id: 1, label: 'English', selected: true },
    { id: 2, label: 'Français', selected: false },
];

describe('PlayerControlsComponent second subtitle', () => {
    let fixture: ComponentFixture<PlayerControlsComponent>;
    let fake: ReturnType<typeof createFakeController>;

    const query = (selector: string) =>
        fixture.nativeElement.querySelector(selector) as HTMLElement | null;

    const section = () =>
        query('[data-test-id="player-controls-secondary-subtitle"]');

    const buttonNamed = (name: string) =>
        Array.from(
            section()?.querySelectorAll<HTMLButtonElement>('button') ?? []
        ).find(
            (button) =>
                button.querySelector('span')?.textContent?.trim() === name ||
                button.getAttribute('aria-label') === name
        ) ?? null;

    const show = (
        secondTrack: number | null,
        positionPercent = 85,
        sizePercent = 100,
        color: string | null = null
    ) => {
        fake.capabilities.update((c) => ({ ...c, secondarySubtitles: true }));
        fake.state.set({
            ...createEmptyControlsState(),
            subtitleTracks: TRACKS,
            subtitlesEnabled: true,
            secondarySubtitle: {
                tracks: TRACKS.map((track) => ({
                    ...track,
                    selected: track.id === secondTrack,
                })),
                layout: { positionPercent, sizePercent, color },
            },
        });
        fixture.componentInstance.settings.open('subtitles');
        fixture.detectChanges();
    };

    beforeEach(async () => {
        await TestBed.configureTestingModule({
            imports: [PlayerControlsComponent, TranslateModule.forRoot()],
        }).compileComponents();

        const translate = TestBed.inject(TranslateService);
        translate.setTranslation('en', {
            EMBEDDED_MPV: {
                PLAYER: {
                    SUBTITLES: 'Subtitles',
                    SUBTITLES_OFF: 'Off',
                    SECONDARY_SUBTITLE: 'Second subtitle',
                    LOAD_SECONDARY_SUBTITLE_FILE:
                        'Load a file as the second subtitle…',
                    SECONDARY_SUBTITLE_UP: 'Move the second subtitle up',
                    SECONDARY_SUBTITLE_DOWN: 'Move the second subtitle down',
                    SECONDARY_SUBTITLE_POSITION_RESET:
                        'Put it back just above the first one',
                    SAVED_SUBTITLES: 'Saved for this video',
                    SECONDARY_SUBTITLE_COLOR_SAME: 'Same as the first subtitle',
                    SUBTITLE_COLOR_YELLOW: 'Yellow',
                    REMOVE_SAVED_SUBTITLE: 'Remove {{name}}',
                },
            },
        });
        translate.use('en');

        fake = createFakeController();
        fixture = TestBed.createComponent(PlayerControlsComponent);
        fixture.componentRef.setInput('controller', fake.controller);
        fixture.detectChanges();
    });

    it('is not shown when the engine has no second subtitle', () => {
        fake.state.set({
            ...createEmptyControlsState(),
            subtitleTracks: TRACKS,
        });
        fixture.componentInstance.settings.open('subtitles');
        fixture.detectChanges();

        expect(section()).toBeNull();
    });

    it('lists the tracks with the second one checked, and picks another', () => {
        show(null);
        const off = buttonNamed('Off');
        expect(off?.classList).toContain('player-settings__option--selected');

        buttonNamed('Français')?.click();
        expect(fake.commands.setSecondarySubtitleTrack).toHaveBeenCalledWith(2);
        // The first subtitle is not touched.
        expect(fake.commands.setSubtitleTrack).not.toHaveBeenCalled();
    });

    it('turns the second subtitle off', () => {
        show(2);
        expect(buttonNamed('Français')?.classList).toContain(
            'player-settings__option--selected'
        );

        buttonNamed('Off')?.click();
        expect(fake.commands.setSecondarySubtitleTrack).toHaveBeenCalledWith(
            -1
        );
    });

    it('loads a file as the second subtitle', () => {
        show(null);
        query(
            '[data-test-id="player-controls-load-secondary-subtitle"]'
        )?.click();

        expect(fake.commands.addSecondarySubtitleFile).toHaveBeenCalledTimes(1);
        expect(fake.commands.addExternalSubtitleFile).not.toHaveBeenCalled();
    });

    it('moves it up and down by 5 % and back to just above the first', () => {
        show(2, 80, 125);

        buttonNamed('Move the second subtitle down')?.click();
        expect(
            fake.commands.setSecondarySubtitleLayout
        ).toHaveBeenLastCalledWith({
            positionPercent: 85,
            sizePercent: 125,
            color: null,
        });
        buttonNamed('Move the second subtitle up')?.click();
        expect(
            fake.commands.setSecondarySubtitleLayout
        ).toHaveBeenLastCalledWith({
            positionPercent: 75,
            sizePercent: 125,
            color: null,
        });
        buttonNamed('Put it back just above the first one')?.click();
        expect(
            fake.commands.setSecondarySubtitleLayout
        ).toHaveBeenLastCalledWith({
            positionPercent: 85,
            sizePercent: 125,
            color: null,
        });
    });

    it('cannot go past the bottom or the top', () => {
        show(2, 100);
        expect(
            (buttonNamed('Move the second subtitle down') as HTMLButtonElement)
                .disabled
        ).toBe(true);

        show(2, 0);
        expect(
            (buttonNamed('Move the second subtitle up') as HTMLButtonElement)
                .disabled
        ).toBe(true);
    });

    it('changes its size without changing its place', () => {
        show(2, 70);
        const sizes = section()?.querySelector(
            '[data-test-id="player-controls-secondary-size"]'
        );
        const large = Array.from(
            sizes?.querySelectorAll<HTMLButtonElement>('button') ?? []
        ).find((button) => button.textContent?.trim() === '150%');
        large?.click();

        expect(fake.commands.setSecondarySubtitleLayout).toHaveBeenCalledWith({
            positionPercent: 70,
            sizePercent: 150,
            color: null,
        });
        expect(fake.commands.setSubtitleStyle).not.toHaveBeenCalled();
    });

    it('offers 50 % and picks its own colour, keeping its place and size', () => {
        show(2, 70, 50);
        const sizes = section()?.querySelector(
            '[data-test-id="player-controls-secondary-size"]'
        );
        const half = Array.from(
            sizes?.querySelectorAll<HTMLButtonElement>('button') ?? []
        ).find((button) => button.textContent?.trim() === '50%');
        expect(half?.classList).toContain('player-settings__seg-item--selected');

        const swatches = section()?.querySelector(
            '[data-test-id="player-controls-secondary-color"]'
        );
        const same = swatches?.querySelector<HTMLButtonElement>(
            'button[aria-label="Same as the first subtitle"]'
        );
        expect(same?.classList).toContain('player-settings__swatch--selected');
        swatches
            ?.querySelector<HTMLButtonElement>('button[aria-label="Yellow"]')
            ?.click();
        expect(fake.commands.setSecondarySubtitleLayout).toHaveBeenCalledWith({
            positionPercent: 70,
            sizePercent: 50,
            color: '#ffe94f',
        });
        // The first subtitle's colour is not touched.
        expect(fake.commands.setSubtitleStyle).not.toHaveBeenCalled();
    });

    it('lists the files saved for this video and removes one', () => {
        const saved = () =>
            query('[data-test-id="player-controls-saved-subtitles"]');
        show(2);
        expect(saved()).toBeNull();

        fake.capabilities.update((c) => ({ ...c, savedSubtitles: true }));
        fake.state.update((state) => ({
            ...state,
            subtitleTracks: [
                TRACKS[0],
                { ...TRACKS[1], savedId: 'fr-1' },
            ],
            savedSubtitles: [{ id: 'fr-1', name: 'Film.fr.srt' }],
        }));
        fixture.detectChanges();

        expect(saved()?.textContent).toContain('Film.fr.srt');
        // The saved track carries its mark in the track list.
        expect(
            query('[data-group="subtitles"] .player-settings__saved-icon')
        ).not.toBeNull();
        saved()
            ?.querySelector<HTMLButtonElement>(
                'button[aria-label="Remove Film.fr.srt"]'
            )
            ?.click();
        expect(fake.commands.removeSavedSubtitle).toHaveBeenCalledWith('fr-1');
    });
});
