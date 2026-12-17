// Some cameras put whole AAC packets in mdat and trim the last few samples only
// in an edit list. Preserve the presentation boundary without touching packet data.
const id = (v,i) => String.fromCharCode(...new Uint8Array(v.buffer,v.byteOffset+i,4))
const u64 = (v,i) => Number(v.getBigUint64(i))
function* children(view){
  let pos=0
  while(pos+8<=view.byteLength){
    const kind=id(view,pos+4)
    let length=view.getUint32(pos),head=8
    if(length===1){ length=u64(view,pos+8);head=16 }
    if(length<head||pos+length>view.byteLength)return
    yield [kind,new DataView(view.buffer,view.byteOffset+pos+head,length-head)]
    pos+=length
  }
}
function find(view,kind){
  if(view)for(const [key,box] of children(view))if(key===kind)return box
}
export async function audioEnd(file){
  if(!file?.slice)return null
  try{
    for(let pos=0,n=0;pos+8<=file.size&&n++<256;){
      const v=new DataView(await file.slice(pos,pos+16).arrayBuffer())
      let len=v.getUint32(0),head=8
      if(len===1){len=u64(v,8);head=16}
      if(len<head||pos+len>file.size)return null
      if(id(v,4)!=='moov'){pos+=len;continue}
      if(len>32*1024*1024)return null
      const movie=new DataView(await file.slice(pos+head,pos+len).arrayBuffer())
      const mvhd=find(movie,'mvhd')
      const scale=mvhd.getUint32(mvhd.getUint8(0)===1?20:12)
      if(!scale||find(movie,'mvex'))return null
      const audio=[]
      for(const [key,track] of children(movie)){
        if(key!=='trak')continue
        const type=find(find(track,'mdia'),'hdlr')
        if(type&&id(type,8)==='soun')audio.push(track)
      }
      if(audio.length!==1)return null
      const list=find(find(audio[0],'edts'),'elst')
      if(!list||list.getUint32(4)!==1)return null
      const is64=list.getUint8(0)===1
      const duration=is64?u64(list,8):list.getUint32(8)
      const start=is64?Number(list.getBigInt64(16)):list.getInt32(12)
      return start>=0&&duration>0&&list.getUint32(is64?24:16)===65536?duration/scale:null
    }
  }catch{ /* Unrecognized or incomplete metadata. Keep the demuxed packet durations. */ }
  return null
}

export function limitDuration(packet,end){
  const trim=packet.timestamp+packet.duration-end
  if(end!=null&&end-packet.timestamp>=1e-6&&trim>1e-7&&trim<.04)return end-packet.timestamp
  return packet.duration
}
