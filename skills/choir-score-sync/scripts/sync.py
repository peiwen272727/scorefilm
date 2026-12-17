"""Local audio analysis, independent score timing, engraving, export and audit."""
import argparse
import csv
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import shutil
import subprocess as sp
import sys

ROOT=Path(__file__).resolve().parent
sys.path.insert(1,str(ROOT/'_runtime'/sys.implementation.cache_tag))
if os.environ.get('SCORE_DEPS'):
    sys.path.insert(1,os.environ['SCORE_DEPS'])

def dump(dest,obj):
    dest.write_text(json.dumps(obj,indent=2,ensure_ascii=False,allow_nan=False),encoding='utf8')

def executable():
    ff=os.environ.get('SCORE_FFMPEG')
    if not ff and importlib.util.find_spec('imageio_ffmpeg'):
        import imageio_ffmpeg
        ff=imageio_ffmpeg.get_ffmpeg_exe()
    ff=ff or shutil.which('ffmpeg')
    if not ff:raise RuntimeError('FFmpeg missing. Install imageio-ffmpeg or set SCORE_FFMPEG.')
    return str(ff)

def doctor():
    print('Python',sys.version.split()[0],sys.implementation.cache_tag)
    for name in ['numpy','PIL','reportlab','onnxruntime']:
        try: print(name,__import__(name).__version__)
        except Exception as e:print(name,'unavailable',e)
    ff=executable()
    print(sp.check_output([ff,'-version'],encoding='utf8',errors='replace').splitlines()[0])
    from layout import font
    for f in ('cn','title','music'):print(f,font(f,28).getname())
    print('Optional ONNX model', (ROOT.parent/'assets/nmp.onnx').is_file())

def audit(score,folder):
    """Rank weak acoustic matches for listening. A weak match can also mean masking."""
    src=folder/'evidence.csv'
    if not src.exists():return {}
    import numpy as np
    from score import note_name
    with src.open(encoding='utf8') as f:
        samples=list(csv.reader(f))[1:]
    if not samples:return {}
    t=np.array([float(r[0]) for r in samples])
    onset=np.array([float(r[2]) for r in samples])
    pitch=np.array([[int(k or -1) for k in r[3::2]] for r in samples])
    summary=[]
    for j,b in enumerate(score['bars']):
        for v,lane in enumerate(b['lanes']):
            for i,e in enumerate(lane):
                tick,p,a=e[:3]
                if not p:continue
                end=lane[i+1][2] if i+1<len(lane) else b['end']
                s,l=np.searchsorted(t,[a,end]); region=pitch[s:l]
                ratio=float((region==p).any(axis=1).mean()) if l>s else 0.
                left,right=np.searchsorted(t,[a-.12,a+.121])
                k=left+int(onset[left:right].argmax()) if right>left else None
                dt=round(1000*(t[k]-a)) if k is not None and onset[k]>.01 else ''
                summary.append([b.get('num',j+1),score['parts'][v]['id'],tick,round(a,4),round(end,4),
                                note_name(p,b.get('key',score['key'])),round(ratio,3),dt])
    with (folder/'review.csv').open('w',encoding='utf8',newline='') as f:
        w=csv.writer(f)
        w.writerow(['bar','part','tick','start_s','end_s','note','pitch_in_top6_fraction','strongest_nearby_attack_ms'])
        w.writerows(sorted(summary,key=lambda e:e[-2]))
    return {'pitched_events':len(summary),'no_exact_pitch_peak':sum(r[-2]==0 for r in summary)}

def main():
    ap=argparse.ArgumentParser(description=__doc__)
    ap.add_argument('action',choices=('doctor','analyze','review','preview','render','pdf','auto'))
    ap.add_argument('video',nargs='?',type=Path)
    ap.add_argument('--work',type=Path,help='One work directory per recording')
    ap.add_argument('--score',type=Path,help='Curated JSON score. Defaults to draft.json in --work.')
    ap.add_argument('--parts',choices=['auto','1','2','3','4'],default='auto')
    ap.add_argument('--key');ap.add_argument('--bpm',type=float)
    ap.add_argument('--beats',type=int,default=4,choices=range(1,17))
    ap.add_argument('--title')
    ap.add_argument('--at',type=float,nargs='+')
    ap.add_argument('--out',type=Path)
    ap.add_argument('--pdf',type=Path)
    a=ap.parse_args()
    if a.action=='doctor':return doctor()
    if not a.video:ap.error('Supply a local music video')
    if a.score and a.action in ('analyze','auto'):ap.error('To reuse a score run render or preview')
    ff=executable()
    import numpy as np
    from media import probe,encode
    from score import validate
    from layout import Renderer
    src=a.video.resolve(strict=True)
    with src.open('rb') as f:digest=hashlib.file_digest(f,'sha256').hexdigest()
    folder=(a.work or (Path('work')/('music-'+digest[:12]))).resolve()
    folder.mkdir(parents=True,exist_ok=True)
    binding=folder/'source.sha256'
    if binding.exists() and binding.read_text().strip()!=digest:
        raise ValueError('Use a fresh --work directory for each distinct input.')
    binding.write_text(digest,encoding='ascii')
    meta=probe(ff,src);duration=meta['duration']
    print('Source',src.name,len(meta['times']),'frames',round(duration,4),'s',meta['audio_codec'])
    print('Work',folder)
    draft=folder/'draft.json'
    if a.action in ('analyze','auto'):
        from listen import analyze
        s=analyze(ff,str(src),duration,folder,a.parts,a.bpm,a.beats,a.key,audio_start=meta['audio_start'])
        s['source_sha256']=digest
        if a.title:s['title']=a.title
        validate(s,duration)
        dump(draft,s)
    else:
        s=json.loads((a.score or draft).read_text(encoding='utf-8-sig'))
        if s.get('source_sha256',digest)!=digest:raise ValueError('Score is bound to a different video')
        if a.title:s['title']=a.title
        validate(s,duration)
    details=dict(bars=len(s['bars']),parts=len(s['parts']),key=s['key'],status=s['status'],
                 events=sum(len(lane) for b in s['bars'] for lane in b['lanes']))
    details.update(audit(s,folder))
    print(json.dumps(details,ensure_ascii=False))
    if a.action in ('analyze','review'):return
    r=Renderer(s,duration)
    if a.action=='preview':
        from PIL import Image
        for j,t in enumerate(a.at or [duration*i for i in (.04,.32,.61,.89)]):
            if not 0<=t<duration:raise ValueError(f'Preview time {t} outside the recording')
            i=max(0,int(np.searchsorted(meta['times'],t,side='right'))-1)
            start=meta['times'][i]
            end=meta['times'][i+1] if i+1<len(meta['times']) else duration
            im,_=r.frame((start+end)/2)
            vf="scale='if(gt(dar,16/9),736,max(2,round(414*dar/2)*2))':'if(gt(dar,16/9),max(2,round(736/dar/2)*2),414)',setsar=1,pad=736:414:(ow-iw)/2:(oh-ih)/2:color=0x0A3437"
            raw=sp.check_output([ff,'-v','error','-nostdin','-i',src,'-ss',str(max(0.,start-.00001)),
                              '-map','0:V:0','-frames:v','1','-vf',vf,'-f','rawvideo','-pix_fmt','rgb24','-'])
            im.paste(Image.frombytes('RGB',(736,414),raw),(0,0))
            file=folder/f'preview-{j:02}.png'
            im.save(file)
            print(round(start,4),file)
        return
    out=(a.out or Path('outputs')/(src.stem+'-sync.mp4')).resolve()
    if a.pdf and (a.pdf.suffix.lower()!='.pdf' or a.pdf.resolve()==src):
        ap.error('--pdf needs a separate PDF destination')
    if a.action=='pdf':
        if not a.pdf:ap.error('Specify --pdf for a score export.')
        a.pdf.parent.mkdir(parents=True,exist_ok=True)
        r.pdf(a.pdf.resolve())
        print('Score',a.pdf.resolve())
        return
    # Check that every scored event has at least one visible frame before encoding.
    mid=(meta['times']+np.append(meta['times'][1:],duration))*.5
    errors=[]
    for j,b in enumerate(s['bars']):
        for v,lane in enumerate(b['lanes']):
            counts=np.diff(np.searchsorted(mid,[e[2] for e in lane]+[b['end']]))
            errors.extend((j+1,v+1,int(i)) for i in np.flatnonzero(counts<1))
    if errors:raise ValueError(f'No source frame for events (bar, part, event index) {errors[:12]}. Review timing and density.')
    qc=encode(ff,src,meta,r.frame,out,folder)
    qc.update(details,displayed_events=len(r.seen),source_sha256=digest)
    qc['score_sha256']=hashlib.sha256(json.dumps(s,sort_keys=True).encode()).hexdigest()
    qc['max_cue_rounding_ms']=float(max(min(abs(t-e[2]) for t in meta['times'][max(0,i-1):i+1])
        for b in s['bars'] for lane in b['lanes'] for e in lane for i in [int(np.searchsorted(meta['times'],e[2]))])*1000)
    if qc['displayed_events']!=details['events']:raise RuntimeError('Missing event after render.')
    dump(folder/'qc.json',qc)
    print(json.dumps(qc,ensure_ascii=False,indent=2))
    print('Video',out)
    if a.pdf:
        a.pdf.parent.mkdir(parents=True,exist_ok=True)
        r.pdf(a.pdf.resolve())
        print('Score',a.pdf.resolve())

if __name__=='__main__':main()

