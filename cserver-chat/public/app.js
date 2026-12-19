(() => {
  const $ = (s) => document.querySelector(s);
  const $$ = (s) => [...document.querySelectorAll(s)];
  const MAX_MB = 10;

  /* ---- CUSTOMIZE: behaviour of the green dot ---- */
  const UI = {
    hiddenOnStart: false,    // true = login bar starts hidden (only the dot shows)
    rememberState: true,     // true = remember hidden/shown after refresh
    hideAfterLogin: false,   // true = bar hides itself right after a successful login
    hotkeyAlt: 'h',          // Alt + this key also toggles the bar. Use null to turn off
  };

  let token = localStorage.getItem('cs_token');
  let me = localStorage.getItem('cs_user');
  let socket = null;
  const seen = new Set();
  let activeTab = 'history';
  let activeSub = 'chat';

  /* ================= left side: script screen (cosmetic) ================= */
  const code = $('#code'), gutter = $('#gutter');
  function updateGutter() {
    const n = code.value.split('\n').length;
    gutter.textContent = Array.from({ length: n }, (_, i) => i + 1).join('\n');
    gutter.scrollTop = code.scrollTop;
  }
  code.addEventListener('input', updateGutter);
  code.addEventListener('scroll', () => (gutter.scrollTop = code.scrollTop));
  code.addEventListener('keydown', (e) => {
    if (e.key === 'Tab') {
      e.preventDefault();
      const s = code.selectionStart;
      code.setRangeText('  ', s, code.selectionEnd, 'end');
      updateGutter();
    }
    if ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key === 'Enter') runScript();
  });

  let history = [];
  try { history = JSON.parse(localStorage.getItem('cs_hist') || '[]'); } catch { history = []; }

  function renderHistory() {
    const list = $('#histList');
    list.textContent = '';
    history.forEach((h, i) => {
      const li = document.createElement('li');
      li.innerHTML = '<div class="n"></div><div class="col"><div class="when"></div><div class="snip"></div></div>';
      li.querySelector('.n').textContent = i + 1;
      li.querySelector('.when').textContent = h.when + ' ';
      const tag = document.createElement('span'); tag.className = 'tag'; tag.textContent = h.lines + ' lines';
      li.querySelector('.when').appendChild(tag);
      li.querySelector('.snip').textContent = h.code.replace(/\s+/g, ' ').slice(0, 120);
      li.addEventListener('click', () => { code.value = h.code; updateGutter(); });
      list.appendChild(li);
    });
    $('#histCount').textContent = $('#histCount2').textContent = history.length;
    $('#histEmpty').hidden = history.length > 0;
  }

  function runScript() {
    const src = code.value;
    const now = new Date();
    const stamp = now.toISOString().slice(0, 10) + ' ' + now.toTimeString().slice(0, 8);
    if (src.trim()) {
      history = [{ when: stamp, lines: src.split('\n').length, code: src }, ...history.filter((h) => h.code !== src)].slice(0, 20);
      try { localStorage.setItem('cs_hist', JSON.stringify(history)); } catch { /* storage full */ }
    }
    $('#outputBox').textContent = `*** Script: executed in scope "${$('#scope').value}" at ${stamp}\n*** (demo screen - scripts are not run)`;
    renderHistory();
    switchTab('output');
  }
  $('#runBtn').addEventListener('click', runScript);

  /* ================= sidebar tabs ================= */
  function switchTab(name) {
    activeTab = name;
    $$('.tab').forEach((t) => t.classList.toggle('active', t.dataset.tab === name));
    $$('.pane').forEach((p) => p.classList.toggle('active', p.id === 'pane-' + name));
    if (name === 'cserver') { $('#unreadDot').hidden = true; if (me) scrollDown(); }
  }
  $$('.tab').forEach((t) => t.addEventListener('click', () => switchTab(t.dataset.tab)));

  $('#modeTabs').addEventListener('click', () => { $('#side').classList.remove('stacked'); $('#modeTabs').classList.add('on'); $('#modeStacked').classList.remove('on'); });
  $('#modeStacked').addEventListener('click', () => { $('#side').classList.add('stacked'); $('#modeStacked').classList.add('on'); $('#modeTabs').classList.remove('on'); });

  function switchSub(name) {
    activeSub = name;
    $$('.sub').forEach((s) => s.classList.toggle('active', s.dataset.sub === name));
    const unlocked = !!me;
    $('#locked').hidden = unlocked;
    $('#chatView').hidden = !(unlocked && name === 'chat');
    $('#imagesView').hidden = !(unlocked && name === 'images');
    $('#pdfsView').hidden = !(unlocked && name === 'pdfs');
    if (unlocked && name === 'images') loadGallery('image');
    if (unlocked && name === 'pdfs') loadGallery('pdf');
    if (unlocked && name === 'chat') scrollDown();
  }
  $$('.sub').forEach((s) => s.addEventListener('click', () => switchSub(s.dataset.sub)));

  /* ================= login ================= */
  function loginMsg(text, kind) {
    const el = $('#loginMsg');
    el.textContent = text || '';
    el.className = 'loginmsg' + (kind ? ' ' + kind : '');
  }

  async function api(path, opts = {}) {
    const res = await fetch(path, {
      ...opts,
      headers: { ...(opts.headers || {}), ...(token ? { Authorization: 'Bearer ' + token } : {}) },
    });
    let data = {};
    try { data = await res.json(); } catch { /* non-JSON */ }
    if (res.status === 401 && me) { logout('Session expired. Enter your user name again.'); }
    if (!res.ok) throw new Error(data.error || 'Request failed (' + res.status + ')');
    return data;
  }

  $('#loginForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    if (me && token) return;
    const username = $('#username').value.trim();
    if (!username) return loginMsg('Enter a user name.', 'err');
    $('#loginBtn').disabled = true;
    loginMsg('Checking...');
    try {
      const data = await api('/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username }) });
      token = data.token; me = data.username;
      localStorage.setItem('cs_token', token);
      localStorage.setItem('cs_user', me);
      await enterChat();
    } catch (err) {
      loginMsg(err.message === 'Failed to fetch' ? 'Cannot reach the server.' : err.message, 'err');
    } finally {
      $('#loginBtn').disabled = false;
    }
  });

  $('#logoutBtn').addEventListener('click', () => logout('Logged out.'));

  function logout(msg) {
    if (socket) { socket.disconnect(); socket = null; }
    token = null; me = null;
    localStorage.removeItem('cs_token'); localStorage.removeItem('cs_user');
    seen.clear(); $('#messages').textContent = '';
    $('#username').disabled = false; $('#username').value = '';
    $('#loginBtn').hidden = false; $('#logoutBtn').hidden = true; $('#onlineBtn').hidden = true; $('#onlineList').hidden = true;
    loginMsg(msg || '', msg && msg.startsWith('Session') ? 'err' : '');
    setBarHidden(false);
    switchSub(activeSub);
  }

  async function enterChat() {
    $('#username').value = me; $('#username').disabled = true;
    $('#loginBtn').hidden = true; $('#logoutBtn').hidden = false;
    loginMsg('Logged in as ' + me, 'ok');
    if (UI.hideAfterLogin) setBarHidden(true);
    $('#onlineBtn').hidden = false;
    switchTab('cserver');
    switchSub('chat');
    try {
      const msgs = await api('/api/messages');
      $('#messages').textContent = ''; seen.clear();
      msgs.forEach(addMessage);
      scrollDown();
    } catch (err) { setStatus(err.message, true); }
    connectSocket();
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
    socket.on('message', (m) => {
      addMessage(m);
      if (activeTab !== 'cserver' && m.sender !== me) $('#unreadDot').hidden = false;
      if (m.file && activeSub === 'images' && m.file.kind === 'image') loadGallery('image');
      if (m.file && activeSub === 'pdfs' && m.file.kind === 'pdf') loadGallery('pdf');
    });
    socket.on('online', (names) => {
      $('#onlineCount').textContent = names.length;
      $('#onlineList').textContent = 'Online: ' + names.join(', ');
    });
  }
  $('#onlineBtn').addEventListener('click', () => { const l = $('#onlineList'); l.hidden = !l.hidden; });

  /* ================= messages ================= */
  function fmtSize(b) { return b > 1048576 ? (b / 1048576).toFixed(1) + ' MB' : Math.max(1, Math.round(b / 1024)) + ' KB'; }

  function dlButton(id, name, label) {
    const b = document.createElement('button');
    b.type = 'button'; b.className = 'dl';
    b.title = 'Download ' + (name || 'file'); b.setAttribute('aria-label', b.title);
    b.textContent = label ? '⬇ ' + label : '⬇';
    b.addEventListener('click', (e) => { e.preventDefault(); e.stopPropagation(); downloadFile(id, name); });
    return b;
  }

  function fileCard(f, icon, id) {
    const row = document.createElement('div'); row.className = 'filerow';
    const a = document.createElement('a');
    a.className = 'filecard'; a.href = f.url; a.target = '_blank'; a.rel = 'noopener noreferrer';
    const ic = document.createElement('div'); ic.textContent = icon;
    const sp = document.createElement('span');
    sp.textContent = f.name || 'file';
    const sm = document.createElement('small'); sm.textContent = (f.kind === 'pdf' ? 'PDF' : 'File') + (f.size ? ' - ' + fmtSize(f.size) : '');
    sp.appendChild(sm);
    a.append(ic, sp);
    row.append(a, dlButton(id, f.name));
    return row;
  }

  function addMessage(m) {
    if (!m || seen.has(m._id)) return;
    seen.add(m._id);
    const box = $('#messages');
    const nearBottom = box.scrollHeight - box.scrollTop - box.clientHeight < 80;

    const el = document.createElement('div');
    el.className = 'msg' + (m.sender === me ? ' mine' : '');
    const meta = document.createElement('div'); meta.className = 'meta';
    const who = document.createElement('b'); who.textContent = m.sender;
    const when = document.createElement('span');
    when.textContent = new Date(m.createdAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    meta.append(who, when);
    el.appendChild(meta);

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

    let lastTap = 0;
    el.addEventListener('click', (e) => {
      if (e.target.closest('a,button')) return;
      const now = Date.now();
      if (now - lastTap < 350) { lastTap = 0; copyMessage(m, el); } else lastTap = now;
    });

    box.appendChild(el);
    if (nearBottom || m.sender === me) scrollDown();
  }

  function scrollDown() { const b = $('#messages'); requestAnimationFrame(() => (b.scrollTop = b.scrollHeight)); }

  let statusTimer;
  function setStatus(text, isErr) {
    const s = $('#status');
    s.textContent = text || ''; s.className = 'status' + (isErr ? ' err' : '');
    clearTimeout(statusTimer);
    if (text && !text.includes('Reconnecting') && !text.includes('lost')) statusTimer = setTimeout(() => (s.textContent = ''), 5000);
  }

  $('#composer').addEventListener('submit', (e) => {
    e.preventDefault();
    const input = $('#msgInput');
    const text = input.value.trim();
    if (!text || !socket) return;
    socket.timeout(8000).emit('message', { text }, (err, res) => {
      if (err) return setStatus('No response from the server. Message may not have been sent.', true);
      if (res && res.error) setStatus(res.error, true);
    });
    input.value = '';
  });

  /* ================= file upload ================= */
  $('#attachBtn').addEventListener('click', () => $('#fileInput').click());
  $('#fileInput').addEventListener('change', async () => {
    const input = $('#fileInput');
    const f = input.files[0];
    input.value = '';
    if (!f) return;
    if (f.size > MAX_MB * 1024 * 1024) return setStatus(`"${f.name}" is larger than ${MAX_MB} MB.`, true);

    const fd = new FormData();
    fd.append('text', $('#msgInput').value.trim());
    fd.append('file', f);
    $('#attachBtn').disabled = true;
    setStatus('Uploading ' + f.name + '...');
    try {
      await api('/api/upload', { method: 'POST', body: fd });
      $('#msgInput').value = '';
      setStatus('Uploaded.');
    } catch (err) {
      setStatus(err.message === 'Failed to fetch' ? 'Upload failed. Cannot reach the server.' : err.message, true);
    } finally {
      $('#attachBtn').disabled = false;
    }
  });

  /* ================= images / pdf gallery ================= */
  async function loadGallery(kind) {
    const target = kind === 'image' ? $('#imagesView') : $('#pdfsView');
    try {
      const items = await api('/api/files?kind=' + kind);
      target.textContent = '';
      if (!items.length) {
        const e = document.createElement('div'); e.className = 'empty';
        e.textContent = kind === 'image' ? 'No images shared yet. Attach one in Chat.' : 'No PDFs shared yet. Attach one in Chat.';
        target.appendChild(e); return;
      }
      items.forEach((m) => {
        if (kind === 'image') {
          const tile = document.createElement('div'); tile.className = 'tile';
          const a = document.createElement('a'); a.href = m.file.url; a.target = '_blank'; a.rel = 'noopener noreferrer';
          const img = document.createElement('img'); img.src = m.file.url; img.alt = m.file.name || 'image'; img.loading = 'lazy';
          const sp = document.createElement('span'); sp.textContent = m.sender;
          a.appendChild(img);
          tile.append(a, sp, dlButton(m._id, m.file.name));
          target.appendChild(tile);
        } else {
          const c = fileCard(m.file, '📄', m._id);
          c.querySelector('small').textContent += ' - from ' + m.sender;
          target.appendChild(c);
        }
      });
    } catch (err) {
      target.textContent = '';
      const e = document.createElement('div'); e.className = 'empty'; e.textContent = err.message;
      target.appendChild(e);
    }
  }

  /* ================= eye toggle (show / hide user name) ================= */
  const EYE = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M1 12s4-7 11-7 11 7 11 7-4 7-11 7S1 12 1 12z"/><circle cx="12" cy="12" r="3"/></svg>';
  const EYE_OFF = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M17.94 17.94A10.9 10.9 0 0 1 12 19c-7 0-11-7-11-7a19.8 19.8 0 0 1 5.06-5.94M9.9 4.24A10.9 10.9 0 0 1 12 4c7 0 11 7 11 7a19.9 19.9 0 0 1-3.17 4.19M14.12 14.12A3 3 0 1 1 9.88 9.88"/><path d="M1 1l22 22"/></svg>';
  function setEye(show) {
    const input = $('#username'), b = $('#eyeBtn');
    input.type = show ? 'text' : 'password';
    b.innerHTML = show ? EYE_OFF : EYE;
    const label = show ? 'Hide user name' : 'Show user name';
    b.title = label; b.setAttribute('aria-label', label);
  }
  $('#eyeBtn').addEventListener('click', () => setEye($('#username').type === 'password'));
  setEye(false);

  /* ================= green dot: hide / show login bar ================= */
  function setBarHidden(hide) {
    if (!$('#loginForm') || !$('#dotBtn')) return;
    $('#loginForm').classList.toggle('collapsed', hide);
    $('#dotBtn').setAttribute('aria-expanded', String(!hide));
    $('#dotBtn').title = hide ? 'Show login' : 'Hide login';
    if (UI.rememberState) { try { localStorage.setItem('cs_bar_hidden_home', hide ? '1' : '0'); } catch { /* ignore */ } }
  }
  const barHidden = () => $('#loginForm').classList.contains('collapsed');
  if ($('#dotBtn')) $('#dotBtn').addEventListener('click', () => setBarHidden(!barHidden()));
  document.addEventListener('keydown', (e) => {
    if (UI.hotkeyAlt && e.altKey && !e.ctrlKey && !e.metaKey && e.key.toLowerCase() === UI.hotkeyAlt) {
      e.preventDefault(); setBarHidden(!barHidden());
    }
  });
  (() => {
    let hide = !!token && UI.hiddenOnStart;   // a logged-out visitor always sees the login bar
    if (UI.rememberState) { const v = localStorage.getItem('cs_bar_hidden_home'); if (v !== null && token) hide = v === '1'; }
    setBarHidden(hide);
  })();

  /* ================= toast, copy, download ================= */
  let toastTimer;
  function toast(text, isErr) {
    const t = $('#toast');
    t.textContent = text; t.className = 'toast' + (isErr ? ' err' : ''); t.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => (t.hidden = true), 2200);
  }

  async function copyText(text) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      const ta = document.createElement('textarea');
      ta.value = text; ta.style.position = 'fixed'; ta.style.opacity = '0';
      document.body.appendChild(ta); ta.select();
      let ok = false;
      try { ok = document.execCommand('copy'); } catch { ok = false; }
      ta.remove();
      return ok;
    }
  }

  async function copyMessage(m, el) {
    const text = m.text || (m.file ? m.file.url : '');
    if (!text) return;
    const ok = await copyText(text);
    if (ok) {
      el.classList.add('copied');
      setTimeout(() => el.classList.remove('copied'), 600);
      toast(m.text ? 'Message copied' : 'File link copied');
    } else {
      toast('Could not copy. Your browser blocked it.', true);
    }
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
      const a = document.createElement('a');
      a.href = url; a.download = name || 'download';
      document.body.appendChild(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 5000);
      toast('Downloaded ' + (name || 'file'));
    } catch (err) {
      toast(err.message === 'Failed to fetch' ? 'Download failed. Cannot reach the server.' : err.message, true);
    }
  }

  /* ================= boot ================= */
  updateGutter();
  renderHistory();
  (async () => {
    if (!token) return;
    try {
      const r = await api('/api/me');
      me = r.username;
      await enterChat();
    } catch {
      token = null; me = null;
      localStorage.removeItem('cs_token'); localStorage.removeItem('cs_user');
      setBarHidden(false);
    }
  })();

  // logged out in another tab -> log out here too (keeps both pages in step)
  window.addEventListener('storage', (e) => {
    if (e.key === 'cs_token' && !e.newValue && me) logout('Logged out in another tab.');
  });
})();
