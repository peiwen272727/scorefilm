"""Local video composition and post-encode checks. Requires FFmpeg 7+, libx264."""
from fractions import Fraction
from math import lcm
from pathlib import Path
import os
import subprocess as sp
import tempfile
import numpy as np


def _run(ff, src, *args):
    return sp.check_output([ff, '-v', 'error', '-nostdin', '-i', src, *args, '-'],
                           encoding='utf8', errors='replace').splitlines()


def _field(rows, key):
    return next(s.split(':', 1)[1].strip() for s in rows if s.startswith('#' + key + ' '))


def _frames(rows):
    ticks = Fraction(_field(rows, 'tb'))
    frames = [(int(f[2]), int(f[3])) for s in rows if s.startswith('0,') for f in [s.split(',')]]
    if not frames:
        raise ValueError('No usable frames. Inspect source streams and timing.')
    arr = np.asarray(frames, dtype=np.int64) * ticks.numerator
    return arr[:, 0], arr[:, 1], ticks.denominator


def probe(ff, source):
    """Relative visible PTS, video duration, and offset of the first decoded audio sample."""
    src = Path(source).resolve(strict=True)
    # Decode to count visible pictures, not reordered, preroll or hidden packets.
    rows = _run(ff, src, '-map', '0:V:0', '-vf', 'scale=4:4', '-fps_mode', 'passthrough',
                '-enc_time_base:v', 'demux', '-c:v', 'rawvideo', '-threads', '1', '-f', 'framecrc')
    ticks, lengths, hz = _frames(rows)
    if (np.diff(ticks) <= 0).any():
        raise ValueError('Video has repeated or decreasing decoded timestamps. Repair timing before scoring.')
    times = (ticks - ticks[0]) / hz
    step = int(lengths[-1]) or (int(np.median(np.diff(ticks))) if len(ticks) > 1 else 0)
    if step <= 0:
        raise ValueError('Video duration is unknown.')
    dims = _run(ff, src, '-map', '0:V:0', '-c', 'copy', '-frames:v', '1', '-f', 'framecrc')
    width, height = map(int, _field(dims, 'dimensions').split('x'))
    ap = _run(ff, src, '-map', '0:a:0', '-c', 'copy', '-frames:a', '1', '-f', 'framecrc')
    pts, _, audio_hz = _frames(_run(ff, src, '-map', '0:a:0', '-frames:a', '1', '-f', 'framecrc'))
    audio_start = float(pts[0] / audio_hz - ticks[0] / hz)
    return dict(times=times, duration=float(times[-1] + step / hz), audio_start=audio_start,
                audio_codec=_field(ap, 'codec_id'), width=width, height=height,
                _ticks=ticks, _hz=hz, _audio_hz=audio_hz)


def _pts_expression(pts):
    # Balanced lookup of piecewise-linear PTS by frame number. Handles arbitrary VFR
    # without a fixed-fps raster, one PNG per frame, or a long command line.
    slopes = np.diff(pts)
    starts = [0, *(np.nonzero(np.diff(slopes))[0] + 1)]
    def expr(a, b):
        if b == a + 1:
            i = int(starts[a])
            d = int(slopes[i])
            return f'N*{d}{int(pts[i])-d*i:+d}'
        m = (a+b)//2
        return f'if(lt(N,{starts[m]}),{expr(a,m)},{expr(m,b)})'
    return expr(0, len(starts)) if len(pts) > 1 else str(pts[0])


def _graph(meta):
    # Fit the entire source by display aspect ratio, including portrait and anamorphic input.
    return (
        "[1:V:0]scale='if(gt(dar,16/9),736,max(2,round(414*dar/2)*2))':"
        "'if(gt(dar,16/9),max(2,round(736/dar/2)*2),414)':flags=lanczos,setsar=1,"
        "format=yuv420p,pad=736:414:(ow-iw)/2:(oh-ih)/2:color=0x0A3437,pad=1920:1080:0:0[film];"
        f"[0:v]settb=expr=1/{meta['_hz']},setpts='{_pts_expression(meta['_ticks'])}',"
        "format=yuv420p,split=2[u][d];[u]crop=1184:414:736:0[info];[d]crop=1920:666:0:414[score];"
        "[film][info]overlay=736:0[top];[top][score]overlay=0:414,format=yuv420p[out]"
    )


def _render(ff, source, meta, frame_fn, folder, candidate, audio_mode):
    graph = folder / 'layout.ffgraph'
    graph.write_text(_graph(meta), encoding='ascii')
    hz = str(meta['_hz'])
    frames = len(meta['times'])
    fps = Fraction(frames / meta['duration']).limit_denominator(100000)
    # Avoid AAC edit-list padding changes from rounding the movie duration to milliseconds.
    unit = lcm(meta['_hz'], meta['_audio_hz'])
    if unit > 2147483647:
        unit = meta['_audio_hz']
    fmt = 's32p' if meta['audio_codec'].startswith(('pcm_s24', 'pcm_s32')) else 's16p'
    ac = ['-c:a', 'copy'] if audio_mode == 'copy' else ['-c:a', 'alac', '-sample_fmt', fmt]
    args = [ff, '-v', 'error', '-nostdin', '-f', 'rawvideo', '-pixel_format', 'rgb24',
            '-video_size', '1920x1080', '-framerate', str(fps), '-i', 'pipe:0', '-i', source,
            '-/filter_complex', graph, '-map', '[out]', '-map', '1:a:0', '-map_metadata', '-1',
            '-map_chapters', '-1', '-c:v', 'libx264', '-crf', '16', '-preset', 'veryfast',
            '-threads', '6', '-pix_fmt', 'yuv420p', '-fps_mode:v', 'passthrough',
            '-enc_time_base:v', '1:' + hz, '-video_track_timescale', hz, '-movie_timescale',
            str(unit), *ac, '-movflags', '+faststart', candidate]
    checks = []
    ends = np.append(meta['times'][1:], meta['duration'])
    with sp.Popen(args, stdin=sp.PIPE, bufsize=8*1024*1024) as p:
        for i, t in enumerate((meta['times'] + ends) / 2):
            image, markers = frame_fn(float(t))
            if image.mode != 'RGB' or image.size != (1920, 1080):
                raise ValueError('frame_fn must return RGB 1920x1080 images.')
            checks.append([(int(x), int(y), bool(rest)) for x, y, rest in markers])
            if not checks[-1] or len(checks[-1]) != len(checks[0]):
                raise ValueError(f'Missing part markers at frame {i}. Include markers for rests.')
            p.stdin.write(image.tobytes())
            if i % 600 == 0:
                print(f'Video {i+1}/{frames} ({t:.2f} s)', flush=True)
    if p.returncode:
        raise sp.CalledProcessError(p.returncode, args)
    return checks


def _marker_count(ff, movie, checks):
    """Inspect the colored notehead rings and rest outlines in the actual encoded video."""
    size = 960 * 334 * 3
    cmd = [ff, '-v', 'error', '-nostdin', '-xerror', '-i', movie, '-map', '0:v:0',
           '-vf', 'crop=1920:666:0:414,scale=960:334:flags=area,format=rgb24',
           '-fps_mode', 'passthrough', '-f', 'rawvideo', '-']
    bad = []
    count = 0
    with sp.Popen(cmd, stdout=sp.PIPE, bufsize=4*size) as p:
        for i, expected in enumerate(checks):
            raw = p.stdout.read(size)
            if len(raw) != size:
                raise ValueError(f'Output ended during frame {i}.')
            frame = np.frombuffer(raw, np.uint8).reshape(334, 960, 3)
            for v, (xx, yy, rest) in enumerate(expected):
                count += 1
                x, y = round(xx/2), round((yy-414)*334/666)
                if not (0 <= x < 960 and 0 <= y < 334):
                    raise ValueError(f'Marker out of bounds at frame {i}, part {v+1}: {xx}, {yy}')
                patch = frame[max(y-13, 0):y+14, max(x-11, 0):x+13].astype(np.int16)
                r, g, b = patch.transpose(2, 0, 1)
                if rest:
                    hit = (r < 130) & (g > 75) & (b > 74) & (g < 172) & (b < 172) & (g-r > 18)
                else:
                    hit = (r > 145) & (g < 147) & (b < 116) & (r-g > 65)
                if hit.sum() < 11:
                    bad.append((i, v+1, xx, yy))
        if p.stdout.read(1):
            raise ValueError('Unexpected extra video frames.')
    if p.returncode:
        raise sp.CalledProcessError(p.returncode, cmd)
    if bad:
        raise ValueError(f'{len(bad)} marker failures (frame, part, x, y): {bad[:10]}')
    return count


def _audio_hash(ff, path, codec):
    return _run(ff, path, '-map', '0:a:0', '-c:a', codec, '-f', 'hash', '-hash', 'sha256')[-1].split('=')[-1]


def encode(ff, source, meta, frame_fn, dest, workdir):
    """Render a local candidate, audit every frame and the full audio, then publish."""
    source = Path(source).resolve(strict=True)
    dest = Path(dest).resolve()
    if dest == source or dest.suffix.lower() != '.mp4':
        raise ValueError('Choose a separate .mp4 output file.')
    workdir = Path(workdir).resolve()
    workdir.mkdir(exist_ok=True, parents=True)
    # MP4 cannot retain WebM Opus discard-padding semantics. Compare decoded PCM in this case.
    mode = 'copy' if meta['audio_codec'] in ('aac', 'mp3', 'ac3', 'eac3', 'alac', 'flac') else 'alac'
    with tempfile.TemporaryDirectory(prefix='render-', dir=workdir) as folder:
        temp = Path(folder)
        movie = temp / 'candidate.mp4'
        checks = _render(ff, source, meta, frame_fn, temp, movie, mode)
        result = probe(ff, movie)
        if len(result['times']) != len(meta['times']):
            raise ValueError('Source and encoded frame counts differ.')
        err = float(np.max(abs(result['times'] - meta['times'])))
        end_err = abs(result['duration'] - meta['duration'])
        audio_err = abs(result['audio_start'] - meta['audio_start'])
        if err > 1e-6 or end_err > max(.002, 1/meta['_hz']) or audio_err > .002:
            raise ValueError(f'Timestamp mismatch (s): frames={err}, last={end_err}, audio={audio_err}')
        hashes = {}
        for codec in (['copy', 'pcm_s16le'] if mode == 'copy' else ['pcm_s16le']):
            expected = _audio_hash(ff, source, codec)
            if _audio_hash(ff, movie, codec) != expected:
                raise ValueError(f'Original audio differs after muxing ({codec}). Inspect source edit list and codec.')
            hashes[codec] = expected
        nmarks = _marker_count(ff, movie, checks)
        report = dict(frames=len(checks), duration=meta['duration'], markers_checked=nmarks,
                      marker_failures=0, max_pts_error_s=err, duration_error_s=end_err,
                      audio_start_error_s=audio_err, audio_mode=mode, audio_codec=result['audio_codec'],
                      audio_hashes_sha256=hashes)
        dest.parent.mkdir(exist_ok=True, parents=True)
        os.replace(movie, dest)
        return report
