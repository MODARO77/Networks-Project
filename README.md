# CSEN 503 — Real-Time Client-Server Messaging System

A real-time local-network messaging web application built for **CSEN 503 (Computer Networks, Winter 2026)**.
One laptop runs the Node.js server while all 4 team members' phones connect through a mobile-friendly web interface over the same Wi-Fi/hotspot.

---

## Architecture & Tech Stack
* **Server (Laptop):** Node.js + Express + `ws` (WebSockets) + built-in `node:sqlite` + `bcryptjs`
* **Client (4 Phones + Metrics Dashboard):** Responsive HTML5, CSS3, and Vanilla JavaScript
* **Two Application-Layer Protocols:**
  1. **Protocol A (`ws-json`):** Persistent full-duplex WebSocket framing with UTF-8 JSON envelopes.
  2. **Protocol B (`http-poll`):** Pure HTTP REST (`POST /api/messages`) + Long Polling (`GET /api/poll?since=<seq>`).
* **Two Additional Features:**
  1. **User Registration & Persistent Storage:** Salted `bcryptjs` password hashing + SQLite WAL persistence across server restarts and multi-device login.
  2. **Group Chat:** 3+ member groups with per-member fan-out delivery, offline catch-up, and strict separation from 1-to-1 chats.

---

## Project Structure & 4-Member Ownership

```text
├── server/                 # [Member 1] Core server, connections, routing, offline sync
│   ├── index.js            # Entry point, Express/WS startup, LAN URL & QR banner
│   ├── connectionManager.js# Simultaneous clients, 3s heartbeat / 6s disconnect timeout
│   ├── messageRouter.js    # Seq numbers, msgId deduplication, 1-to-1 & group routing
│   └── metrics.js          # [Member 3] Live connections, throughput & latency tracker
├── protocols/              # [Member 2] Dual application-layer protocol implementations
│   ├── schema.js           # Shared Day-1 JSON message envelope & safe framing
│   ├── wsJsonProtocol.js   # Protocol A: WebSocket + JSON handler
│   ├── httpPollProtocol.js # Protocol B: HTTP POST + Long-Polling handler
│   └── index.js            # Protocol switcher (both / ws / http)
├── features/               # [Member 4] Additional features
│   ├── database.js         # SQLite schema & durable WAL storage
│   ├── auth.js             # Registration, bcryptjs login & full history endpoint
│   └── groups.js           # Group creation (3+ members) & fan-out delivery
├── client/                 # [Member 3] Mobile web app & laptop dashboard
│   ├── index.html          # Mobile-friendly chat UI
│   ├── styles.css          # Responsive mobile styling
│   ├── network.js          # Dual-protocol client adapter + auto-reconnect
│   ├── app.js              # Separate chat logs per user/group & client dedup
│   └── dashboard.html      # Live server metrics dashboard (no reload required)
├── benchmarks/             # [Member 2] Performance evaluation scripts
│   └── runBenchmarks.js    # Automated latency, wire-byte & scalability benchmarks
├── tests/                  # Automated unit & integration test suites (29 tests)
│   ├── reliability.test.js     # [Member 1] Offline sync, dedup, isolation & restart tests
│   ├── schema.test.js          # [Member 2] Message framing & special-character tests
│   ├── member4.core.test.js    # [Member 4] SQLite storage, groups & persistence tests
│   └── member4.routes.test.js  # [Member 4] Auth, bcrypt hashing, sessions & group API tests
└── docs/                   # [All] Final 3-page PDF design & performance report
    └── CSEN503_Design_Report.pdf
```

---

## How to Run

### Prerequisites
* **Node.js v22.5+ (or v24 LTS)** installed on the server laptop.
* Laptop and all 4 phones connected to the **same local Wi-Fi or mobile hotspot** (with client isolation disabled and port `3000` allowed in Windows Firewall).

### Install & Start
```bash
# 1. Install dependencies
npm install

# 2. Start server (runs both protocols by default)
npm start

# Optional: Run a single protocol explicitly
npm run start:ws      # Protocol A: WebSocket + JSON only
npm run start:http    # Protocol B: HTTP REST + Long Polling only
```

### Connect Devices
* **Phones:** Open the `http://<laptop-ip>:3000` URL printed in the terminal (or scan the QR code).
* **Server Metrics Dashboard (Laptop):** Open `http://localhost:3000/dashboard.html`.

### Run Automated Tests & Benchmarks
```bash
# Run all 4 test suites (29 tests total)
npm test
node tests/schema.test.js
node tests/member4.core.test.js
node tests/member4.routes.test.js

# Run the 3-metric performance benchmark suite
npm run bench
```

### Design & Performance Report
* Full 3-page report: [docs/CSEN503_Design_Report.pdf](docs/CSEN503_Design_Report.pdf)

---

## Team GitHub Workflow
1. Pull latest `main` before starting work: `git pull origin main`
2. Work on your assigned feature branch:
   * Member 1: `feat/core-server`
   * Member 2: `feat/protocols-bench`
   * Member 3: `feat/client-dashboard`
   * Member 4: `feat/auth-groups-docs`
3. Commit small, meaningful updates regularly under your own GitHub account.
4. Open a Pull Request into `main` for teammate review before merging.
