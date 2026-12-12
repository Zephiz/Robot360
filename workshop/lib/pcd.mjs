import { openSync, closeSync, readSync, fstatSync, readFileSync } from 'node:fs'

function requirePCD(ok, what) {
  if (!ok) throw new Error('Invalid PCD. ' + what)
}

// Check dimensions and byte counts before allocating a cloud. Binary QA scans
// in fixed-size blocks even when the caller does not need the decoded points.
export function readPcd(file, { inspectOnly = false } = {}) {
  const fd = openSync(file, 'r')
  try {
    const size = fstatSync(fd).size,
      head = Buffer.alloc(16384)
    const text = head.toString('latin1', 0, readSync(fd, head, 0, head.length, 0))
    const end = /^DATA[ \t]+(\w+)[ \t]*\r?\n/m.exec(text)
    requirePCD(end, 'Expected DATA in the first 16 KiB.')
    const binary = end[1] === 'binary',
      offset = end.index + end[0].length
    requirePCD(binary || end[1] === 'ascii', 'Use binary or ASCII export.')
    const header = Object.create(null)
    for (const line of text.slice(0, end.index).split('\n')) {
      const [key, ...values] = line.trim().split(/\s+/)
      if (!key || key.startsWith('#')) continue
      requirePCD(!Object.hasOwn(header, key), 'Duplicate header field.')
      header[key] = values
    }
    const fields = header.FIELDS ?? [],
      types = header.TYPE ?? [],
      sizes = (header.SIZE ?? []).map(Number)
    const counts = header.COUNT?.map(Number) ?? fields.map(() => 1)
    const n = Number(header.POINTS)
    requirePCD(
      Number.isSafeInteger(n) && n > 0 && n <= 100000000,
      'Expected 1 to 100 million points.',
    )
    requirePCD(
      [header.WIDTH, header.HEIGHT].every(
        (a) => Number.isSafeInteger(Number(a)) && Number(a) > 0,
      ) && Number(header.WIDTH) * Number(header.HEIGHT) === n,
      'Dimensions differ from POINTS.',
    )
    requirePCD(
      new Set(fields).size === fields.length &&
        [types, sizes, counts].every((a) => a.length === fields.length),
      'Check FIELDS, TYPE, SIZE and COUNT.',
    )
    let stride = 0,
      columns = 0
    const offsets = fields.map((_, i) => {
      requirePCD(
        [1, 2, 4, 8].includes(sizes[i]) &&
          ['F', 'U', 'I'].includes(types[i]) &&
          Number.isSafeInteger(counts[i]) &&
          counts[i] > 0,
        'Invalid layout.',
      )
      const start = binary ? stride : columns
      columns += counts[i]
      stride += sizes[i] * counts[i]
      return start
    })
    const indices = ['x', 'y', 'z'].map((f) => fields.indexOf(f))
    requirePCD(
      indices.every(
        (i) => i >= 0 && counts[i] === 1 && (!binary || (types[i] === 'F' && sizes[i] === 4)),
      ),
      'Expected scalar x y z (float32 for binary).',
    )
    requirePCD(
      stride <= 4096 && (binary ? offset + stride * n === size : size <= 64 * 1024 ** 2),
      'Unexpected byte length or ASCII file larger than 64 MiB.',
    )
    const ii = fields.indexOf('intensity'),
      mode = types[ii] + String(sizes[ii])
    requirePCD(
      ii < 0 || !binary || ['F4', 'U1', 'U2'].includes(mode),
      'Unsupported intensity type.',
    )
    const xyz = inspectOnly ? null : new Float32Array(n * 3),
      intensity = inspectOnly || ii < 0 ? null : new Float32Array(n)
    const min = [Infinity, Infinity, Infinity],
      max = [-Infinity, -Infinity, -Infinity]
    let invalid = 0,
      zeros = 0,
      lo = Infinity,
      hi = -Infinity
    function point(p, x, y, z, a) {
      if (
        !Number.isFinite(Math.fround(x)) ||
        !Number.isFinite(Math.fround(y)) ||
        !Number.isFinite(Math.fround(z)) ||
        !Number.isFinite(a)
      ) {
        invalid++
        return
      }
      if (x === 0 && y === 0 && z === 0) zeros++
      min[0] = Math.min(min[0], x)
      min[1] = Math.min(min[1], y)
      min[2] = Math.min(min[2], z)
      max[0] = Math.max(max[0], x)
      max[1] = Math.max(max[1], y)
      max[2] = Math.max(max[2], z)
      lo = Math.min(lo, a)
      hi = Math.max(hi, a)
      if (xyz) {
        xyz[p * 3] = x
        xyz[p * 3 + 1] = y
        xyz[p * 3 + 2] = z
      }
      if (intensity) intensity[p] = a
    }
    const [ox, oy, oz] = indices.map((i) => offsets[i]),
      oi = offsets[ii]
    if (binary) {
      const block = Buffer.alloc(1024 * 1024)
      for (let p = 0; p < n;) {
        const length = Math.min(n - p, Math.floor(block.length / stride)) * stride
        for (let read = 0; read < length;) {
          const count = readSync(fd, block, read, length - read, offset + p * stride + read)
          requirePCD(count, 'Cloud cut short while reading.')
          read += count
        }
        for (let b = 0; b < length; b += stride) {
          const a =
            ii < 0
              ? 0
              : mode === 'F4'
                ? block.readFloatLE(b + oi)
                : mode === 'U2'
                  ? block.readUInt16LE(b + oi)
                  : block[b + oi]
          point(
            p++,
            block.readFloatLE(b + ox),
            block.readFloatLE(b + oy),
            block.readFloatLE(b + oz),
            a,
          )
        }
      }
    } else {
      const lines = readFileSync(file, 'latin1').slice(offset).trim().split(/\r?\n/)
      requirePCD(lines.length === n, 'ASCII row count differs from POINTS.')
      for (const [p, line] of lines.entries()) {
        const row = line.trim().split(/\s+/).map(Number)
        requirePCD(row.length === columns, 'Wrong number of columns.')
        point(p, row[ox], row[oy], row[oz], ii < 0 ? 0 : row[oi])
      }
    }
    requirePCD(!invalid, invalid + ' points have non-finite coordinates or intensity.')
    const qa = {
      points: n,
      min,
      max,
      span: min.map((v, i) => max[i] - v),
      atOrigin: zeros,
      intensity: ii < 0 ? null : [lo, hi],
    }
    return { n, xyz, intensity, qa }
  } finally {
    closeSync(fd)
  }
}
