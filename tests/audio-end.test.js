import { test } from 'node:test'
import assert from 'node:assert/strict'
import { audioEnd, limitDuration } from '../src/audio-end.js'

function u32(n){
  const b=Buffer.alloc(4)
  b.writeUInt32BE(n)
  return b
}
const box=(name,...parts)=>{
  const body=Buffer.concat(parts)
  return Buffer.concat([u32(body.length+8),Buffer.from(name),body])
}
function recording(wide=false,multiple=false){
  const mvhd=box('mvhd',Buffer.alloc(12),u32(600))
  const hdlr=box('hdlr',Buffer.alloc(8),Buffer.from('soun'))
  const duration=wide?[u32(0),u32(604),u32(0)]:[u32(604)]
  const list=box('elst',u32(wide?1<<24:0),u32(1),...duration,u32(1024),u32(65536))
  const track=box('trak',box('edts',list),box('mdia',hdlr))
  return new Blob([box('mdat',Buffer.alloc(135)),box('moov',mvhd,track,...(multiple?[track]:[]))])
}
test('preserves 32-bit and 64-bit AAC presentation endpoints after the data box',async()=>{
  for(const wide of [true,false])assert.equal(await audioEnd(recording(wide)),604/600)
  assert.equal(await audioEnd(recording(false,true)),null)
  assert.equal(await audioEnd(new Blob([Buffer.alloc(98)])),null)
})
test('only a partial final packet can be shortened',()=>{
  const packet={timestamp:1,duration:.023}
  assert.ok(Math.abs(limitDuration(packet,1.01)-.01)<1e-6)
  for(const t of [null,0,1,1.2])assert.equal(limitDuration(packet,t),packet.duration)
})

