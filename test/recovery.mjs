import { lock, ingest } from '../core/store.mjs'
const [home, dir, crash] = process.argv.slice(2)
const release = await lock(home)
try {
  const result = await ingest(home, dir, {
    progress: (phase, fraction) => {
      if (crash === 'copy' && phase === 'Copying' && fraction > 0.2 && fraction < 1)
        process.exit(33)
      if (crash === 'decode' && phase === 'Decoding' && fraction > 0.2) process.exit(34)
    },
  })
  if (crash === 'reply') process.exit(35)
  console.log(JSON.stringify(result))
} finally {
  release()
}
