// What an X5 writes after the video in an .insv: records, each followed by its length, and a closing block.
const varint = (n) => {
  const out = []
  for (let v = BigInt(Math.round(n)); ; v >>= 7n) {
    if (v < 128n) return Buffer.from([...out, Number(v)])
    out.push(Number(v & 127n) | 128)
  }
}
const number = (id, n) => Buffer.concat([varint(id * 8), varint(n)])
const bytes = (id, b) => Buffer.concat([varint(id * 8 + 2), varint(b.length), b])

// first: camera clock (µs) of the first video frame. index: which file of the recording `group` this is, from 0.
export const x5Settings = ({ first, index = 0, group = 'VID_1.insv' }) =>
  Buffer.concat([
    number(9, 12345),
    number(24, first),
    bytes(26, Buffer.concat([number(1, 16), number(2, index), bytes(3, Buffer.from(group))])),
  ])

// records: [[id, Buffer]]. 1 settings, 3 motion samples, 4 frame times
export function x5Trailer(records) {
  const parts = records.map(([id, b]) => {
    const foot = Buffer.alloc(6)
    foot[1] = id
    foot.writeUInt32LE(b.length, 2)
    return Buffer.concat([b, foot])
  })
  const end = Buffer.alloc(72)
  end.writeUInt32LE(72 + parts.reduce((n, b) => n + b.length, 0), 32)
  end.write('8db42d694ccc418790edff439fe026bf', 40, 'latin1')
  return Buffer.concat([...parts, end])
}
