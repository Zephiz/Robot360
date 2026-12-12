// Longitude is clockwise in the panorama. Latitude is positive above the horizon.
export function panorama(video, canvas, update) {
  const gl = canvas.getContext('webgl2', { alpha: false, antialias: false })
  if (!gl) {
    canvas.hidden = true
    video.classList.add('flat')
    return null
  }
  function shader(type, src) {
    const s = gl.createShader(type)
    gl.shaderSource(s, src)
    gl.compileShader(s)
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s))
    return s
  }
  const program = gl.createProgram()
  gl.attachShader(
    program,
    shader(
      gl.VERTEX_SHADER,
      `#version 300 es
    out vec2 uv;
    void main(){
      uv = vec2(gl_VertexID == 1 ? 3. : -1., gl_VertexID == 2 ? 3. : -1.);
      gl_Position=vec4(uv,0.,1.);
    }`,
    ),
  )
  gl.attachShader(
    program,
    shader(
      gl.FRAGMENT_SHADER,
      `#version 300 es
    precision highp float;
    in vec2 uv;
    uniform sampler2D pano;
    uniform vec4 camera;
    out vec4 color;
    void main(){
      vec3 ray=normalize(vec3(uv.x*camera.w*camera.z,uv.y*camera.z,1.));
      float s=sin(camera.y), c=cos(camera.y);
      float longitude=atan(ray.x,ray.z*c-ray.y*s)+camera.x;
      float latitude=asin(clamp(ray.y*c+ray.z*s,-1.,1.));
      color=texture(pano,vec2(.5+longitude/6.28318530718,.5-latitude/3.14159265359));
    }`,
    ),
  )
  gl.linkProgram(program)
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error('Panorama unavailable')
  gl.useProgram(program)
  const camera = gl.getUniformLocation(program, 'camera')
  gl.bindTexture(gl.TEXTURE_2D, gl.createTexture())
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR)
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)
  let drag = null,
    loaded = false
  const view = { yaw: 0, pitch: 0, fov: 70, draw }
  function draw(fresh = false) {
    if (fresh && video.readyState >= 2) {
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, video)
      loaded = true
    }
    if (!loaded || !canvas.clientWidth) return
    const scale = Math.min(1.5, devicePixelRatio, 1920 / canvas.clientWidth)
    const width = Math.round(canvas.clientWidth * scale),
      height = Math.round(canvas.clientHeight * scale)
    if (canvas.width !== width || canvas.height !== height) {
      canvas.width = width
      canvas.height = height
      gl.viewport(0, 0, width, height)
    }
    const d = Math.PI / 180
    gl.uniform4f(camera, view.yaw * d, view.pitch * d, Math.tan((view.fov * d) / 2), width / height)
    gl.drawArrays(gl.TRIANGLES, 0, 3)
  }
  new ResizeObserver(() => draw()).observe(canvas)
  canvas.onpointerdown = (e) => {
    canvas.setPointerCapture(e.pointerId)
    drag = [e.clientX, e.clientY, view.yaw, view.pitch]
  }
  const clamp = (v, min, max) => Math.min(max, Math.max(min, v))
  canvas.onpointermove = (e) => {
    if (!drag) return
    const k = view.fov / canvas.clientHeight
    view.yaw = drag[2] - (e.clientX - drag[0]) * k
    view.pitch = clamp(drag[3] + (e.clientY - drag[1]) * k, -85, 85)
    draw()
    update()
  }
  canvas.onlostpointercapture = () => {
    drag = null
  }
  canvas.onwheel = (e) => {
    e.preventDefault()
    view.fov = clamp(view.fov + Math.sign(e.deltaY) * 5, 32, 100)
    draw()
    update()
  }
  canvas.onkeydown = (e) => {
    const move = {
      ArrowLeft: [-10, 0],
      ArrowRight: [10, 0],
      ArrowUp: [0, 10],
      ArrowDown: [0, -10],
    }[e.key]
    if (!move) return
    e.preventDefault()
    view.yaw += move[0]
    view.pitch = clamp(view.pitch + move[1], -85, 85)
    draw()
    update()
  }
  canvas.addEventListener('webglcontextlost', () => {
    canvas.hidden = true
    video.classList.add('flat')
  })
  return view
}
