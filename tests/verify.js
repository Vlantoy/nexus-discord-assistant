import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cleanTextForTTS, splitTextForGoogleTTS } from '../src/utils/textCleaner.js';
import { WakeWordMatcher } from '../src/voice/wakeWord.js';
import { fetchGoogleTtsChunk } from '../src/voice/googleTts.js';
import { transcribeDiscordPcm } from '../src/voice/googleStt.js';
import { NexusHub } from '../src/core/hub.js';
import { config } from '../src/config.js';
import { startMcpHttpServer } from '../src/mcp/httpServer.js';

async function runTests() {
  console.log('=== 1. Testing Wake Word ("Bé ơi...") Engine ===');
  const matcher = new WakeWordMatcher(['bé ơi', 'be oi', 'béo ơi', 'bé oi', 'vé ơi', 'em bé ơi']);

  // Exact match with command
  const r1 = matcher.parse('Bé ơi, hôm nay thời tiết Hà Nội thế nào?', 'u1');
  assert.equal(r1.matched, true);
  assert.equal(r1.isBareWake, false);
  assert.equal(r1.command, 'hôm nay thời tiết Hà Nội thế nào?');

  // Leading conversational filler
  const r2 = matcher.parse('À bé ơi nhắc tôi 5 phút nữa đi họp nhé', 'u1');
  assert.equal(r2.matched, true);
  assert.equal(r2.command, 'nhắc tôi 5 phút nữa đi họp nhé');

  // Fuzzy Vietnamese STT variant
  const r3 = matcher.parse('Béo ơi kiểm tra tin nhắn mới đi', 'u1');
  assert.equal(r3.matched, true);
  assert.equal(r3.command, 'kiểm tra tin nhắn mới đi');

  // Local voice control
  const r4 = matcher.parse('Bé ơi dừng đọc', 'u1');
  assert.equal(r4.matched, true);
  assert.equal(r4.localAction, 'stop_tts');

  // Non-wake chatter MUST be ignored BEFORE session starts (zero false positives / zero error spam)
  for (const noise of ['Alo anh em vào game đi', 'hahaha', 'trời ơi mệt quá', 'hôm nay ăn gì']) {
    const ignored = matcher.parse(noise, 'u_sleep');
    assert.equal(ignored.matched, false, `Should ignore casual chatter: "${noise}"`);
  }

  // Bare "Bé ơi" -> opens continuous 5-minute conversation session
  const rBare = matcher.parse('Bé ơi', 'u2');
  assert.equal(rBare.matched, true);
  assert.equal(rBare.isBareWake, true);

  // Follow-up turn 1 WITHOUT repeating "Bé ơi"
  const rFollow1 = matcher.parse('kể một câu chuyện cười đi', 'u2');
  assert.equal(rFollow1.matched, true);
  assert.equal(rFollow1.viaActiveWindow, true);
  assert.equal(rFollow1.command, 'kể một câu chuyện cười đi');

  // Follow-up turn 2 STILL active without "Bé ơi"
  const rFollow2 = matcher.parse('kể thêm chuyện nữa đi', 'u2');
  assert.equal(rFollow2.matched, true);
  assert.equal(rFollow2.viaActiveWindow, true);
  assert.equal(rFollow2.command, 'kể thêm chuyện nữa đi');

  // Tiny 1-syllable grunt ignored without spamming Muse
  assert.equal(matcher.parse('ừ', 'u2').matched, false);

  // Sleep phrase ("ngắt đi bé") closes the session cleanly
  const rSleep = matcher.parse('ngắt đi bé', 'u2');
  assert.equal(rSleep.matched, true);
  assert.equal(rSleep.localAction, 'sleep_session');

  // After "ngắt đi bé", casual speech MUST be ignored again!
  assert.equal(matcher.parse('cảm ơn nha hôm nay vui quá', 'u2').matched, false);
  console.log('PASS: Wake Word & 5-minute continuous session engine verified!\n');

  console.log('=== 2. Testing Text Cleaner & Google TTS Chunker ===');
  const dirty =
    '## Báo cáo 🚀\n**Chào bạn**! Xem link https://example.com/test nhé.\n```js\nconsole.log(123)\n```\n<@123456> Xong rồi!';
  const cleaned = cleanTextForTTS(dirty);
  assert.ok(!cleaned.includes('```'), 'Code block must be stripped');
  assert.ok(!cleaned.includes('https://'), 'URL must be stripped');
  assert.ok(!cleaned.includes('<@123456>'), 'Raw mention must be stripped');
  assert.ok(cleaned.includes('có một đoạn mã nguồn'), 'Code block replaced nicely');

  const longText = 'Xin chào bạn, đây là đoạn kiểm tra khả năng cắt câu tự động của trợ lý Nexus. '.repeat(6);
  const chunks = splitTextForGoogleTTS(longText, 180);
  assert.ok(chunks.length >= 3);
  for (const c of chunks) {
    assert.ok(c.length <= 180, `Chunk exceeded 180 chars: ${c.length}`);
  }
  console.log(`PASS: Text cleaner & chunker verified (${chunks.length} chunks)!\n`);

  console.log('=== 3. Testing LIVE Google TTS -> FFmpeg 48kHz -> LIVE Google STT ===');
  const phrase = 'Bé ơi, kiểm tra hệ thống trợ lý Nexus';
  const mp3Buf = await fetchGoogleTtsChunk(phrase, { lang: 'vi', slow: false });
  assert.ok(mp3Buf.length > 2000, `Expected real MP3 audio buffer, got ${mp3Buf.length} bytes`);
  console.log(`PASS: Google TTS returned ${mp3Buf.length} bytes of Vietnamese MP3 audio.`);

  // Convert MP3 -> 48kHz stereo 16-bit LE PCM (exact Discord voice receiver format)
  const ff = spawnSync(
    'ffmpeg',
    ['-hide_banner', '-loglevel', 'error', '-i', 'pipe:0', '-f', 's16le', '-ar', '48000', '-ac', '2', 'pipe:1'],
    { input: mp3Buf, maxBuffer: 20 * 1024 * 1024 }
  );
  assert.equal(ff.status, 0, `ffmpeg decode failed: ${ff.stderr?.toString()}`);
  const pcm48kStereo = ff.stdout;
  assert.ok(pcm48kStereo.length > 48000, 'PCM buffer should contain audio');

  const sttResult = await transcribeDiscordPcm(pcm48kStereo, { lang: 'vi-VN' });
  console.log('Google STT output:', sttResult);
  assert.equal(sttResult.skipped, false, 'Live Vietnamese speech should not be skipped');
  assert.ok(sttResult.transcript && sttResult.transcript.length > 0, 'Transcript should be non-empty');

  const liveWake = matcher.parse(sttResult.transcript, 'live-user');
  console.log('Wake Word parse on LIVE STT:', liveWake);
  assert.equal(liveWake.matched, true, `Wake word should match live transcript: "${sttResult.transcript}"`);
  assert.ok(liveWake.command.length > 0, 'Command after "Bé ơi" should be extracted');
  console.log('PASS: LIVE Google TTS -> Discord PCM -> Google STT -> "Bé ơi" pipeline 100% verified!\n');

  console.log('=== 4. Testing LIVE NEXUS Streamable HTTP MCP Server ===');
  const hub = new NexusHub();
  hub.attachBridge({
    getStatus: () => ({ ready: true, watchTextChannelId: '111222333', voice: { connected: false } }),
    speak: (text) => ({ queued: true, preview: text }),
    sendMessage: async (content) => ({ id: 'msg_1', content }),
    readMessages: async () => [{ id: 'msg_0', authorName: 'Muse', content: 'Xin chào!' }],
  });

  // Push a simulated "Bé ơi..." voice command into the hub
  hub.pushVoiceCommand({
    userId: 'u99',
    displayName: 'Admin',
    wakeWord: 'bé ơi',
    command: 'tóm tắt lịch hôm nay',
    rawText: 'Bé ơi tóm tắt lịch hôm nay',
  });

  const { server, port } = await startMcpHttpServer(hub, { host: '127.0.0.1', port: 0 });
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    // Health endpoint
    const healthRes = await fetch(`${baseUrl}/health`);
    assert.equal(healthRes.status, 200);
    const healthJson = await healthRes.json();
    assert.equal(healthJson.ok, true);
    assert.equal(healthJson.unreadVoiceCommands, 1);

    const mcpPost = async (payload) => {
      const headers = {
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
      };
      if (config.mcpAuthToken) {
        headers.Authorization = `Bearer ${config.mcpAuthToken}`;
      }
      const res = await fetch(`${baseUrl}/mcp`, {
        method: 'POST',
        headers,
        body: JSON.stringify(payload),
      });
      const bodyText = await res.text();
      assert.equal(res.status, 200, `MCP HTTP error ${res.status}: ${bodyText}`);
      return JSON.parse(bodyText);
    };

    // MCP initialize
    const initResp = await mcpPost({
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: {
        protocolVersion: '2025-03-26',
        capabilities: {},
        clientInfo: { name: 'muse-test-client', version: '1.0.0' },
      },
    });
    assert.equal(initResp.result.serverInfo.name, 'nexus-discord-voice-mcp');

    // MCP tools/list
    const listResp = await mcpPost({
      jsonrpc: '2.0',
      id: 2,
      method: 'tools/list',
      params: {},
    });
    const toolNames = listResp.result.tools.map((t) => t.name);
    console.log('Registered MCP tools:', toolNames.join(', '));
    for (const expected of ['nexus_status', 'nexus_speak', 'nexus_get_voice_commands', 'nexus_schedule_alert']) {
      assert.ok(toolNames.includes(expected), `Missing MCP tool: ${expected}`);
    }

    // MCP tools/call -> nexus_get_voice_commands
    const cmdResp = await mcpPost({
      jsonrpc: '2.0',
      id: 3,
      method: 'tools/call',
      params: {
        name: 'nexus_get_voice_commands',
        arguments: { unacknowledgedOnly: true, markAcknowledged: true },
      },
    });
    const cmdData = JSON.parse(cmdResp.result.content[0].text);
    assert.equal(cmdData.count, 1);
    assert.equal(cmdData.commands[0].command, 'tóm tắt lịch hôm nay');

    // MCP tools/call -> nexus_schedule_alert + cancel
    const alertResp = await mcpPost({
      jsonrpc: '2.0',
      id: 4,
      method: 'tools/call',
      params: {
        name: 'nexus_schedule_alert',
        arguments: { message: 'Uống nước nhé', delaySeconds: 600 },
      },
    });
    const alertData = JSON.parse(alertResp.result.content[0].text);
    assert.equal(alertData.ok, true);
    const alertId = alertData.alert.id;

    const cancelResp = await mcpPost({
      jsonrpc: '2.0',
      id: 5,
      method: 'tools/call',
      params: {
        name: 'nexus_cancel_alert',
        arguments: { alertId },
      },
    });
    assert.equal(JSON.parse(cancelResp.result.content[0].text).ok, true);

    console.log('PASS: Streamable HTTP MCP Server 100% verified!\n');
  } finally {
    server.close();
  }

  console.log('ALL TESTS PASSED!');
}

runTests().catch((err) => {
  console.error('TEST FAILED:', err);
  process.exit(1);
});
