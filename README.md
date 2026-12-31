<a name="readme-top"></a>

<p align="center">
  <img src="frontend/src/assets/spandan-logo.png" alt="Spandan logo" width="96">
</p>

<h1 align="center">Spandan</h1>

<p align="center">
  <b>Real-time classroom polling with LLM-generated questions from the live lecture transcript.</b>
  <br>
  <sub>🎙️ Speak &nbsp;→&nbsp; 🤖 Generate &nbsp;→&nbsp; ✅ Approve &nbsp;→&nbsp; 📡 Poll &nbsp;→&nbsp; 🏆 Leaderboard</sub>
</p>

<p align="center">
  <a href="https://github.com/vicharanashala/spandan/actions/workflows/ci.yml"><img src="https://img.shields.io/github/actions/workflow/status/vicharanashala/spandan/ci.yml?branch=main&style=for-the-badge&label=CI&logo=githubactions&logoColor=white" alt="CI"></a>
  <img src="https://img.shields.io/badge/Node-20%2B-339933?style=for-the-badge&logo=nodedotjs&logoColor=white" alt="Node 20+">
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-MIT-2F80ED?style=for-the-badge" alt="MIT licence"></a>
  <a href="#-contributing"><img src="https://img.shields.io/badge/PRs-welcome-8A2BE2?style=for-the-badge" alt="PRs welcome"></a>
</p>

<p align="center">
  <a href="#-features"><b>Features</b></a> &nbsp;•&nbsp;
  <a href="#-quick-start"><b>Quick start</b></a> &nbsp;•&nbsp;
  <a href="#%EF%B8%8F-configuration"><b>Configuration</b></a> &nbsp;•&nbsp;
  <a href="#%EF%B8%8F-deployment"><b>Deployment</b></a> &nbsp;•&nbsp;
  <a href="#-api-overview"><b>API</b></a> &nbsp;•&nbsp;
  <a href="#-contributing"><b>Contributing</b></a>
</p>

<br>

Spandan is a web platform for running live, interactive polls in classrooms and
presentations. A teacher speaks, or plays a YouTube video or live stream to the
room; that audio is transcribed; a large language model generates poll questions
from that transcript; the teacher approves them; students answer live on their
own devices; and the room sees results and a leaderboard update in real time.
The goal is to keep large classes engaged with low-friction, in-the-moment
questions rather than after-the-fact quizzes.

## 🎬 How a live session works

```mermaid
sequenceDiagram
    autonumber
    actor T as Teacher
    participant S as Spandan
    participant W as Transcription
    participant L as LLM provider
    actor St as Students

    T->>S: Speaks (or plays a video) in the room
    S->>W: Audio, one segment at a time
    W-->>S: Transcript text
    S->>L: Transcript segment
    L-->>S: Draft poll questions
    S-->>T: Chime: questions ready for approval
    T->>S: Approves and launches a question
    S-->>St: Poll pushed live (Socket.IO)
    St->>S: Answers within the time window
    S-->>T: Live response counts
    S-->>St: Results and leaderboard update
```

<details>
<summary><b>Contents</b></summary>

- [How a live session works](#-how-a-live-session-works)
- [Features](#-features)
- [Architecture](#%EF%B8%8F-architecture)
- [Tech stack](#-tech-stack)
- [Quick start](#-quick-start)
- [Configuration](#%EF%B8%8F-configuration)
- [Running the optional services](#-running-the-optional-services)
- [Testing](#-testing)
- [Deployment](#%EF%B8%8F-deployment)
- [API overview](#-api-overview)
- [Project structure](#-project-structure)
- [Roles](#-roles)
- [Contributing](#-contributing)
- [License](#-license)

</details>

## ✨ Features

<table>
  <tr>
    <td align="center" width="33%"><h3>📡</h3><b>Live polling</b><br><sub>MCQ, true/false and multi-select, pushed live</sub></td>
    <td align="center" width="33%"><h3>🤖</h3><b>LLM questions</b><br><sub>Drafted from the transcript, approved by the teacher</sub></td>
    <td align="center" width="33%"><h3>🎥</h3><b>Video Mode</b><br><sub>Run a room around a YouTube video or live stream</sub></td>
  </tr>
  <tr>
    <td align="center"><h3>🎙️</h3><b>Transcription</b><br><sub>faster-whisper turns lecture audio into text</sub></td>
    <td align="center"><h3>🏆</h3><b>Live leaderboard</b><br><sub>Counts stream in; optional anonymous board</sub></td>
    <td align="center"><h3>📊</h3><b>Session results</b><br><sub>Timeline, item analysis, heatmap, PDF/CSV export</sub></td>
  </tr>
  <tr>
    <td align="center"><h3>🔐</h3><b>Authentication</b><br><sub>Email/OTP, Google sign-in, one account per browser</sub></td>
    <td align="center"><h3>📜</h3><b>Terms & research</b><br><sub>Required Terms acceptance; research opt-out</sub></td>
    <td align="center"><h3>⏱️</h3><b>Room settings</b><br><sub>Segment time, questions, timer and points</sub></td>
  </tr>
  <tr>
    <td align="center"><h3>🔔</h3><b>Arrival cues</b><br><sub>Chime, tab flash and student cue when questions arrive</sub></td>
    <td align="center"><h3>🧭</h3><b>Help & tours</b><br><sub>Per-page help and a first-visit tour</sub></td>
    <td align="center"><h3>🌗</h3><b>Themes & mobile</b><br><sub>Dark/light themes, desktop and mobile</sub></td>
  </tr>
</table>

> [!TIP]
> Click any feature below to expand its details.

<details>
<summary>🔐 <b>Authentication</b></summary>

Email/password login with JWT, "Sign in with Google" (OAuth 2.0), email-OTP
registration, and password reset by email. Every open tab stays on the same
account: logging out or switching accounts in one tab reloads the others, so one
browser cannot keep two accounts in a room.
</details>

<details>
<summary>📜 <b>Terms of Use & Privacy Notice</b></summary>

A public `/terms` page; new accounts (email or first-time Google sign-up) must
tick the acceptance box, and existing accounts are blocked with
`403 TERMS_REQUIRED` until they accept the current version
(`POST /api/auth/accept-terms`). The version lives in
`backend/src/config/terms.js` and must match `frontend/src/content/terms.js`;
bumping it asks every user to accept again. Section 7 states that lecture text
is sent to an external AI service to prepare draft questions, Section 8 covers
research use of session data, and Section 13 gives the contact of the
Institutional Ethics Committee (Humans), IIT Ropar, for research participants.
</details>

<details>
<summary>🔬 <b>Research notice & opt-out</b></summary>

After sign-in each user sees a one-time research notice (never over a live
session), remembered per user so a second account on the same browser still
sees it. A **Research opt-out** button in the sidebar opens the notice and lets
the signed-in user opt out of (or back into) research use
(`GET`/`PUT /api/auth/research-opt-out`). The opt-out fields are never returned
in user JSON. The notice text lives in `frontend/src/content/research.js` and is
kept in step with the approved ethics form.
</details>

<details>
<summary>🏫 <b>Rooms</b></summary>

Teachers create rooms; students join by code; owners manage the room lifecycle
and the live question flow.
</details>

<details>
<summary>🎥 <b>Video Mode</b></summary>

A room can be built around a YouTube video or live stream instead of a spoken
lecture. Students watch it in a synchronised in-app player that they cannot seek
ahead in, and their playback pauses for the whole question window; the video's
audio is captured on the teacher's tab and transcribed, so question generation
works exactly as it does for a live lecture.

**ℹ️ Note:** Tab-audio capture needs Chrome or Edge.
</details>

<details>
<summary>📡 <b>Live polling</b></summary>

Multiple-choice, true/false, and multi-select questions pushed to students in
real time over Socket.IO, with a per-poll response window. The mix of the three
types is a per-room setting.
</details>

<details>
<summary>⏱️ <b>Segments & room settings</b></summary>

A live lecture is transcribed in segments. Per room the teacher sets:

| Setting | Range |
|---------|-------|
| Segment time | 1–15 whole minutes |
| Questions per segment | 1–10 |
| Time to answer | 0–300 s |
| Points | 1–500 |

The same ranges are validated server-side on `PUT /api/rooms/:id`. Segment
numbering continues correctly after the teacher reloads the room.
</details>

<details>
<summary>🤖 <b>LLM question generation</b></summary>

Poll questions are generated by a large language model from the lecture
transcript, with a teacher approval step before they go live. Multiple providers
are supported (MiniMax, OpenAI, Anthropic, Google, Groq, OpenRouter, NVIDIA) via a configurable API key.
**Paste & Generate** builds questions from text the teacher pastes (notes, a
passage) instead of live audio, and the pasted text is saved as a transcript
too. Teachers can also type a question themselves (Create Q).
</details>

<details>
<summary>🗳️ <b>Approval pop-ups</b></summary>

Both the automatic-segment and Paste & Generate pop-ups let the teacher switch
between the generated questions; the live poll's countdown keeps running across
switches, and launched questions are locked against a double launch.
</details>

<details>
<summary>🔔 <b>Arrival cues</b></summary>

When a generated batch is ready the teacher hears a chime (and the tab title
flashes if the tab is in the background), and students get a matching cue;
sounds are synthesised in the browser and can be muted per device.
</details>

<details>
<summary>🎙️ <b>Transcription</b></summary>

A separate faster-whisper service turns lecture audio into the transcript that
drives question generation.
</details>

<details>
<summary>🏆 <b>Live results & leaderboard</b></summary>

Response counts stream in as students answer, and a ranked leaderboard updates
per question segment, with gold, silver and bronze styling for the top three. A
room can also run an **anonymous leaderboard**: students then see a masked top-N
board only (`Anonymous #<rank>`, with no way to locate themselves), while the
teacher still sees the real names of the lowest-scoring slice of the class (a
configurable percentage) and can optionally reveal that same slice to students.
Masking happens on the server, so hidden names never reach the browser.
</details>

<details>
<summary>📊 <b>Session results</b></summary>

After a room ends, a results page (Room History → View Results) shows a
timeline, participation funnel, score distribution, per-question item analysis
and a per-segment table; teachers also get a students × questions heatmap, while
students see only their own results against the class. The insights are
computed once per ended room and cached. Questions can be downloaded as PDF or
CSV (answer key or student copy).
</details>

<details>
<summary>🧭 <b>In-app help & guided tours</b></summary>

A help pop-up (the ⓘ button in every header) with a section per page for each
role, and a short guided tour that runs on a page's first visit and can be
replayed.
</details>

<details>
<summary>👥 <b>Roles</b></summary>

Teacher, Student, and Admin (Admin approves teacher-access requests). See
[Roles](#-roles).
</details>

<details>
<summary>📤 <b>Session export</b></summary>

A key-protected endpoint (`X-Research-Key`) exports the results of ended
sessions. Student names and email addresses are included by design: a companion
lab app consumes the export to award students points for their poll answers and
participation.

**⚠️ Warning:** The export carries PII and must be covered by the relevant
consent and data-sharing agreement.
</details>

<details>
<summary>🌗 <b>Theming & responsive UI</b></summary>

Dark/light themes; works across desktop and mobile.
</details>

<p align="right"><a href="#readme-top">↑ back to top</a></p>

## 🏗️ Architecture

Spandan runs as a small set of cooperating processes rather than a single server
(diagram renders on GitHub and any Mermaid-enabled Markdown viewer):

```mermaid
flowchart TD
    Browser["Browser<br/>React SPA"]
    Nginx["Reverse proxy (nginx)<br/>serves frontend · routes /api + /socket.io<br/>mounts app under a base path"]
    API["API + Socket.IO (Express)<br/>1..N instances"]
    Worker["Generation worker<br/>BullMQ consumer"]
    STT["Transcription service<br/>faster-whisper (Python)"]
    Mongo[("MongoDB")]
    Redis[("Redis (optional)<br/>cross-instance sockets ·<br/>rate limits · caches")]
    LLM["LLM provider<br/>MiniMax / OpenAI / Anthropic / Google / Groq / OpenRouter / NVIDIA"]

    Browser -->|HTTP + WebSocket| Nginx
    Nginx --> API
    API <-->|read / write| Mongo
    API <-->|adapter, limits, caches| Redis
    API -->|proxy audio| STT
    API -->|enqueue jobs| Redis
    Redis -->|dequeue jobs| Worker
    Worker -->|generate questions| LLM
    Worker -->|save questions| Mongo
```

| Component | Entry point | Role |
|-----------|-------------|------|
| **API server** | `backend/src/index.js` | REST API + Socket.IO for live events. Can run as multiple instances; when a `REDIS_URL` is configured the Socket.IO Redis adapter, cross-instance rate limiting, and shared live caches are enabled so instances stay in sync. |
| **Generation worker** | `backend/src/worker.js` | A BullMQ consumer that runs LLM question generation off the API's request path, so slow model calls never tie up API connections. Requires Redis. |
| **Transcription service** | `backend/transcription_server.py` | A standalone faster-whisper server, written in Python, that the API proxies audio to (port `3003` by default) so speech-to-text inference never blocks the Node event loop. |
| **Frontend** | `frontend/` | A React single-page app built with Vite. In production the built assets are served behind the reverse proxy under a base path (e.g. `/spandan`); in local development the Vite dev server proxies API and socket traffic to the backend. |

> [!NOTE]
> An earlier Node transcription implementation (`backend/src/transcriptionServer.js`,
> Xenova Whisper on port `3002`) is still in the tree but is not what the
> deployment runs.

> [!TIP]
> Redis, the worker, and the transcription service are all optional for a
> minimal local setup — see [Running the optional services](#-running-the-optional-services).

## 🧰 Tech stack

<p align="center">
  <img src="https://img.shields.io/badge/React-20232A?style=for-the-badge&logo=react&logoColor=61DAFB" alt="React">
  <img src="https://img.shields.io/badge/Vite-646CFF?style=for-the-badge&logo=vite&logoColor=white" alt="Vite">
  <img src="https://img.shields.io/badge/Tailwind_CSS-06B6D4?style=for-the-badge&logo=tailwindcss&logoColor=white" alt="Tailwind CSS">
  <img src="https://img.shields.io/badge/Node.js-339933?style=for-the-badge&logo=nodedotjs&logoColor=white" alt="Node.js">
  <img src="https://img.shields.io/badge/Express-000000?style=for-the-badge&logo=express&logoColor=white" alt="Express">
  <img src="https://img.shields.io/badge/Socket.IO-010101?style=for-the-badge&logo=socketdotio&logoColor=white" alt="Socket.IO">
  <br>
  <img src="https://img.shields.io/badge/MongoDB-47A248?style=for-the-badge&logo=mongodb&logoColor=white" alt="MongoDB">
  <img src="https://img.shields.io/badge/Redis-DC382D?style=for-the-badge&logo=redis&logoColor=white" alt="Redis">
  <img src="https://img.shields.io/badge/BullMQ-E0234E?style=for-the-badge" alt="BullMQ">
  <img src="https://img.shields.io/badge/Python-3776AB?style=for-the-badge&logo=python&logoColor=white" alt="Python">
  <img src="https://img.shields.io/badge/nginx-009639?style=for-the-badge&logo=nginx&logoColor=white" alt="nginx">
  <img src="https://img.shields.io/badge/Jest-C21325?style=for-the-badge&logo=jest&logoColor=white" alt="Jest">
</p>

<details>
<summary><b>Full stack by layer</b></summary>

| Layer | Technologies |
|-------|-------------|
| **Frontend** | React, Vite, TailwindCSS, Zustand, React Router, Socket.IO client, lucide-react icons |
| **Backend** | Node.js, Express, Socket.IO, Mongoose (MongoDB), Zod, Helmet, express-rate-limit |
| **Auth** | JWT, bcrypt, Google OAuth 2.0 |
| **Async / scale** | Redis, BullMQ (generation queue), Socket.IO Redis adapter |
| **LLM question generation** | Pluggable provider — MiniMax, OpenAI, Anthropic, Google, Groq, OpenRouter, or NVIDIA |
| **Transcription** | faster-whisper (Python), standalone STT service the API proxies to |
| **Email** | Pluggable provider — Brevo (default), Resend or SendGrid over HTTPS, or Gmail SMTP via Nodemailer |
| **Testing / CI** | Jest, supertest, in-memory MongoDB, GitHub Actions |

</details>

<p align="right"><a href="#readme-top">↑ back to top</a></p>

## 🚀 Quick start

> [!TIP]
> **TL;DR** — with Node 20+ and MongoDB running:
> ```bash
> npm run install:all
> cp backend/.env.example backend/.env      # set MONGODB_URI, JWT_SECRET
> cp frontend/.env.example frontend/.env    # set VITE_BASE_PATH= (empty)
> npm run dev                               # → http://localhost:5173
> ```

### Prerequisites

| Requirement | Needed for |
|-------------|-----------|
| **Node.js 20+** and npm | Everything |
| **MongoDB** (local, or a connection string to a remote instance) | Everything |
| **Redis** | Optional — only the generation worker and multi-instance mode |
| **Python 3** | Optional — only the transcription service |

### 1. Install

This is an npm-workspaces monorepo (`frontend` + `backend`). Install everything
from the repo root:

```bash
npm run install:all
```

### 2. Configure

Copy the backend environment template and fill in the values you need:

```bash
cp backend/.env.example backend/.env
```

For a minimal local run you typically only set `MONGODB_URI`, `JWT_SECRET`, and
(if you want question generation) one AI provider key. The template documents
every variable and its default — see [Configuration](#%EF%B8%8F-configuration).

The frontend has its own small template:

```bash
cp frontend/.env.example frontend/.env
```

> [!IMPORTANT]
> That template ships `VITE_BASE_PATH=/spandan`, the value for a proxied
> production deployment. **For local development set it to empty**
> (`VITE_BASE_PATH=`) — otherwise the dev server serves the app at
> `http://localhost:5173/spandan/` instead of the root URL below.

### 3. Run (local development)

From the repo root, start the frontend and backend together:

```bash
npm run dev
```

| Service | URL |
|---------|-----|
| Frontend (Vite dev server) | **http://localhost:5173** |
| Backend API | **http://localhost:3001** (the Vite dev server proxies `/api` and `/socket.io` to it) |

That is enough to log in and, once you have an approved teacher account (see
below), create rooms and run manual polls. Question generation and audio
transcription need the [optional services](#-running-the-optional-services).

### 4. First admin and teacher approval

Teacher accounts register with approval status `pending` and cannot create rooms
or run polls until an admin approves them, so a fresh install needs an admin to
exist first. Admins are identified by a persisted `isAdmin` flag **or** by a
bootstrap allowlist, which is what lets the very first admin act before any flag
is set in the database:

```bash
# backend/.env
SPANDAN_ADMIN_EMAILS=you@example.com,colleague@example.com
```

Register normally with one of those addresses, sign in, and the admin page lists
the pending teacher requests to approve or reject. Students need no approval.

<details>
<summary>Upgrading an existing deployment that predates teacher approval</summary>

`backend/scripts/migrate_teacher_approval.js` backfills the approval field. It
is a dry run by default and only writes with `--apply`.
</details>

<p align="right"><a href="#readme-top">↑ back to top</a></p>

## ⚙️ Configuration

The backend is configured entirely through environment variables. The canonical,
fully-commented list lives in **`backend/.env.example`** — treat that file as the
source of truth.

<details open>
<summary><b>The variables you will most often set</b></summary>

| Variable | Purpose |
|----------|---------|
| `PORT` | API listen port (local dev default `3001`) |
| `NODE_ENV` | `production` gates off verbose logging and hides error detail |
| `MONGODB_URI` | MongoDB connection string |
| `JWT_SECRET` | Secret for signing login tokens (use a strong random value) |
| `FRONTEND_URL` / `CORS_ORIGINS` | Allowed origins and email/link base URL |
| `REDIS_URL` | Enables the worker + multi-instance mode (leave empty for single instance) |
| One of `GOOGLE_API_KEY` / `GROQ_API_KEY` / `OPENROUTER_API_KEY` / `NVIDIA_API_KEY` / `MINIMAX_API_KEY` / `OPENAI_API_KEY` / `ANTHROPIC_API_KEY` | AI provider for question generation. Set two (e.g. Google and Groq) to use both at once for speed |
| `EMAIL_PROVIDER` | Outbound email provider: `brevo` (default), `resend`, `sendgrid`, or `smtp` |
| `EMAIL_API_KEY` / `MAIL_FROM` | API key for the chosen HTTP provider, and the verified sender address |
| `SMTP_EMAIL` / `SMTP_PASSWORD` | Gmail credentials — used only when `EMAIL_PROVIDER=smtp` |
| `GOOGLE_OAUTH_CLIENT_ID` / `_SECRET` / `_REDIRECT_URI` | "Sign in with Google" (feature stays off until all three are set) |
| `TRANSCRIPTION_SERVICE_URL` | Where the API proxies audio for transcription |
| `RESEARCH_API_KEY` | Protects the session-export endpoint (required in production) |
| `SPANDAN_ADMIN_EMAILS` | Comma-separated bootstrap admin allowlist — needed to approve the first teacher |

</details>

> [!NOTE]
> Outbound email defaults to an HTTP provider (port 443) because many cloud
> hosts — the production droplet included — block outbound SMTP; set
> `EMAIL_PROVIDER=smtp` only where SMTP ports are open.

Many additional variables tune caches, live-update throttling, the leaderboard,
and response buffering; all are optional and documented in the template.

The frontend uses `VITE_BASE_PATH` (empty for local dev, a path like `/spandan`
for a proxied production deployment) and an optional `VITE_SOCKET_URL` override.

## 🧩 Running the optional services

<details>
<summary><b>Generation worker</b> (needs <code>REDIS_URL</code> set)</summary>

```bash
npm run worker --workspace=backend
```
</details>

<details>
<summary><b>Transcription service</b> (standalone faster-whisper server in Python)</summary>

The API proxies to it via `TRANSCRIPTION_SERVICE_URL`:

```bash
pip3 install -r backend/requirements.txt
python3 backend/transcription_server.py   # or: bash backend/start_transcription.sh
```

It listens on `TRANSCRIPTION_PORT` (default `3003`) and answers `GET /health`
with the loaded model. Keep `TRANSCRIPTION_SERVICE_URL` pointed at the same port
— the backend default is `http://127.0.0.1:3003`.

| Variable | Default | Purpose |
|----------|---------|---------|
| `TRANSCRIPTION_MODEL` | `base` | Whisper model |
| `TRANSCRIPTION_DEVICE` | `cpu` | `cpu`, or `cuda` on a GPU box |
| `TRANSCRIPTION_COMPUTE` | `int8` | Compute type |
</details>

## 🧪 Testing

Backend and frontend each have a Jest suite. The backend tests run against an
in-memory MongoDB, so no database or secrets are required.

```bash
# Backend (from repo root)
npm test --workspace=backend

# Frontend
npm test --workspace=frontend
```

GitHub Actions runs both suites on every push and pull request to `main`.

<p align="right"><a href="#readme-top">↑ back to top</a></p>

## ☁️ Deployment

Production runs the built frontend and the API behind nginx, with the app
mounted under a base path (the reference deployment uses `/spandan`).

```mermaid
flowchart LR
    A["1. Environment"] --> B["2. Build frontend"] --> C["3. nginx"] --> D["4. Long-lived processes"] --> E["5. Shipping updates"]
```

<details>
<summary><b>1. Environment</b></summary>

Set `NODE_ENV=production` and production values for `JWT_SECRET`, `MONGODB_URI`,
`CORS_ORIGINS`/`FRONTEND_URL` (include the base path), an AI provider key, the
email provider settings, `RESEARCH_API_KEY`, and `SPANDAN_ADMIN_EMAILS` for the
first admin. MongoDB must be reachable; Redis is required only for the
generation worker and multi-instance mode.
</details>

<details>
<summary><b>2. Build the frontend</b></summary>

**❗ Important:** `VITE_BASE_PATH` is baked in at build time, so it must be set
**before** the build, in `frontend/.env` or the shell.

```bash
VITE_BASE_PATH=/spandan npm run build
```

The build writes to **`dist/` at the repository root**, which is what nginx
serves.
</details>

<details>
<summary><b>3. nginx</b></summary>

Serve the built assets and forward the API and websocket traffic to the backend.
With a single instance:

```nginx
location /spandan/ {
    alias /var/www/spandan/dist/;
    try_files $uri $uri/ /spandan/index.html;
}

location /spandan/api/ {
    proxy_pass http://127.0.0.1:7001/api/;
    proxy_set_header Host $host;
    proxy_set_header X-Real-IP $remote_addr;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    proxy_set_header X-Forwarded-Proto $scheme;
}

location /spandan/socket.io/ {
    proxy_pass http://127.0.0.1:7001/socket.io/;
    proxy_http_version 1.1;
    proxy_set_header Upgrade $http_upgrade;
    proxy_set_header Connection "upgrade";
    proxy_set_header Host $host;
}
```

For **two or more API instances**, put them behind a sticky upstream — a
client's polling handshake and its websocket must reach the same instance — and
`proxy_pass` to it instead of a single port:

```nginx
upstream spandan_backend {
    ip_hash;
    server 127.0.0.1:7001;
    server 127.0.0.1:7002;   # one line per instance
}
```

`nginx/spandan.fun.conf` in this repo is a separate vhost: it serves the public
landing page in `html/` for the project's own domain, not the app itself.
</details>

<details>
<summary><b>4. Long-lived processes</b></summary>

| Process | How it runs |
|---------|-------------|
| **API** | One or more instances under pm2, each on its own `PORT` (the reference deployment runs two, on `7001` and `7002`). More than one instance requires `REDIS_URL` so Socket.IO events reach clients on every instance. |
| **Generation worker** | `backend/src/worker.js`, needed only when Redis is enabled; without Redis the API generates questions synchronously. |
| **Transcription service** | `backend/transcription_server.py` on port `3003`, with `pip3 install -r backend/requirements.txt` first. |

**⚠️ Warning:** `backend/spandan-worker.service` and
`backend/spandan-transcription.service` are systemd units for the last two.
They ship with the paths and `User=` of an older host, so adjust both before
installing.
</details>

<details>
<summary><b>5. Shipping updates</b></summary>

**`.github/workflows/deploy-do.yml`** is a manually triggered
(`workflow_dispatch`) job, run from the Actions tab: it connects to the server
over SSH, pulls `main`, installs the workspace dependencies, rebuilds the
frontend, and restarts the pm2 processes. By hand the same steps are:

```bash
git pull origin main
npm install
npm run build
npx pm2 restart all --update-env
```
</details>

<p align="right"><a href="#readme-top">↑ back to top</a></p>

## 🔌 API overview

All routes are mounted under `/api`. High-level grouping:

| Route group | Responsibility |
|-------------|----------------|
| `/api/auth` | Register (OTP), login, Google OAuth, Terms acceptance, research opt-out, profile, password reset |
| `/api/rooms` | Create/list/manage rooms; join by code; student room history |
| `/api/questions` | List providers, generate questions, poll job status, approve |
| `/api/responses` | Submit answers, per-student/per-room stats, counts, leaderboard, session insights, export |
| `/api/transcription` | Proxy audio to the transcription service; status |
| `/api/transcripts` | Store and fetch lecture transcript segments |
| `/api/research` | Key-protected export of ended-session results (feeds the points award in a companion lab app) |
| `/api/admin` | Review and approve/reject teacher-access requests |

## 📁 Project structure

<details>
<summary><b>Show the directory tree</b></summary>

```
spandan/
├── frontend/                 # React app (Vite)
│   └── src/
│       ├── main.jsx  App.jsx   # Entry point and root component
│       ├── components/        # UI components
│       ├── pages/             # Route pages (auth, dashboard, rooms, admin, ...)
│       ├── stores/            # Zustand stores
│       ├── services/          # API + socket clients
│       ├── hooks/  lib/        # Shared hooks and helpers
│       ├── content/           # Help, guided-tour, Terms and research-notice text
│       ├── assets/            # Logo and icons (bundled with hashed names)
│       ├── config.js          # Base path / socket URL config
│       └── __tests__/         # Frontend tests
├── backend/                  # Express API + Socket.IO
│   ├── src/
│   │   ├── index.js           # API server entry point
│   │   ├── config.js          # Env-backed app config (email, AI providers, ...)
│   │   ├── worker.js          # BullMQ generation worker
│   │   ├── transcriptionServer.js  # Legacy Node STT service (superseded)
│   │   ├── routes/            # HTTP route handlers
│   │   ├── services/          # Business logic (rooms, questions, leaderboard, ...)
│   │   ├── models/            # Mongoose schemas
│   │   ├── middleware/        # Auth + validation
│   │   ├── config/            # Redis and other config
│   │   ├── utils/             # Shared helpers
│   │   └── __tests__/         # Backend tests
│   ├── transcription_server.py  # faster-whisper STT service (the one in use)
│   ├── requirements.txt      # Python deps for it
│   ├── scripts/              # One-off migrations
│   └── *.service             # systemd units (worker, transcription)
├── nginx/                    # Landing-page vhost for the project domain
├── html/                     # Static landing page served by that vhost
├── .github/workflows/        # CI + manual deploy
├── Spandan_Version_MDs/      # Per-version build specs
├── package.json              # Monorepo root (npm workspaces)
└── README.md
```
</details>

## 👥 Roles

| Role | Capabilities |
|------|-------------|
| 🎓 **Student** | Join rooms, answer live polls, view own history and results |
| 🧑‍🏫 **Teacher** | Create/manage rooms, generate and approve questions, run polls, view results and leaderboard |
| 🛡️ **Admin** | Everything a teacher can do, plus review and approve/reject teacher-access requests |

<p align="right"><a href="#readme-top">↑ back to top</a></p>

## 🤝 Contributing

Contributions are welcome.

1. **Fork and branch** — create a feature branch off `main`
   (`git checkout -b feat/short-description`).
2. **Set up locally** — follow [Quick start](#-quick-start); copy the
   `.env.example` files and run `npm run dev`.
3. **Make focused changes** — keep pull requests small and scoped to one concern.
   Match the existing code style (ES modules on the backend, functional React
   components on the frontend).
4. **Add or update tests** — the backend uses an in-memory MongoDB, so tests run
   without external services. Please cover new behaviour.
5. **Run the suites locally** before opening a PR:
   ```bash
   npm test --workspace=backend
   npm test --workspace=frontend
   ```
6. **Open a pull request** against `main`. CI runs both test suites on every PR;
   the checks should pass before review.

> [!TIP]
> `Spandan_Version_MDs/` holds a per-version build spec for the whole series,
> and is the quickest way to see how a feature reached its current shape.

For bugs and feature ideas, open an issue describing the problem, the steps to
reproduce, and what you expected to happen.

## 📄 License

Released under the MIT License. See [LICENSE](LICENSE) for details.
