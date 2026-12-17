"""Shared score model. Seconds and notated sixteenths have different jobs."""
from bisect import bisect_right
from math import isfinite
import numpy as np

CIRCLE = "Cb Gb Db Ab Eb Bb F C G D A E B F# C#".split()
NATURAL = [0,2,4,5,7,9,11]
NAMES = "CDEFGAB"
LENGTHS = (16,12,8,6,4,3,2,1)
BASE = dict(treble=30,treble8=23,bass=18)

def keyinfo(name):
    if name not in CIRCLE:
        raise ValueError(f"Use the major or relative major key signature, got {name!r}")
    fifths=CIRCLE.index(name)-7
    alt=[0]*7
    order=(3,0,4,1,5,2,6) if fifths>=0 else (6,2,5,1,4,0,3)
    for i in order[:abs(fifths)]:
        alt[i]=1 if fifths>0 else -1
    return (7*fifths)%12,alt,fifths

def spelling(pitch,key):
    root,alt,fifths=keyinfo(key)
    octave,n=divmod(pitch,12)
    choices=[]
    for offset in (-1,0,1):
        for i,pc in enumerate(NATURAL):
            change=n-pc-12*offset
            if abs(change)<=1:
                cost=(0 if alt[i]==change else 3)+abs(change)+int((change>0 and fifths<0) or (change<0 and fifths>=0))
                choices.append((cost,(octave+offset-1)*7+i,change))
    _,pos,change=min(choices)
    return pos,change

def note_name(p,key):
    if p is None: return '休止'
    if p==0: return '喊声'
    pos,alt=spelling(p,key)
    return NAMES[pos%7]+{1:'#',0:'',-1:'b'}[alt]+str(pos//7)

def degree(p,key):
    if p is None:return '0',0
    if p==0:return '×',0
    root,_,_=keyinfo(key)
    octave,n=divmod(p-60-root,12)
    return ('1','#1','2','b3','3','4','#4','5','b6','6','b7','7')[n],octave

def check(ok,msg):
    if not ok: raise ValueError(msg)

def validate(s,duration):
    check(isinstance(s,dict) and s.get('bars') and s.get('parts'),'Score needs parts and bars')
    check(1<=len(s['parts'])<=4,'Expected one to four parts')
    check(s.get('status') in ('draft','reviewed','arranged'),'status must be draft, reviewed or arranged')
    for v in s['parts']:
        check(v['clef'] in BASE and v['id'] and v['name'],f"Bad part {v}")
    prev=0.
    for j,b in enumerate(s['bars']):
        where=f"bar {j+1}"
        keyinfo(b.get('key',s['key']))
        num,den=b.get('meter',s['meter'])
        check(isinstance(num,int) and 1<=num<=16 and den in (2,4,8,16),where+' invalid meter')
        ticks=b.get('ticks',16*num//den)
        check(isinstance(ticks,int) and 1<=ticks<=16*num//den,where+' invalid ticks')
        a,z=b['start'],b['end']
        check(abs(a-prev)<.0001 and z>a and isfinite(z),where+' bars must be contiguous from 0')
        check(len(b['lanes'])==len(s['parts']),where+' lane count')
        for v,row in enumerate(b['lanes']):
            here=f'{where} part {v+1}'
            check(row and row[0][0]==0 and abs(row[0][2]-a)<.0001,here+' first note/rest must be at tick 0 and bar start')
            pt=-1; ps=-1.
            for e in row:
                check(3<=len(e)<=5,here+' [tick, midi|null, seconds, lyric?, tie?]')
                tick,p,t=e[:3]
                check(isinstance(tick,int) and pt<tick<ticks,here+f' bad tick {tick}')
                check(p is None or isinstance(p,int) and 0<=p<=127,here+f' pitch {p}')
                check(ps<t<z and isfinite(t),here+f' bad time {t}')
                check(len(e)<4 or isinstance(e[3],str),here+' lyric must be a string')
                pt,ps=tick,t
        if 'grid' in b:
            g=b['grid']
            check(len(g)==ticks+1 and abs(g[0]-a)<.0001 and abs(g[-1]-z)<.0001 and all(x<y for x,y in zip(g,g[1:])),where+' invalid grid')
        for k,name in b.get('chords',[]):
            check(0<=k<ticks and isinstance(name,str),where+' bad chord')
        prev=z
    check(abs(prev-duration)<.025,f'Last bar ends at {prev:.6f}, video duration {duration:.6f}')
    return s

def expand(s,duration):
    """Split unusual durations into written ties. Preserve separate performance attacks."""
    validate(s,duration)
    bars=[]
    for j,b in enumerate(s['bars']):
        meter=b.get('meter',s['meter'])
        n=b.get('ticks',meter[0]*16//meter[1])
        rows=[]
        for v,line in enumerate(b['lanes']):
            row=[]
            for i,raw in enumerate(line):
                tick,p,t=raw[:3]
                word=raw[3] if len(raw)>3 else ''
                tie=bool(raw[4]) if len(raw)>4 else False
                stop,until=(line[i+1][0],line[i+1][2]) if i+1<len(line) else (n,b['end'])
                cursor=tick
                while cursor<stop:
                    length=next(d for d in LENGTHS if d<=stop-cursor)
                    stamp=t+(until-t)*(cursor-tick)/(stop-tick)
                    row.append(dict(k=cursor,p=p,t=stamp,word=word if cursor==tick else '',length=length,
                                    tie=bool(p) and (tie or cursor>tick),origin=[j,v,i]))
                    cursor+=length
            rows.append(row)
        grid=b.get('grid')
        if grid is None:
            seq=max(b['lanes'],key=len)
            grid=np.interp(range(n+1),[e[0] for e in seq]+[n],[e[2] for e in seq]+[b['end']]).tolist()
        bars.append(dict(b,index=j,num=str(b.get('num',j+1)),key=b.get('key',s['key']),
                         meter=meter,n=n,rows=rows,grid=grid))
    return bars

def ticks(b):
    return sorted({e['k'] for row in b['rows'] for e in row}|{x[0] for x in b.get('chords',[])})

def systems(bars):
    groups=[]
    for b in bars:
        prev=groups[-1] if groups else []
        count=sum(len(ticks(x)) for x in prev)+len(ticks(b))
        if (not prev or b.get('break') or prev[-1]['key']!=b['key'] or
            len(prev)>=(3 if prev[0]['n']<=4 else 2) or count>25):
            groups.append([])
        groups[-1].append(b)
    return groups

def beat(b,t):
    num,den=b['meter']; unit=16//den
    tick=max(0,min(b['n']-1,bisect_right(b['grid'],t)-1))
    return min(num,1+(tick+b.get('pickup_offset',0))//unit)

