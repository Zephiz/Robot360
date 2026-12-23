// pano.js - draws the 360 picture: the shader, its textures' format, the look (brightness, robot cover) and draw().
// playback.js decides which texture is current. draw() reports back there when a frame has reached the screen.
'use strict';
if (openFailed) throw new Error(openFailed);   // the page already says why

// ---------------- WebGL panorama ----------------
const cv = $('pano');
const gl = cv.getContext('webgl2', { antialias: false, preserveDrawingBuffer: false });
if (!gl) fail('This browser has no WebGL2 - try a current Chrome or Edge.');
const sh = (type, src) => { const s = gl.createShader(type); gl.shaderSource(s, src); gl.compileShader(s); if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) fail(gl.getShaderInfoLog(s)); return s; };
const prog = gl.createProgram();
gl.attachShader(prog, sh(gl.VERTEX_SHADER, `#version 300 es
in vec2 p; void main(){ gl_Position = vec4(p, 0., 1.); }`));
gl.attachShader(prog, sh(gl.FRAGMENT_SHADER, `#version 300 es
precision highp float;
uniform sampler2D u_tex, u_logo; uniform vec2 u_res; uniform float u_yaw, u_pitch, u_tanx, u_ready, u_gain, u_gamma, u_cap, u_capRot;
out vec4 o;
void main(){
  vec2 p = (gl_FragCoord.xy / u_res) * 2.0 - 1.0;
  vec3 d = normalize(vec3(p.x * u_tanx, p.y * u_tanx * u_res.y / u_res.x, 1.0));
  float cp = cos(u_pitch), sp = sin(u_pitch);
  d = vec3(d.x, d.y * cp + d.z * sp, -d.y * sp + d.z * cp);
  float cy = cos(u_yaw), sy = sin(u_yaw);
  d = vec3(d.x * cy + d.z * sy, d.y, -d.x * sy + d.z * cy);
  float lon = atan(d.x, d.z), lat = asin(clamp(d.y, -1.0, 1.0));
  vec2 uv = vec2(lon / 6.28318531 + 0.5, 0.5 - lat / 3.14159265);
  o = u_ready > 0.5 ? texture(u_tex, uv) : vec4(0.05, 0.06, 0.08, 1.0);
  o.rgb = clamp(pow(o.rgb, vec3(u_gamma)) * u_gain, 0.0, 1.0);   // brightness (tools.js); 1, 1 = unchanged
  if (u_cap > 0.0) {   // robot cover: a disc around the nadir with the logo, turned with the robot (tools.js)
    float L = max(length(d.xz), 1e-7), a = atan(L, -d.y);   // angle from straight down (atan: exact near the nadir, unlike acos)
    if (a < u_cap) {
      float r = a / u_cap, cr = cos(u_capRot), sr = sin(u_capRot);
      vec2 q = vec2(d.x * cr - d.z * sr, d.z * cr + d.x * sr) / L;   // direction around the nadir, robot front = +y (no atan seam)
      vec4 l = texture(u_logo, vec2(0.5 + 0.5 * r * q.x, 0.5 - 0.5 * r * q.y));
      o.rgb = mix(o.rgb, l.rgb, l.a);
    }
  }
}`));
gl.linkProgram(prog); if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) fail(gl.getProgramInfoLog(prog));
gl.useProgram(prog);
const buf = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, buf);
gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
const loc = gl.getAttribLocation(prog, 'p'); gl.enableVertexAttribArray(loc); gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
const U = n => gl.getUniformLocation(prog, n);
const uRes = U('u_res'), uYaw = U('u_yaw'), uPitch = U('u_pitch'), uTan = U('u_tanx'), uReady = U('u_ready');
const uGain = U('u_gain'), uGamma = U('u_gamma'), uCap = U('u_cap'), uCapRot = U('u_capRot');
gl.uniform1i(U('u_tex'), 0); gl.uniform1i(U('u_logo'), 1);
// look settings changed by tools.js: brightness (gain, gamma) and the robot cover (cap radius from the nadir in deg, 0 = off)
const look = { gain: 1, gamma: 1, cap: 0, logo: null };
function makeTex(w, h) {
  const t = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, t);
  gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA8, w, h);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.REPEAT); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  return t;
}

const maxTex = gl.getParameter(gl.MAX_TEXTURE_SIZE);

function setLogo(canvas) {   // texture for the robot cover (tools.js)
  const t = gl.createTexture(); gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, t);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, canvas); gl.generateMipmap(gl.TEXTURE_2D);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.activeTexture(gl.TEXTURE0); look.logo = t; st.dirty = true;
}

function resize(fullDetail) {
  // Only the projected panorama changes size. The source, overlays, click
  // coordinates and saved evidence stay at their normal resolution.
  const scale = st.lighterPlayback && !pv.paused && !fullDetail ? 0.6 : 1;
  const dpr = Math.min(window.devicePixelRatio || 1, 1.5) * scale;
  const w = Math.round(cv.clientWidth * dpr), h = Math.round(cv.clientHeight * dpr);
  if (cv.width !== w || cv.height !== h) { cv.width = w; cv.height = h; st.dirty = true; }
}
function draw(fullDetail = false) {
  // Leave the last confirmed picture intact while the decoder changes position.
  if (pendingFrame !== null && vidReady) return;
  resize(fullDetail);
  gl.viewport(0, 0, cv.width, cv.height);
  const useStill = !savingData() && stillTex && stillTexFrame === st.frame && pv.paused && !pv.seeking;
  gl.bindTexture(gl.TEXTURE_2D, useStill ? stillTex : vidTex || previewTex);
  gl.uniform2f(uRes, cv.width, cv.height);
  gl.uniform1f(uYaw, viewLon() * D2R);
  gl.uniform1f(uPitch, st.pitch * D2R);
  gl.uniform1f(uTan, Math.tan(st.fov * D2R / 2));
  gl.uniform1f(uReady, (useStill || vidReady || previewTex) ? 1 : 0);
  gl.uniform1f(uGain, look.gain); gl.uniform1f(uGamma, look.gamma);
  gl.uniform1f(uCap, look.cap && look.logo ? look.cap * D2R : 0); gl.uniform1f(uCapRot, ffwd(st.frame) * D2R);
  if (look.logo) { gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, look.logo); gl.activeTexture(gl.TEXTURE0); }
  gl.drawArrays(gl.TRIANGLES, 0, 3);
  if (previewTex && firstPreviewMs === null) firstPreviewMs = Math.round(performance.now());
  if (!vidReady || pv.error) return;
  const now = performance.now();
  firstVideoMs ??= Math.round(now);
  if (!pv.paused && !document.hidden && drawnFrame !== textureFrame) {
    if (lastDraw !== null) sampleTime(gaps, now - lastDraw);
    lastDraw = now;
  }
  drawnFrame = textureFrame;
  if (resolveFirst) {
    resolveFirst(); resolveFirst = null;
    setTimeout(syncCtrl);   // not on the next drawn frame: a window behind another one draws none, and the box stayed black
  }
  if (frameReady()) {
    // A slow PC can draw the frame after the still timer has already given up on it.
    if (seekStart !== null) { sampleTime(seeks, now - seekStart); seekStart = null; schedStill(); }
    clearTimeout(seekNotice);
    if (!msg.classList.contains('hidden')) msg.className = 'hidden';
    if (hooks.afterSeekDraw) hooks.afterSeekDraw(seekId);
    if (resumeId === seekId) { resumeId = -1; pv.play().catch(() => {}); }
  }
  if (hooks.afterDraw) hooks.afterDraw();
  const b = $('badge');
  const videoSize = resolution(pv.videoWidth, pv.videoHeight);
  if (useStill) {
    b.textContent = resolution(stillW, stillH) + ' still';
    b.title = 'Paused on the full-size still from the export';
  } else if (!savingData() && pv.paused && stillAvail && st.stillWanted === st.frame) {
    b.textContent = videoSize + '…';
    b.title = 'Loading the full-size still of this frame';
  } else {
    b.textContent = videoSize;
    b.title = savingData() ? 'Lower resolution · switch to full quality in Display' : videoSize + ' video';
  }
}
