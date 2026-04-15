# YouTube Watch Party (Web3 Task)

Realtime watch-party app with:
- React + Vite frontend
- Node.js + Express + Socket.IO backend
- MongoDB + Mongoose persistence
- JWT authentication

## Features

- Room-based synchronized video playback
- Realtime controls: play, pause, seek, change video URL
- Auth endpoints: register, login, session restore (`/auth/me`)
- Realtime chat and emoji reactions
- Invite link copy support
- Role-based access control (RBAC)

## RBAC (Roles & Permissions)

- `host`
  - Auto-assigned to first user in a room
  - Can control video (`play`, `pause`, `seek`, `change_video`)
  - Can assign roles, remove participants, transfer host
- `moderator`
  - Assigned by host
  - Can control video
- `participant`
  - Default for non-host joins
  - Watch-only
- `viewer`
  - Alias role, same permissions as participant

## Project Structure

```text
Web3/
  client/
    vite-project/      # React frontend
  server/              # Express + Socket.IO backend
```

## Prerequisites

- Node.js 18+
- npm
- MongoDB (Local or Atlas)

## Setup

### 1) Server setup

```powershell
cd server
npm install
Copy-Item .env.example .env
# then update .env values
npm start
```

Server default URL:
- `http://localhost:5001`

Port fallback:
- If `5001` is busy, server retries next ports (`5002`, `5003`, ...) up to 10 attempts.

### 2) Client setup

```powershell
cd client/vite-project
npm install
Copy-Item .env.example .env
npm run dev
```

Vite local URL example:
- `http://localhost:5173`

## Environment Configuration

### Server env (`server/.env`)

```bash
PORT=5001
MONGODB_URI=mongodb://127.0.0.1:27017
MONGODB_DB_NAME=watchparty
JWT_SECRET=change-this-secret
```

Atlas URI example:

```bash
MONGODB_URI=mongodb+srv://<username>:<password>@<cluster-url>.mongodb.net/
MONGODB_DB_NAME=watchparty
```

### Client env (`client/vite-project/.env`)

```bash
VITE_API_BASE_URL=http://localhost:5001
```

If server starts on fallback port (like `5002`), update client `VITE_API_BASE_URL` too.

## How to Use

1. Register a new user
2. Login
3. Enter room ID and join
4. First user becomes `host`
5. Host can assign other roles
6. Use chat/reactions during watch session

## Backend APIs

- `GET /` -> health check
- `POST /auth/register`
- `POST /auth/login`
- `GET /auth/me` (requires Bearer token)

## Quick API Test (PowerShell)

Register:

```powershell
$registerBody = @{
  username = "irfan"
  password = "123456"
} | ConvertTo-Json

Invoke-RestMethod `
  -Uri "http://localhost:5001/auth/register" `
  -Method Post `
  -ContentType "application/json" `
  -Body $registerBody
```

Login + token:

```powershell
$loginBody = @{
  username = "irfan"
  password = "123456"
} | ConvertTo-Json

$loginRes = Invoke-RestMethod `
  -Uri "http://localhost:5001/auth/login" `
  -Method Post `
  -ContentType "application/json" `
  -Body $loginBody

$token = $loginRes.token
```

Profile check:

```powershell
Invoke-RestMethod `
  -Uri "http://localhost:5001/auth/me" `
  -Method Get `
  -Headers @{ Authorization = "Bearer $token" }
```

## Data Notes

- User password plain text save nahi hota.
- Password `bcrypt` hash as `passwordHash` field store hota hai.
- `users` and `rooms` data MongoDB database me persist hota hai.

## Key Socket Events

Client -> Server:
- `join_room`
- `play`
- `pause`
- `seek`
- `change_video`
- `chat_message`
- `reaction`
- `assign_role`
- `remove_participant`
- `transfer_host`

Server -> Client:
- `sync_state`
- `user_joined`
- `user_left`
- `role_assigned`
- `participant_removed`
- `host_transferred`
- `play`
- `pause`
- `seek`
- `change_video`
- `chat_message`
- `reaction`
- `permission_error`
- `kicked`

## Troubleshooting

- **MongoDB connection error (`ENOTFOUND`)**
  - Atlas cluster host/URI typo check karo.
- **MongoDB auth error (`bad auth`)**
  - Atlas `Database Access` user/password verify/reset karo.
- **`ECONNREFUSED 127.0.0.1:27017`**
  - Local MongoDB service start nahi hai, ya wrong URI use ho raha hai.
- **Client not connecting**
  - `VITE_API_BASE_URL` server port se match hona chahiye.

## Tech Stack

- Frontend: React, Vite, React Player, Socket.IO Client
- Backend: Node.js, Express, Socket.IO
- Auth: JWT, bcryptjs
- Database: MongoDB + Mongoose
