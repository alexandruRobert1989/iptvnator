import { readStoredTrackChecks, storeTrackCheck } from './search-results.component';

class MemoryStorage {
    data: Record<string, string> = {};
    getItem(key: string) {
        return this.data[key] ?? null;
    }
    setItem(key: string, value: string) {
        this.data[key] = value;
    }
}

describe('remembered track checks', () => {
    const tracks = { audio: [{ language: 'por', title: null, codec: 'aac' }], subtitles: [] };

    it('keeps a successful check across visits', () => {
        const storage = new MemoryStorage();
        storeTrackCheck(storage, 'kemo:42', tracks, 1);
        expect(readStoredTrackChecks(storage)).toEqual({
            'kemo:42': { state: 'done', ok: true, result: tracks },
        });
    });

    it('keeps only the newest 3000', () => {
        const storage = new MemoryStorage();
        for (let i = 0; i < 3005; i++) {
            storeTrackCheck(storage, `p:${i}`, tracks, i);
        }
        const kept = readStoredTrackChecks(storage);
        expect(Object.keys(kept)).toHaveLength(3000);
        expect(kept['p:0']).toBeUndefined();
        expect(kept['p:3004']).toBeDefined();
    });

    it('ignores unreadable storage', () => {
        const storage = new MemoryStorage();
        storage.setItem('iptvnator.trackChecks.v1', 'not json');
        expect(readStoredTrackChecks(storage)).toEqual({});
        expect(readStoredTrackChecks(undefined)).toEqual({});
    });
});
