# MUSE_SETUP.md — Running NEXUS Directly on Muse AI Cloud (24/7, Zero Tunnel)

You (the owner's Muse AI) follow this guide to install and run **NEXUS Discord Voice Assistant** directly inside your own Linux cloud environment — no Cloudflare Tunnel and no local PC required!

> **Security Rule:** Never print, echo, or log `DISCORD_TOKEN` or `MCP_AUTH_TOKEN` in chat or shell history. Write `.env` using your file-writing tool and set `chmod 600 .env`.

---

## Step 1: Clone & Install

```bash
git clone https://github.com/Vlantoy/nexus-discord-assistant ~/nexus-discord-assistant
cd ~/nexus-discord-assistant
node --version   # Needs Node.js >= 20
ffmpeg -version | head -n 1
npm install
chmod +x scripts/watchdog.sh scripts/voice-watch.sh scripts/reply.sh
```

If `ffmpeg` is missing, install it (`apt-get update && apt-get install -y ffmpeg` or via available package manager).

---

## Step 2: Create `.env` (mode 600)

Ask the owner for:
1. `DISCORD_TOKEN` (from Discord Developer Portal → Bot → Reset Token, with **Message Content Intent** enabled).
2. `WATCH_TEXT_CHANNEL_ID` (the Discord text channel to watch, e.g. `#trợ-lý-ai`).
3. `AUTO_JOIN_VOICE_CHANNEL_ID` (the Discord voice channel to sit in, e.g. `#Sảnh`).
4. `GUILD_ID` (optional, for instant `/nexus` slash commands).

Generate a random `MCP_AUTH_TOKEN` (e.g. `openssl rand -hex 24`) and write `~/nexus-discord-assistant/.env` based on `.env.example`, with:
- `READ_MODE=muse_and_alerts` (or `all` if owner wants typed messages read too)
- `WAKE_WORDS=bé ơi,be oi,béo ơi,em bé ơi,ê bé ơi,alo bé ơi`
- `STT_SILENCE_MS=550`
- `MCP_HOST=127.0.0.1`
- `MCP_PORT=3737`

Lock permissions:
```bash
chmod 600 ~/nexus-discord-assistant/.env
```

---

## Step 3: Start NEXUS & Verify Discord Voice UDP Connectivity

Start the daemon:
```bash
bash ~/nexus-discord-assistant/scripts/watchdog.sh
sleep 6
curl -s http://127.0.0.1:3737/health
```

Check the JSON response:
- `"ready": true` AND `"voice": { "connected": true, "connectionStatus": "ready" }` → **SUCCESS!** Your cloud environment supports Discord Voice UDP natively!
- If `"voice.connected"` stays `false` or `data/nexus.log` shows voice connection timeout → this cloud sandbox blocks outbound UDP ports (50000–65535). Tell the owner clearly that Muse's sandbox blocks UDP for Discord Voice and offer deploying the included `Dockerfile` on Fly.io / a VPS instead.

---

## Step 4: Register the 5-Second Auto-Wake Hook

Register a background hook with these exact settings:

| Field | Value |
| --- | --- |
| **Script** | `~/nexus-discord-assistant/scripts/voice-watch.sh` |
| **Interval** | Every `5s` |
| **Deliver to** | Dedicated worker chat (or main chat) |
| **Wake Prompt** | `The owner just spoke a "Bé ơi..." voice command in Discord (see commands[].command in the JSON payload below). Reply concisely and naturally in Vietnamese (1-3 spoken sentences, no markdown symbols), then ALWAYS deliver your reply by running: bash ~/nexus-discord-assistant/scripts/reply.sh "<your reply>"` |

---

## Step 5: Test End-to-End

1. Send a test greeting directly into the owner's Discord voice channel:
   ```bash
   bash ~/nexus-discord-assistant/scripts/reply.sh "Xin chào! Nexus đã chạy 24/7 trực tiếp trên Cloud của Muse AI rồi nhé!"
   ```
2. Ask the owner to say **"Bé ơi, kiểm tra kết nối cloud đi"** in their Discord voice channel.
3. Confirm the hook wakes you up and your reply is spoken aloud with Google voice!
