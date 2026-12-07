# NEXUS — Personal Cloud AI Assistant (muse-discord + OpenJarvis + MCP)

Trợ lý AI giọng nói trên Discord kết nối trực tiếp tới **MUSE AI** (**không dùng LLM API trả phí**), kết hợp 3 lớp:

1. **`muse-discord` (Backend · Agent · Cloud · Automation)**: Con bot Muse AI chạy trên tài khoản `muse.ai` của bạn.
2. **`OpenJarvis` (Voice · STT · TTS · Wake Word · Alerts)**: Con bot NEXUS ngồi trong kênh Voice Discord (hỗ trợ **DAVE E2EE 2026**), chuyên:
   - **Chiều ĐỌC**: Theo dõi đúng **1 kênh text cụ thể** → làm sạch markdown/link/code → đọc to bằng **giọng Google tiếng Việt (Google TTS)**.
   - **Chiều NGHE**: Nghe giọng bạn qua **Google STT (`vi-VN`)**, lọc nhiễu mic + **bắt buộc có wake word `"Bé ơi..."`** mới gửi lệnh cho Muse AI (nói chuyện bình thường hay tạp âm sẽ tự bỏ qua hoàn toàn, không spam lỗi vô nghĩa!).
   - **Alerts**: Nhắc nhở theo giờ (vừa báo tin nhắn vừa đọc giọng Google).
3. **`NEXUS MCP Server` (Streamable HTTP + stdio)**: Máy chủ **MCP** chuẩn để **Muse AI Custom Connector** (hoặc Claude/Antigravity) kết nối thẳng vào NEXUS để đọc lệnh `"Bé ơi..."`, chủ động phát giọng Google, đọc/gửi tin nhắn kênh và đặt nhắc nhở!

---

## Cài đặt nhanh (3 bước)

### Bước 1: Tạo Discord Bot cho NEXUS Voice
1. Vào [Discord Developer Portal](https://discord.com/developers/applications) → **New Application** (đặt tên ví dụ `NEXUS Voice`).
2. Mục **Bot**:
   - Bấm **Reset Token** → copy Token.
   - Bật **Message Content Intent** và **Server Members Intent** → **Save Changes**.
3. Mục **OAuth2 → URL Generator**:
   - Tick `bot` và `applications.commands`.
   - Quyền Bot Permissions: `View Channels`, `Send Messages`, `Read Message History`, `Connect`, `Speak`.
   - Mở link mời bot vào server Discord của bạn.

### Bước 2: Cấu hình `.env`
```powershell
cd d:\LMHT\Something\nexus-discord-assistant
copy .env.example .env
```
Mở `.env` và điền tối thiểu:
- `DISCORD_TOKEN`: Token bot NEXUS Voice vừa tạo.
- `WATCH_TEXT_CHANNEL_ID`: ID kênh text chuyên chat với Muse (chuột phải kênh → Copy Channel ID).
- `MUSE_BOT_ID`: ID của con bot `muse-discord` trên server của bạn (nếu dùng `muse-discord`).
- `MCP_AUTH_TOKEN`: Chuỗi bí mật bất kỳ để bảo vệ endpoint `/mcp`.

Chạy bot:
```powershell
npm start
```

### Bước 3: Kết nối với MUSE AI (chọn 1 trong 2 hoặc dùng cả 2!)

#### Cách A — Kết nối qua `muse-discord` (dễ nhất, 2 chiều tự động)
1. Trên `muse.ai`, gửi cho Muse của bạn câu lệnh cài `muse-discord`:
   ```text
   Set up muse-discord for me by following SETUP.md in https://github.com/cszach/muse-discord
   ```
2. Sau khi bot Muse đã vào server, **bảo Muse bật quyền nhận lệnh từ bot NEXUS** trong đúng kênh đó:
   ```text
   In #ten-kenh-cua-ban, set who.bots to when-addressed
   ```
   *(Hoặc gõ `/settings` trong Discord để bật `Other bots -> When addressed` cho kênh đó.)*
3. Trong Discord:
   - Vào kênh thoại (Voice Channel) → gõ `/nexus join`
   - Gõ `/nexus watch #ten-kenh-cua-ban` và `/nexus muse @TenBotMuse`
   - Nói: **"Bé ơi, hôm nay có việc gì cần làm không?"**
   - NEXUS tự lọc `"Bé ơi"` → gửi `<@MuseBot> 🎙️ ...` vào kênh → Muse trả lời → NEXUS đọc câu trả lời bằng **giọng Google**!

#### Cách B — Kết nối trực tiếp MUSE AI qua **NEXUS MCP Server** (không cần API key)
NEXUS mở sẵn **Streamable HTTP MCP** tại `http://127.0.0.1:3737/mcp`.
1. Public cổng `3737` ra HTTPS bằng Cloudflare Quick Tunnel (miễn phí, không cần tài khoản):
   ```powershell
   cloudflared tunnel --url http://127.0.0.1:3737
   ```
   Bạn sẽ nhận được link dạng `https://xxxx.trycloudflare.com`.
2. Trên **Muse AI**, tạo **Custom Connector (Streamable HTTP MCP)**:
   - **MCP URL**: `https://xxxx.trycloudflare.com/mcp`
   - **Header / Auth**: `Authorization: Bearer <MCP_AUTH_TOKEN trong .env>`
3. Muse AI sẽ có ngay bộ công cụ MCP:
   - `nexus_speak`: Nói trực tiếp bằng giọng Google vào kênh Voice.
   - `nexus_get_voice_commands` / `nexus_wait_for_voice_command`: Nhận trực tiếp lệnh `"Bé ơi..."` từ mic của bạn.
   - `nexus_read_channel` / `nexus_send_message`: Đọc & nhắn tin vào kênh Discord.
   - `nexus_schedule_alert` / `nexus_list_alerts` / `nexus_cancel_alert`: Đặt nhắc nhở giọng nói.
   - `nexus_voice_control` / `nexus_status`: Điều khiển kênh thoại, dừng đọc, tắt tiếng...

*(Ngoài ra, nếu dùng với Antigravity / Claude Desktop / Cursor trên cùng máy Windows, chạy `node src/mcp/stdio.js` để kết nối MCP qua `stdio`!)*

---

## Lệnh giọng nói nhanh (xử lý tức thì, không tốn lượt Agent)
- **"Bé ơi"** *(nói riêng 2 chữ)* → Bot đáp *"Dạ, em nghe đây!"* và mở cửa sổ nghe 12 giây cho câu tiếp theo.
- **"Bé ơi dừng đọc"** / **"Bé ơi im lặng"** → Ngắt ngay giọng Google đang đọc.
- **"Bé ơi đọc lại"** → Đọc lại tin nhắn gần nhất.
- **"Bé ơi tắt đọc"** / **"Bé ơi bật đọc"** → Tắt/bật tạm thời TTS.
