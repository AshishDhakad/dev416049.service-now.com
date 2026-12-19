(() => {
  const $ = (s) => document.querySelector(s);
  const $$ = (s) => [...document.querySelectorAll(s)];
  const MAX_MB = 10;

  /* ---- CUSTOMIZE: behaviour of the green dot ---- */
  const UI = {
    hiddenOnStart: false,   // true = login bar starts hidden (only the dot shows)
    rememberState: true,    // remember hidden/shown after refresh
    hideAfterLogin: false,  // true = bar hides itself after login
    hotkeyAlt: 'h',         // Alt + this key toggles the bar. null = off
  };

  let token = localStorage.getItem('cs_token');   // shared with the main chat page
  let me = localStorage.getItem('cs_user');
  let socket = null;
  let users = [];
  let online = new Set();
  let current = 'general';
  let reqId = 0;
  const unread = {};
  const seen = new Set();

  /* ================= tabs ================= */
  function showPane(name) {
    $$('.rtab').forEach((t) => t.classList.toggle('active', t.dataset.pane === name));
    $$('.tpane').forEach((p) => (p.hidden = p.id !== 'pane-' + name));
    if (name === 'actions' && me) scrollDown();
  }
  $$('.rtab').forEach((t) => t.addEventListener('click', () => showPane(t.dataset.pane)));

  /* decorative code editor line numbers */
  const code = $('#code'), gut = $('#gutter');
  function updateGutter() {
    const n = code.value.split('\n').length;
    gut.textContent = Array.from({ length: n }, (_, i) => i + 1).join('\n');
    gut.scrollTop = code.scrollTop;
  }
  code.addEventListener('input', updateGutter);
  code.addEventListener('scroll', () => (gut.scrollTop = code.scrollTop));

  /* ================= Add message checkbox ================= */
  $('#addMsg').addEventListener('change', (e) => {
    $('#msgRow').hidden = !e.target.checked;
    if (e.target.checked && me) scrollDown();
  });

  /* message box height  - / + */
  let boxH = 340;
  function setBoxH(h) { boxH = Math.max(200, Math.min(800, h)); $('#mbArea').style.height = boxH + 'px'; }
  $('#hMinus').addEventListener('click', () => setBoxH(boxH - 60));
  $('#hPlus').addEventListener('click', () => setBoxH(boxH + 60));

  /* ================= toast / status ================= */
  let toastTimer;
  function toast(text, isErr) {
    const t = $('#toast');
    t.textContent = text; t.className = 'toast' + (isErr ? ' err' : ''); t.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => (t.hidden = true), 2400);
  }
  let statusTimer;
  function setStatus(text, isErr) {
    const s = $('#mbStatus');
    clearTimeout(statusTimer);
    s.textContent = text || 'Press Alt+0 for help';
    s.className = 'mbstatus' + (isErr ? ' err' : '');
    if (text && !/Reconnecting|lost/.test(text)) statusTimer = setTimeout(() => setStatus(''), 5000);
  }

  /* ================= api + login ================= */
  async function api(path, opts = {}) {
    const res = await fetch(path, { ...opts, headers: { ...(opts.headers || {}), ...(token ? { Authorization: 'Bearer ' + token } : {}) } });
    let data = {};
    try { data = await res.json(); } catch { /* not JSON */ }
    if (res.status === 401 && me) logout('Session expired. Enter your user name again.');
    if (!res.ok) throw new Error(data.error || 'Request failed (' + res.status + ')');
    return data;
  }

  function loginMsg(text, kind) {
    const el = $('#loginMsg');
    el.textContent = text || ''; el.className = 'loginmsg' + (kind ? ' ' + kind : '');
  }

  $('#loginForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    if (me && token) return;
    const username = $('#username').value.trim();
    if (!username) return loginMsg('Enter a user name.', 'err');
    $('#loginBtn').disabled = true; loginMsg('Checking...');
    try {
      const d = await api('/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username }) });
      token = d.token; me = d.username;
      localStorage.setItem('cs_token', token); localStorage.setItem('cs_user', me);
      await enterChat();
    } catch (err) {
      loginMsg(err.message === 'Failed to fetch' ? 'Cannot reach the server.' : err.message, 'err');
    } finally { $('#loginBtn').disabled = false; }
  });
  $('#logoutBtn').addEventListener('click', () => logout('Logged out.'));

  function setLocked(locked) {
    $('#mbLocked').hidden = !locked;
    $('#chatSelect').disabled = locked;
    $('#msgInput').disabled = locked; $('#sendBtn').disabled = locked; $('#attachBtn').disabled = locked;
  }

  function logout(msg) {
    if (socket) { socket.disconnect(); socket = null; }
    token = null; me = null; users = []; online = new Set(); current = 'general';
    Object.keys(unread).forEach((k) => delete unread[k]);
    localStorage.removeItem('cs_token'); localStorage.removeItem('cs_user');
    seen.clear(); $('#mbMsgs').textContent = '';
    $('#username').disabled = false; $('#username').value = '';
    $('#loginBtn').hidden = false; $('#logoutBtn').hidden = true;
    loginMsg(msg || '', msg && msg.startsWith('Session') ? 'err' : '');
    setBarHidden(false);
    buildChooser(); setLocked(true);
  }

  async function enterChat() {
    $('#username').value = me; $('#username').disabled = true;
    $('#loginBtn').hidden = true; $('#logoutBtn').hidden = false;
    loginMsg('Logged in as ' + me, 'ok');
    if (UI.hideAfterLogin) setBarHidden(true);
    setLocked(false);
    try { users = await api('/api/users'); } catch (err) { users = []; setStatus(err.message, true); }
    buildChooser();
    connectSocket();
    await selectConv('general');
  }

  /* ================= chooser (select + tap chips) ================= */
  const label = (k) => (k === 'general' ? 'General' : k + (online.has(k) ? '  (online)' : ''));

  function buildChooser() {
    const sel = $('#chatSelect');
    sel.textContent = '';
    ['general', ...users].forEach((k) => {
      const o = document.createElement('option'); o.value = k; o.textContent = label(k); sel.appendChild(o);
    });
    sel.value = current;
    renderChips();
  }

  function refreshLabels() {
    $$('#chatSelect option').forEach((o) => (o.textContent = label(o.value)));
    renderChips();
  }

  function renderChips() {
    const wrap = $('#chips');
    wrap.textContent = '';
    if (!me) return;
    ['general', ...users].forEach((k) => {
      const b = document.createElement('button');
      b.type = 'button'; b.className = 'chip' + (k === current ? ' on' : '');
      if (k !== 'general') { const d = document.createElement('i'); d.className = 'od' + (online.has(k) ? ' on' : ''); b.appendChild(d); }
      b.appendChild(document.createTextNode(k === 'general' ? 'General' : k));
      if (unread[k] > 0) { const u = document.createElement('span'); u.className = 'un'; u.textContent = unread[k]; b.appendChild(u); }
      b.addEventListener('click', () => selectConv(k));
      wrap.appendChild(b);
    });
  }
  $('#chatSelect').addEventListener('change', (e) => selectConv(e.target.value));

  async function selectConv(key) {
    if (!me) return;
    current = key; unread[key] = 0;
    $('#chatSelect').value = key;
    renderChips();
    const my = ++reqId;
    $('#mbMsgs').textContent = ''; seen.clear();
    $('#msgInput').placeholder = key === 'general' ? 'Message everyone...' : 'Message ' + key + '...';
    try {
      const msgs = await api(key === 'general' ? '/api/messages' : '/api/dm/' + encodeURIComponent(key));
      if (my !== reqId) return;           // user already switched to another chat
      if (!msgs.length) {
        const e = document.createElement('div'); e.className = 'empty';
        e.textContent = key === 'general' ? 'No messages yet. Say hello.' : 'No messages with ' + key + ' yet.';
        e.id = 'emptyNote'; $('#mbMsgs').appendChild(e);
      }
      msgs.forEach(addMessage);
      scrollDown();
    } catch (err) { if (my === reqId) setStatus(err.message, true); }
  }

  /* ================= realtime ================= */
  function connectSocket() {
    if (socket) socket.disconnect();
    socket = io({ auth: { token }, reconnectionDelayMax: 5000 });
    socket.on('connect', () => setStatus(''));
    socket.on('disconnect', () => setStatus('Connection lost. Reconnecting...', true));
    socket.on('connect_error', (err) => {
      if (err.message === 'unauthorized') logout('Session expired. Enter your user name again.');
      else setStatus('Reconnecting...', true);
    });
    socket.on('online', (names) => { online = new Set(names); refreshLabels(); });
    socket.on('message', (m) => {                       // general chat
      if (current === 'general') addMessage(m);
      else { unread.general = (unread.general || 0) + 1; renderChips(); }
    });
    socket.on('pmessage', (m) => {                      // personal chat
      const other = m.sender === me ? m.to : m.sender;
      if (!users.includes(other)) { users.push(other); users.sort(); buildChooser(); }
      if (current === other) addMessage(m);
      else if (m.sender !== me) { unread[other] = (unread[other] || 0) + 1; renderChips(); }
    });
  }

  /* ================= rendering messages ================= */
  const fmtSize = (b) => (b > 1048576 ? (b / 1048576).toFixed(1) + ' MB' : Math.max(1, Math.round(b / 1024)) + ' KB');
  function scrollDown() { const b = $('#mbMsgs'); requestAnimationFrame(() => (b.scrollTop = b.scrollHeight)); }

  function dlButton(id, name, text) {
    const b = document.createElement('button');
    b.type = 'button'; b.className = 'dl';
    b.title = 'Download ' + (name || 'file'); b.setAttribute('aria-label', b.title);
    b.textContent = text ? '⬇ ' + text : '⬇';
    b.addEventListener('click', (e) => { e.preventDefault(); e.stopPropagation(); downloadFile(id, name); });
    return b;
  }

  function fileCard(f, icon, id) {
    const row = document.createElement('div'); row.className = 'filerow';
    const a = document.createElement('a');
    a.className = 'filecard'; a.href = f.url; a.target = '_blank'; a.rel = 'noopener noreferrer';
    const ic = document.createElement('div'); ic.textContent = icon;
    const sp = document.createElement('span'); sp.textContent = f.name || 'file';
    const sm = document.createElement('small'); sm.textContent = (f.kind === 'pdf' ? 'PDF' : 'File') + (f.size ? ' - ' + fmtSize(f.size) : '');
    sp.appendChild(sm); a.append(ic, sp);
    row.append(a, dlButton(id, f.name));
    return row;
  }

  function addMessage(m) {
    if (!m || seen.has(m._id)) return;
    seen.add(m._id);
    const note = $('#emptyNote'); if (note) note.remove();
    const box = $('#mbMsgs');
    const nearBottom = box.scrollHeight - box.scrollTop - box.clientHeight < 80;

    const el = document.createElement('div');
    el.className = 'bmsg' + (m.sender === me ? ' mine' : '');
    const meta = document.createElement('div'); meta.className = 'meta';
    if (current === 'general') { const who = document.createElement('b'); who.textContent = m.sender; meta.appendChild(who); }
    const when = document.createElement('span');
    when.textContent = new Date(m.createdAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    meta.appendChild(when); el.appendChild(meta);

    if (m.file) {
      if (m.file.kind === 'image') {
        const a = document.createElement('a'); a.href = m.file.url; a.target = '_blank'; a.rel = 'noopener noreferrer';
        const img = document.createElement('img'); img.src = m.file.url; img.alt = m.file.name || 'image'; img.loading = 'lazy';
        img.addEventListener('load', () => { if (nearBottom) scrollDown(); });
        a.appendChild(img); el.appendChild(a);
        el.appendChild(dlButton(m._id, m.file.name, 'Download'));
      } else {
        el.appendChild(fileCard(m.file, m.file.kind === 'pdf' ? '📄' : '📁', m._id));
      }
    }
    if (m.text) { const t = document.createElement('div'); t.className = 'txt'; t.textContent = m.text; el.appendChild(t); }

    let lastTap = 0;                       // double tap / double click = copy
    el.addEventListener('click', (e) => {
      if (e.target.closest('a,button')) return;
      const now = Date.now();
      if (now - lastTap < 350) { lastTap = 0; copyMessage(m, el); } else lastTap = now;
    });

    box.appendChild(el);
    if (nearBottom || m.sender === me) scrollDown();
  }

  /* ================= sending ================= */
  $('#composer').addEventListener('submit', (e) => {
    e.preventDefault();
    const input = $('#msgInput');
    const text = input.value.trim();
    if (!text || !socket) return;
    const ev = current === 'general' ? 'message' : 'dm';
    const payload = current === 'general' ? { text } : { to: current, text };
    socket.timeout(8000).emit(ev, payload, (err, res) => {
      if (err) return setStatus('No response from the server. Message may not have been sent.', true);
      if (res && res.error) setStatus(res.error, true);
    });
    input.value = '';
  });

  $('#attachBtn').addEventListener('click', () => $('#fileInput').click());
  $('#fileInput').addEventListener('change', async () => {
    const input = $('#fileInput');
    const f = input.files[0];
    input.value = '';
    if (!f) return;
    if (f.size > MAX_MB * 1024 * 1024) return setStatus(`"${f.name}" is larger than ${MAX_MB} MB.`, true);
    const fd = new FormData();
    fd.append('text', $('#msgInput').value.trim());
    fd.append('to', current === 'general' ? '' : current);
    fd.append('file', f);
    $('#attachBtn').disabled = true;
    setStatus('Uploading ' + f.name + '...');
    try {
      await api('/api/upload', { method: 'POST', body: fd });
      $('#msgInput').value = ''; setStatus('Uploaded.');
    } catch (err) {
      setStatus(err.message === 'Failed to fetch' ? 'Upload failed. Cannot reach the server.' : err.message, true);
    } finally { $('#attachBtn').disabled = !me; }
  });

  /* ================= copy + download ================= */
  async function copyText(text) {
    try { await navigator.clipboard.writeText(text); return true; }
    catch {
      const ta = document.createElement('textarea');
      ta.value = text; ta.style.cssText = 'position:fixed;opacity:0';
      document.body.appendChild(ta); ta.select();
      let ok = false;
      try { ok = document.execCommand('copy'); } catch { ok = false; }
      ta.remove(); return ok;
    }
  }
  async function copyMessage(m, el) {
    const text = m.text || (m.file ? m.file.url : '');
    if (!text) return;
    if (await copyText(text)) {
      el.classList.add('copied'); setTimeout(() => el.classList.remove('copied'), 600);
      toast(m.text ? 'Message copied' : 'File link copied');
    } else toast('Could not copy. Your browser blocked it.', true);
  }
  async function downloadFile(id, name) {
    toast('Downloading ' + (name || 'file') + '...');
    try {
      const res = await fetch('/api/download/' + id, { headers: { Authorization: 'Bearer ' + token } });
      if (!res.ok) {
        let msg = 'Download failed.';
        try { msg = (await res.json()).error || msg; } catch { /* not JSON */ }
        throw new Error(msg);
      }
      const url = URL.createObjectURL(await res.blob());
      const a = document.createElement('a'); a.href = url; a.download = name || 'download';
      document.body.appendChild(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 5000);
      toast('Downloaded ' + (name || 'file'));
    } catch (err) { toast(err.message === 'Failed to fetch' ? 'Download failed. Cannot reach the server.' : err.message, true); }
  }

  /* ================= eye toggle + green dot ================= */
  const EYE = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M1 12s4-7 11-7 11 7 11 7-4 7-11 7S1 12 1 12z"/><circle cx="12" cy="12" r="3"/></svg>';
  const EYE_OFF = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M17.94 17.94A10.9 10.9 0 0 1 12 19c-7 0-11-7-11-7a19.8 19.8 0 0 1 5.06-5.94M9.9 4.24A10.9 10.9 0 0 1 12 4c7 0 11 7 11 7a19.9 19.9 0 0 1-3.17 4.19M14.12 14.12A3 3 0 1 1 9.88 9.88"/><path d="M1 1l22 22"/></svg>';
  function setEye(show) {
    $('#username').type = show ? 'text' : 'password';
    const b = $('#eyeBtn'); b.innerHTML = show ? EYE_OFF : EYE;
    const l = show ? 'Hide user name' : 'Show user name'; b.title = l; b.setAttribute('aria-label', l);
  }
  $('#eyeBtn').addEventListener('click', () => setEye($('#username').type === 'password'));
  setEye(false);

  function setBarHidden(hide) {
    if (!$('#loginForm') || !$('#dotBtn')) return;
    $('#loginForm').classList.toggle('collapsed', hide);
    $('#dotBtn').setAttribute('aria-expanded', String(!hide));
    $('#dotBtn').title = hide ? 'Show login' : 'Hide login';
    if (UI.rememberState) { try { localStorage.setItem('cs_bar_hidden_br', hide ? '1' : '0'); } catch { /* ignore */ } }
  }
  const barHidden = () => $('#loginForm').classList.contains('collapsed');
  if ($('#dotBtn')) $('#dotBtn').addEventListener('click', () => setBarHidden(!barHidden()));
  document.addEventListener('keydown', (e) => {
    if (UI.hotkeyAlt && e.altKey && !e.ctrlKey && !e.metaKey && e.key.toLowerCase() === UI.hotkeyAlt) { e.preventDefault(); setBarHidden(!barHidden()); }
  });
  (() => {
    let hide = !!token && UI.hiddenOnStart;   // a logged-out visitor always sees the login bar
    if (UI.rememberState) { const v = localStorage.getItem('cs_bar_hidden_br'); if (v !== null && token) hide = v === '1'; }
    setBarHidden(hide);
  })();

  /* ================= boot ================= */
  updateGutter();
  setLocked(true);
  buildChooser();
  (async () => {
    if (!token) return;
    try { const r = await api('/api/me'); me = r.username; await enterChat(); }
    catch { token = null; me = null; localStorage.removeItem('cs_token'); localStorage.removeItem('cs_user'); setBarHidden(false); }
  })();

  // logged out in another tab -> log out here too (keeps both pages in step)
  window.addEventListener('storage', (e) => {
    if (e.key === 'cs_token' && !e.newValue && me) logout('Logged out in another tab.');
  });
})();
