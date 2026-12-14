// outside-ui.js - the "Outside this network" part of the Share boxes (team): the 360 viewer's Share menu >
// Open on a phone or tablet (tools.js) and the site viewer's On a phone box (site.html). The server side is outside.mjs
// (a Cloudflare quick tunnel). On this PC: View only or Can edit (team), a password (needed for Can edit), a
// button to switch it on, then the link, its QR code, a warning that anyone with the link can view, and Stop. Elsewhere on the
// Wi-Fi: the link while it is on (only this PC switches it). Opened through the link itself: nothing.
//   R360Outside.mount(box, net, { link: origin => url to show, onLayout })   net = the server's /api/share answer
(function (root) {
  const CSS = `.r360o { display:flex; flex-direction:column; gap:6px; margin-top:8px; padding-top:8px; border-top:1px solid rgba(127,127,127,.35); }
.r360o-h { font-weight:600; font-size:12.5px; }
.r360o-t { font-size:12px; opacity:.8; line-height:1.35; }
.r360o-w { font-size:12px; line-height:1.35; color:#e8a33d; }
.r360o-e { font-size:12px; line-height:1.35; color:#ff8f7a; }
.r360o-row { display:flex; gap:6px; align-items:center; }
.r360o input[type=text] { flex:1; min-width:0; height:28px; box-sizing:border-box; background:rgba(0,0,0,.35); color:inherit; border:1px solid rgba(127,127,127,.5); border-radius:6px; padding:0 6px; font:12px Consolas, monospace; user-select:text; }
.r360o button.wide { width:100%; }
.r360o button { height:28px; padding:0 10px; border-radius:6px; border:1px solid rgba(127,127,127,.55); background:rgba(127,127,127,.15); color:inherit; font:600 12px system-ui, sans-serif; cursor:pointer; white-space:nowrap; }
.r360o button.go { background:#2f9e6e; border-color:#2f9e6e; color:#fff; }
.r360o button.stop { background:#b3412f; border-color:#b3412f; color:#fff; }
.r360o-modes { display:flex; flex-wrap:wrap; gap:6px; margin:5px 0; }
.r360o-modes label { display:flex; align-items:center; justify-content:center; gap:6px; flex:1; padding:8px; border-radius:8px; border:1px solid rgba(255,255,255,.17); cursor:pointer; white-space:nowrap; font:600 12px system-ui,sans-serif; }
.r360o-modes label:has(:checked) { border-color:#50b5ff; background:rgba(80,181,255,.14); color:#bde5ff; }
.r360o-modes input[type=radio] { appearance:auto; width:14px; height:14px; margin:0; padding:0; accent-color:#50b5ff; }
.r360o .r360o-pass { display:grid; gap:5px; font:600 12px system-ui,sans-serif; }
.r360o .r360o-pass input { box-sizing:border-box; min-width:0; width:100%; height:38px; padding:0 10px; background:#0d141d; color:#f1f6fd; border:1px solid #526174; border-radius:8px; font:14px system-ui,sans-serif; user-select:text; }
.r360o .r360o-pass input:focus { outline:2px solid #50b5ff; outline-offset:1px; }
.r360o .r360o-pass input::placeholder { color:#a5b3c4; }
.r360o button.go.wide { height:36px; margin-top:5px; border-radius:8px; background:#217955; }
.r360o-qr { align-self:center; width:150px; height:150px; border-radius:6px; overflow:hidden; background:#fff; }
.r360o-qr svg { display:block; width:100%; height:100%; }`;
  const onThisPc = () => /^(127\.|localhost$|\[::1\]$)/.test(location.hostname);
  const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
  const api = body => fetch('/api/outside', body ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : { cache: 'no-store' })
    .then(r => r.json()).catch(e => ({ phase: 'error', error: 'The viewer server did not answer: ' + e.message }));

  function mount(box, net, opts = {}) {
    if (!net || net.visitor === 'outside' || !net.outside) return;   // opened through the link, or a server from before
    if (!document.getElementById('r360o-css')) { const s = el('style'); s.id = 'r360o-css'; s.textContent = CSS; document.head.append(s); }
    const here = onThisPc(), sec = el('div', 'r360o'); box.append(sec);
    let st = net.outside, pw = '', edit = false, timer = 0;
    const link = u => (opts.link ? opts.link(u.replace(/\/$/, '')) : u);
    const poll = () => { clearTimeout(timer); if (!sec.isConnected) return; timer = setTimeout(async () => { if (!sec.isConnected) return; st = await api(); draw(); }, 1500); };
    function draw() {
      sec.replaceChildren(el('div', 'r360o-h', 'Outside this network'));
      if (st.phase === 'on' && st.url) {
        const url = link(st.url), code = el('div', 'r360o-qr'), inp = el('input'), copy = el('button', '', 'Copy');
        try { code.innerHTML = root.QR ? root.QR.svg(url, { level: 'M' }) : ''; } catch { }
        inp.type = 'text'; inp.readOnly = true; inp.value = url; inp.onfocus = () => inp.select();
        copy.onclick = async () => { try { await navigator.clipboard.writeText(url); copy.textContent = 'Copied'; } catch { inp.focus(); inp.select(); } };
        sec.append(el('div', 'r360o-t', st.edit ? 'People on any network open this link (phone, tablet or laptop). They can add and change notes and measurements, saved on this PC.' : 'People on any network open this link (phone, tablet or laptop). View only: notes or measurements they add stay in their own browser.'), (() => { const r = el('div', 'r360o-row'); r.append(inp, copy); return r; })());
        sec.append(el('div', 'r360o-w', `⚠ Anyone with this link can ${st.edit ? 'view and edit' : 'view'} this while sharing is on${st.password ? ' (they need the password)' : ', no password'}. Keep this PC on and awake; the link changes every time.`));
        if (here) { const stop = el('button', 'stop wide', 'Stop sharing outside'); stop.onclick = async () => { stop.disabled = true; st = await api({ action: 'stop' }); draw(); }; sec.append(stop); }
        else sec.append(el('div', 'r360o-t', 'It is switched off on the computer that runs the viewer.'));
        sec.append(code);
      } else if (st.phase === 'download' || st.phase === 'starting') {
        sec.append(el('div', 'r360o-t', 'Starting the link… (up to a minute)'));
        if (here) { const stop = el('button', 'stop', 'Cancel'); stop.onclick = async () => { st = await api({ action: 'stop' }); draw(); }; sec.append(stop); }
        poll();
      } else {
        if (!here) { sec.remove(); return; }
        sec.append(el('div', 'r360o-t', 'Share this site through Cloudflare. Keep this PC on and awake while people use the link.'));
        const mode = el('div', 'r360o-modes');
        mode.setAttribute('role', 'radiogroup'); mode.setAttribute('aria-label', 'Link access');
        const field = el('label', 'r360o-pass'), label = el('span'), pin = el('input');
        pin.type = 'password'; pin.autocomplete = 'new-password'; pin.maxLength = 200; pin.value = pw;
        pin.oninput = () => { pw = pin.value; };
        field.append(label, pin);
        function access() {
          label.textContent = edit ? 'Password (required)' : 'Password (optional)';
          pin.required = edit; pin.minLength = edit ? 4 : 0;
          pin.placeholder = edit ? 'At least 4 characters' : 'Add a password';
        }
        access();
        for (const [v, t] of [[false, 'View only'], [true, 'Can edit notes']]) {
          const lab = el('label'), rb = el('input'); rb.type = 'radio'; rb.name = 'r360o-mode'; rb.checked = edit === v;
          rb.onchange = () => { edit = v; access(); }; lab.append(rb, t); mode.append(lab);
        }
        const go = el('button', 'go wide', 'Share outside this network');
        go.onclick = async () => {
          if (!pin.reportValidity()) return;
          go.disabled = true; st = await api({ action: 'start', password: pin.value, edit }); draw();
        };
        sec.append(mode, field, go);
        if (st.phase === 'error' && st.error) sec.append(el('div', 'r360o-e', st.error));
      }
      opts.onLayout && opts.onLayout();
    }
    draw();
  }
  root.R360Outside = { mount };
})(typeof window !== 'undefined' ? window : globalThis);
