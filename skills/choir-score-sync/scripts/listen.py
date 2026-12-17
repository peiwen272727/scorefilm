"""Editable transcription proposals from a recording. All times are video-relative.

A 20 ms analysis grid is independent of the score's 16th-note positions.
A candidate is evidence of a pitch in the mix, never proof of who sang it.
"""
import csv
import itertools
import json
import math
from pathlib import Path
import subprocess
import sys

if __name__=='__main__':
    import os
    sys.path.insert(1,str(Path(__file__).resolve().parent/'_runtime'/sys.implementation.cache_tag))
    if os.environ.get('SCORE_DEPS'):
        sys.path.insert(1,os.environ['SCORE_DEPS'])
import numpy as np

RATE, HOP, FPS = 22050, 441, 50
PITCH = np.arange(28, 100)
NAMES = "C C# D Eb E F F# G Ab A Bb B".split()
EPS = 1e-9


def _model():
    path = Path(__file__).resolve().parent.parent / 'assets' / 'nmp.onnx'
    if not path.is_file():
        return None, "no nmp.onnx"
    try:
        import onnxruntime as ort
        opts = ort.SessionOptions()
        opts.intra_op_num_threads = 2
        sess = ort.InferenceSession(str(path), sess_options=opts, providers=['CPUExecutionProvider'])
        return sess, "spectrum+basic-pitch"
    except Exception as exc:
        return None, f"ONNX unavailable ({type(exc).__name__})"


def _neural(sess, data, n):
    # 30 model frames of context either side, retain the middle 112.
    chunks = np.lib.stride_tricks.sliding_window_view(data, 43844)[::112*256]
    onset, note, _ = sess.run(None, {sess.get_inputs()[0].name: np.ascontiguousarray(chunks[:, :, None])})
    times = np.arange(n)*HOP/256
    index = times.astype(int)
    frac = (times-index)[:, None].astype('f')
    def align(a):
        a = a[:, 30:142, :].reshape(-1, 88)[:, PITCH-21]
        return (1-frac)*a[index] + frac*a[index+1]
    return align(note), align(onset)


def _spectrum(data, n):
    # Centered 186 ms pitch and 46 ms onset windows. Two past onset
    # frames make flux continuous across block boundaries.
    frames = np.lib.stride_tricks.sliding_window_view(data[7680-2048-2*HOP:],4096)[::HOP][:n+2]
    short = frames[:,1536:2560]
    db = 10*np.log10(np.mean(short[2:]**2,axis=1)+1e-12)
    sf = abs(np.fft.rfft(short*np.hanning(1024).astype('f'),axis=1))[:,3:235]
    sf = np.sqrt(sf)
    flux = np.maximum(sf[2:]-sf[:-2],0).mean(axis=1)
    spec = abs(np.fft.rfft(frames[2:]*np.hanning(4096).astype('f'),8192,axis=1))
    # Frequency-dependent tolerance for choral vibrato. Test each
    # harmonic separately so a strong 2f or 3f doesn't create a melody.
    pos = 440*2**((PITCH[:,None,None]-69+np.array([-.23,0,.23]))/12)
    bins = np.rint(pos*np.arange(1,6)[None,:,None]*8192/RATE).astype(int)
    amps = np.max(spec[:,np.minimum(bins,4096)]*(bins<4096),axis=-1)
    fund = amps[:,:,0]
    score = .65*fund + .35*np.sqrt(fund*np.sum(amps[:,:,1:]*[.8,.55,.35,.25],axis=-1))
    for shift, frac in [(12,.45),(19,.29),(24,.18),(28,.12),(31,.1)]:
        score[:,shift:] -= np.minimum(fund[:,shift:],frac*fund[:,:-shift])*.83
    score = np.maximum(score,0)
    peak = spec[:,12:1000].max(axis=1,keepdims=True)
    contrast = peak / np.sqrt((spec**2).sum(axis=1,keepdims=True)+EPS)
    weight = np.clip((contrast-.045)*8,0,1)
    salience = np.minimum(score/(peak+EPS),1)*weight
    return db,flux,salience.astype('f')


def _features(ff, source, duration, audio_start):
    """Bound decode memory for long concerts. No intermediate audio is written."""
    sess, backend = _model()
    if sess is None:
        backend = "spectrum only: "+backend
    total = max(1,int(math.ceil(duration*FPS)))
    pitch = np.empty((total,len(PITCH)),dtype='f')
    attacks = np.zeros_like(pitch)
    db,flux = np.empty(total),np.empty(total)
    cmd = [str(ff),'-nostdin','-v','error','-i',str(source),'-map','0:a:0',
           '-t',f'{max(.001,duration-audio_start):.9f}',
           '-ac','1','-ar',str(RATE),'-f','f32le','pipe:1']
    delay = round(audio_start*RATE)
    with subprocess.Popen(cmd,stdout=subprocess.PIPE) as proc:
        try:
            if delay<0:
                left = -delay*4
                while left:
                    skipped=proc.stdout.read(min(65536,left))
                    if not skipped:
                        break
                    left -= len(skipped)
            remain = max(0,delay)
            # Buffer includes both left and right model context.
            size, step = 3*112*256+43844, 256*HOP
            data = np.zeros(size,dtype='f')
            for j in range(0,total,256):
                i = 7680 if j==0 else size-step
                pad = min(remain,size-i)
                remain -= pad
                raw = proc.stdout.read((size-i-pad)*4)
                data[i:]=0
                data[i+pad:i+pad+len(raw)//4] = np.frombuffer(raw,dtype='<f4')
                count = min(256,total-j)
                sl = slice(j,j+count)
                db[sl],flux[sl],spec = _spectrum(data, count)
                if sess is not None:
                    note,attacks[sl] = _neural(sess,data,count)
                    spec = .45*spec + .55*np.maximum(note-.1,0)*1.42
                pitch[sl] = spec
                data[:-step]=data[step:].copy()
            # Drain trailing audio instead of terminating a still-active pipe.
            while proc.stdout.read(65536):
                pass
            if proc.wait():
                raise RuntimeError("Audio decode failed")
        finally:
            if proc.poll() is None:
                proc.kill()
    if np.max(db)<-95:
        raise ValueError("No audible signal in the video interval")
    gate = max(-92,np.percentile(db,93)-42)
    pitch *= np.clip((db-gate)/10,0,1)[:,None]
    flux = flux/(np.percentile(flux,96)+EPS)
    rise = np.maximum(attacks-.22,0).max(axis=1)
    onset = np.clip(.8*flux+1.25*rise,0,2.5)
    return db, pitch, attacks, onset, backend


def _context(pitch, onset):
    # Estimate the relative major from pitch classes; retain alternatives
    # because ambiguous modes and modulations need human musical judgment.
    hist = (pitch**1.5).sum(axis=0)
    hist = np.bincount(PITCH%12,weights=hist,minlength=12)
    hist = hist/(hist.sum()+EPS)
    profile = np.array([1,-.6,.71,-.6,.86,.65,-.6,.97,-.6,.85,-.55,.59])
    values = [float(hist @ np.roll(profile,i)) for i in range(12)]
    keys = [[NAMES[i], round(values[i],4)] for i in np.argsort(values)[::-1][:4]]
    # Correlate the attack envelope over plausible beat intervals. Account
    # for strong subdivisions and larger-scale multiples, not just the loudest lag.
    z = onset-np.mean(onset)
    nfft = 1 << max(10,(2*len(z)-1).bit_length())
    ac = np.fft.irfft(abs(np.fft.rfft(z,nfft))**2,nfft)[:320]
    ac /= max(ac[0],EPS)
    lags = np.arange(15.,61.,.05)
    val = sum(w*np.interp(k*lags,np.arange(len(ac)),ac)
              for k,w in [(1,1),(2,.58),(3,.44),(4,.31)])
    val *= np.exp(-1.45*np.log(lags/28.)**2)
    tempos = []
    for idx in np.argsort(-val):
        bpm = round(60*FPS/float(lags[idx]),1)
        if all(abs(np.log(bpm/prev[0]))>.05 for prev in tempos):
            tempos.append([bpm,round(float(val[idx]),4)])
            if len(tempos)>=4:
                break
    return keys,tempos


def _beat_grid(onset,duration,bpm):
    # Viterbi beat tracking with a local tempo prior and weak onset reward.
    # A long rest must not force an ever-faster sequence of gratuitous beats.
    period = FPS*60/bpm
    size = len(onset)
    strength = np.convolve(np.pad(onset,1),[.2,.6,.2],'valid')
    strength = np.clip(strength-np.median(strength),0,1.4)
    lags = np.arange(max(2,int(period*.76)),math.ceil(period*1.28)+1)
    penalty = 28*np.log(lags/period)**2
    best = np.zeros(size)
    prev = np.full(size,-1,dtype=int)
    for i,attack in enumerate(strength):
        n = int(np.searchsorted(lags,i,side='right'))
        if n:
            costs = best[i-lags[:n]] - penalty[:n]
            k = np.argmax(costs)
            if costs[k]>0 or i>=period:
                prev[i] = i-lags[k]
                best[i] = costs[k]
        best[i] += attack
    first = max(0,size-round(period))
    i = int(first+np.argmax(best[first:]))
    peaks=[]
    while i>=0:
        peaks.append(i/FPS)
        i = prev[i]
    peaks.reverse()
    # Avoid tiny fake pickup bars and single-frame trailing bars.
    if peaks[0] < min(.1,.22*period/FPS):
        peaks[0] = 0.
    if len(peaks)>1 and duration-peaks[-1] < min(.1,.22*period/FPS):
        peaks.pop()
    return peaks


def _layout(peaks,duration,bpm,beats):
    step = 60/bpm/4
    start = peaks[0]
    ticks = [0.]
    counts=[]
    if start>0:
        count = max(1,round(start/step))
        counts.append(count)
        ticks.extend(np.linspace(0,start,count+1)[1:])
    measure = 0
    for i,t in enumerate(peaks):
        last = i==len(peaks)-1
        end = duration if last else peaks[i+1]
        # Quantize only the notation. Keep exact clip boundaries and beat times.
        size = max(1,min(4,round((end-t)/step))) if last else 4
        ticks.extend(np.linspace(t,end,size+1)[1:])
        measure += size
        if (i+1)%beats==0 or last:
            counts.append(measure)
            measure=0
    return np.array(ticks), counts


def _collect(times,pitch,attacks,onset,db):
    values=[]; pulse=[]; actual=[]; reattack=[]
    for begin,end in zip(times,times[1:]):
        # Locate the closest likely attack, strictly within half a tick.
        s = max(0,round(FPS*(begin-(end-begin)*.42)))
        e = min(len(onset),round(FPS*(begin+(end-begin)*.42))+1)
        center = min(len(onset)-1,round(begin*FPS))
        lo = max(0,min(center,s))
        hi = max(lo+1,e)
        region = onset[lo:hi] - .085*abs(np.arange(lo,hi)-begin*FPS)
        idx = lo+int(np.argmax(region))
        peak = onset[idx]
        # AAC release tails can have positive flux and a false neural attack.
        # Require recovery after a steep fade before treating it as a fresh note.
        tail = db[idx:min(idx+6,len(db))]
        fading = len(tail)>=3 and tail[-1]<tail[0]-12 and np.max(np.diff(tail))<1.4
        if fading:
            peak = 0.
        pulse.append(peak)
        actual.append(idx/FPS if peak>max(.18,onset[center]+.03) else begin)
        a = min(len(pitch)-1,round(FPS*(begin+.17*(end-begin))))
        b = max(a+1,round(FPS*(begin+.91*(end-begin))))
        val = pitch[a:b].mean(axis=0)
        if np.median(db[a:b]) < -92 or (fading and np.median(db[a:b]) < -65):
            val *= 0
        values.append(val)
        local = np.min(pitch[max(0,idx-3):idx+1],axis=0)
        drop = np.min(db[max(0,idx-3):idx+1])
        recover = np.median(db[a:b])-drop>3.2
        reattack.append((val>1.5*local+.025)|(attacks[lo:hi].max(axis=0)>.38)|recover)
    return np.array(values),np.array(pulse),np.array(actual),np.array(reattack)


def _candidates(values):
    # Collapse neighboring FFT bins. Weak peaks are kept in evidence.csv
    # even when they do not receive a separate singing part.
    pad=np.pad(values,((0,0),(1,1)))
    peak = (values>pad[:,:-2]) & (values>=pad[:,2:])
    strength = np.where(peak,values,0)
    threshold = np.maximum(.1,np.max(strength,axis=1,keepdims=True)*.24)
    return [row[rowv[row]>=t][:6] for row,rowv,t in
            zip(np.argsort(-strength,axis=1),strength,threshold[:,0])]


def _tracks(values, candidates, pulse, n):
    # Beam-search sorted voice assignments, allowing rests in any lane.
    # Adjacent pitches and overlapping ranges stay possible. Never fill
    # a missing voice by inventing a harmonization.
    means = np.array({1:[62],2:[67,50],3:[69,60,49],4:[71,63,55,47]}[n])
    scales = np.array({1:[100],2:[23,23],3:[18,14,18],4:[15,11,11,15]}[n])
    layouts={}
    states=[]; back=[]
    for i,options in enumerate(candidates):
        k = len(options)
        if k not in layouts:
            patterns=[[-1]*n]
            for length in range(1,min(k,n)+1):
                for notes in itertools.combinations(range(k),length):
                    for lanes in itertools.combinations(range(n),length):
                        row = [-1]*n
                        for lane, note in zip(lanes,notes):
                            row[lane]=note
                        patterns.append(row)
            layouts[k]=np.array(patterns)
        notes = np.r_[np.sort(options)[::-1],-1][layouts[k]]
        active=notes>=0
        config = np.where(active,PITCH[notes],0)
        score = values[i,notes]
        cost = ((config-means)/scales)**2*.16
        base = max(.11,values[i].max()*.26)
        quality = np.sum(np.where(active,score-base-cost,0),axis=1)
        if i>0:
            delta=abs(config[:,None,:]-states[-1][None,:,:])
            move = np.where(delta==0,0,.11+.018*np.minimum(delta,12))
            move = np.where(delta>=28,.16,move)
            transition = prev[None,:]-np.sum(move,axis=-1)*np.clip(1.25-pulse[i]*.55,.45,1.2)
            parents = np.argmax(transition,axis=1)
            quality += transition[np.arange(len(quality)),parents]
        else:
            parents = np.zeros(len(quality),dtype=int)
        winners = np.argsort(-quality)[:48]
        states.append(config[winners])
        back.append(parents[winners])
        prev = quality[winners]
    result=[]; winner=0
    for state,parents in zip(states[::-1],back[::-1]):
        result.append(state[winner])
        winner=parents[winner]
    return np.asarray(result[::-1])


def _names(paths):
    n=paths.shape[1]
    ids, text = {1:("M",["旋律"]),2:("HL",["高声部","低声部"]),3:("HML",["高声部","中声部","低声部"]),
                 4:("SATB",["女高音","女低音","男高音","男低音"])}[n]
    names=[]
    for i, (ident,label) in enumerate(zip(ids,text)):
        pitches=paths[:,i]
        if n==4:
            clef=["treble","treble","treble8","bass"][i]
        else:
            median=np.median(pitches[pitches>0]) if pitches.any() else 60
            clef="bass" if median<56 else "treble"
        names.append({"id":ident,"name":label,"clef":clef})
    return names


def _bars(paths,times,counts,beats,pulse,actual,retrigger,onset):
    n=paths.shape[1]
    offset=0
    bars=[]
    gate=max(.27,np.percentile(onset,84))
    for length in counts:
        start,end=times[offset],times[offset+length]
        bar={"start":float(start),"end":float(end),"lanes":[]}
        if length!=4*beats:
            bar["ticks"]=length
        for v in range(n):
            row=[]
            for tick in range(length):
                i=offset+tick
                midi=int(paths[i,v])
                tie = False
                if i and midi==paths[i-1,v]:
                    # A pulse in another voice must not split a held note.
                    struck = (midi and pulse[i]>=gate and
                              (retrigger[i,midi-PITCH[0]] or (n==1 and pulse[i]>1.35*gate)))
                    if tick and not struck:
                        continue
                    tie = bool(midi and not struck)
                t=start if not tick else actual[i]
                if tick and (t<=row[-1][2]+.001 or t>=end or pulse[i]<gate*.7):
                    t=times[i]
                row.append([tick,midi or None,round(float(t),7) if tick else float(start),""]+
                           ([True] if tie else []))
            bar["lanes"].append(row)
        bars.append(bar)
        offset+=length
    return bars


def _save(outdir,db,pitch,onset,details):
    outdir.mkdir(parents=True,exist_ok=True)
    (outdir/'evidence.json').write_text(json.dumps(details,ensure_ascii=False,indent=2),encoding='utf8')
    with (outdir/'evidence.csv').open('w',encoding='utf8',newline='') as f:
        writer=csv.writer(f)
        writer.writerow(['time_s','dbfs','onset']+[f'{k}{i}' for i in range(1,7) for k in ['midi','strength']])
        for j in range(0,len(pitch),1000):
            block=pitch[j:j+1000]
            pad=np.pad(block,((0,0),(1,1)))
            local=np.where((block>pad[:,:-2])&(block>=pad[:,2:]),block,0)
            for i,order in enumerate(np.argsort(-local,axis=1)[:,:6]):
                writer.writerow([f'{(i+j)/FPS:.2f}',f'{db[i+j]:.1f}',f'{onset[i+j]:.3f}']+
                                [a for k in order for a in ([int(PITCH[k]),f'{local[i,k]:.3f}'] if local[i,k]>.005 else ['',''])])


def analyze(ff,source,duration,outdir,parts='auto',bpm=None,beats=4,tonic=None,audio_start=0.0):
    """Return an editable score and save the underlying audio observations."""
    if not math.isfinite(duration) or duration<=0 or not 1<=int(beats)<=16:
        raise ValueError("Use a positive duration and 1 to 16 beats per bar")
    if bpm is not None and not 20<=float(bpm)<=300:
        raise ValueError("BPM must be between 20 and 300")
    if str(parts) not in ('auto','1','2','3','4'):
        raise ValueError("parts must be auto or 1, 2, 3, 4")
    beats=int(beats)
    db,pitch,attacks,onset,backend=_features(ff,source,duration,audio_start)
    keys,tempos=_context(pitch,onset)
    bpm=float(bpm or (tempos[0][0] if tempos[0][1]>.04 else 100))
    grid=_beat_grid(onset,duration,bpm)
    times,counts=_layout(grid,duration,bpm,beats)
    values,pulse,actual,retrigger=_collect(times,pitch,attacks,onset,db)
    options=_candidates(values)
    voices=np.array([len(row) for row in options])
    audible=voices[voices>0]
    if not len(audible):
        raise ValueError("No stable pitched sound detected; inspect the audio before scoring")
    n=min(4,int(np.percentile(audible,75))) if parts=='auto' else int(parts)
    paths=_tracks(values,options,pulse,n)
    bars=_bars(paths,times,counts,beats,pulse,actual,retrigger,onset)
    details={"backend":backend,"audio_start_s":float(audio_start),
             "tempo_candidates_bpm_score":tempos,"relative_major_candidates_score":keys,
             "proposed_beat_times_s":grid,"lane_count":n,
             "histogram_ticks_by_candidate_count":np.bincount(voices,minlength=7).tolist(),
             "notes":["Strength is relative salience, not probability. Check octaves and masked notes.",
                      "Beats, keys and part assignments are estimates. Verify pickups, meter, text and rests by ear.",
                      "Rows use a 20 ms time base from video start. Blank columns indicate no supporting peak."]}
    _save(Path(outdir),db,pitch,onset,details)
    return {"title":Path(source).stem,"key":tonic or keys[0][0],"bpm":bpm,"meter":[beats,4],
            "status":"draft","parts":_names(paths),"bars":bars}


def inspect(directory,start,end,step=.12):
    """List evidence for a passage without printing the whole CSV."""
    if step<=0 or end<=start:
        raise ValueError("Choose a positive time interval and step")
    with (Path(directory)/'evidence.csv').open(encoding='utf8') as f:
        prev=-1
        for row in csv.reader(f):
            if row[0]=='time_s':
                continue
            t=float(row[0])
            if t>=end:
                break
            if t<start:
                continue
            current=int((t-start+EPS)/step)
            if current!=prev:
                if prev>=0:
                    _report(start+prev*step,segment)
                segment=[]
                prev=current
            segment.append(row)
        if prev>=0:
            _report(start+prev*step,segment)


def _report(t,segment):
    values={}
    for row in segment:
        for k,s in zip(row[3::2],row[4::2]):
            if k:
                p=int(k)
                values[p]=values.get(p,0)+float(s)/len(segment)
    peak=max(segment,key=lambda row:float(row[2]))
    names=[f"{NAMES[p%12]}{p//12-1}({p})={values[p]:.2f}" for p in sorted(values,key=values.get,reverse=True)[:6]]
    print(f"{t:7.2f}  attack {peak[2]} @ {peak[0]}   "+"  ".join(names))


if __name__=='__main__':
    if len(sys.argv) not in (4,5):
        raise SystemExit("usage: listen.py DIRECTORY START_S END_S [STEP_S]")
    inspect(sys.argv[1],*map(float,sys.argv[2:]))

