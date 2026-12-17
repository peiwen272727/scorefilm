import { ALL_FORMATS, AudioBufferSink, AudioSampleSink, AudioSampleSource, BlobSource, BufferTarget, CanvasSource,
  EncodedAudioPacketSource, EncodedPacketSink, Input, Mp4OutputFormat, Output, VideoSampleSink, canEncodeAudio, canEncodeVideo } from 'mediabunny'

import { audioEnd, limitDuration } from './audio-end.js'

const rate=22050
const sourceOf=file=>new Input({formats:ALL_FORMATS,source:new BlobSource(file)})
const pause=()=>new Promise(ok=>setTimeout(ok,0))
const packets=track=>new EncodedPacketSink(track).packets()
export async function openMedia(file,{signal,progress=()=>{}}={}){
  const input=sourceOf(file)
  try{
    if(!await input.canRead())throw Error('无法读取这个文件，请使用带音轨的 MP4、MOV 或 WebM。')
    const video=await input.getPrimaryVideoTrack(),audio=await input.getPrimaryAudioTrack()
    if(!video||!audio)throw Error('视频需要同时有画面和声音，请检查原片的音轨。')
    const origin=await video.getFirstTimestamp(), end=await video.computeDuration(),duration=end-origin
    if(!Number.isFinite(duration)||duration<=0)throw Error('无法获取片长，请导出为标准视频文件后重试。')
    if(!await audio.canDecode())throw Error('此浏览器无法解码该音轨，请用桌面版 Chrome 或 Edge 尝试 AAC 音频的 MP4。')
    const pcm=new Float32Array(Math.ceil(duration*rate))
    // Address each block by presentation time, so silence and stream offsets survive.
    for await(const {buffer,timestamp} of new AudioBufferSink(audio).buffers()){
      signal?.throwIfAborted()
      const offset=(timestamp-origin)*rate
      const start=Math.max(0,Math.round(offset)),stop=Math.min(pcm.length,Math.round(offset+buffer.duration*rate))
      const channels=Array.from({length:buffer.numberOfChannels},(_,i)=>buffer.getChannelData(i))
      for(let i=start;i<stop;i++){
        const at=Math.max(0,(i-offset)*buffer.sampleRate/rate)
        const left=Math.min(buffer.length-1,Math.floor(at)),right=Math.min(buffer.length-1,left+1)
        let y=0
        for(const x of channels)y+=x[left]+(x[right]-x[left])*(at-left)
        pcm[i]=y/channels.length
      }
      progress(Math.max(0,stop/pcm.length),'decode')
    }
    const trimEnd=await audio.getCodec()==='aac' ? await audioEnd(file) : null
    return {video,audio,origin,duration,trimEnd,pcm,width:await video.getDisplayWidth(),height:await video.getDisplayHeight(),close:()=>input.dispose()}
  }catch(err){input.dispose();throw err}
}

function canvas(width,height,read=false){
  const view=document.createElement('canvas')
  view.width=width;view.height=height
  return view.getContext('2d',{alpha:false,willReadFrequently:read})
}

async function writeAudio(media,audio,copy,signal){
  if(copy){
    let config={decoderConfig:await media.audio.getDecoderConfig()}
    let last
    async function send(p,duration){
      await audio.add(p.clone({timestamp:p.timestamp-media.origin,duration}),config)
      config=undefined
    }
    for await(const p of packets(media.audio)){
      signal?.throwIfAborted()
      if(last)await send(last,last.duration)
      last=p
    }
    if(last)await send(last,limitDuration(last,media.trimEnd))
  }else{
    for await(const sample of new AudioSampleSink(media.audio).samples()){
      try{
        signal?.throwIfAborted()
        sample.setTimestamp(sample.timestamp-media.origin)
        await audio.add(sample)
      }finally{sample.close()}
    }
  }
  audio.close()
}

async function checkAudio(media,out,copy,signal){
  if(!out)throw Error('导出的声音轨道缺失。')
  if(Math.abs(await out.computeDuration()-await media.audio.computeDuration()+media.origin)>.07)
    throw Error('导出的音轨时长与原声不符。')
  if(!copy)return
  const original=packets(media.audio)
  let seen=0
  try {
    for await(const p of packets(out)){
      signal?.throwIfAborted()
      const {value:q}=await original.next()
      if(!q||p.data.length!==q.data.length||Math.abs(p.timestamp-q.timestamp+media.origin)>.002)
        throw Error('封装后音频包或时序有差异，请检查原片。')
      for(let i=0;i<p.data.length;i++)if(p.data[i]!==q.data[i])throw Error('音轨校验失败，请检查原视频。')
      seen++
    }
    if(!seen||!(await original.next()).done)throw Error('原声音频包数不匹配。')
  }finally{await original.return()}
}

function markerPresent(data,offset,rest){
  let count=0
  for(let i=offset;i<offset+32*32*4;i+=4){
    const r=data[i],g=data[i+1],b=data[i+2]
    if(rest ? r<134&&g>74&&g<170&&b>70&&b<174&&g-r>18 : r>145&&g<147&&b<116&&r-g>65)count++
  }
  return count>16
}

async function verify(media,blob,frames,copy,signal,progress){
  const input=sourceOf(blob)
  let index=0,markersChecked=0
  try{
    const track=await input.getPrimaryVideoTrack()
    progress(0,'verify')
    await checkAudio(media,await input.getPrimaryAudioTrack(),copy,signal)
    const ctx=canvas(32,32*4,true)
    for await(const sample of new VideoSampleSink(track).samples()){
      try{
        signal?.throwIfAborted()
        const expected=frames[index]
        if(!expected||Math.abs(expected.t-sample.timestamp)>.002)throw Error('输出帧时间戳与原视频不一致。')
        const markers=expected.markers
        for(const [v,{x,y}] of markers.entries()){
          sample.draw(ctx,Math.round(x)-16,Math.round(y)-16,32,32,0,v*32,32,32)
        }
        const data=ctx.getImageData(0,0,32,32*markers.length).data
        for(const [v,m] of markers.entries()){
          if(!markerPresent(data,v*4096,m.rest))throw Error('第 '+(index+1)+' 帧第 '+(v+1)+' 声部标记校验失败。')
          markersChecked++
        }
        index++
        if(index%8===0)progress(index/frames.length,'verify')
      }finally{sample.close()}
    }
    if(index!==frames.length)throw Error('视频帧数不一致，无法通过校验。')
    progress(1,'verify')
    return markersChecked
  }finally{input.dispose()}
}

export async function exportMp4(media,paint,{progress=()=>{},signal}={}){
  const {video,audio,origin,duration}=media
  if(!await video.canDecode())throw Error('浏览器无法解码原视频，请尝试 H.264 编码的 MP4 原片。')
  if(!await canEncodeVideo('avc',{width:1920,height:1080,bitrate:4800000}))
    throw Error('浏览器不支持 1080p H.264 导出，请使用桌面 Chrome 或 Edge。')
  const codec=await audio.getCodec()
  const copy=['aac','mp3'].includes(codec)
  if(!copy&&!await canEncodeAudio('aac',{numberOfChannels:await audio.getNumberOfChannels(),sampleRate:await audio.getSampleRate()}))
    throw Error('此设备无法将该音频转码为 AAC，请使用 AAC 音轨的 MP4。')
  const target=new BufferTarget()
  const output=new Output({format:new Mp4OutputFormat({fastStart:false}),target})
  const ctx=canvas(1920,1080)
  const picture=new CanvasSource(ctx.canvas,{codec:'avc',bitrate:4800000,keyFrameInterval:2})
  const sound=copy?new EncodedAudioPacketSource(codec):new AudioSampleSource({codec:'aac',bitrate:192000})
  output.addVideoTrack(picture);output.addAudioTrack(sound)
  const frames=[]
  async function writeVideo(){
    let previous
    async function draw(sample,end){
      const t=sample.timestamp-origin, dt=end-t
      if(dt<=0)throw Error('检测到重复时间戳，请转换原片后重试。')
      const ratio=Math.min(736/sample.displayWidth,414/sample.displayHeight)
      const w=sample.displayWidth*ratio,h=sample.displayHeight*ratio
      ctx.fillStyle='#0a3437';ctx.fillRect(0,0,736,414)
      sample.draw(ctx,(736-w)/2,(414-h)/2,w,h)
      const markers=paint(ctx,t+dt/2)
      frames.push({t,markers})
      await picture.add(t,dt)
      if(frames.length%8===0){progress(end/duration,'render');await pause()}
    }
    try{
      for await(const frame of new VideoSampleSink(video).samples()){
        try{
          signal?.throwIfAborted()
          if(previous)await draw(previous,frame.timestamp-origin)
        }catch(err){frame.close();throw err}
        previous?.close();previous=frame
      }
      if(!previous)throw Error('未解码到画面。')
      await draw(previous,duration)
      picture.close()
    }finally{previous?.close()}
  }
  await output.start()
  try{
    await Promise.all([writeAudio(media,sound,copy,signal),writeVideo()])
    signal?.throwIfAborted()
    await output.finalize()
  }catch(error){
    if(output.state==='started')await output.cancel().catch(()=>{})
    throw error
  }
  const blob=new Blob([target.buffer],{type:'video/mp4'})
  const markersChecked=await verify(media,blob,frames,copy,signal,progress)
  return {blob,frames:frames.length,markersChecked,audioMode:copy?'copy':'aac',duration}
}
