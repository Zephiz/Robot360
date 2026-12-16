// Optional, on the host PC. Never create media in the shared workspace.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { validName } from '../core/inspections.mjs'
import { HOME, selectedSite, SESSIONS, SITES } from '../workshop/lib/paths.mjs'
import { listSites } from '../workshop/lib/site.mjs'
import { mobilePath, prepareMobile } from '../workshop/lib/mobile-video.mjs'

const sites = listSites(SESSIONS, SITES)
const site = process.argv[2] || selectedSite || (sites.length === 1 && sites[0])
if (!site || !validName(site) || !sites.includes(site)) {
  throw new Error(
    'Choose an indexed site with npm run prepare:mobile -- <site>. Available: ' + sites.join(', '),
  )
}
const { runs } = JSON.parse(readFileSync(join(SITES, site, 'site.json'), 'utf8'))
for (const run of runs) {
  if (!validName(run.id) || run.verdict === 'fail') continue
  const source = join(SESSIONS, run.id, 'viewer', 'media', 'pano_4k.mp4')
  const target = mobilePath(HOME, source)
  if (!target) {
    console.log(run.id, 'skipped, no local panorama')
    continue
  }
  console.log(run.id, prepareMobile(source, target) ? 'decoded and verified' : 'already prepared')
}
