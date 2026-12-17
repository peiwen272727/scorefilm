import { icons } from './icons.js'
import { analyze } from './analysis.js'
import { createScore } from './score.js'
import { openMedia, exportMp4 } from './media.js'
icons()
const $=id=>document.getElementById(id)
const source=$('source'), dialog=$('dialog'), content=$('dialog-content')
const player=$('output-video')
let file, sourceUrl, task, results, urls=[], state='workspace'
const clock=sec=>[Math.floor(sec/60),Math.floor(sec%60)].map(t=>String(t).padStart(2,'0')).join(':')
const size=n=>n>1048576?(n/1048576).toFixed(1)+' MB':Math.ceil(n/1024)+' KB'
const urlOf=blob=>{const u=URL.createObjectURL(blob);urls.push(u);return u}
function cleanResults(){
  player.pause()
  player.removeAttribute('src')
  player.load()
  for(const u of urls) URL.revokeObjectURL(u)
  urls=[]
  results=null
  $('output-pdf').replaceChildren()
}
function notice(message=''){
  $('message').hidden=!message
  $('message').querySelector('span').textContent=message
}
$('message').querySelector('button').onclick=()=>notice()
function view(name){
  state=name
  for(const key of ['workspace','busy','result'])$(key).hidden=key!==name
  $('sample').hidden=name==='busy'
  if(window.scrollY>100)window.scrollTo(0,0)
}
function setFile(f){
  if(task)return
  if(f && !(f.type.startsWith('video/')||/\.(mp4|m4v|mov|webm|mkv|avi|ogv)$/i.test(f.name))){
    notice('请选择视频文件，推荐使用带声音的 MP4 视频。')
    return
  }
  if(f&&!f.size){notice('文件为空，请重新选择视频。');return}
  notice()
  cleanResults()
  source.pause()
  source.removeAttribute('src')
  source.load()
  if(sourceUrl)URL.revokeObjectURL(sourceUrl)
  sourceUrl=null
  file=f
  $('loaded').hidden=!f
  $('empty').hidden=!!f
  if(!f)return
  $('filename').textContent=f.name
  $('filedetails').textContent=size(f.size)
  source.hidden=false
  $('video-fallback').hidden=true
  source.onloadedmetadata=()=>{
    $('filedetails').textContent=[size(f.size),Number.isFinite(source.duration)?clock(source.duration):'',source.videoWidth?source.videoWidth+' × '+source.videoHeight:''].filter(Boolean).join('　')
  }
  source.onerror=()=>{
    source.hidden=true
    $('video-fallback').hidden=false
  }
  sourceUrl=URL.createObjectURL(f)
  source.src=sourceUrl
}
$('empty').onclick=$('replace').onclick=()=>$('input').click()
$('input').onchange=e=>{if(e.target.files.length)setFile(e.target.files[0]);e.target.value=''}
$('remove').onclick=()=>setFile(null)
for(const type of ['dragover','drop'])document.addEventListener(type,e=>{
  if(!Array.from(e.dataTransfer.types).includes('Files'))return
  e.preventDefault()
  if(state!=='workspace'||dialog.open)return
  $('drop').classList.toggle('drag',type==='dragover')
  if(type==='drop')setFile(e.dataTransfer.files[0])
})
document.addEventListener('dragleave',e=>{if(!e.relatedTarget)$('drop').classList.remove('drag')})
for(const id of ['wantMovie','wantPdf'])$(id).onchange=()=>{
  if(!$('wantMovie').checked&&!$('wantPdf').checked)$(id==='wantMovie'?'wantPdf':'wantMovie').checked=true
}
function dialogShow(title,child,wide=false){
  source.pause();player.pause()
  dialog.querySelector('h2').textContent=title
  content.replaceChildren(child)
  dialog.classList.toggle('wide',wide)
  dialog.showModal()
  dialog.scrollTop=0
}
dialog.querySelector('button').onclick=()=>dialog.close()
dialog.onclick=e=>{if(e.target===dialog){
  const r=dialog.getBoundingClientRect()
  if(e.clientX<r.left||e.clientX>r.right||e.clientY<r.top||e.clientY>r.bottom)dialog.close()
}}
dialog.onclose=()=>{content.querySelector('video')?.pause();content.replaceChildren()}
$('help').onclick=()=>dialogShow('使用指南',$('guide').content.cloneNode(true))
$('demo-play').onclick=document.querySelector('.cover').onclick=()=>{
  const v=document.createElement('video')
  v.controls=true;v.playsInline=true;v.src='./example.mp4'
  dialogShow('微光练习曲 · 同步对谱',v,true)
  v.play().catch(()=>{})
}
function sheets(title,pages,draw,url){
  const stack=document.createElement('div'),page=document.createElement('div')
  const nav=document.createElement('div'),prev=document.createElement('button'),next=document.createElement('button')
  const count=document.createElement('span'),link=document.createElement('a')
  nav.className='pdf-bar'
  link.textContent='下载 PDF';link.href=url;link.download=title+'.pdf'
  let index=0
  function show(i){
    index=i;page.replaceChildren(draw(i));count.textContent=(i+1)+' / '+pages
    prev.disabled=i===0;next.disabled=i===pages-1
  }
  prev.textContent='上一页';next.textContent='下一页'
  prev.onclick=()=>show(index-1);next.onclick=()=>show(index+1)
  if(pages>1)nav.append(prev,count,next)
  nav.append(link)
  stack.append(page,nav)
  show(0);dialogShow(title+' · 乐谱',stack,true)
}
$('demo-pdf').onclick=()=>sheets('微光练习曲',2,index=>{
  const img=new Image();img.src='./example'+index+'.jpg';img.alt='微光练习曲二声部乐谱 · 第 '+(index+1)+' 页'
  img.style.cssText='display:block;width:100%;max-height:72dvh;object-fit:contain'
  return img
},'./example.pdf')
$('previewPDF').onclick=()=>sheets(results.score.title,results.engraved.pages,results.engraved.sheet,results.pdf)
function progress(stage,fraction=0){
  const names={decode:'正在提取原声',analyze:'正在识别音高与节拍',pdf:'正在排版乐谱',render:'正在合成同步视频',verify:'正在逐帧核对'}
  const withVideo=$('wantMovie').checked
  const ranges=withVideo?{decode:[0,6],analyze:[6,27],pdf:[27,31],render:[31,88],verify:[88,100]}:{decode:[0,13],analyze:[13,80],pdf:[80,100]}
  if(!ranges[stage])return
  const [lo,hi]=ranges[stage]
  const pct=Math.floor(lo+Math.max(0,Math.min(fraction||0,1))*(hi-lo))
  $('task-name').textContent=names[stage]
  $('fill').style.width=pct+'%'
  $('stage').textContent={decode:'读取视频和音轨',analyze:'分析旋律和声部',pdf:'生成五线谱和简谱',render:'按原片时序合成画面',verify:'检查音符标记与时间轴'}[stage]
  $('percent').textContent=pct+'%'
}
function present(r){
  const {score,movie,pdf,engraved,qc}=r
  results=r
  $('song').textContent=score.title
  $('facts').textContent=[clock(engraved.duration),score.parts.length+' 声部','1 = '+score.key,Math.round(score.bpm)+' BPM'].join('  ·  ')
  $('quality').textContent=qc?(qc.audioMode==='copy'?'已保留原声音轨':'已保留原声，音频已转码')+'，已检查 '+qc.frames+' 帧、'+qc.markersChecked+' 个声部标记。':engraved.pages+' 页乐谱 · 五线谱与简谱对照'
  $('getMovie').hidden=player.hidden=!movie
  $('output-pdf').hidden=!!movie
  $('getPDF').hidden=$('previewPDF').hidden=!pdf
  if(movie){
    player.src=movie
    $('getMovie').href=movie
    $('getMovie').download=score.title+'-同步对谱.mp4'
  }else{
    $('output-pdf').replaceChildren(engraved.sheet(0))
    $('output-pdf').onclick=$('previewPDF').onclick
  }
  if(pdf){
    $('getPDF').href=pdf
    $('getPDF').download=score.title+'-乐谱.pdf'
  }
  view('result')
}
$('settings').onsubmit=async e=>{
  e.preventDefault()
  if(task)return
  if(!file){$('input').click();return}
  source.pause()
  const withVideo=$('wantMovie').checked,withPdf=$('wantPdf').checked
  const title=file.name.replace(/\.[^.]+$/,'').replace(/[\\/:*?"<>|]/g,'').trim().slice(0,64)
  const name=(!title||/^[a-f\d]{26,}$/i.test(title))?'音乐练习':title
  const controller=task=new AbortController()
  const {signal}=controller
  let media
  try{
    cleanResults();notice()
    document.querySelector('.taskfile').textContent=file.name
    $('cancel').disabled=false
    view('busy');progress('decode')
    await new Promise(resolve=>setTimeout(resolve,25))
    media=await openMedia(file,{progress:p=>progress('decode',p),signal})
    signal.throwIfAborted()
    progress('analyze')
    const score=await analyze(media.pcm,media.duration,{signal,title:name,parts:$('parts').value,
      bpm:Number($('bpm').value)||undefined,beats:Number($('beats').value),progress:p=>progress('analyze',p)})
    signal.throwIfAborted()
    progress('pdf')
    const engraved=await createScore(score)
    const r={score,engraved}
    if(withPdf)r.pdf=urlOf(await engraved.pdf(p=>progress('pdf',p),signal))
    signal.throwIfAborted()
    if(withVideo){
      progress('render')
      try{
        const qc=await exportMp4(media,engraved.paint,{signal,progress:(p,s)=>progress(s,p)})
        signal.throwIfAborted()
        r.movie=urlOf(qc.blob)
        r.qc=qc
      }catch(err){
        if(signal.aborted||!r.pdf)throw err
        console.warn(err)
        notice('乐谱已生成。视频未导出，'+explain(err))
      }
    }
    present(r)
  }catch(err){
    cleanResults()
    if(!signal.aborted){console.warn(err);notice(explain(err))}
    view('workspace')
  }finally{
    task=null
    media?.close?.()
  }
}
function explain(err){
  const s=String(err?.message||'')
  return /[\u3400-\u9fff]/.test(s)?s:'请使用新版桌面 Chrome 或 Edge 打开，选择有声音的 H.264 + AAC 格式 MP4 后重试。'
}
$('cancel').onclick=()=>{if(task){$('cancel').disabled=true;task.abort()}}
$('adjust').onclick=()=>{player.pause();notice();view('workspace')}
$('restart').onclick=()=>{setFile(null);view('workspace')}
window.addEventListener('beforeunload',e=>{if(task){e.preventDefault();e.returnValue=true}})
