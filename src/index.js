import { config, loadRuntimeState } from './config.js';
import { NexusHub } from './core/hub.js';
import { NexusDiscordBot } from './discord/bot.js';
import { startMcpHttpServer } from './mcp/httpServer.js';

async function main() {
  console.log('==============================================================');
  console.log('  NEXUS — Personal Cloud AI Assistant');
  console.log('  muse-discord (Muse AI) · OpenJarvis (Voice/STT/TTS) · MCP');
  console.log('==============================================================');

  loadRuntimeState();

  const hub = new NexusHub();
  hub.loadAlerts();

  const bot = new NexusDiscordBot(hub);

  let mcpHttp = null;
  if (config.mcpHttpEnabled) {
    mcpHttp = await startMcpHttpServer(hub);
  }

  await bot.start();

  const shutdown = async (signal) => {
    console.log(`\n[NEXUS] Received ${signal}, shutting down cleanly...`);
    try {
      await bot.stop();
      if (mcpHttp?.server) {
        mcpHttp.server.close();
      }
    } finally {
      process.exit(0);
    }
  };

  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
}

main().catch((err) => {
  console.error('[NEXUS] Fatal startup error:', err.message);
  process.exit(1);
});
