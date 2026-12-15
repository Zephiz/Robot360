/* global window, requestAnimationFrame */
// Branch-only diagnostic. Uses a disposable site, generated video and a loopback listener.
import { chromium } from 'playwright'
import { once } from 'node:events'
import { spawn, execFileSync } from 'node:child_process'
import { createServer } from 'node:net'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import assert from 'node:assert/strict'
import { fixture } from './fixtures.mjs'
const root=await mkdtemp(join(tmpdir(),'robot360-study-')), home=join(root,'home')
const browser = await chromium.launch({
  ...(process.env.BROWSER_PATH
    ? { executablePath: process.env.BROWSER_PATH }
    : {
        channel:
          process.env.BROWSER_CHANNEL || (process.platform === 'win32' ? 'msedge' : 'chrome'),
      }),
  args: ['--enable-unsafe-swiftshader'],
})
async function advanced(file, args, run, env = {}) {
  const socket = createServer().listen(0, '127.0.0.1')
  await once(socket, 'listening')
  const { port } = socket.address()
  socket.close()
  await once(socket, 'close')
  const child = spawn(
    process.execPath,
    [file, ...(file === 'app.mjs' ? ['serve'] : []), '--port', String(port), ...args],
    {
      env: {
        ...process.env,
        R360_PROJECT: root,
        R360_HOME: home,
        R360_FEEDBACK: join(root, 'feedback'),
        R360_OFFLINE: '1',
        R360_SHARE_TEST: '1',
        ...env,
      },
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'inherit'],
    },
  )
  const exited = once(child, 'exit')
  try {
    let log = ''
    // Keep draining terminal output after startup. Closing the pipe breaks the next collection log.
    for await (const b of child.stdout.iterator({ destroyOnReturn: false })) {
      log += b.toString()
      if (log.includes('http://127.0.0.1:' + port)) break
    }
    assert.ok(log.includes('http://127.0.0.1:' + port), log)
    child.stdout.on('data', (chunk) => { log = (log + chunk).slice(-32768) })
    await run('http://127.0.0.1:' + port, () => log)
  } finally {
    child.kill()
    await exited
  }
}
const ff=args=>execFileSync('ffmpeg',['-nostdin','-v','error','-xerror','-y',...args])
try {
 const {dir,t,media}=await fixture(join(root,'sessions'),'Probe')
 ff(['-f','lavfi','-i','testsrc2=size=3840x1920:rate=30:duration=8','-threads','3','-c:v','libx264','-preset','faster','-crf','20','-g','15','-keyint_min','15','-sc_threshold','0','-pix_fmt','yuv420p','-movflags','+faststart',media])
 ff(['-i',media,'-f','null','-'])
 const still=join(dir,'viewer/data/first.jpg')
 ff(['-i',media,'-vf','scale=768:384','-frames:v','1','-threads','1',still])
 ff(['-i',still,'-f','null','-'])
 const makeTrack=n=>{
   const rows=[], keyframes=[]
   for(let i=0;i<n;i++){
     const a=i/120,x=Math.round(450+260*Math.cos(a)),y=Math.round(205+130*Math.sin(a*0.73))
     rows.push(x,y,Math.round(800*Math.sin(a)),Math.round(-780*Math.sin(a)))
     if(i%6===0)keyframes.push({k:i/6,t:i/30,x:x/100,y:y/100,yaw:0})
   }
   return {...t,frames:n,rows,keyframes,fps:30,robotOffset:0,duration:n/30}
 }
 // The long track stresses CPU and canvas work. Only exercise the first eight seconds.
 const long=makeTrack(36000)
 long.thumbs={dir:'data/thumbs',fps:1,n:8}
 await writeFile(join(dir,'viewer/data/track.js'),'window.TOUR = '+JSON.stringify(long)+';\n')
 await writeFile(join(dir,'viewer/data/viewer.json'),JSON.stringify({id:'Probe',title:'Probe',width:3840,height:1920,fps:30}))
 await advanced('app.mjs',['--site','training'],async url=>{
   const base=url+'/run/Probe/'
   const pageHTML=await (await fetch(base)).text()
   assert.ok(pageHTML.includes('const steadyTrack'))
   console.log('R360PROBE browser',browser.version())
   const modes=['full','motion','upload','combined']
   for(let round=0;round<2;round++) for(const mode of (round?[...modes].reverse():modes)){
     const p=await browser.newPage({viewport:{width:1280,height:800}})
     p.on('pageerror',e=>console.log('R360PROBE error',e.message))
     const track={...long}
     track.viewTurnShare=0.025
     await p.route(base+'data/thumbs/00000.jpg',r=>r.fulfill({path:still,contentType:'image/jpeg'}))
     let h=pageHTML.replace('const steadyTrack =','const probe=window.probe={gaps:[],hud:[],frames:[],start:performance.now()}; const steadyTrack =')
       .replace('const at = i =>','probe.steady=performance.now()-probe.start; const at = i =>')
       .replace('gl.drawArrays(gl.TRIANGLES, 0, 3);','gl.drawArrays(gl.TRIANGLES, 0, 3); if(!vidReady && previewTex)probe.preview ??=performance.now(); if(vidReady){ probe.first ??= performance.now(); if(probe.live)probe.frames.push(performance.now()); }')
       .replace('function updateHud() {','function updateHud() {const mark=performance.now();')
       .replace('drawMap(); drawTimeline();','drawMap(); drawTimeline(); if(probe.live)probe.hud.push(performance.now()-mark);')
     if(mode==='motion'||mode==='combined')h=h.replace('const w = Math.round(cv.clientWidth * dpr), h = Math.round(cv.clientHeight * dpr);','const scale = pv.paused ? dpr : 0.6; const w = Math.round(cv.clientWidth * scale), h = Math.round(cv.clientHeight * scale);')
     if(mode==='upload'||mode==='combined')h=h.replace('function makeTex(w, h) {','function makeTex(w, h, video=false) {').replace('gl.texStorage2D','if(!video)gl.texStorage2D').replace('makeTex(pv.videoWidth, pv.videoHeight)','makeTex(pv.videoWidth, pv.videoHeight,true)').replace('gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, gl.RGBA, gl.UNSIGNED_BYTE, pv);','gl.texImage2D(gl.TEXTURE_2D,0,gl.RGBA,gl.RGBA,gl.UNSIGNED_BYTE,pv);')
     await p.route(base,r=>r.fulfill({body:h,contentType:'text/html'}))
     await p.route(base+'data/track.js',r=>r.fulfill({body:'window.TOUR = '+JSON.stringify(track)+';',contentType:'text/javascript'}))
     await p.goto(base)
     await p.waitForFunction(()=>window.probe?.first && window.__viewer?.mapImg && window.__runPanel?.run)
     const stats=await p.evaluate(async()=>{
       const V=window.__viewer, B=window.probe,v=V.pv
       const quant=(a,q)=>Math.round(10*([...a].sort((x,y)=>x-y)[Math.ceil(q*a.length)-1]||0))/10
       const frame=()=>new Promise(r=>requestAnimationFrame(r))
       const sample=async fn=>{const a=[];for(let i=0;i<10;i++){await frame();const start=performance.now();fn();a.push(performance.now()-start)}return quant(a,.5)}
       const map=await sample(V.drawMap),timeline=await sample(V.drawTimeline)
       const seeks=[]
       for(const f of [126,38,177,0]){
          const t0=performance.now()
          await new Promise((resolve,reject)=>{const timer=setTimeout(()=>reject(new Error('seek timed out')),5000);v.addEventListener('seeked',()=>{clearTimeout(timer);resolve()},{once:true});V.seekFrame(f)})
          seeks.push(performance.now()-t0)
          while(!V.frameReady() && performance.now()-t0<4000)await frame()
          if(!V.frameReady()||V.drawnFrame!==f)throw new Error('wrong draw '+V.drawnFrame+' vs '+f)
       }
       const q0=v.getVideoPlaybackQuality()
       await v.play()
       B.live=true
       const start=performance.now()
       await new Promise(r=>setTimeout(r,2800))
       B.live=false
       const dt=performance.now()-start
       v.pause()
       const q1=v.getVideoPlaybackQuality(),gaps=B.frames.slice(1).map((x,i)=>x-B.frames[i])
       const gl=V.cv.getContext('webgl2'),ext=gl.getExtension('WEBGL_debug_renderer_info')
       return {gpu:ext?gl.getParameter(ext.UNMASKED_RENDERER_WEBGL):'unknown',w:v.videoWidth,N:V.N,steady:Math.round(B.steady),preview:Math.round(B.preview),first:Math.round(B.first),map,timeline,seek50:quant(seeks,.5),seekMax:quant(seeks,1),hud50:quant(B.hud,.5),hud95:quant(B.hud,.95),drawHz:Math.round(B.frames.length*10000/dt)/10,drawGap95:quant(gaps,.95),dropped:q1.droppedVideoFrames-q0.droppedVideoFrames,total:q1.totalVideoFrames-q0.totalVideoFrames}
     })
     console.log('R360PROBE',round,mode,JSON.stringify(stats))
     if(round===0) {
       const pixels=await p.evaluate(()=>{
         const V=window.__viewer
         V.pv.pause()
         const m=V.mapCv, ctx=m.getContext('2d')
         const check=()=>{
           V.drawMap()
           const a=ctx.getImageData(0,0,m.width,m.height).data
           const cached=window.staticLayer
           window.staticLayer=(ctx,layer,key,paint)=>paint(ctx)
           V.drawMap()
           window.staticLayer=cached
           const b=ctx.getImageData(0,0,m.width,m.height).data
           let sum=0
           for(let i=0;i<a.length;i++) sum+=Math.abs(a[i]-b[i])
           return sum/a.length
         }
         const result=[check()]
         V.rotateMap(90);result.push(check())
         V.zoomMap(1.5);result.push(check())
         V.enlargeMap();result.push(check())
         V.resetMap();result.push(check())
         return result
       })
       console.log('R360PIXELS',JSON.stringify(pixels))
       assert.ok(pixels.every(x=>x<2))
     }
     await p.close()
   }
 })
} finally {
 await browser.close()
 await rm(root,{force:true,recursive:true,maxRetries:5})
}
