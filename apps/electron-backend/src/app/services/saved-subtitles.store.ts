import { createHash, randomUUID } from 'crypto';
import {
    copyFileSync,
    existsSync,
    mkdirSync,
    readFileSync,
    renameSync,
    rmSync,
    statSync,
    writeFileSync,
} from 'fs';
import path from 'path';

/**
 * Subtitles kept for one video, so a file loaded once comes back every time
 * that video plays, with the first/second subtitle the user chose.
 *
 * Everything lives in one folder of the app's data directory: `index.json`
 * and `files/<id>.<ext>`, copies of the loaded files (the original may be
 * moved or deleted). A video is identified by a hash of its stream address,
 * so the index never holds an address (they may carry credentials).
 */

/** What is shown as a subtitle: a saved file, a track of the video, or none. */
export type SavedSubtitleChoice = { saved: string } | { track: number } | 'off';

export type SubtitleSlot = 'primary' | 'secondary';

export interface SavedSubtitleEntry {
    id: string;
    name: string;
    /** File name inside `files/`. */
    file: string;
    /** SHA-256 of the content: the same file is not kept twice. */
    sha256: string;
    addedAt: string;
}

interface VideoEntry {
    subtitles: SavedSubtitleEntry[];
    primary?: SavedSubtitleChoice;
    secondary?: SavedSubtitleChoice;
}

interface StoreFile {
    version: 1;
    videos: Record<string, VideoEntry>;
}

const MAX_FILE_BYTES = 20 * 1024 * 1024;
const EXTENSION = /^\.(srt|ass|ssa|vtt|sub)$/i;

export function videoKey(streamUrl: string): string {
    return createHash('sha256').update(streamUrl).digest('hex');
}

function isChoice(value: unknown): value is SavedSubtitleChoice {
    if (value === 'off') {
        return true;
    }
    if (typeof value !== 'object' || value === null) {
        return false;
    }
    const choice = value as Record<string, unknown>;
    return (
        typeof choice['saved'] === 'string' ||
        (typeof choice['track'] === 'number' &&
            Number.isInteger(choice['track']))
    );
}

export class SavedSubtitleStore {
    private cache: StoreFile | null = null;
    /**
     * The index file as last read or written (mtime + size): another
     * program (a script adding subtitles) may change it while the app runs,
     * and the app must not write its older copy back over that.
     */
    private cacheStamp: string | null = null;

    constructor(private readonly root: string) {}

    get filesDir(): string {
        return path.join(this.root, 'files');
    }

    pathOf(entry: SavedSubtitleEntry): string {
        return path.join(this.filesDir, entry.file);
    }

    list(streamUrl: string): SavedSubtitleEntry[] {
        return this.read().videos[videoKey(streamUrl)]?.subtitles ?? [];
    }

    choice(
        streamUrl: string,
        slot: SubtitleSlot
    ): SavedSubtitleChoice | undefined {
        return this.read().videos[videoKey(streamUrl)]?.[slot];
    }

    /** Keeps a copy of `sourcePath` for this video; the same content once. */
    add(streamUrl: string, sourcePath: string): SavedSubtitleEntry {
        const extension = path.extname(sourcePath);
        if (!EXTENSION.test(extension)) {
            throw new Error(
                'Only .srt, .ass, .ssa, .vtt and .sub files can be saved.'
            );
        }
        const content = readFileSync(sourcePath);
        if (content.length > MAX_FILE_BYTES) {
            throw new Error('This subtitle file is too large to save.');
        }
        const sha256 = createHash('sha256').update(content).digest('hex');
        const store = this.read();
        const key = videoKey(streamUrl);
        const video = (store.videos[key] ??= { subtitles: [] });
        const known = video.subtitles.find((entry) => entry.sha256 === sha256);
        if (known && existsSync(this.pathOf(known))) {
            return known;
        }
        const id = randomUUID();
        const entry: SavedSubtitleEntry = {
            id,
            name: path.basename(sourcePath),
            file: `${id}${extension.toLowerCase()}`,
            sha256,
            addedAt: new Date().toISOString(),
        };
        mkdirSync(this.filesDir, { recursive: true });
        copyFileSync(sourcePath, this.pathOf(entry));
        video.subtitles = [
            ...video.subtitles.filter((other) => other !== known),
            entry,
        ];
        this.write(store);
        return entry;
    }

    remove(streamUrl: string, id: string): SavedSubtitleEntry | null {
        const store = this.read();
        const key = videoKey(streamUrl);
        const video = store.videos[key];
        const entry = video?.subtitles.find((other) => other.id === id);
        if (!video || !entry) {
            return null;
        }
        video.subtitles = video.subtitles.filter((other) => other !== entry);
        for (const slot of ['primary', 'secondary'] as const) {
            const choice = video[slot];
            if (
                typeof choice === 'object' &&
                'saved' in choice &&
                choice.saved === id
            ) {
                delete video[slot];
            }
        }
        if (
            video.subtitles.length === 0 &&
            !video.primary &&
            !video.secondary
        ) {
            delete store.videos[key];
        }
        this.write(store);
        rmSync(this.pathOf(entry), { force: true });
        return entry;
    }

    remember(
        streamUrl: string,
        slot: SubtitleSlot,
        choice: SavedSubtitleChoice
    ): void {
        const store = this.read();
        const key = videoKey(streamUrl);
        const video = (store.videos[key] ??= { subtitles: [] });
        if (JSON.stringify(video[slot]) === JSON.stringify(choice)) {
            return;
        }
        video[slot] = choice;
        this.write(store);
    }

    private get indexPath(): string {
        return path.join(this.root, 'index.json');
    }

    private stamp(): string | null {
        try {
            const stats = statSync(this.indexPath);
            return `${stats.mtimeMs}:${stats.size}`;
        } catch {
            return null;
        }
    }

    private read(): StoreFile {
        const stamp = this.stamp();
        if (this.cache && stamp === this.cacheStamp) {
            return this.cache;
        }
        this.cacheStamp = stamp;
        this.cache = { version: 1, videos: {} };
        try {
            const parsed = JSON.parse(readFileSync(this.indexPath, 'utf8'));
            const videos = parsed?.videos;
            if (typeof videos === 'object' && videos !== null) {
                for (const [key, raw] of Object.entries(videos)) {
                    const video = normalizeVideo(raw);
                    if (video) {
                        this.cache.videos[key] = video;
                    }
                }
            }
        } catch {
            // No index yet, or an unreadable one: start empty.
        }
        return this.cache;
    }

    private write(store: StoreFile): void {
        mkdirSync(this.root, { recursive: true });
        const temporary = `${this.indexPath}.${process.pid}.tmp`;
        writeFileSync(temporary, JSON.stringify(store, null, 2));
        renameSync(temporary, this.indexPath);
        this.cache = store;
        this.cacheStamp = this.stamp();
    }
}

function normalizeVideo(raw: unknown): VideoEntry | null {
    if (typeof raw !== 'object' || raw === null) {
        return null;
    }
    const value = raw as Record<string, unknown>;
    const subtitles = Array.isArray(value['subtitles'])
        ? value['subtitles'].filter(
              (entry): entry is SavedSubtitleEntry =>
                  typeof entry?.id === 'string' &&
                  typeof entry?.name === 'string' &&
                  typeof entry?.file === 'string' &&
                  /^[\w-]+\.[a-z]+$/.test(entry.file) &&
                  typeof entry?.sha256 === 'string'
          )
        : [];
    return {
        subtitles,
        ...(isChoice(value['primary']) ? { primary: value['primary'] } : {}),
        ...(isChoice(value['secondary'])
            ? { secondary: value['secondary'] }
            : {}),
    };
}
