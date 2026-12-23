// linked-timing.js - which moment of one visit belongs beside a moment of another, and how a playing side keeps up.
// Used by Compare (compare.html) and by Another date in the 360 view (date-split.js). No page elements and no video
// here: callers pass what a side shows now and carry out the answer. test/linked-timing.test.mjs covers it.
window.R360Link = (() => {
  const SAME_SPOT_M = 0.5;   // the other robot was here
  const NEAR_SPOT_M = 3;     // near enough to show, with a note saying how far
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  const distance = (t, i, x, y) => Math.hypot(t.rows[4 * i] / 100 - x, t.rows[4 * i + 1] / 100 - y);

  // The box around every 64 frames of a route, made once. A box farther away than the best so far need not be opened.
  const boxesOf = new WeakMap();
  function boxes(t) {
    let list = boxesOf.get(t.rows);
    if (list) return list;
    list = [];
    for (let from = 0; from < t.frames; from += 64) {
      const b = { from, to: Math.min(t.frames, from + 64), x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity };
      for (let i = from; i < b.to; i++) {
        const x = t.rows[4 * i] / 100, y = t.rows[4 * i + 1] / 100;
        b.x0 = Math.min(b.x0, x); b.x1 = Math.max(b.x1, x); b.y0 = Math.min(b.y0, y); b.y1 = Math.max(b.y1, y);
      }
      list.push(b);
    }
    boxesOf.set(t.rows, list);
    return list;
  }
  const beyond = (b, x, y, d) => Math.max(b.x0 - x, x - b.x1) > d || Math.max(b.y0 - y, y - b.y1) > d;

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
    for (const b of boxes(t)) {
      if (beyond(b, x, y, d0)) continue;
      for (let i = b.from; i < b.to; i++) {
        const d = distance(t, i, x, y);
        if (d < d0) { d0 = d; best = i; }
      }
    }
    if (prev >= 0 && d0 <= NEAR_SPOT_M) {
      let bd = Infinity;
      const lim = d0 + 0.25;
      for (const b of boxes(t)) {
        if (beyond(b, x, y, lim)) continue;
        for (let i = b.from; i < b.to; i++) {
          if (distance(t, i, x, y) > lim) continue;
          const dt = Math.abs(i - prev);
          if (dt < bd) { bd = dt; best = i; }
        }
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

  // What the follower should show: { away, waiting, finished, notice }. side: { frame, ended }
  function placeOf(link, tf, side) {
    const m = link.match, away = m.d > SAME_SPOT_M, waiting = link.leadFrame < link.waitUntil, last = tf.frames - 1;
    // play() on an ended element implicitly seeks to zero. Hold through small position fluctuations at the
    // endpoint, but allow a real backwards seek or a replay.
    const finished = m.frame === last || ((side.ended || side.frame === last) && last - m.frame < tf.fps / 2);
    return { away: away ? m.d : null, waiting, finished,
      notice: away ? `This run was not here · ${m.d.toFixed(1)} m away` : waiting ? 'First frame · Waiting to sync' : finished ? 'Last frame' : '' };
  }

  // A jump takes time, and the leader plays on meanwhile. Aim at the place it will have reached by then.
  function aimAhead(link, seconds) {
    const { match: m, follower: tf, leader: tl, leadFrame } = link;
    const f = Math.min(tl.frames - 1, leadFrame + Math.round(seconds * tl.fps));
    if (!(f > leadFrame)) return m.frame;
    const ahead = link.find(tf, tl.rows[4 * f] / 100, tl.rows[4 * f + 1] / 100, m.frame);
    return ahead.d <= Math.max(SAME_SPOT_M, m.d) ? ahead.frame : m.frame;
  }

  // The follower's next move while its leader plays: { seek } a jump, { pause, seek } hold still, { rate } keep up,
  // or null for no change yet. side: { shown: the frame on the screen, loaded, leadRate, seeking: a jump is still
  // under way, seekTime: how many seconds the last jump took }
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
    const h0 = link.hist[0], slope = leadFrame !== h0.lf ? clamp((m.frame - h0.tf) / (leadFrame - h0.lf), 0, 4) : 0;
    const err = (m.frame - side.shown) / tf.fps;
    if (Math.abs(err) > 1.5 || !side.loaded) { link.hist = []; return { seek: aimAhead(link, side.leadRate * (side.seekTime || 0)) }; }
    const rate = slope * side.leadRate * tl.fps / tf.fps + 1.5 * err;
    if (rate < 0.12) return { pause: true, seek: Math.abs(err) * tf.fps >= 1 ? m.frame : null };
    return { rate: clamp(rate, 0.25, 4) };
  }

  return { SAME_SPOT_M, NEAR_SPOT_M, matchFrame, matchPass, newLink, linkTo, placeOf, keepUp };
})();
