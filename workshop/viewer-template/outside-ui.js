// outside-ui.js - the "Outside this network" part of the Share boxes (team): the 360 viewer's Share menu >
// Open on a phone or tablet (tools.js) and the site viewer's On a phone box (site.html). The server side is outside.mjs
// (a Cloudflare quick tunnel). On this PC: View only or Can edit (team), a password (needed for Can edit), a
// button to switch it on, then the link, its QR code, a warning that anyone with the link can view, and Stop. Elsewhere on the
// Wi-Fi: the link while it is on (only this PC switches it). Opened through the link itself: nothing.
//   R360Outside.mount(box, net, { link: origin => url to show, onLayout })   net = the server's /api/share answer
(function (root) {
  const CSS = `.r360o { display:flex; flex-direction:column; gap:6px; }
#shareDialog .r360o { gap:12px; }
.r360o-e { font-size:12px; line-height:1.35; color:#ff8f7a; }
.r360o-qr svg { display:block; margin:4px auto; width:min(100%,222px); height:auto; background:#fff; }
.r360o-modes { display:flex; flex-wrap:wrap; gap:6px; margin:5px 0; }
.r360o-modes label { display:flex; align-items:center; justify-content:center; gap:6px; flex:1; padding:8px; border-radius:8px; border:1px solid rgba(255,255,255,.17); cursor:pointer; white-space:nowrap; font:600 12px system-ui,sans-serif; }
.r360o-modes label:has(:checked) { border-color:#50b5ff; background:rgba(80,181,255,.14); color:#bde5ff; }
.r360o-modes input[type=radio] { appearance:auto; width:14px; height:14px; margin:0; padding:0; accent-color:#50b5ff; }
.r360o .r360o-pass { display:grid; gap:5px; font:600 12px system-ui,sans-serif; }
.r360o .r360o-pass input { box-sizing:border-box; min-width:0; width:100%; height:38px; padding:0 10px; background:#0d141d; color:#f1f6fd; border:1px solid #526174; border-radius:8px; font:14px system-ui,sans-serif; user-select:text; }
.r360o .r360o-pass input:focus { outline:2px solid #50b5ff; outline-offset:1px; }
.r360o .r360o-pass input::placeholder { color:#a5b3c4; }
.r360o button.go.wide { width:100%; height:36px; margin-top:4px; border-radius:8px; background:#217955; border-color:#217955; color:#fff; font-weight:600; }`;
  const onThisPc = () => /^(127\.|localhost$|\[::1\]$)/.test(location.hostname);
  const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
  const api = body => fetch('/api/outside', body ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : { cache: 'no-store' })
    .then(r => r.json()).catch(e => ({ phase: 'error', error: 'The viewer server did not answer: ' + e.message }));

  const style = () => { if (!document.getElementById('r360o-css')) { const s = el('style'); s.id = 'r360o-css'; s.textContent = CSS; document.head.append(s); } };
  // View only / Can edit notes, the same choice for the Wi-Fi link (sharing.js) and the outside link
  function modes(edit, name, onpick) {
    style();
    const mode = el('div', 'r360o-modes');
    mode.setAttribute('role', 'radiogroup'); mode.setAttribute('aria-label', 'Link access');
    for (const [v, t] of [[false, 'View only'], [true, 'Can edit notes']]) {
      const lab = el('label'), rb = el('input'); rb.type = 'radio'; rb.name = name; rb.checked = edit === v;
      rb.onchange = () => onpick(v); lab.append(rb, t); mode.append(lab);
    }
    return mode;
  }

  function mount(box, net, opts = {}) {
    if (!net || net.visitor === 'outside' || !net.outside) return;   // opened through the link, or a server from before
    style();
    const here = onThisPc(), sec = el('div', 'r360o'); box.append(sec);
    let st = net.outside, pw = '', edit = false, timer = 0;
    const link = u => (opts.link ? opts.link(u.replace(/\/$/, '')) : u);
    const poll = () => { clearTimeout(timer); if (!sec.isConnected) return; timer = setTimeout(async () => { if (!sec.isConnected) return; st = await api(); draw(); }, 1500); };
    function draw() {
      sec.replaceChildren(el('strong', '', 'Outside this network'));
      if (st.phase === 'on' && st.url) {
        const url = link(st.url), code = el('div', 'r360o-qr'), row = el('div', 'phone-link'), inp = el('input'), copy = el('button', '', 'Copy link');
        try { code.innerHTML = root.QR ? root.QR.svg(url) : ''; } catch { }
        inp.type = 'text'; inp.readOnly = true; inp.value = url; inp.setAttribute('aria-label', 'Outside link');
        inp.onclick = () => inp.select();
        copy.type = 'button'; copy.setAttribute('aria-live', 'polite');
        copy.onclick = async ev => {
          ev.stopPropagation();
          try { await navigator.clipboard.writeText(url); copy.textContent = 'Copied'; }
          catch { inp.focus(); inp.select(); copy.textContent = 'Press Ctrl+C'; }
        };
        row.append(inp, copy);
        const who = st.password ? 'Anyone with the link and the password' : 'Anyone with the link, without a password,';
        const accessNote = who + (st.edit ? ' can edit notes and send feedback' : ' can look and send feedback, but not change anything');
        sec.append(
          el('div', '', `Scan on any network. It opens what you see now, and the same link gives access to every visit, floor and report of this site. ${accessNote}. Keep this PC on and awake until you stop sharing or quit Robot360.`),
          code,
          row,
        );
        if (here) {
          const stop = el('button', '', 'Stop sharing outside'); stop.type = 'button';
          stop.onclick = async ev => { ev.stopPropagation(); stop.disabled = true; st = await api({ action: 'stop' }); draw(); };
          sec.append(stop);
        } else {
          sec.append(el('div', '', 'It is switched off on the computer that runs the viewer.'));
        }
      } else if (st.phase === 'download' || st.phase === 'starting') {
        sec.append(el('div', '', 'Starting the link… (up to a minute)'));
        if (here) {
          const stop = el('button', '', 'Cancel'); stop.type = 'button';
          stop.onclick = async ev => { ev.stopPropagation(); st = await api({ action: 'stop' }); draw(); };
          sec.append(stop);
        }
        poll();
      } else {
        if (!here) { sec.remove(); return; }
        sec.append(el('div', '', 'Share this whole site, with every visit, floor and report, through Cloudflare. Keep this PC on and awake while people use the link.'));
        const field = el('label', 'r360o-pass'), label = el('span'), pin = el('input');
        pin.type = 'password'; pin.autocomplete = 'new-password'; pin.maxLength = 200; pin.value = pw;
        pin.oninput = () => { pw = pin.value; };
        field.append(label, pin);
        function access() {
          label.textContent = edit ? 'Password (required)' : 'Password (optional)';
          pin.required = edit; pin.minLength = edit ? 8 : 0;
          pin.placeholder = edit ? 'At least 8 characters' : 'Add a password';
        }
        access();
        const mode = modes(edit, 'r360o-mode', v => { edit = v; access(); });
        const go = el('button', 'go wide', 'Share outside this network'); go.type = 'button';
        go.onclick = async ev => {
          ev.stopPropagation();
          if (!pin.reportValidity()) return;
          go.disabled = true; st = await api({ action: 'start', password: pin.value, edit }); draw();
        };
        sec.append(mode, field, go);
        if (st.phase === 'error' && st.error) sec.append(el('div', 'r360o-e', st.error));
      }
      if (net.lan && here) {
        const also = el('div', 'share-also', `The Wi-Fi link is also on${net.lanEdit ? ', and people using it can edit notes' : ', view only'}. Stop it under Phone or tablet.`);
        sec.append(also);
      }
      opts.onLayout && opts.onLayout();
    }
    draw();
  }
  root.R360Outside = { mount, modes };
})(typeof window !== 'undefined' ? window : globalThis);
