export function routeGrid(headers, { canvas, ctx, img }) {
  const { width, height } = canvas
  const step = +headers.get('X-Grid-Step') || 1
  const sourceHeight = +headers.get('X-Source-Height') || height
  const resolution = +headers.get('X-Grid-Resolution')
  const origin = (headers.get('X-Grid-Origin') || '0,0').split(',').map(Number)
  const worldToPx = (x, y) => [
    (x - origin[0]) / resolution / step,
    (sourceHeight - (y - origin[1]) / resolution) / step,
  ]
  const pxToWorld = (px, py) => [
    origin[0] + px * step * resolution,
    origin[1] + (sourceHeight - py * step) * resolution,
  ]
  return {
    canvas,
    ctx,
    img,
    width,
    height,
    step,
    sourceHeight,
    resolution,
    origin,
    worldToPx,
    pxToWorld,
  }
}

export function mapClickWorld(ev, g) {
  const r = g.canvas.getBoundingClientRect()
  if (!r.width || !r.height) return null
  const arC = g.width / g.height
  const arR = r.width / r.height
  let drawW = r.width,
    drawH = r.height,
    offX = 0,
    offY = 0
  if (arR > arC) {
    drawW = r.height * arC
    offX = (r.width - drawW) / 2
  } else {
    drawH = r.width / arC
    offY = (r.height - drawH) / 2
  }
  const lx = ev.clientX - r.left - offX
  const ly = ev.clientY - r.top - offY
  if (lx < 0 || ly < 0 || lx > drawW || ly > drawH) return null
  const px = (lx / drawW) * g.width
  const py = (ly / drawH) * g.height
  return g.pxToWorld(px, py)
}

export function startPointPose(points) {
  if (!points?.length) return null
  const p0 = points[0]
  const p1 = points[1]
  const yaw = p1 ? Math.atan2(p1.y - p0.y, p1.x - p0.x) : Number.isFinite(p0.yaw) ? p0.yaw : 0
  return { x: p0.x, y: p0.y, z: p0.z || 0, yaw }
}

export function drawRouteOverlay(
  g,
  points,
  {
    pose = null,
    currentIndex = -1,
    running = false,
    locPin = null,
    done = 0,
    back = null,
    under = null,
  } = {},
) {
  const { ctx, img, width, worldToPx } = g
  ctx.putImageData(img, 0, 0)
  const lw = Math.max(2, width / 160)
  if (points.length > 1) {
    ctx.lineWidth = lw
    ctx.strokeStyle = '#0d72b8'
    ctx.beginPath()
    points.forEach((pt, i) => {
      const [x, y] = worldToPx(pt.x, pt.y)
      if (i === 0) ctx.moveTo(x, y)
      else ctx.lineTo(x, y)
    })
    ctx.stroke()
  }
  // The way back to the route when a stopped run continues
  if (back && pose) {
    ctx.save()
    ctx.lineWidth = lw
    ctx.strokeStyle = '#f07c19'
    ctx.setLineDash([lw * 3, lw * 2])
    ctx.beginPath()
    ctx.moveTo(...worldToPx(pose.x, pose.y))
    ctx.lineTo(...worldToPx(back.x, back.y))
    ctx.stroke()
    ctx.restore()
  }
  under?.()
  const rad = Math.max(6, width / 38)
  points.forEach((pt, i) => {
    const [x, y] = worldToPx(pt.x, pt.y)
    const activePt = running && i === currentIndex
    const donePt = i < done || (running && i < currentIndex)
    ctx.fillStyle = activePt
      ? '#f07c19'
      : donePt
        ? '#14866d'
        : pt.kind === 3
          ? '#c98a00'
          : pt.kind === 1
            ? '#7b4cc9'
            : i === 0
              ? '#0f8a6c'
              : '#0d72b8'
    ctx.beginPath()
    ctx.arc(x, y, activePt ? rad * 1.25 : rad, 0, Math.PI * 2)
    ctx.fill()
    ctx.lineWidth = Math.max(1.5, rad / 4.5)
    ctx.strokeStyle = '#ffffff'
    ctx.stroke()
    ctx.fillStyle = '#ffffff'
    ctx.font = `700 ${Math.round(rad * 1.15)}px system-ui, sans-serif`
    ctx.textAlign = 'center'
    ctx.textBaseline = 'middle'
    ctx.fillText(String(i + 1), x, y + 0.5)
  })
  if (locPin && Number.isFinite(locPin.x) && Number.isFinite(locPin.y)) {
    const [lx, ly] = worldToPx(locPin.x, locPin.y)
    const r2 = Math.max(9, width / 26)
    ctx.save()
    ctx.strokeStyle = '#f07c19'
    ctx.lineWidth = Math.max(2.5, r2 / 4)
    ctx.beginPath()
    ctx.arc(lx, ly, r2, 0, Math.PI * 2)
    ctx.stroke()
    ctx.beginPath()
    ctx.moveTo(lx - r2 * 1.4, ly)
    ctx.lineTo(lx + r2 * 1.4, ly)
    ctx.moveTo(lx, ly - r2 * 1.4)
    ctx.lineTo(lx, ly + r2 * 1.4)
    ctx.stroke()
    ctx.restore()
    if (Number.isFinite(locPin.yaw)) drawRobot(g, locPin, '#f07c19')
  }
  if (pose && Number.isFinite(pose.x) && Number.isFinite(pose.y)) drawRobot(g, pose)
}

// Grey while the robot does not answer: it was here, and could be somewhere else by now
export function drawRobot(
  { ctx, width, worldToPx },
  pose,
  color = pose.age > 5 ? '#8a97a3' : pose.loc === 0 ? '#00c49a' : '#d93d32',
) {
  const [rx, ry] = worldToPx(pose.x, pose.y)
  const yaw = Number(pose.yaw) || 0
  const sz = Math.max(8, width / 26)
  ctx.save()
  ctx.translate(rx, ry)
  // Canvas Y increases downward while map Y increases upward
  ctx.rotate(-yaw)
  ctx.fillStyle = color
  ctx.strokeStyle = '#0a1c2b'
  ctx.lineWidth = Math.max(1.5, sz / 6)
  ctx.beginPath()
  ctx.moveTo(sz, 0)
  ctx.lineTo(-sz * 0.7, -sz * 0.65)
  ctx.lineTo(-sz * 0.35, 0)
  ctx.lineTo(-sz * 0.7, sz * 0.65)
  ctx.closePath()
  ctx.fill()
  ctx.stroke()
  ctx.restore()
}

// The path the robot walked: rows of [part, time, x, y, heading, 1 when the position was lost]
export function drawTrack({ ctx, width, worldToPx }, track) {
  ctx.save()
  ctx.lineWidth = Math.max(2, width / 200)
  ctx.strokeStyle = '#f07c19'
  ctx.beginPath()
  let last = null
  for (const row of track) {
    const [x, y] = worldToPx(row[2], row[3])
    // No line across the gap between parts or while the position was lost
    if (!last || last[0] !== row[0] || last[5] || row[5]) ctx.moveTo(x, y)
    else ctx.lineTo(x, y)
    last = row
  }
  ctx.stroke()
  ctx.restore()
}

export function drawMarks({ ctx, width, worldToPx }, marks) {
  const rad = Math.max(6, width / 45)
  ctx.save()
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  ctx.font = `700 ${Math.round(rad * 1.2)}px system-ui, sans-serif`
  ;(marks || []).forEach((mark, i) => {
    if (!mark.pose) return
    const [x, y] = worldToPx(mark.pose.x, mark.pose.y)
    ctx.fillStyle = '#c2185b'
    ctx.strokeStyle = '#ffffff'
    ctx.lineWidth = Math.max(1.5, rad / 5)
    ctx.beginPath()
    ctx.moveTo(x, y)
    ctx.arc(x, y - rad * 1.9, rad, Math.PI * 0.8, Math.PI * 2.2)
    ctx.closePath()
    ctx.fill()
    ctx.stroke()
    ctx.fillStyle = '#ffffff'
    ctx.fillText(String(i + 1), x, y - rad * 1.85)
  })
  ctx.restore()
}
