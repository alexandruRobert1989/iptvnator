import { mkdtempSync, rmSync, writeFileSync } from 'fs';
import os from 'os';
import path from 'path';
import type {
    EmbeddedMpvSession,
    EmbeddedMpvSubtitleTrack,
} from '@iptvnator/shared/interfaces';
import {
    EmbeddedMpvSavedSubtitles,
    type SavedSubtitleEngine,
} from './embedded-mpv-saved-subtitles';
import { SavedSubtitleStore } from './saved-subtitles.store';

const FILM = 'https://example.test/movie/42.mp4';
const ENGLISH: EmbeddedMpvSubtitleTrack = {
    id: 1,
    language: 'eng',
    selected: true,
};

function session(
    status: EmbeddedMpvSession['status'],
    tracks: EmbeddedMpvSubtitleTrack[],
    selected: { primary?: number; secondary?: number } = {}
): EmbeddedMpvSession {
    return {
        id: 's1',
        title: 'Film',
        streamUrl: FILM,
        status,
        positionSeconds: 0,
        durationSeconds: 100,
        volume: 1,
        audioTracks: [],
        selectedAudioTrackId: null,
        subtitleTracks: tracks.map((track) => ({ ...track })),
        selectedSubtitleTrackId: selected.primary ?? null,
        selectedSecondarySubtitleTrackId: selected.secondary ?? null,
        playbackSpeed: 1,
        aspectOverride: 'no',
        startedAt: '',
        updatedAt: '',
    };
}

describe('EmbeddedMpvSavedSubtitles', () => {
    let root: string;
    let sources: string;
    let store: SavedSubtitleStore;
    let engine: jest.Mocked<Required<SavedSubtitleEngine>>;
    let saved: EmbeddedMpvSavedSubtitles;

    const file = (name: string, content = name) => {
        const filePath = path.join(sources, name);
        writeFileSync(filePath, content);
        return filePath;
    };

    beforeEach(() => {
        root = mkdtempSync(path.join(os.tmpdir(), 'saved-subs-'));
        sources = mkdtempSync(path.join(os.tmpdir(), 'saved-subs-src-'));
        store = new SavedSubtitleStore(root);
        engine = {
            addSavedSubtitle: jest.fn(),
            removeSubtitleTrack: jest.fn(),
            setSubtitleTrack: jest.fn(),
            setSecondarySubtitleTrack: jest.fn(),
        };
        saved = new EmbeddedMpvSavedSubtitles(
            () => store,
            () => engine
        );
    });

    afterEach(() => {
        rmSync(root, { recursive: true, force: true });
        rmSync(sources, { recursive: true, force: true });
    });

    it('loads the saved files when the video plays, then shows the remembered choice', () => {
        const entry = store.add(FILM, file('Film.fr.srt'));
        store.remember(FILM, 'primary', { track: 1 });
        store.remember(FILM, 'secondary', { saved: entry.id });
        const french: EmbeddedMpvSubtitleTrack = {
            id: 2,
            title: 'Film.fr.srt',
            selected: false,
            externalPath: store.pathOf(entry),
        };

        saved.observe('s1', session('loading', []));
        expect(engine.addSavedSubtitle).not.toHaveBeenCalled();

        saved.observe('s1', session('playing', [ENGLISH], { primary: 1 }));
        expect(engine.addSavedSubtitle).toHaveBeenCalledWith(
            's1',
            store.pathOf(entry),
            'Film.fr.srt'
        );

        const payload = session('playing', [ENGLISH, french], { primary: 1 });
        const listed = saved.observe('s1', payload);
        expect(engine.setSecondarySubtitleTrack).toHaveBeenCalledWith('s1', 2);
        // Already the first subtitle: not set again.
        expect(engine.setSubtitleTrack).not.toHaveBeenCalled();
        expect(listed).toEqual([
            { id: entry.id, name: 'Film.fr.srt', trackId: 2 },
        ]);
        expect(payload.subtitleTracks[1].savedId).toBe(entry.id);

        // Nothing more on later polls.
        saved.observe('s1', session('playing', [ENGLISH, french], { primary: 1, secondary: 2 }));
        expect(engine.addSavedSubtitle).toHaveBeenCalledTimes(1);
        expect(engine.setSecondarySubtitleTrack).toHaveBeenCalledTimes(1);
    });

    it('adds them again after a reload drops them', () => {
        const entry = store.add(FILM, file('a.srt'));
        const kept = { id: 2, selected: false, externalPath: store.pathOf(entry) };
        saved.observe('s1', session('playing', [ENGLISH]));
        saved.observe('s1', session('playing', [ENGLISH, kept]));
        expect(engine.addSavedSubtitle).toHaveBeenCalledTimes(1);

        saved.observe('s1', session('loading', []));
        saved.observe('s1', session('playing', [ENGLISH]));
        expect(engine.addSavedSubtitle).toHaveBeenCalledTimes(2);
    });

    it('gives up on a file mpv keeps refusing', () => {
        store.add(FILM, file('broken.srt'));
        for (let poll = 0; poll < 40; poll++) {
            saved.observe('s1', session('playing', [ENGLISH]));
        }
        expect(engine.addSavedSubtitle).toHaveBeenCalledTimes(3);
    });

    it('keeps a loaded file and remembers it in its slot', () => {
        saved.observe('s1', session('playing', [ENGLISH]));
        const kept = saved.save('s1', FILM, file('Film.fr.srt'), 'secondary');

        const [entry] = store.list(FILM);
        expect(kept).toEqual({
            path: store.pathOf(entry),
            trackId: null,
            title: 'Film.fr.srt',
        });
        expect(store.choice(FILM, 'secondary')).toEqual({ saved: entry.id });
    });

    it('does not add a file the user just loaded while mpv lists it', () => {
        saved.observe('s1', session('playing', [ENGLISH]));
        for (let poll = 0; poll < 6; poll++) {
            saved.observe('s1', session('playing', [ENGLISH]));
        }
        const kept = saved.save('s1', FILM, file('Film.fr.srt'), 'secondary');
        // mpv has not listed it yet on the next polls: not added again.
        saved.observe('s1', session('playing', [ENGLISH]));
        saved.observe('s1', session('playing', [ENGLISH]));
        const listed = { id: 2, selected: false, externalPath: kept?.path };
        saved.observe('s1', session('playing', [ENGLISH, listed]));
        saved.observe('s1', session('playing', [ENGLISH, listed]));
        expect(engine.addSavedSubtitle).not.toHaveBeenCalled();
    });

    it('selects a file already loaded instead of adding it twice', () => {
        const entry = store.add(FILM, file('Film.fr.srt'));
        saved.observe(
            's1',
            session('playing', [
                ENGLISH,
                { id: 2, selected: false, externalPath: store.pathOf(entry) },
            ])
        );
        expect(saved.save('s1', FILM, file('copy.srt', 'Film.fr.srt'), 'primary'))
            .toEqual({ path: store.pathOf(entry), trackId: 2, title: 'Film.fr.srt' });
    });

    it('remembers a pick: a saved file, a track of the video, or off', () => {
        const entry = store.add(FILM, file('a.srt'));
        saved.observe(
            's1',
            session('playing', [
                ENGLISH,
                { id: 2, selected: false, externalPath: store.pathOf(entry) },
            ])
        );

        saved.remember('s1', FILM, 'primary', 2);
        expect(store.choice(FILM, 'primary')).toEqual({ saved: entry.id });
        saved.remember('s1', FILM, 'primary', 1);
        expect(store.choice(FILM, 'primary')).toEqual({ track: 1 });
        saved.remember('s1', FILM, 'secondary', -1);
        expect(store.choice(FILM, 'secondary')).toBe('off');
    });

    it('removes a saved file and its track', () => {
        const entry = store.add(FILM, file('a.srt'));
        saved.observe(
            's1',
            session('playing', [
                ENGLISH,
                { id: 2, selected: false, externalPath: store.pathOf(entry) },
            ])
        );

        saved.remove('s1', FILM, entry.id);

        expect(store.list(FILM)).toEqual([]);
        expect(engine.removeSubtitleTrack).toHaveBeenCalledWith('s1', 2);
    });

    it('does nothing for an engine without saved subtitles', () => {
        store.add(FILM, file('a.srt'));
        const plain = new EmbeddedMpvSavedSubtitles(
            () => store,
            () => ({ setSubtitleTrack: jest.fn() })
        );
        expect(plain.observe('s1', session('playing', [ENGLISH]))).toBeUndefined();
        expect(plain.save('s1', FILM, file('b.srt'), 'primary')).toBeNull();
    });
});
