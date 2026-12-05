import { ffprobeArgs, findFfprobe, parseTracks, probeStreamTracks } from './stream-tracks';

describe('stream tracks', () => {
    it('reads audio and subtitle languages from ffprobe', () => {
        const json = JSON.stringify({
            streams: [
                { codec_type: 'video', codec_name: 'h264' },
                { codec_type: 'audio', codec_name: 'aac', tags: { language: 'por' } },
                { codec_type: 'audio', codec_name: 'ac3', tags: { language: 'und', title: 'Commentary' } },
                { codec_type: 'subtitle', codec_name: 'subrip', tags: { language: 'eng' }, disposition: { forced: 1 } },
                { codec_type: 'subtitle', codec_name: 'hdmv_pgs_subtitle', tags: { language: 'fre' } },
            ],
        });
        expect(parseTracks(json)).toEqual({
            audio: [
                { language: 'por', title: null, codec: 'aac' },
                { language: null, title: 'Commentary', codec: 'ac3' },
            ],
            subtitles: [
                { language: 'eng', title: null, codec: 'subrip', text: true, forced: true },
                { language: 'fre', title: null, codec: 'hdmv_pgs_subtitle', text: false, forced: false },
            ],
        });
        expect(parseTracks('{}')).toEqual({ audio: [], subtitles: [] });
    });

    it('sends the playlist headers and reads only the header', () => {
        const args = ffprobeArgs({ url: 'http://h/movie/u/p/1.mkv', userAgent: 'UA', referer: 'http://r/' });
        expect(args).toContain('UA');
        expect(args[args.indexOf('-headers') + 1]).toBe('Referer: http://r/\r\n');
        expect(args.at(-1)).toBe('http://h/movie/u/p/1.mkv');
        expect(args).toContain('-show_entries');
    });

    it('says when it cannot check instead of guessing', async () => {
        expect(findFfprobe(() => false)).toBeNull();
        await expect(probeStreamTracks({ url: 'http://h/1.mkv' }, null)).resolves.toMatchObject({ ok: false, error: 'ffprobe-missing' });
        await expect(probeStreamTracks({ url: 'file:///etc/passwd' }, '/bin/echo')).resolves.toMatchObject({ ok: false, error: 'bad-url' });
    });
});
