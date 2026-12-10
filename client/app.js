// client/app.js  [Member 3]
// UI state, separate chat logs per chat, client-side dedup.
(() => {
  const $ = (s) => document.querySelector(s);
  const S = { me: null, token: null, chats: new Map(), byId: new Map(), current: null, net: null, n: 0 };

  // ---------- chat model ----------
  // One log per chat: direct chats are keyed by the other user's name,
  // group chats by "g:<groupId>". A message can only ever land in one log.
  function keyOf(m) {
    if (m.chatType === 'group') return 'g:' + m.to;
    return m.from === S.me ? m.to : m.from;
  }
  function getChat(key, title) {
    let c = S.chats.get(key);
    if (!c) {
      const group = key.startsWith('g:');
      c = { key, group, title: title || (group ? 'Group ' + key.slice(2) : key), msgs: [], unread: 0 };
      S.chats.set(key, c);
    } else if (title) c.title = title;
    return c;
  }
  const time = (m) => m.serverTs || m.clientTs || 0;

  function addMessage(m, status, silent = false) {
    const dup = S.byId.get(m.msgId);               // dedup: same msgId is never shown twice
    if (dup) {
      if (m.seq != null) dup.seq = m.seq;
      if (m.serverTs) dup.serverTs = m.serverTs;
      if (m.groupName) getChat(keyOf(dup), m.groupName);
      if (status) dup.status = status;
      else if (dup.status === 'pending' && m.seq != null) dup.status = 'sent';
      return render();
    }
    const x = { ...m, status: status || (m.from === S.me ? 'sent' : 'recv') };
    S.byId.set(x.msgId, x);
    const c = getChat(keyOf(x), x.groupName);
    c.msgs.push(x);
    c.msgs.sort((a, b) => time(a) - time(b));
    if (!silent && x.from !== S.me && S.current !== c.key) c.unread++;
    render();
  }

  function onAck(a) {
    const m = S.byId.get(a.msgId);
    if (!m) return;
    m.status = 'sent';
    if (a.seq != null) m.seq = a.seq;
    if (a.serverTs) m.serverTs = a.serverTs;
    render();
  }

  function sendBody(body) {
    const c = S.chats.get(S.current);
    if (!c || !body.trim()) return;
    const m = {
      type: c.group ? 'GROUP_MSG' : 'MSG',
      msgId: `${S.me}-${Date.now()}-${++S.n}`,
      chatType: c.group ? 'group' : 'direct',
      from: S.me,
      to: c.group ? c.key.slice(2) : c.key,
      body,                                       // sent verbatim, JSON.stringify handles escaping
      clientTs: Date.now(),
    };
    addMessage(m, 'pending');
    S.net.send(m);
  }

  // ---------- rendering ----------
  function show(id) {
    for (const s of ['auth', 'list', 'chat']) $('#' + s).hidden = s !== id;
    $('#back').hidden = id !== 'chat';
    $('#burst').hidden = id !== 'chat';
    $('#title').textContent = id === 'chat' ? S.chats.get(S.current).title : id === 'list' ? 'Chats' : 'Messenger';
  }

  function render() {
    renderList();
    if (S.current && !$('#chat').hidden) renderChat();
  }

  function renderList() {
    const ul = $('#chatlist');
    ul.textContent = '';
    const chats = [...S.chats.values()].sort((a, b) => time(b.msgs.at(-1) || {}) - time(a.msgs.at(-1) || {}));
    if (!chats.length) {
      const li = document.createElement('li');
      li.className = 'empty';
      li.textContent = 'No chats yet. Tap New chat to start one.';
      ul.append(li);
      return;
    }
    for (const c of chats) {
      const li = document.createElement('li');
      const txt = document.createElement('div'); txt.className = 'txt';
      const name = document.createElement('div'); name.className = 'name'; name.textContent = c.title;
      const last = document.createElement('div'); last.className = 'last';
      last.textContent = (c.msgs.at(-1)?.body || '').replace(/\s+/g, ' ');
      txt.append(name, last); li.append(txt);
      if (c.unread) { const n = document.createElement('span'); n.className = 'count'; n.textContent = c.unread; li.append(n); }
      li.onclick = () => openChat(c.key);
      ul.append(li);
    }
  }

  function renderChat() {
    const c = S.chats.get(S.current);
    const box = $('#msgs');
    const atBottom = box.scrollHeight - box.scrollTop - box.clientHeight < 80;
    box.textContent = '';
    for (const m of c.msgs) {
      const d = document.createElement('div');
      d.className = 'msg' + (m.from === S.me ? ' mine' : '') + (m.status === 'pending' ? ' pending' : '');
      if (c.group && m.from !== S.me) {
        const w = document.createElement('span'); w.className = 'who'; w.textContent = m.from; d.append(w);
      }
      const body = document.createElement('span'); body.textContent = m.body; d.append(body);  // textContent: no HTML injection
      const meta = document.createElement('span'); meta.className = 'meta';
      meta.textContent = m.status === 'pending' ? 'Sending…' : new Date(time(m)).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
      d.append(meta);
      box.append(d);
    }
    if (atBottom) box.scrollTop = box.scrollHeight;
  }

  function openChat(key) {
    S.current = key;
    S.chats.get(key).unread = 0;
    show('chat');
    renderChat();
    $('#msgs').scrollTop = $('#msgs').scrollHeight;
  }

  // ---------- server calls ----------
  async function api(path, opts = {}) {
    const r = await fetch(path, {
      ...opts,
      headers: { 'Content-Type': 'application/json', ...(S.token ? { Authorization: `Bearer ${S.token}` } : {}) },
    });
    const d = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(d.error || `Request failed (${r.status})`);
    return d;
  }

  async function auth(kind) {
    $('#authErr').textContent = '';
    const username = $('#user').value.trim(), password = $('#pass').value;
    try {
      if (kind === 'register') await api('/api/register', { method: 'POST', body: JSON.stringify({ username, password }) });
      const d = await api('/api/login', { method: 'POST', body: JSON.stringify({ username, password }) });
      localStorage.setItem('session', JSON.stringify({ username: d.username || username, token: d.token }));
      start(d.username || username, d.token);
    } catch (e) { $('#authErr').textContent = e.message; }
  }

  async function loadHistory() {
    try { (await api('/api/groups')).groups.forEach(g => getChat('g:' + g.id, g.name)); } catch {}
    try { (await api('/api/history')).messages.forEach(m => addMessage(m, null, true)); } catch {}
    render();
  }

  // ---------- lifecycle ----------
  async function start(username, token) {
    S.me = username; S.token = token;
    S.chats.clear(); S.byId.clear(); S.current = null;
    show('list');
    $('#mode').value = localStorage.getItem('mode') || 'ws';
    await loadHistory();
    startNet();
  }

  function startNet() {
    if (S.net) S.net.stop();
    S.net = new Network({
      user: S.me, token: S.token, mode: $('#mode').value,
      onMessage: (m) => addMessage(m),
      onAck: onAck,
      onStatus: (s) => {
        const b = $('#badge');
        b.className = 'badge ' + (s === 'live' ? 'live' : s === 'connecting' ? 'connecting' : 'off');
        b.textContent = s === 'live' ? 'Live' : s === 'connecting' ? 'Connecting…' : 'Reconnecting…';
      },
    });
    S.net.start();
  }

  function logout() {
    if (S.net) S.net.stop();
    localStorage.removeItem('session');
    S.token = null; S.me = null;
    $('#pass').value = '';
    $('#badge').className = 'badge off'; $('#badge').textContent = 'Offline';
    show('auth');
  }

  // ---------- events ----------
  $('#authForm').onsubmit = (e) => { e.preventDefault(); auth('login'); };
  $('#regBtn').onclick = () => auth('register');
  $('#logout').onclick = logout;
  $('#back').onclick = () => { S.current = null; show('list'); render(); };
  $('#mode').onchange = () => { localStorage.setItem('mode', $('#mode').value); startNet(); };

  $('#newChat').onclick = () => {
    const name = (prompt('Username to chat with') || '').trim();
    if (!name || name === S.me) return;
    getChat(name); openChat(name);
  };
  $('#newGroup').onclick = async () => {
    const name = (prompt('Group name') || '').trim();
    if (!name) return;
    const members = (prompt('Other members (usernames separated by commas, at least 2)') || '')
      .split(',').map(s => s.trim()).filter(Boolean);
    try {
      const g = await api('/api/groups', { method: 'POST', body: JSON.stringify({ name, members }) });
      getChat('g:' + g.id, name); openChat('g:' + g.id);
    } catch (e) { alert(e.message); }
  };

  const input = $('#input');
  $('#composer').onsubmit = (e) => {
    e.preventDefault();
    const v = input.value;
    if (!v.trim()) return;
    sendBody(v);
    input.value = ''; input.style.height = 'auto'; input.focus();
  };
  input.oninput = () => { input.style.height = 'auto'; input.style.height = Math.min(input.scrollHeight, 120) + 'px'; };
  input.onkeydown = (e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) $('#composer').requestSubmit(); };

  // Test helper for the TA's loss/duplication checks: sends 1..5 as separate messages.
  $('#burst').onclick = () => { for (let i = 1; i <= 5; i++) sendBody(String(i)); };

  // Rejoin automatically if a session exists (no config edits on the phone).
  try {
    const s = JSON.parse(localStorage.getItem('session') || 'null');
    if (s && s.token) start(s.username, s.token); else show('auth');
  } catch { show('auth'); }
})();
