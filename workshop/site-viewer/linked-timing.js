// linked-timing.js - which moment of one visit belongs beside a moment of another, and how a playing side keeps up.
// Used by Compare (compare.html) and by Another date in the 360 view (date-split.js). No page elements and no video
// here: callers pass what a side shows now and carry out the answer. test/linked-timing.test.mjs covers it.
window.R360Link = (() => {
  const SAME_SPOT_M = 0.5;   // the other robot was here
  const NEAR_SPOT_M = 3;     // near enough to show, with a note saying how far
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  const distance = (t, i, x, y) => Math.hypot(t.rows[4 * i] / 100 - x, t.rows[4 * i + 1] / 100 - y);

  // Compare: the frame nearest to (x, y), looking near the frame shown now first (a route can pass the same place
  // twice). A tiny penalty per second away keeps it from jumping between equally near frames (a stop's hold).
  function matchFrame(t, x, y, near) {
    const N = t.frames, pen = 0.01 / t.fps;
    const scan = (a, b, usePen) => {
      let best = -1, bs = Infinity, bd = Infinity;
      for (let i = a; i <= b; i++) {
        const d = distance(t, i, x, y), s = d + (usePen ? pen * Math.abs(i - near) : 0);
        if (s < bs) { bs = s; bd = d; best = i; }
      }
      return { frame: best, d: bd };
    };
    if (near >= 0) {
      const w = Math.round(30 * t.fps), m = scan(Math.max(0, near - w), Math.min(N - 1, near + w), true);
      if (m.d <= 1.0) return m;
    }
    return scan(0, N - 1, false);
  }

  // Another date: the nearest place anywhere on the route, then the pass closest in time to prev among those
  // within 25 cm of it. On that pass the nearest frame wins, so a moving robot is not shown up to 25 cm behind.
  function matchPass(t, x, y, prev) {
    let d0 = Infinity, best = 0;
    for (let i = 0; i < t.frames; i++) {
      const d = distance(t, i, x, y);
      if (d < d0) { d0 = d; best = i; }
    }
    if (prev >= 0 && d0 <= NEAR_SPOT_M) {
      let bd = Infinity;
      const lim = d0 + 0.25;
      for (let i = 0; i < t.frames; i++) {
        if (distance(t, i, x, y) > lim) continue;
        const dt = Math.abs(i - prev);
        if (dt < bd) { bd = dt; best = i; }
      }
      const pen = 0.01 / t.fps, score = i => distance(t, i, x, y) + pen * Math.abs(i - prev);
      for (const step of [1, -1]) {
        for (let i = best + step; i >= 0 && i < t.frames && distance(t, i, x, y) <= lim; i += step) if (score(i) < score(best)) best = i;
      }
      d0 = distance(t, best, x, y);
    }
    return { frame: best, d: d0 };
  }

  // One follower's memory of its leader. A new visit on either side starts it again. find: matchFrame or matchPass.
  const newLink = (find = matchFrame) => ({ find, match: null, follower: null, leader: null, leadFrame: -1, waitUntil: 0, hist: [], rateT: 0 });

  // Where the follower belongs. openingStop: the leader's first stop when the follower missed it, else null. Until
  // that stop is over the follower waits on its first frame, instead of showing a later pass as a stop photo.
  function linkTo(link, tl, tf, leadFrame, followFrame, openingStop) {
    const changed = link.follower !== tf || link.leader !== tl;
    if (changed || link.leadFrame !== leadFrame) {
      if (changed) {
        const opening = openingStop();
        link.waitUntil = opening && opening.from <= 0.2 ? opening.to * tl.fps : 0;
      }
      link.match = link.find(tf, tl.rows[4 * leadFrame] / 100, tl.rows[4 * leadFrame + 1] / 100, followFrame);
      link.follower = tf; link.leader = tl; link.leadFrame = leadFrame;
    }
    return link.match;
  }

  // The last frame the video really has. A file cut short ends before its route does. duration: NaN until it is known.
  const lastFrame = (t, duration) => Math.max(0, Math.min(t.frames, duration > 0 ? Math.round(duration * t.fps) : t.frames) - 1);

  // What the follower should show: { away, waiting, finished, last, notice }. side: { frame, ended, duration }
  function placeOf(link, tf, side) {
    const m = link.match, away = m.d > SAME_SPOT_M, waiting = link.leadFrame < link.waitUntil, last = lastFrame(tf, side.duration);
    // play() on an ended element implicitly seeks to zero. Hold through small position fluctuations at the
    // endpoint, but allow a real backwards seek or a replay.
    const finished = m.frame >= last || ((side.ended || side.frame === last) && last - m.frame < tf.fps / 2);
    return { away: away ? m.d : null, waiting, finished, last,
      notice: away ? `This run was not here · ${m.d.toFixed(1)} m away` : waiting ? 'First frame · Waiting to sync' : finished ? 'Last frame' : '' };
  }

  // A jump takes time, and the leader plays on for the first JUMP_S of it. Aim at the place it will have reached.
  function aimAhead(link, seconds) {
    const { match: m, follower: tf, leader: tl, leadFrame } = link;
    const f = Math.min(tl.frames - 1, leadFrame + Math.round(seconds * tl.fps));
    if (!(f > leadFrame)) return m.frame;
    const ahead = link.find(tf, tl.rows[4 * f] / 100, tl.rows[4 * f + 1] / 100, m.frame);
    return ahead.d <= Math.max(SAME_SPOT_M, m.d) ? ahead.frame : m.frame;
  }

  // Before the leader has moved there is no speed to measure. Read it from the next half second of both routes, so both
  // start together. A stop on either side counts as standing still.
  function comingSlope({ match: m, follower: tf, leader: tl, leadFrame, find }) {
    const f = Math.min(tl.frames - 1, leadFrame + Math.round(tl.fps / 2));
    if (f === leadFrame) return 0;
    const slope = (find(tf, tl.rows[4 * f] / 100, tl.rows[4 * f + 1] / 100, m.frame).frame - m.frame) / (f - leadFrame);
    return slope > 0 && slope <= 4 ? slope : 0;
  }

  // The follower's next move while its leader plays: { seek } a jump, { pause, seek } hold still, { rate } keep up,
  // or null for no change yet. side: { shown: the frame on the screen, loaded, leadRate, stalled: the leader's own video
  // is loading, held: what paceLeader left in pace.held, seeking: a jump is still under way, seekTime: how many seconds
  // the last jump took }
  function keepUp(link, now, side) {
    // Another jump now would throw away the one about to land, and a slow computer would never show any of them.
    if (side.seeking || now - link.rateT < 100) return null;
    link.rateT = now;
    const { match: m, follower: tf, leader: tl, leadFrame } = link;
    // slope: follower frames per leader frame over the last second; a jump in the match (the other robot waited, or
    // held a stop longer) starts it again, so the jump is closed by the error term and not taken as a speed
    const last = link.hist.at(-1);
    if (last && Math.abs(m.frame - last.tf) > 0.5 * tf.fps + Math.abs(leadFrame - last.lf) * 3) link.hist = [];
    link.hist.push({ now, lf: leadFrame, tf: m.frame });
    while (link.hist.length > 2 && now - link.hist[0].now > 1200) link.hist.shift();
    const h0 = link.hist[0], slope = leadFrame !== h0.lf ? clamp((m.frame - h0.tf) / (leadFrame - h0.lf), 0, 4) : comingSlope(link);
    const err = (m.frame - side.shown) / tf.fps;
    if (Math.abs(err) > 1.5 || !side.loaded) { link.hist = []; return { seek: aimAhead(link, side.leadRate * leadDuring(side.seekTime || 0)) }; }
    // A leader that is loading comes back to where it stopped. Wait there, instead of playing on and jumping back.
    if (side.stalled && err <= 0) { link.hist = []; return { pause: true, seek: null }; }
    // A leader held by paceLeader waits for this side: catch up briskly, and don't jump for a frame or two.
    const held = side.held || side.stalled;
    const rate = (side.stalled ? 0 : slope * side.leadRate) * tl.fps / tf.fps + (held ? 3 : 1.5) * err;
    if (rate < Math.min(0.12, side.leadRate / 2)) return { pause: true, seek: Math.abs(err) >= (held ? 0.25 : 1 / tf.fps) ? m.frame : null };
    return { rate: clamp(rate, SLOWEST, 4) };
  }

  // How far the follower's picture trails the place it belongs, in metres. Not in seconds: while the other robot stood
  // still, many moments are the same place, and passing over them is no delay.
  function trailOf({ match: m, follower: tf, leader: tl, leadFrame }, shown) {
    if (shown < 0 || shown >= m.frame) return 0;
    return Math.max(0, distance(tf, shown, tl.rows[4 * leadFrame] / 100, tl.rows[4 * leadFrame + 1] / 100) - m.d);
  }

  // A PC that can't play both videos in time plays both slower: staying at the same place matters more than the chosen
  // speed. newPace: the leader's share of that speed, how much of its own rate the follower delivers (asked, got: the
  // last second or so), and what the leader really reached.
  const LATE_M = 0.15, HOLD_M = SAME_SPOT_M, STOP_M = 0.7, CREEP = 0.25, JUMP_S = 0.25, STUCK_S = 2;
  const SLOWEST = 0.0625;   // Chrome refuses a lower speed with an error, which would end the drawing for good
  // The seconds a leader at normal speed plays on during a jump: JUMP_S in full and the rest at half speed, up to 1.
  const leadDuring = seekTime => Math.min(1, Math.min(JUMP_S, seekTime) + Math.max(0, seekTime - JUMP_S) / 2);
  const newPace = () => ({ share: 1, limit: 1, decideT: 0, late: 0, held: false, waitT: 0, asked: 0, got: 0, shown: null, seen: [], actual: null, moveT: 0, waited: false });
  // The follower has no part in the playing now, or was moved by hand. What the PC can do is still true.
  const restPace = pace => Object.assign(pace, { late: 0, held: false, waitT: 0, shown: null, seen: [], actual: null, moveT: 0 });

  // The rate for the leader now. While the follower comes back beside it the leader creeps, so its picture doesn't freeze,
  // and stops (0) only when the gap grows on or the follower has been loading for STUCK_S.
  // side: { chosen: the speed picked, trail: from trailOf, seeking, loaded: it has a picture to show, followRate: the
  // follower's rate, 0 when paused, followTime, leadTime: the place of each picture in its own video, in seconds }
  function paceLeader(pace, now, { chosen, trail, seeking, loaded, followRate, followTime, leadTime }) {
    const last = pace.seen.at(-1);
    if (last && (leadTime < last.at || now - last.now > 1000)) restPace(pace);   // moved by hand, or was paused
    const dt = last && pace.seen.length ? (now - last.now) / 1000 : 0;
    if (!pace.moveT || leadTime !== last?.at) {
      if (pace.moveT && now - pace.moveT > 1000) pace.seen = [];   // a wait is told as a wait, not as a slow speed after it
      pace.moveT = now;
    }
    pace.seen.push({ now, at: leadTime });
    while (now - pace.seen[0].now > 4000) pace.seen.shift();   // long enough that one short wait is not a slower speed
    const since = pace.seen[0], span = (now - since.now) / 1000;
    const before = pace.actual;
    pace.actual = now - pace.moveT > 1000 ? 0 : span > 1 ? (leadTime - since.at) / span : null;
    if (pace.actual === 0 && before !== 0) pace.waited = pace.held;   // else the leader's own video is loading

    // The leader plays on for the first JUMP_S of a jump and then at half speed, so its picture rarely stops. It doesn't
    // move for a side that has nothing to show. One wait can take several jumps, so it is timed from its start.
    const waiting = seeking || !loaded;
    if (!waiting) pace.waitT = 0;
    else if (!pace.waitT) pace.waitT = loaded ? now : -Infinity;

    const fade = Math.exp(-dt);
    pace.asked *= fade; pace.got *= fade;
    if (!waiting && followRate && pace.shown !== null) { pace.asked += followRate * dt; pace.got += Math.max(0, followTime - pace.shown); }
    pace.shown = waiting || !followRate ? null : followTime;
    // A follower that delivers what it is asked for is only closing a gap in the routes. Slowing down is for a PC that can't.
    const short = pace.asked > 0.2 && pace.got < 0.85 * pace.asked;

    const stuck = pace.waitT === -Infinity || (waiting && trail > LATE_M && now - pace.waitT > STUCK_S * 1000);
    const hold = trail > (pace.held ? LATE_M : HOLD_M) || stuck;
    const ease = waiting && now - pace.waitT > JUMP_S * 1000 ? 0.5 : 1;
    const slower = () => { pace.limit = pace.share; pace.share = Math.max(0.1, pace.share * 0.8); pace.late = 0; };
    if (hold && !pace.held && short) slower();
    pace.held = hold;
    if (now - pace.decideT >= 100) {
      pace.decideT = now;
      pace.late = trail > LATE_M && short && !hold ? pace.late + 1 : 0;
      if (pace.late >= 4) slower();
      // quickly back to just under the speed that was too much, then carefully past it
      else if (!hold && !short) pace.share = Math.min(1, pace.share + (pace.share < 0.9 * pace.limit ? 0.02 : 0.004));
    }
    if (hold && (stuck || trail > STOP_M)) return 0;
    // steps of 5 percent, so the video is not given a new speed ten times a second
    return Math.max(SLOWEST, chosen * (hold ? CREEP : ease * Math.max(0.1, Math.floor(pace.share * 20 + 1e-6) / 20)));
  }

  // What to tell the person: about the real speed when it is clearly below the chosen one, 0 when it stands still, else
  // null. In steps of 0.5 above 1x, 0.25 below and 0.05 when 0.25x is chosen, so the number does not keep changing.
  function slowedTo({ actual }, chosen) {
    if (actual === null || actual >= 0.85 * chosen) return null;
    if (actual < 0.05) return 0;
    const step = actual > 1 ? 0.5 : chosen > 0.25 ? 0.25 : 0.05, about = +Math.max(step, Math.round(actual / step) * step).toFixed(2);
    return about < chosen ? about : null;
  }

  // The message on the screen. A slow PC crosses the line between slow and not slow many times a minute, so a speed
  // comes after a second of slow playing, and changes or goes only after 3 seconds. A wait is told at once, because it
  // counts as one only after a second, and it goes about a second after it is over. to: from slowedTo, over: the other visit
  // has ended or nothing plays, so the message goes at once. Returns what to show, null for nothing.
  const kindOf = to => to === null ? 'none' : to ? 'speed' : 'wait';
  const newNote = () => ({ shown: null, sinceT: 0, kind: 'none', turnT: 0, askedT: 0 });
  function steadyNote(note, now, to, over) {
    if (over || now - note.askedT > 1000) Object.assign(note, newNote());
    note.askedT = now;
    if (over) return null;
    const kind = kindOf(to), was = kindOf(note.shown);
    if (kind !== note.kind) { note.kind = kind; note.turnT = now; }
    if (was === 'wait' && kind === 'speed') { note.shown = null; note.turnT = now; return null; }   // the first second after a wait says little
    const ready = kind === was ? now - note.sinceT >= 3000 : now - note.turnT >= (kind === 'wait' ? 0 : was === 'speed' ? 3000 : 1000);
    if (to !== note.shown && ready) { note.shown = to; note.sinceT = now; }
    return note.shown;
  }

  return { SAME_SPOT_M, NEAR_SPOT_M, matchFrame, matchPass, newLink, linkTo, placeOf, lastFrame, keepUp, trailOf, JUMP_S, newPace, restPace, paceLeader, slowedTo, newNote, steadyNote };
})();
