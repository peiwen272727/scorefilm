import { build } from 'esbuild'
import { cp, mkdir, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { createReadStream, statSync } from 'node:fs'
import { resolve, extname, sep } from 'node:path'

await mkdir('dist/ort', { recursive: true })
await cp('static','dist',{ recursive: true })
await cp('node_modules/mediabunny/LICENSE','dist/assets/Mediabunny-LICENSE.txt')
for (const name of ['ort.wasm.min.mjs','ort-wasm-simd-threaded.mjs','ort-wasm-simd-threaded.wasm']) {
  await cp('node_modules/onnxruntime-web/dist/'+name,'dist/ort/'+name)
}
await writeFile('dist/.nojekyll','')
await build({ entryPoints:['src/app.js','src/analysis-worker.js'], outdir:'dist', bundle:true,
  minify:true, target:'es2022', format:'esm', splitting:true, legalComments:'eof', logLevel:'info' })

if (process.argv.includes('--serve')) {
  const port=Number(process.env.PORT || 4173)
  const root=resolve('dist')
  const types={'.html':'text/html; charset=utf-8','.svg':'image/svg+xml','.css':'text/css',
    '.js':'text/javascript','.mjs':'text/javascript','.otf':'font/otf','.wasm':'application/wasm',
    '.mp4':'video/mp4','.pdf':'application/pdf','.json':'application/json','.txt':'text/plain; charset=utf-8'}
  createServer((req,res)=>{
    try {
      const path=decodeURIComponent(new URL(req.url,'http://localhost').pathname).replace(/^\/scorefilm\//,'/')
      const file=resolve(root,'.'+(path.endsWith('/')?path+'index.html':path))
      if (!file.startsWith(root+sep)) throw Error()
      const size=statSync(file).size
      const headers={'Content-Type':types[extname(file)] || 'application/octet-stream','Cache-Control':'no-cache','Accept-Ranges':'bytes'}
      const range=/^bytes=(\d+)-(\d*)/.exec(req.headers.range||'')
      let start=0,end=size-1
      if(range) {
        start=+range[1]
        if(range[2])end=Math.min(+range[2],end)
        if(start>end){res.writeHead(416);res.end();return}
        headers['Content-Range']='bytes '+start+'-'+end+'/'+size
      }
      res.writeHead(range?206:200,{...headers,'Content-Length':Math.max(0,end-start+1)})
      if(req.method==='HEAD'||!size)return res.end()
      createReadStream(file,{start,end}).pipe(res)
    } catch {res.writeHead(404);res.end('Not found')}
  }).listen(port,'127.0.0.1',()=>console.log('http://127.0.0.1:'+port+'/scorefilm/'))
}
