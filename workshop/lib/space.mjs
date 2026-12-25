// Free space where Process writes, for the wizard's check before Process (feedback the check measured only
// the session folder's drive and said "6.6 GB free" for C: on a laptop whose D: had room). Two places, each checked on
// its own drive, and added up when they are on the same one:
//  - the temp folder (lib/paths.mjs workDir): every big file is made there first, then moved into the session. The
//    biggest is the stitch, twice the X5 file plus 1 GB, or three times when several files are also joined there
//    (process-session checks the same before it stitches); once the export exists, about 3 GB.
//  - the session folder: the results stay there, about twice the X5 file plus 2 GB (export, 4K copy, camera copies,
//    previews, cloud). On Google Drive streaming (G:) they wait in Drive's cache on this computer until uploaded, which
//    is in %LOCALAPPDATA%\Google\DriveFS on C: unless moved in Drive's settings, so that row warns and doesn't stop.
// Pure (no disk access): freeOf(path) gives the free bytes or null, so test/space-synthetic.mjs can check every case.
import { driveOf } from './paths.mjs';

const gb = b => `${(b / 1e9).toFixed(1)} GB`;

export function spacePlan({ tmp, tmpSource = 'default', tmpWanted = null, dir, x5Bytes = null, x5Files = 1, exported = false, cacheDir = null, freeOf, stream = false }) {
  const needTmp = exported ? 3e9 : x5Bytes ? (x5Files > 1 ? 3 : 2) * x5Bytes + 1e9 : 10e9, needSess = x5Bytes ? (exported ? 1 : 2) * x5Bytes + 2e9 : 10e9;
  const dT = driveOf(tmp), dS = driveOf(dir), fT = freeOf(tmp);
  const missing = tmpSource === 'missing' ? ` (the temp folder set for this computer, ${tmpWanted}, is not there now, so Windows' temp folder is used)` : '';
  const tmpLine = `temp folder ${tmp}${tmpSource === 'setting' ? ' (set on this computer)' : tmpSource === 'env' ? ' (R360_TEMP)' : ''}${missing}`;
  const toTmp = '. Free space there, or put the temp folder on a drive with more room';
  const toMirror = '. Free space there; or in Google Drive (Settings, Preferences, My Drive) move the My Drive folder to a bigger drive, or set the data folder on one';
  const row = (name, free, need, detail, hint, opts = {}) => ({ name, ok: free == null || free >= need, need: true, ...opts,
    detail: free == null ? `unknown (${detail})` : `${gb(free)} free, Process needs about ${gb(need)} here: ${detail}${free >= need ? '' : hint}` });
  if (!stream && dS === dT) return [row(`Free space (${dT})`, fT, needTmp + needSess, `${tmpLine} and the session folder`, toTmp, { action: 'workdir' })];
  const rows = [row(`Free space for temp files (${dT})`, fT, needTmp, tmpLine, toTmp, { action: 'workdir' })];
  if (!stream) { rows.push(row(`Free space for the results (${dS})`, freeOf(dir), needSess, `the session folder ${dir}`, toMirror)); return rows; }
  const cD = cacheDir ? driveOf(cacheDir) : 'C:', fC = cacheDir ? freeOf(cacheDir) : null;
  const extra = cacheDir && cD === dT ? needTmp : 0, ok = fC == null || fC >= needSess + extra;
  rows.push({ name: `Google Drive's cache (${cD})`, ok, need: false,
    detail: `the session is on Google Drive (${dS}), so its results (about ${gb(needSess)}) wait in Drive's cache on this computer until uploaded. That cache is on ${cD} unless it was moved`
      + (fC == null ? '.' : `: ${gb(fC)} free${ok ? '.' : extra ? ', not enough together with the temp files.' : ', not enough.'}`)
      + (ok ? '' : ' Move it to a bigger drive in Google Drive: Settings, Preferences, gear, Local cached files directory.') });
  return rows;
}
