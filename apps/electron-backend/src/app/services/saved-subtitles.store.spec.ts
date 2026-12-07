import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs';
import os from 'os';
import path from 'path';
import { SavedSubtitleStore, videoKey } from './saved-subtitles.store';

const FILM = 'https://example.test/movie/user/pass/42.mp4';
const OTHER = 'https://example.test/movie/user/pass/43.mp4';

describe('SavedSubtitleStore', () => {
    let root: string;
    let sources: string;

    const source = (name: string, content: string) => {
        const file = path.join(sources, name);
        writeFileSync(file, content);
        return file;
    };

    beforeEach(() => {
        root = mkdtempSync(path.join(os.tmpdir(), 'saved-subs-'));
        sources = mkdtempSync(path.join(os.tmpdir(), 'saved-subs-src-'));
    });

    afterEach(() => {
        rmSync(root, { recursive: true, force: true });
        rmSync(sources, { recursive: true, force: true });
    });

    it('keeps a copy per video, which survives the original', () => {
        const store = new SavedSubtitleStore(root);
        const original = source('Film.fr.srt', '1\n00:00:01,000 --> 00:00:02,000\nBonjour\n');
        const entry = store.add(FILM, original);
        rmSync(original);

        expect(entry.name).toBe('Film.fr.srt');
        expect(readFileSync(store.pathOf(entry), 'utf8')).toContain('Bonjour');
        expect(store.list(FILM)).toEqual([entry]);
        expect(store.list(OTHER)).toEqual([]);
    });

    it('is read back by a new store, without the stream address in the index', () => {
        const entry = new SavedSubtitleStore(root).add(FILM, source('a.srt', 'x'));
        new SavedSubtitleStore(root).remember(FILM, 'secondary', {
            saved: entry.id,
        });

        const again = new SavedSubtitleStore(root);
        expect(again.list(FILM)).toEqual([entry]);
        expect(again.choice(FILM, 'secondary')).toEqual({ saved: entry.id });
        const index = readFileSync(path.join(root, 'index.json'), 'utf8');
        expect(index).not.toContain('example.test');
        expect(index).toContain(videoKey(FILM));
    });

    it('keeps the same file only once', () => {
        const store = new SavedSubtitleStore(root);
        const first = store.add(FILM, source('a.srt', 'same'));
        const second = store.add(FILM, source('b.srt', 'same'));

        expect(second.id).toBe(first.id);
        expect(store.list(FILM)).toHaveLength(1);
    });

    it('refuses other files', () => {
        const store = new SavedSubtitleStore(root);
        expect(() => store.add(FILM, source('notes.txt', 'x'))).toThrow();
    });

    it('removes a file, its copy and the choices that named it', () => {
        const store = new SavedSubtitleStore(root);
        const entry = store.add(FILM, source('a.srt', 'x'));
        store.remember(FILM, 'primary', { saved: entry.id });
        store.remember(FILM, 'secondary', { track: 1 });

        store.remove(FILM, entry.id);

        expect(store.list(FILM)).toEqual([]);
        expect(existsSync(store.pathOf(entry))).toBe(false);
        expect(store.choice(FILM, 'primary')).toBeUndefined();
        expect(store.choice(FILM, 'secondary')).toEqual({ track: 1 });
    });

    it('keeps what another program added while the app had the list open', () => {
        const app = new SavedSubtitleStore(root);
        const first = app.add(FILM, source('a.srt', 'one'));
        // A script adds a subtitle for another video meanwhile.
        const script = new SavedSubtitleStore(root);
        const added = script.add(OTHER, source('b.srt', 'two'));

        // The app sees it, and its next write keeps it.
        expect(app.list(OTHER)).toEqual([added]);
        app.remember(FILM, 'primary', { saved: first.id });
        expect(new SavedSubtitleStore(root).list(OTHER)).toEqual([added]);
        expect(new SavedSubtitleStore(root).choice(FILM, 'primary')).toEqual({
            saved: first.id,
        });
    });

    it('starts empty from an unreadable index and ignores bad entries', () => {
        writeFileSync(path.join(root, 'index.json'), '{not json');
        expect(new SavedSubtitleStore(root).list(FILM)).toEqual([]);

        writeFileSync(
            path.join(root, 'index.json'),
            JSON.stringify({
                version: 1,
                videos: {
                    [videoKey(FILM)]: {
                        subtitles: [
                            { id: 'a', name: 'a.srt', file: '../escape.srt', sha256: 'x' },
                        ],
                        primary: { track: 'no' },
                    },
                },
            })
        );
        const store = new SavedSubtitleStore(root);
        expect(store.list(FILM)).toEqual([]);
        expect(store.choice(FILM, 'primary')).toBeUndefined();
    });
});
