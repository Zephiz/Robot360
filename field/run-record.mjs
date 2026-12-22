// The run as other programs read it: the Windows Wizard and a phone app. Within one version, fields are only
// added and never change meaning. Times are milliseconds since 1970 by the robot's clock.
const previewOf = (file) => {
  const [, start, number] = /^VID_(\d{8}_\d{6})_\d{2}_(\d{3})\.(?:insv|mp4)$/i.exec(file) || []
  return start ? `LRV_${start}_01_${number}.lrv` : ''
}

// The X5's clock can be minutes off, so its clip is found by name. Without a name, `file` stays empty.
function recording(f, clip) {
  if (f.kind === 'path') return { kind: 'path', folder: f.name, bytes: f.bytes, state: f.state }
  const { bytes, state, start = 0, end = 0 } = f
  if (f.kind === 'x5') {
    const file = clip?.file || ''
    return { kind: 'x5', file, preview: previewOf(file), bytes, start, end, state }
  }
  return { kind: 'camera', camera: f.camera, file: f.id ? f.name : '', bytes, start, end, state }
}

export function runRecord(run) {
  return {
    format: 'robot360-run',
    version: 1,
    run: {
      id: run.runId,
      name: run.routeName,
      kind: run.kind || 'route',
      site: run.site || '',
      floor: run.floor || '',
      map: run.map || '',
      status: run.status,
      startedAt: run.startedAt,
      endedAt: run.endedAt || 0,
    },
    parts: (run.parts || []).map((p) => ({
      n: p.n,
      startedAt: p.startedAt,
      endedAt: p.endedAt || 0,
      recordings: (p.files || []).map((f) => recording(f, p.capture?.x5)),
      gaps: (p.gaps || []).map((g) => ({ recorder: g.id, from: g.from, to: g.to, text: g.text })),
    })),
    marks: (run.marks || []).map(({ id, t, part, note, pose }) => ({
      id,
      t,
      part,
      note,
      pose: pose && { x: pose.x, y: pose.y, z: pose.z, yaw: pose.yaw },
    })),
  }
}
