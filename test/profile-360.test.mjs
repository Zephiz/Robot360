/* global window */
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
   console.log('START360 browser',browser.version())
   // Synthetic opening at frame 0 only. Destination-specific thumbnails needed for real links.
   const still=join(dir,'viewer/data/first.jpg')
   ff(['-i',media,'-vf','scale=768:384,v360=input=equirect:output=flat:w=640:h=400:h_fov=90:v_fov=64:pitch=-5','-frames:v','1','-threads','1',still])
   ff(['-i',still,'-f','null','-'])
   const modes=['current','early','preview']
   for(const delay of [0,600]) for(let round=0;round<3;round++) for(const mode of (round%2?[...modes].reverse():modes)) {
     const p=await browser.newPage({viewport:{width:1280,height:800}})
     p.on('pageerror',e=>console.log('START360 error',e.message))
     let h=pageHTML.replace('<body>',`<body><script>
      window.S={};new PerformanceObserver(list=>{for(const e of list.getEntries())if(e.identifier==='start')S.preview=e.renderTime}).observe({type:'element',buffered:true});
     </script>`).replace('const steadyTrack =','S.track=performance.now(); const steadyTrack =')
       .replace('const at = i =>','S.steady=performance.now()-S.track; const at = i =>')
       .replace('pv.src = T.video','S.src=performance.now(); pv.src = T.video')
       .replace('gl.drawArrays(gl.TRIANGLES, 0, 3);',`gl.drawArrays(gl.TRIANGLES, 0, 3);
       if(vidReady&&!S.first){S.first=performance.now();requestAnimationFrame(()=>{S.after=performance.now();document.getElementById('startPreview')?.remove()})}`)
     if(mode!=='current'){
       h=h.replace('id="pv" playsinline','id="pv" src="media/pano_4k.mp4" playsinline')
         .replace('S.src=performance.now(); pv.src = T.video +','S.src=performance.now(); if(!pv.hasAttribute("src"))pv.src = T.video +')
         .replace("pv.addEventListener('loadeddata',", "if(pv.readyState>=2)queueMicrotask(()=>onFrame(pv.currentTime)); pv.addEventListener('loadeddata',")
     }
     if(mode==='preview')h=h.replace('<canvas id="pano">','<div id="startPreview" style="position:fixed;inset:0;z-index:10000;background:#111;color:white"><img elementtiming="start" alt="" style="width:100%;height:100%;object-fit:cover" src="data/first.jpg" fetchpriority="high"><b style="position:absolute;left:1em;top:1em">Preview · Loading 4K</b></div><canvas id="pano">')
     await p.route(base,r=>r.fulfill({body:h,contentType:'text/html'}))
     let requested=false
     await p.route(base+'media/pano_4k.mp4',async r=>{
       if(!requested&&delay){requested=true;await new Promise(resolve=>setTimeout(resolve,delay))}
       await r.continue()
     })
     await p.goto(base)
     await p.waitForFunction(()=>window.S?.after && window.__viewer?.pv.readyState>=2 && window.__runPanel?.run)
     await p.waitForTimeout(220)
     const stats=await p.evaluate(()=>({...window.S,frame:window.__viewer.st.frame, width:window.__viewer.pv.videoWidth,ready:window.__viewer.pv.readyState, requests:performance.getEntriesByType('resource').filter(r=>r.name.endsWith('.mp4')).map(r=>Math.round(r.startTime))}))
     console.log('START360',delay,round,mode,JSON.stringify(stats))
     await p.close()
   }
 })
} finally {
 await browser.close()
 await rm(root,{force:true,recursive:true,maxRetries:5})
}
