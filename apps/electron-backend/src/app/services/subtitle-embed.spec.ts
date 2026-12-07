import { execFileSync, spawnSync } from 'child_process';
import {
    existsSync,
    mkdtempSync,
    readdirSync,
    rmSync,
    statSync,
    writeFileSync,
} from 'fs';
import os from 'os';
import path from 'path';
import {
    embedSubtitles,
    planSubtitleEmbed,
    subtitleLanguage,
} from './subtitle-embed';

const FFMPEG = ['/opt/homebrew/bin/ffmpeg', '/usr/local/bin/ffmpeg'].find(
    (candidate) => existsSync(candidate)
);
const FFPROBE = FFMPEG && FFMPEG.replace(/ffmpeg$/, 'ffprobe');

describe('subtitle-embed', () => {
    let dir: string;

    beforeEach(() => {
        dir = mkdtempSync(path.join(os.tmpdir(), 'subtitle-embed-'));
    });

    afterEach(() => {
        rmSync(dir, { recursive: true, force: true });
    });

    it('reads the language from the file name', () => {
        expect(subtitleLanguage('Film.fr.srt')).toBe('fre');
        expect(subtitleLanguage('Film.eng.srt')).toBe('eng');
        expect(subtitleLanguage('Blade Runner 2049.srt')).toBeNull();
        expect(subtitleLanguage('fr.srt')).toBeNull();
    });

    it('adds the tracks after picture and sound, before the old subtitles', () => {
        const plan = planSubtitleEmbed('/d/Film.mkv', [
            { path: '/s/a.srt', name: 'Film.srt' },
            { path: '/s/b.ass', name: 'Film.fr.ass' },
        ]);
        expect(plan?.outputPath).toMatch(
            new RegExp(`^${os.tmpdir()}/iptvnator-subtitles-${process.pid}-\\d+\\.mkv$`)
        );
        const args = plan?.args.join(' ');
        expect(args).toContain(
            '-map 0:v? -map 0:a? -map 1:0 -map 2:0 -map 0:s? -map 0:t? -c copy'
        );
        expect(args).toContain('-c:s:0 srt -metadata:s:s:0 title=Film');
        expect(args).toContain(
            '-c:s:1 ass -metadata:s:s:1 title=Film.fr -metadata:s:s:1 language=fre'
        );
    });

    it('uses the MP4 subtitle format and skips containers without one', () => {
        const mp4 = planSubtitleEmbed('/d/Film.mp4', [
            { path: '/s/a.srt', name: 'Film.en.srt' },
        ]);
        expect(mp4?.args).toContain('mov_text');
        expect(mp4?.args).not.toContain('0:t?');
        expect(
            planSubtitleEmbed('/d/Film.ts', [{ path: '/s/a.srt', name: 'a.srt' }])
        ).toBeNull();
        expect(planSubtitleEmbed('/d/Film.mkv', [])).toBeNull();
    });

    it('leaves the download as it was when ffmpeg fails', async () => {
        const video = path.join(dir, 'Film.mkv');
        writeFileSync(video, 'video');
        const subtitle = path.join(dir, 'a.srt');
        writeFileSync(subtitle, 'x');
        const outcome = await embedSubtitles(
            video,
            [{ path: subtitle, name: 'a.srt' }],
            '/bin/ffmpeg',
            async (_ffmpeg, args) => {
                writeFileSync(args[args.length - 1], 'half');
                return { code: 1, stderr: 'boom' };
            },
            dir
        );
        expect(outcome.added).toBe(0);
        expect(outcome.error).toContain('boom');
        expect(statSync(video).size).toBe(5);
        // Only the download and the subtitle are left: the copy is gone.
        expect(readdirSync(dir).sort()).toEqual(['Film.mkv', 'a.srt']);
    });

    it('says so when no ffmpeg is bundled', async () => {
        const video = path.join(dir, 'Film.mkv');
        writeFileSync(video, 'video');
        const subtitle = path.join(dir, 'a.srt');
        writeFileSync(subtitle, 'x');
        const outcome = await embedSubtitles(
            video,
            [{ path: subtitle, name: 'a.srt' }],
            null
        );
        expect(outcome).toEqual({
            added: 0,
            size: 5,
            error: 'ffmpeg is not bundled with this build',
        });
    });

    (FFMPEG ? it : it.skip)(
        'puts real subtitle tracks into MKV and MP4 files',
        async () => {
            const srt = (text: string) =>
                `1\n00:00:00,000 --> 00:00:01,000\n${text}\n`;
            const english = path.join(dir, 'Film.srt');
            const french = path.join(dir, 'Film.fr.srt');
            writeFileSync(english, srt('Hello'));
            writeFileSync(french, srt('Bonjour'));
            for (const extension of ['mkv', 'mp4']) {
                const video = path.join(dir, `Film.${extension}`);
                execFileSync(FFMPEG as string, [
                    '-v', 'error', '-f', 'lavfi', '-i',
                    'testsrc=size=160x90:duration=1:rate=10',
                    '-f', 'lavfi', '-i', 'sine=duration=1',
                    '-c:v', 'mpeg4', '-c:a', 'aac', '-shortest', video,
                ]);
                const outcome = await embedSubtitles(
                    video,
                    [
                        { path: english, name: 'Film.srt' },
                        { path: french, name: 'Film.fr.srt' },
                    ],
                    FFMPEG as string
                );
                expect(outcome.error).toBeUndefined();
                expect(outcome.added).toBe(2);
                const probe = spawnSync(
                    FFPROBE as string,
                    [
                        '-v', 'error', '-show_entries',
                        'stream=codec_type,codec_name:stream_tags=language,title',
                        '-of', 'json', video,
                    ],
                    { encoding: 'utf8' }
                );
                const streams = JSON.parse(probe.stdout).streams as Array<{
                    codec_type: string;
                    tags?: { language?: string };
                }>;
                expect(streams.map((s) => s.codec_type)).toEqual([
                    'video',
                    'audio',
                    'subtitle',
                    'subtitle',
                ]);
                expect(streams[3].tags?.language).toBe('fre');
            }
        }
    );
});
