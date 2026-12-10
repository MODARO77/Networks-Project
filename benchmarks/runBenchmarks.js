/**
 * Automated Performance Evaluation Script
 * Owner: Member 2 (Protocols & Benchmarking Lead)
 *
 * Measures, for both protocols: latency, bytes per message and throughput with
 * 1, 2, 4 and 8 clients. All samples are saved to benchmarks/results/.
 *
 * Practice run (starts the server on this computer by itself):
 *   npm run bench
 * Against the running server, from another laptop on the same Wi-Fi:
 *   node benchmarks/runBenchmarks.js --url http://192.168.1.5:3000 --label near
 * It registers accounts named bench_... on that server.
 */

const fs = require('node:fs');
const os = require('node:os');
const net = require('node:net');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { randomUUID } = require('node:crypto');

const SAMPLES = 20;
const RUNS = 10;
const PER_SENDER = 50;
const CLIENT_COUNTS = [1, 2, 4, 8];
const PRACTICE_PORT = 3999;

const args = process.argv.slice(2);
const option = (name, fallback) => {
  const i = args.indexOf(`--${name}`);
  return i === -1 ? fallback : args[i + 1];
};

const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// Runs the real server with a throwaway database, so team data is not touched.
async function startPracticeServer() {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'bench-'));
  const child = spawn(process.execPath, [path.join(__dirname, '..', 'server', 'index.js')], {
    env: { ...process.env, PORT: PRACTICE_PORT, DB_PATH: path.join(folder, 'bench.db') },
    stdio: ['ignore', 'ignore', 'inherit'],
  });
  process.on('exit', () => child.kill());
  const base = `http://127.0.0.1:${PRACTICE_PORT}`;
  for (let attempt = 0; attempt < 50; attempt += 1) {
    await pause(200);
    if (child.exitCode !== null) break;
    try {
      if ((await fetch(`${base}/api/health`)).ok) return base;
    } catch {
      // not listening yet
    }
  }
  throw new Error('The practice server did not start');
}

async function register(base, role) {
  const username = `bench_${role}_${randomUUID().slice(0, 6)}`;
  const res = await fetch(`${base}/api/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username, password: randomUUID() }),
  });
  if (!res.ok) throw new Error(`Could not register a test user (${res.status})`);
  return res.json();
}

const chat = (to) => ({
  type: 'MSG', chatType: 'direct', msgId: randomUUID(), to,
  body: 'benchmark message', clientTs: Date.now(),
});

// Both clients offer: send(), which resolves on ACK, onMessage and close().
function wsClient(base, account) {
  const socket = new WebSocket(`${base.replace('http', 'ws')}/ws`);
  const acks = new Map();
  const client = {
    onMessage: () => {},
    send(message) {
      socket.send(JSON.stringify(message));
      return new Promise((resolve) => acks.set(message.msgId, resolve));
    },
    close: () => socket.close(),
  };
  return new Promise((resolve, reject) => {
    socket.onopen = () => socket.send(JSON.stringify({ type: 'AUTH', token: account.token }));
    socket.onerror = () => reject(new Error(`cannot connect to ${base}`));
    socket.onmessage = (event) => {
      const frame = JSON.parse(event.data);
      if (frame.type === 'ACK' && frame.body === 'AUTH_OK') resolve(client);
      else if (frame.type === 'ACK') acks.get(frame.msgId)?.();
      else if (frame.type === 'PING') socket.send('{"type":"PONG"}');
      else if (frame.type === 'ERROR') reject(new Error(frame.body));
      else client.onMessage(frame);
    };
  });
}

async function httpClient(base, account, { receive = false } = {}) {
  const controller = new AbortController();
  const headers = { Authorization: `Bearer ${account.token}` };
  const request = async (route, init = {}) => {
    const res = await fetch(base + route, { headers, signal: controller.signal, ...init });
    if (!res.ok) throw new Error(`${route} failed: ${res.status}`);
    return res.json();
  };
  const client = {
    onMessage: () => {},
    send: (message) =>
      request('/api/messages', {
        method: 'POST',
        headers: { ...headers, 'Content-Type': 'application/json' },
        body: JSON.stringify(message),
      }),
    close: () => controller.abort(),
  };
  if (!receive) return client;

  // New accounts have no history, so polling can start at zero.
  let since = 0;
  (async () => {
    while (!controller.signal.aborted) {
      const { messages } = await request(`/api/poll?since=${since}`);
      for (const message of messages) {
        since = Math.max(since, message.seq);
        client.onMessage(message);
      }
    }
  })().catch((err) => {
    if (!controller.signal.aborted) throw err;
  });
  return client;
}

// Forwards traffic to the server and counts every byte, headers included.
function startByteCounter(target) {
  const { hostname, port } = new URL(target);
  const counter = { bytes: 0 };
  const sockets = new Set();
  const proxy = net.createServer((from) => {
    const to = net.connect(Number(port) || 80, hostname);
    for (const [a, b] of [[from, to], [to, from]]) {
      sockets.add(a);
      a.on('data', (data) => { counter.bytes += data.length; b.write(data); });
      a.on('close', () => b.destroy());
      a.on('error', () => b.destroy());
    }
  });
  return new Promise((resolve) =>
    proxy.listen(0, '127.0.0.1', () => {
      counter.url = `http://127.0.0.1:${proxy.address().port}`;
      counter.close = () => { sockets.forEach((s) => s.destroy()); proxy.close(); };
      resolve(counter);
    }));
}

async function connectPair(connect, base) {
  const from = await register(base, 'a');
  const to = await register(base, 'b');
  const sender = await connect(base, from);
  const receiver = await connect(base, to, { receive: true });
  const waiting = new Map();
  receiver.onMessage = (m) => waiting.get(m.msgId)?.();
  const deliver = async () => {
    const message = chat(to.username);
    const arrived = new Promise((resolve) => waiting.set(message.msgId, resolve));
    await Promise.all([sender.send(message), arrived]);
  };
  return { deliver, close: () => { sender.close(); receiver.close(); } };
}

async function main() {
  const real = option('url');
  const base = real || (await startPracticeServer());
  const label = option('label', real ? 'real' : 'practice');
  const sink = await register(base, 'sink');
  const senders = [];
  for (let i = 0; i < Math.max(...CLIENT_COUNTS); i += 1) {
    senders.push(await register(base, `s${i}`));
  }
  const rows = [['protocol', 'metric', 'clients', 'sample', 'value']];
  const summary = {};

  for (const [name, connect] of [['websocket', wsClient], ['http-poll', httpClient]]) {
    // 1. Latency: time from sending until the other user has the message.
    const pair = await connectPair(connect, base);
    const times = [];
    for (let i = 1; i <= SAMPLES; i += 1) {
      await pause(50);
      const start = performance.now();
      await pair.deliver();
      times.push(performance.now() - start);
      rows.push([name, 'latency_ms', 2, i, times.at(-1).toFixed(2)]);
    }
    pair.close();

    // 2. Bytes on the wire for one delivered message.
    const counter = await startByteCounter(base);
    const counted = await connectPair(connect, counter.url);
    await counted.deliver();
    await pause(200);
    const before = counter.bytes;
    for (let i = 0; i < SAMPLES; i += 1) await counted.deliver();
    await pause(200);
    const perMessage = (counter.bytes - before) / SAMPLES;
    rows.push([name, 'bytes_per_message', 2, 1, perMessage.toFixed(0)]);
    counted.close();
    counter.close();

    summary[name] = {
      'median latency (ms)': Number(times.sort((a, b) => a - b)[SAMPLES / 2].toFixed(2)),
      'bytes per message': Math.round(perMessage),
    };

    // 3. Throughput with 1, 2 and 4 clients sending at the same time.
    for (const count of CLIENT_COUNTS) {
      const clients = [];
      for (let i = 0; i < count; i += 1) {
        clients.push(await connect(base, senders[i]));
      }
      let total = 0;
      for (let run = 1; run <= RUNS; run += 1) {
        const start = performance.now();
        await Promise.all(clients.map(async (client) => {
          for (let i = 0; i < PER_SENDER; i += 1) await client.send(chat(sink.username));
        }));
        const rate = (count * PER_SENDER * 1000) / (performance.now() - start);
        total += rate;
        rows.push([name, 'messages_per_second', count, run, rate.toFixed(0)]);
      }
      summary[name][`msg/s, ${count} client(s)`] = Math.round(total / RUNS);
      clients.forEach((client) => client.close());
    }
  }

  const folder = path.join(__dirname, 'results');
  fs.mkdirSync(folder, { recursive: true });
  const file = path.join(folder, `results-${label}.csv`);
  fs.writeFileSync(file, rows.map((row) => row.join(',')).join('\n') + '\n');
  console.table(summary);
  console.log(`Saved all samples to ${file}`);
  process.exit(0);
}

main().catch((err) => {
  console.error(err.message);
  process.exit(1);
});
