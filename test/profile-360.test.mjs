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
 const low=join(dir,'viewer/media/low.mp4')
 ff(['-f','lavfi','-i','testsrc2=size=3840x1920:rate=30:duration=8','-threads','3','-c:v','libx264','-preset','faster','-crf','20','-g','15','-keyint_min','15','-sc_threshold','0','-pix_fmt','yuv420p','-movflags','+faststart',media])
 ff(['-i',media,'-vf','scale=1920:960','-threads','3','-c:v','libx264','-preset','faster','-crf','20','-g','15','-keyint_min','15','-sc_threshold','0','-movflags','+faststart',low])
 for(const file of [media,low]) ff(['-i',file,'-f','null','-'])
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
 await writeFile(join(dir,'viewer/data/track.js'),'window.TOUR = '+JSON.stringify(long)+';\n')
 await writeFile(join(dir,'viewer/data/viewer.json'),JSON.stringify({id:'Probe',title:'Probe',width:3840,height:1920,fps:30}))
 await advanced('app.mjs',['--site','training'],async url=>{
   const base=url+'/run/Probe/'
   const pageHTML=await (await fetch(base)).text()
   assert.ok(pageHTML.includes('const steadyTrack'))
   console.log('R360PROBE browser',browser.version())
   const modes=['short','base','layers','lower','both']
   for(let round=0;round<2;round++) for(const mode of (round?[...modes].reverse():modes)){
     const p=await browser.newPage({viewport:{width:1280,height:800}})
     p.on('pageerror',e=>console.log('R360PROBE error',e.message))
     const track=mode==='short'?makeTrack(240):{...long}
     if(mode==='lower'||mode==='both')track.video='media/low.mp4'
     let h=pageHTML.replace('const steadyTrack =','const probe=window.probe={gaps:[],hud:[],frames:[],start:performance.now()}; const steadyTrack =')
       .replace('const at = i =>','probe.steady=performance.now()-probe.start; const at = i =>')
       .replace('pv.src = T.video','probe.src=performance.now(); pv.src = T.video')
       .replace('gl.drawArrays(gl.TRIANGLES, 0, 3);','gl.drawArrays(gl.TRIANGLES, 0, 3); if(vidReady){ probe.first ??= performance.now(); if(probe.live)probe.frames.push(performance.now()); }')
       .replace('function updateHud() {','function updateHud() {const mark=performance.now();')
       .replace('drawMap(); drawTimeline();','drawMap(); drawTimeline(); if(probe.live)probe.hud.push(performance.now()-mark);')
     if(mode==='layers'||mode==='both'){
       // Fixed-viewport experiment. Cache the complete path, map dots and timeline tick marks as three separate layers.
       // Never use this prototype during a transform change. A production cache must invalidate on pan/zoom/resize/rotation.
       const layer=(line,ctx,name)=>{
         assert.ok(h.includes(line),line)
         h=h.replace(line,`{const C=${ctx},k="${name}";const key=[C.canvas.width,C.canvas.height,C.getTransform().toString(),k==='ticks'?0:msx(0),k==='ticks'?0:msy(0),k==='ticks'?0:mScale*mv.z].join('|');if(probe[k+'key']!==key){probe[k+'key']=key;const c=document.createElement('canvas');c.width=C.canvas.width;c.height=C.canvas.height;const g=c.getContext('2d');g.setTransform(C.getTransform());g.fillStyle=C.fillStyle;const save=${ctx}; probe[k]=c;
           ${name==='path'?line.replace("path(0, N - 1,","((a,b,color,w)=>{g.beginPath();for(let j=a;j<=b;j+=3){let X=msx(fx(j)),Y=msy(fy(j));j===a?g.moveTo(X,Y):g.lineTo(X,Y)}g.strokeStyle=color;g.lineWidth=w;g.lineJoin='round';g.stroke()})(0, N - 1,"):line.replaceAll(ctx+'.','g.')}
           void save;} C.save();C.resetTransform();C.drawImage(probe[k],0,0);C.restore();}`)
       }
       layer("path(0, N - 1, 'rgba(255,179,71,.35)', 2);",'mctx','path')
       layer('for (const k of kfs) { mctx.beginPath(); mctx.arc(msx(k.x), msy(k.y), 1.6, 0, 7); mctx.fill(); }','mctx','dots')
       layer('for (const k of kfs) tctx.fillRect(Math.round(tlX(k.t)), y + 5, 1, 4);','tctx','ticks')
     }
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
       for(const f of [126,38,177,75,16,142,20,0]){
          const t0=performance.now()
          await new Promise((resolve,reject)=>{const timer=setTimeout(()=>reject(new Error('seek timed out')),5000);v.addEventListener('seeked',()=>{clearTimeout(timer);resolve()},{once:true});V.seekFrame(f)})
          seeks.push(performance.now()-t0)
          await frame()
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
       return {gpu:ext?gl.getParameter(ext.UNMASKED_RENDERER_WEBGL):'unknown',w:v.videoWidth,N:V.N,steady:Math.round(B.steady),src:Math.round(B.src),first:Math.round(B.first),map,timeline,seek50:quant(seeks,.5),seekMax:quant(seeks,1),hud50:quant(B.hud,.5),hud95:quant(B.hud,.95),drawHz:Math.round(B.frames.length*10000/dt)/10,drawGap95:quant(gaps,.95),dropped:q1.droppedVideoFrames-q0.droppedVideoFrames,total:q1.totalVideoFrames-q0.totalVideoFrames}
     })
     console.log('R360PROBE',round,mode,JSON.stringify(stats))
     await p.close()
   }
 })
} finally {
 await browser.close()
 await rm(root,{force:true,recursive:true,maxRetries:5})
}
