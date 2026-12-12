// Step cache keys (lib/util.mjs sameStepKey), no fixtures. Google Drive can shift a file's time by a few ms after sync,
// which once made a reprocess re-stitch a 4K export that was still good. File times may differ by up to 2 s; names,
// sizes and settings must still be equal.
// usage: node test/stepkey-synthetic.mjs      Exit code 0 = all PASS, 1 = a FAIL.
import { sameStepKey } from '../lib/util.mjs';

const results = [];
function check(what, ok) { results.push(ok); console.log(`${ok ? 'PASS' : 'FAIL'}  ${what}`); }
const k = t => `1|VID_20000101_000000_00_016.insv|907465124|${t}|4k`;
check('same key matches', sameStepKey(k(1796796853340), k(1796796853340)));
check('file time 8 ms later matches', sameStepKey(k(1796796853340), k(1796796853348)));
check('file time 2 s later matches', sameStepKey(k(1796796853340), k(1796796855340)));
check('file time 3 s later does not', !sameStepKey(k(1796796853340), k(1796796856340)));
check('other size does not', !sameStepKey(k(1796796853340), k(1796796853340).replace('907465124', '907465125')));
check('other stitch size does not', !sameStepKey(k(1796796853340), k(1796796853340).replace('4k', '8k')));
check('other file name does not', !sameStepKey(k(1796796853340), k(1796796853340).replace('_016', '_017')));
check('extra key part does not', !sameStepKey(k(1796796853340), k(1796796853340) + '|x'));
check('small numbers (offsets, sizes) stay exact', !sameStepKey('1|0.548|3237', '1|0.548|3238'));
check('no cached key does not', !sameStepKey(undefined, k(1796796853340)));
const fails = results.filter(r => !r).length;
console.log(fails ? `\n${fails} FAIL` : `\nall ${results.length} PASS`);
process.exit(fails ? 1 : 0);
