"""Original-sound comparison plate. Coordinates use a fixed 1920 x 1080 output."""
from pathlib import Path
from functools import lru_cache
from bisect import bisect_right
from math import ceil
import os
from PIL import Image,ImageDraw,ImageFont,ImageChops
from score import keyinfo,spelling,note_name,degree,BASE,beat,expand,systems,ticks

W,H,SW,SH=1920,1080,736,414
BG='#0A3437'; PALE='#A8D9D1'; SUN='#FFD262'; TEAL='#006659'
DARK='#102F35'; ORANGE='#D34217'; WHITE='#FCFEFA'; INK='#101B24'
ASSETS=Path(__file__).resolve().parent.parent/'assets'
FONTROOT=Path(os.environ.get('WINDIR','C:/Windows'))/'Fonts'
@lru_cache(300)
def font(style,size):
    if style=='music':return ImageFont.truetype(str(ASSETS/'Bravura.otf'),size)
    bold=style in ('title','bold','tab')
    names={'bold':'msyhbd.ttc','cn':'msyh.ttc','title':'georgiab.ttf',
           'word':'times.ttf','tab':'segoeuib.ttf'}
    cjk=style in ('bold','cn')
    candidates=[FONTROOT/names[style]]
    if cjk:
        candidates += [os.getenv('SCORE_CJK_FONT',''),'/System/Library/Fonts/PingFang.ttc',
                       '/usr/share/fonts/opentype/noto/NotoSansCJK-'+('Bold' if bold else 'Regular')+'.ttc']
    else:
        family='DejaVuSerif' if style in ('title','word') else 'DejaVuSans'
        candidates+=[family+('-Bold' if bold else '')+'.ttf',FONTROOT/'arial.ttf']
    for path in candidates:
        if path:
            try:return ImageFont.truetype(str(path),size)
            except OSError:pass
    if not cjk:return font('bold' if bold else 'cn',size)
    raise RuntimeError('Set SCORE_CJK_FONT to a readable Chinese font such as Noto Sans CJK SC.')
def style_for(s,style):
    if style not in ('cn','bold','music') and any(ord(ch)>0x2ff for ch in s):
        return 'cn' if style=='word' else 'bold'
    return style
def text(d,x,y,s,size,style='cn',color=WHITE,align='c',width=None,q=1):
    s=str(s)
    if not s:return
    style=style_for(s,style)
    f=font(style,round(size*q))
    if width and f.getlength(s)>width*q:
        f=font(style,max(12*q,int(size*q*width*q/f.getlength(s))))
        if f.getlength(s)>width*q:
            while len(s)>1 and f.getlength(s+'…')>width*q:s=s[:-1]
            s+='…'
    a,b,c,h=f.getbbox(s)
    left=(a+c)/2 if align=='c' else a if align=='l' else c
    d.text((round(x*q-left),round(y*q-(b+h)/2)),s,font=f,fill=color)
def flag(n):return 2 if n==1 else 1 if n in (2,3) else 0
def clock(t,fraction=False):
    k=int(t*10+1e-6)
    return f'{k//600:02}:{k//10%60:02}'+(f'.{k%10}' if fraction else '')

class Staff:
    """Dual-resolution drawing, using Bravura baselines for music symbols."""
    def __init__(self,score,group,q=2,compact=False):
        self.q=q; self.parts=score['parts']; self.count=len(self.parts)
        self.h=[0,325 if compact else 494,285,198,151][self.count]
        self.u=min(1.55,self.h/151)
        self.first=480 if compact and self.count==1 else 480+(604-self.h*self.count)//2
        self.img=Image.new('RGB',(W*q,(H-SH)*q),'white')
        self.d=ImageDraw.Draw(self.img)
        self.lanes=[[] for v in self.parts]
        self.g=group
        self.draw(score)
    def coord(self,x,y):return (round(x*self.q),round((y-SH)*self.q))
    def line(self,x,y,a,b,w=1.5,col=INK):
        self.d.line([self.coord(x,y),self.coord(a,b)],fill=col,width=max(1,round(w*self.q)))
    def dot(self,x,y,r=2.1):
        self.d.ellipse([self.coord(x-r,y-r),self.coord(x+r,y+r)],fill=INK)
    def label(self,x,y,s,size=25,style='tab',color=DARK,align='c',width=None):
        text(self.d,x,y-SH,s,size,style,color,align,width,self.q)
    def glyph(self,x,y,code,ratio=1):
        self.d.text(self.coord(x,y),chr(code),fill=INK,anchor='ls',
                    font=font('music',max(8,round(self.sp*4*self.q*ratio))))
    def positions(self,left,width):
        groups=[]; total=0
        for b in self.g:
            ts=ticks(b)
            weight=[]
            for i,k in enumerate(ts):
                dt=(ts+[b['n']])[i+1]-k
                words=[e['word'] for row in b['rows'] for e in row if e['k']==k]
                lyric=max([font(style_for(w,'word'),round(26*self.u)).getlength(w) for w in words]+[0])
                weight.append(max(36+11*min(dt,6),lyric+15))
            groups.append((ts,weight));total+=sum(weight)+32
        factor=width/total
        layout=[]
        for ts,ww in groups:
            x=left+16*factor; points={}
            for k,w in zip(ts,ww):
                points[k]=x+w*factor/2
                x+=w*factor
            right=x+16*factor
            layout.append((left,points,right));left=right
        return layout
    def draw(self,score):
        first=self.g[0]
        root,alts,fifths=keyinfo(first['key'])
        n=self.count
        h=self.h
        u=self.u
        lead=156; right=1882
        start=lead+(78+13*abs(fifths))*u
        layout=self.positions(start,right-start)
        self.label(80,SH+28,'1 = '+score.get('number_key',first['key']),25,'tab',TEAL)
        for b,(x,xx,r) in zip(self.g,layout):
            label='弱起' if b['num']=='0' else f"第 {b['num']} 小节"
            self.label(x+5,SH+18,label,22,'bold','#436866','l',r-x-8)
            ch=b.get('chords',[])
            for j,(k,name) in enumerate(ch):
                end=xx[ch[j+1][0]] if j+1<len(ch) else r
                self.label(xx[k]-9,self.first-25,name.replace('m7b5','ø7'),23*u,'tab',TEAL,'l',end-xx[k]-2)
        for v,part in enumerate(self.parts):
            clef=part['clef']
            y=self.first+v*h
            base=BASE[clef]
            notes=[spelling(e['p'],b['key'])[0] for b in self.g for e in b['rows'][v] if e['p']]
            # Octave displacement is explicit, and the top panel always gives concert pitch.
            shift=0
            if notes:
                while max(notes)-base>10 and min(notes)-base>=3:base+=7;shift+=1
                while min(notes)-base<-4 and max(notes)-base<=3:base-=7;shift-=1
            hi=max(notes+[base+8])-base
            lo=min(notes+[base])-base
            extra=max(0,(hi-8)*.5)
            space=min(11.3*u,(h*.46-3)/(4+extra-lo*.5))
            self.sp=sp=space
            st=y+extra*sp+(.07*h if n<4 else 0)
            self.label(78,y+.17*h,part['id'],36*u,'title',TEAL,width=120)
            self.label(78,y+.43*h,part['name'],25*u,'bold',DARK,width=133)
            if shift:self.label(78,y+.65*h,('8va' if shift>0 else '8vb') if abs(shift)==1 else f'{shift:+} oct',20,'tab',TEAL)
            if v+1<n:self.line(24,y+h-12,134,y+h-12,1,'#CFDEDC')
            for j in range(5):self.line(lead,st+j*sp,right,st+j*sp,1.25,'#254549')
            self.line(lead,st,lead,st+4*sp,2)
            bass=clef=='bass'
            self.glyph(lead+5,st+(1 if bass else 3)*sp,0xE062 if bass else 0xE050)
            if clef=='treble8':self.label(lead+1.7*sp,st+6.25*sp,'8',14*u)
            sign_y=([0,1.5,-.5,1,2.5,.5,2] if fifths>=0 else [2,.5,2.5,1,3,1.5,3.5])
            for j in range(abs(fifths)):
                self.glyph(lead+(42+13*j)*u,st+(sign_y[j]+int(bass))*sp,0xE262 if fifths>0 else 0xE260)
            met=first['meter']
            for j,digit in enumerate(met):
                self.label(start-19*u,st+sp*(1+j*2),str(digit),sp*2.5,'tab',INK,width=31*u)
            for b,(x,xx,r) in zip(self.g,layout):
                if b['meter']!=met:
                    met=b['meter']
                    for j,digit in enumerate(met):
                        self.label(x+12,st+sp*(1+j*2),digit,sp*2.2,'tab',INK,width=18)
                self.line(r,st,r,st+4*sp,2)
                if b['index']==len(score['bars'])-1:self.line(r-6,st,r-6,st+4*sp,4)
                row=b['rows'][v];acc={}
                for j,e in enumerate(row):
                    p=e['p']; k=e['k']; x0=xx[k]
                    pos,alt=spelling(p,b['key']) if p else (base+4,0)
                    cy=st+sp*(4-(pos-base)*.5)
                    e.update(x=round(x0),y=round(cy),lane=y,key=b['key'],ny=y+.565*h,ly=y+.821*h,
                             bottom=y+.92*h,number_key=score.get('number_key',b['key']))
                    if n==4:
                        e['ny']=y+(89 if clef=='treble' else 82 if clef=='treble8' else 80)
                    if p:
                        for step in range(-2,pos-base-1,-2):self.line(x0-sp,st+(4-step/2)*sp,x0+sp,st+(4-step/2)*sp)
                        for step in range(10,pos-base+1,2):self.line(x0-sp,st+(4-step/2)*sp,x0+sp,st+(4-step/2)*sp)
                        if acc.get(pos,alts[pos%7])!=alt:
                            self.glyph(x0-1.94*sp,cy,{-1:0xE260,0:0xE261,1:0xE262}[alt],.89)
                        acc[pos]=alt
                        self.glyph(x0-.59*sp,cy,0xE0A2 if e['length']==16 else 0xE0A3 if e['length']>=8 else 0xE0A4)
                    elif p==0:
                        for dd in (-1,1):self.line(x0-6*u,cy-5*dd*u,x0+6*u,cy+5*dd*u,2.5)
                    else:
                        sym={16:0xE4E3,8:0xE4E4,4:0xE4E5,2:0xE4E6,1:0xE4E7}
                        self.glyph(x0-.58*sp,cy-(sp if e['length']==16 else 0),sym[{12:8,6:4,3:2}.get(e['length'],e['length'])])
                    if e['length'] in (3,6,12):self.dot(x0+1.1*sp,cy-(.5*sp if (pos-base)%2==0 else 0))
                    self.lanes[v].append(e)
                self.rhythm(row,b,st,y)
            lane=self.lanes[v]
            for j,e in enumerate(lane):
                x=e['x']; prev=lane[j-1] if j else None
                e['left']=(x+prev['x'])//2 if j else round(start)
                e['right']=(x+lane[j+1]['x'])//2 if j+1<len(lane) else right
                pad=min(e['right']-x,x-e['left'])
                if e['tie']:
                    x0=prev['x']+9 if prev else x-23
                    cy=e['y']; side=1 if cy<st+3*sp else -1
                    pts=[self.coord(x0+(x-9-x0)*k/12,cy+side*(8+6*(1-(k/6-1)**2))) for k in range(13)]
                    self.d.line(pts,fill=INK,width=2*self.q)
                word=e['word'].rstrip('-')
                self.label(x,e['ly'],word,26*u,'word',INK,width=max(14,2*pad-6))
                if e['word'].endswith('-') and j+1<len(lane):
                    self.label(e['right'],e['ly'],'-',18*u,'word',DARK)
    def rhythm(self,row,b,st,y):
        sp=self.sp; u=self.u; step=6 if b['meter'] in ([6,8],[9,8],[12,8]) else 4
        groups=[]
        for j,e in enumerate(row):
            x,cy,d=e['x'],e['ny'],e['length']
            label,octave=degree(e['p'],e['number_key'])
            sz=27*u
            self.label(x,cy,label[-1],sz)
            if len(label)>1:self.glyph(x-20*u,cy+3*u,0xE260 if label[0]=='b' else 0xE262,.68)
            if d in (3,6):self.dot(x+14*u,cy,2*u)
            nx=row[j+1]['x']-x if j+1<len(row) else max(30,1880-x)
            if d>=8:
                for k in range(1,d//4):
                    dx=min(26*u,nx/(d//4))*k
                    self.label(x+dx,cy,'0' if e['p'] is None else '–',21*u)
            for k in range(flag(d)):
                a=x-12*u; end=x+12*u
                if j and row[j-1]['k']//step==e['k']//step and flag(row[j-1]['length'])>k:a=(x+row[j-1]['x'])/2
                if j+1<len(row) and row[j+1]['k']//step==e['k']//step and flag(row[j+1]['length'])>k:end=(x+row[j+1]['x'])/2
                self.line(a,cy+(14+4*k)*u,end,cy+(14+4*k)*u,1.6*u)
            for k in range(abs(octave)):
                sy=cy-(15+k*5)*u if octave>0 else cy+(14.7+flag(d)*4+k*5)*u
                self.dot(x,sy,1.82*u)
            if e['p'] is None or d>=16:continue
            if (flag(d) and j and row[j-1]['p'] is not None and flag(row[j-1]['length'])
                and row[j-1]['k']//step==e['k']//step):
                groups[-1].append(e)
            else:groups.append([e])
        for gg in groups:
            up=sum(e['y'] for e in gg)/len(gg)>st+2*sp+.4
            sign=-1 if up else 1
            stem=[e['x']-sign*.55*sp for e in gg]
            yy=[e['y'] for e in gg]
            delta=max(-.55*sp,min(.55*sp,(yy[-1]-yy[0])*.46))
            slope=delta/max(1,stem[-1]-stem[0])
            base=(min if up else max)(z-slope*(a-stem[0]) for a,z in zip(stem,yy))+sign*sp*3.2
            base=max(y-8*u-min(0,delta),min(base,y+.428*self.h-max(0,delta)))
            def at(x):return base+(x-stem[0])*slope
            for a,z in zip(stem,yy):self.line(a,z,a,at(a),1.65*u)
            if len(gg)==1:
                f=flag(gg[0]['length'])
                if f:self.glyph(stem[0]-.55,base,0xE240+2*(f-1)+int(not up))
                continue
            self.line(stem[0],base,stem[-1],base+delta,4.8*u)
            for j,e in enumerate(gg):
                if flag(e['length'])!=2:continue
                if j+1<len(gg) and flag(gg[j+1]['length'])==2:stop=stem[j+1]
                elif j and flag(gg[j-1]['length'])==2:continue
                else:stop=stem[j]+(12 if not j or e['k']%2==0 and j+1<len(gg) else -12)*u
                self.line(stem[j],at(stem[j])-sign*.83*sp,stop,at(stop)-sign*.83*sp,4.2*u)

class Renderer:
    def __init__(self,score,duration):
        self.score=score
        self.groups=systems(expand(score,duration))
        self.starts=[g[0]['start'] for g in self.groups]
        self.parts=score['parts'];self.duration=duration
        self.index=None;self.selected=None
        self.label={'draft':'自动初稿','arranged':'听写改编','reviewed':'听写校订'}[score['status']]
        self.title=score.get('title') or '音乐对谱'
        self.seen=set()

    def tab(self,v):return round(772+(v+.5)*1110/len(self.parts))

    def page(self,j):
        self.index=j;self.selected=None
        staff=Staff(self.score,self.groups[j])
        self.lanes=staff.lanes
        self.stamps=[[e['t'] for e in row] for row in self.lanes]
        img=Image.new('RGB',(W,H),BG)
        img.paste(staff.img.resize((W,H-SH),Image.Resampling.LANCZOS),(0,SH))
        d=ImageDraw.Draw(img)
        text(d,780,46,self.title,46,'title',WHITE,'l',691)
        text(d,1872,46,'现场原声   /   '+('混声四部对谱' if ''.join(p['id'] for p in self.parts)=='SATB' else '同步对谱'),27,'bold',PALE,'r',370)
        for y in [86,301]: d.line((778,y,1876,y),fill='#426969',width=2)
        col=1110/len(self.parts)
        for v,part in enumerate(self.parts):
            cx=self.tab(v)
            text(d,cx,122,part['id']+'   '+part['name'],28,'bold',PALE,width=col-12)
            if v:d.line((cx-col/2,115,cx-col/2,275),fill='#406B6A',width=2)
        text(d,1876,380,clock(self.duration),24,'tab',PALE,'r')
        text(d,1873,338,self.label,24,'cn',PALE,'r')
        self.bg=img

    def highlight(self,img,v,e):
        x=e['x'];y=e['y'];t=e['lane'];z=round(e['bottom'])
        sound=e['p'] is not None
        color=ORANGE if sound else '#3B7575'
        hw=round(max(28,min(88,font(style_for(e['word'],'word'),27).getlength(e['word'])/2+10)))
        l=max(x-hw,e['left']+1);r=min(x+hw,e['right']-1)
        box=(l,t-9,r,z)
        sub=img.crop(box)
        img.paste(ImageChops.multiply(sub,Image.new('RGB',sub.size,'#FFE19A' if sound else '#DCECEB')),(l,t-9))
        d=ImageDraw.Draw(img)
        if sound:
            short=(e['ny']-y<22)
            rx,ry=((14,10) if short else (15,14)) if len(self.parts)==4 else (17,15)
            d.ellipse((x-rx,y-ry,x+rx,y+ry),outline=color,width=3 if short else 4)
        else:d.rounded_rectangle((x-14,y-22,x+19,y+22),radius=7,outline=color,width=3)
        d.rectangle((l,z-3,r-1,z),fill=color)
        d.polygon([(x-8,t-11),(x+8,t-11),(x,t-2)],fill=color)
        cx=self.tab(v)
        text(d,cx,192,note_name(e['p'],e['key']),58 if e['p'] else 45,'bold',SUN if sound else PALE)
        sub=e['word'] or ('延音' if e['tie'] else '—')
        if not e['word'] and e['p'] and not e['tie']:
            lab,octave=degree(e['p'],e['number_key'])
            sub='简谱 '+lab
        text(d,cx,261,sub,39,'title',WHITE if sound else PALE,width=1110/len(self.parts)-22)

    def frame(self,t):
        ix=max(0,bisect_right(self.starts,t)-1)
        if ix!=self.index:self.page(ix)
        sel=tuple(max(0,bisect_right(st,t)-1) for st in self.stamps)
        if sel!=self.selected:
            self.selected=sel
            self.base=self.bg.copy();self.markers=[]
            for v,i in enumerate(sel):
                e=self.lanes[v][i];self.highlight(self.base,v,e)
                self.seen.add(tuple(e['origin']))
                self.markers.append((e['x'],e['y'],e['p'] is None))
        img=self.base.copy()
        d=ImageDraw.Draw(img)
        bar=next((b for b in self.groups[ix] if b['end']>t),self.groups[ix][-1])
        k=beat(bar,t)
        num,den=bar['meter']
        text(d,782,339,'弱起' if bar['num']=='0' else '第 '+bar['num']+' 小节',29,'bold',WHITE,'l',174)
        text(d,1008,339,f'{num}/{den}',26,'tab',PALE)
        step=min(89,430/num)
        for j in range(num):
            x=1087+j*step
            d.rounded_rectangle((x,332,x+step*.76,345),radius=7,fill=SUN if j==k-1 else '#416D6D')
        text(d,1595,339,f'第 {k} 拍',25,'bold',SUN)
        text(d,782,382,clock(t,True),24,'tab',WHITE,'l')
        d.rounded_rectangle((905,377,1769,387),radius=5,fill='#426969')
        d.rounded_rectangle((905,377,905+max(9,int(864*t/self.duration)),387),radius=5,fill=SUN)
        return img,self.markers

    def pdf(self,out):
        # Rasterise the same systems at twice the screen resolution and stream pages.
        from tempfile import TemporaryDirectory
        import reportlab.pdfgen.canvas as canvas
        paper=(842,595)
        with TemporaryDirectory(dir=out.parent) as folder:
            tmp=Path(folder)/'score.pdf'
            c=canvas.Canvas(str(tmp),pagesize=paper)
            c.setTitle(self.title)
            per_page=3 if len(self.parts)==1 else 2
            block=2664//per_page
            for ix in range(0,len(self.groups),per_page):
                panel=Image.new('RGB',(3960,2798),'white')
                d=ImageDraw.Draw(panel)
                text(d,60,68,self.title,62,'title',DARK,'l',2800)
                text(d,3900,68,f"{self.label}     {ix//per_page+1} / {ceil(len(self.groups)/per_page)}",43,'bold',TEAL,'r')
                d.line((60,119,3900,119),fill=TEAL,width=3)
                for j,g in enumerate(self.groups[ix:ix+per_page]):
                    image=Staff(self.score,g,compact=True).img.crop((0,0,3840,block))
                    panel.paste(image,(60,128+j*block))
                photo=Path(folder)/f'{ix}.jpg'
                panel.save(photo,quality=96,subsampling=0)
                c.drawImage(str(photo),0,0,*paper)
                c.showPage()
            c.save()
            os.replace(tmp,out)


