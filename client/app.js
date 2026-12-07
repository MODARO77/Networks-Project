/**
 * Mobile Chat UI Controller & Distinct Chat-Log Store
 * Owner: Member 3 (Client UI & Live Dashboard Lead)
 *
 * Maintains strictly separated chat logs keyed by:
 *   - Direct chat: `direct:<otherUsername>`
 *   - Group chat:  `group:<groupId>`
 * so 1-to-1 and group conversations never mix.
 */

const state = {
  username: null,
  activeChatKey: null, // e.g. "direct:sara" or "group:team1"
  logsByChat: new Map(),
};

const authSection = document.getElementById('authSection');
const chatSection = document.getElementById('chatSection');
const connStatus = document.getElementById('connStatus');
const authFeedback = document.getElementById('authFeedback');
const protocolSelect = document.getElementById('protocolSelect');

const client = new window.ChatNetworkClient({
  onStatusChange(status) {
    connStatus.textContent = status === 'online' ? 'Online' : 'Reconnecting...';
    connStatus.className = `badge ${status === 'online' ? 'online' : 'offline'}`;
  },
  onMessage(msg) {
    if (msg.type !== 'MSG' && msg.type !== 'GROUP_MSG') return;
    const chatKey =
      msg.chatType === 'group'
        ? `group:${msg.to}`
        : `direct:${msg.from === state.username ? msg.to : msg.from}`;

    if (!state.logsByChat.has(chatKey)) state.logsByChat.set(chatKey, []);
    state.logsByChat.get(chatKey).push(msg);

    if (state.activeChatKey === chatKey) {
      renderMessages();
    }
  },
});

function renderMessages() {
  const container = document.getElementById('messageLog');
  container.innerHTML = '';
  const items = state.logsByChat.get(state.activeChatKey) || [];
  for (const m of items) {
    const div = document.createElement('div');
    div.className = `msg ${m.from === state.username ? 'mine' : ''}`;
    // Use textContent (never innerHTML) so special chars (<, >, quotes, \n, \t, Arabic) render verbatim
    div.textContent = `${m.from}: ${m.body}`;
    container.appendChild(div);
  }
  container.scrollTop = container.scrollHeight;
}

async function handleAuth(endpoint) {
  const username = document.getElementById('usernameInput').value.trim();
  const password = document.getElementById('passwordInput').value;
  authFeedback.textContent = '';

  const res = await fetch(endpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username, password }),
  });
  const data = await res.json();
  if (!data.ok) {
    authFeedback.textContent = data.error || 'Authentication failed';
    return;
  }

  state.username = data.username;
  authSection.classList.add('hidden');
  chatSection.classList.remove('hidden');
  client.connect({ username: state.username, protocol: protocolSelect.value });
  // TODO (Member 3 & Member 4): Load full chat history from GET /api/history and groups from GET /api/groups
}

document.getElementById('loginBtn').addEventListener('click', () => handleAuth('/api/login'));
document.getElementById('registerBtn').addEventListener('click', () => handleAuth('/api/register'));

document.getElementById('composerForm').addEventListener('submit', (e) => {
  e.preventDefault();
  const input = document.getElementById('messageInput');
  const body = input.value;
  if (!body || !state.activeChatKey) return;
  const [chatType, to] = state.activeChatKey.split(':');
  client.sendMessage({ chatType, to, body });
  input.value = '';
});
