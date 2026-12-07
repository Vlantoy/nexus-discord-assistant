import { Client, EmbedBuilder, Events, GatewayIntentBits, REST, Routes } from 'discord.js';
import { config, runtimeState, saveRuntimeState } from '../config.js';
import { VoiceManager } from '../voice/voiceManager.js';
import { getSlashCommandPayloads } from './commands.js';

export class NexusDiscordBot {
  constructor(hub) {
    this.hub = hub;
    this.suppressedMessageIds = new Set();

    this.client = new Client({
      intents: [
        GatewayIntentBits.Guilds,
        GatewayIntentBits.GuildMessages,
        GatewayIntentBits.GuildVoiceStates,
        GatewayIntentBits.MessageContent,
      ],
    });

    this.voice = new VoiceManager(this.client, {
      onVoiceCommand: (cmd) => this._handleVoiceCommand(cmd),
      onBareWake: (info) => this._handleBareWake(info),
    });

    this._bindEvents();
    this._bindHubBridge();
  }

  async start() {
    if (!config.discordToken) {
      throw new Error(
        'Thiếu DISCORD_TOKEN trong file .env! Hãy copy .env.example thành .env và điền Discord Bot Token.'
      );
    }
    await this.client.login(config.discordToken);
  }

  async stop() {
    this.voice.leave();
    await this.client.destroy();
  }

  _bindHubBridge() {
    this.hub.attachBridge({
      getStatus: () => ({
        ready: this.client.isReady(),
        botUser: this.client.user ? `${this.client.user.tag} (${this.client.user.id})` : null,
        watchTextChannelId: runtimeState.watchTextChannelId || null,
        museBotId: runtimeState.museBotId || null,
        readMode: runtimeState.readMode,
        voice: this.voice.getStatus(),
      }),
      speak: (text, options) => this.voice.speak(text, options),
      stopSpeaking: () => this.voice.stopSpeaking(),
      skipSpeaking: () => this.voice.skipSpeaking(),
      sendMessage: async (content, options = {}) => {
        const channelId = options.channelId || runtimeState.watchTextChannelId;
        if (!channelId) {
          throw new Error('Chưa cấu hình WATCH_TEXT_CHANNEL_ID (dùng /nexus watch #kênh trước).');
        }
        const channel = await this.client.channels.fetch(channelId);
        if (!channel || !channel.isTextBased()) {
          throw new Error(`Không tìm thấy kênh text hợp lệ với ID ${channelId}.`);
        }
        const sent = await channel.send({ content });
        if (options.suppressWatcher) {
          this._rememberSuppressed(sent.id);
        }
        if (options.speak) {
          this.voice.speak(content, { source: 'sent-message' });
        }
        return {
          id: sent.id,
          channelId: sent.channelId,
          url: sent.url,
          content: sent.content,
        };
      },
      readMessages: async ({ channelId, limit = 15 } = {}) => {
        const targetId = channelId || runtimeState.watchTextChannelId;
        if (!targetId) {
          throw new Error('Chưa cấu hình WATCH_TEXT_CHANNEL_ID.');
        }
        const channel = await this.client.channels.fetch(targetId);
        if (!channel || !channel.isTextBased()) {
          throw new Error(`Không tìm thấy kênh text hợp lệ với ID ${targetId}.`);
        }
        const fetched = await channel.messages.fetch({ limit: Math.min(50, Math.max(1, limit)) });
        return Array.from(fetched.values())
          .reverse()
          .map((m) => ({
            id: m.id,
            authorId: m.author.id,
            authorName: m.member?.displayName || m.author.username,
            isBot: m.author.bot,
            content: this._extractReadableContent(m),
            createdAt: m.createdAt.toISOString(),
          }));
      },
      joinVoice: async (voiceChannelId) => {
        const ch = await this.client.channels.fetch(voiceChannelId);
        return this.voice.join(ch);
      },
      leaveVoice: () => this.voice.leave(),
      setWatchChannel: (channelId) => {
        saveRuntimeState({ watchTextChannelId: channelId });
      },
    });
  }

  _rememberSuppressed(messageId) {
    this.suppressedMessageIds.add(messageId);
    if (this.suppressedMessageIds.size > 200) {
      const first = this.suppressedMessageIds.values().next().value;
      this.suppressedMessageIds.delete(first);
    }
  }

  _bindEvents() {
    this.client.once(Events.ClientReady, async (readyClient) => {
      console.log(`[Discord] Logged in as ${readyClient.user.tag} (${readyClient.user.id})`);
      await this._registerSlashCommands(readyClient);

      if (config.autoJoinVoiceChannelId) {
        try {
          const ch = await readyClient.channels.fetch(config.autoJoinVoiceChannelId);
          if (ch?.isVoiceBased()) {
            await this.voice.join(ch);
          }
        } catch (err) {
          console.warn('[Discord] Auto-join voice channel failed:', err.message);
        }
      }
    });

    // -------------------------------------------------------------------------
    // OUTGOING VOICE: Watch 1 specific Text Channel -> Read aloud in Google TTS
    // -------------------------------------------------------------------------
    this.client.on(Events.MessageCreate, (message) => {
      const watchId = runtimeState.watchTextChannelId;
      if (!watchId || message.channelId !== watchId) return;

      // Never read our own messages or suppressed system/echo messages
      if (message.author.id === this.client.user?.id) return;
      if (this.suppressedMessageIds.has(message.id)) return;

      if (!this._shouldReadMessage(message)) return;

      const textToRead = this._extractReadableContent(message);
      if (!textToRead) return;

      if (!this.voice.isConnected()) {
        if (config.debugIgnoredSpeech) {
          console.log('[Watcher] New watched message arrived, but bot is not in a Voice Channel.');
        }
        return;
      }

      console.log(`[Watcher -> GoogleTTS] ${message.author.username}: "${textToRead.slice(0, 120)}"`);
      this.voice.speak(textToRead, { source: 'watched-channel' });
    });

    // Slash commands
    this.client.on(Events.InteractionCreate, async (interaction) => {
      if (!interaction.isChatInputCommand()) return;
      if (interaction.commandName !== 'nexus') return;
      await this._handleSlashCommand(interaction);
    });
  }

  _shouldReadMessage(message) {
    const mode = runtimeState.readMode || 'muse_and_alerts';
    const museId = runtimeState.museBotId;

    if (mode === 'all') {
      return true;
    }

    if (mode === 'muse_only') {
      if (museId) return message.author.id === museId;
      return message.author.bot || Boolean(message.webhookId);
    }

    // Default: "muse_and_alerts" -> read Muse bot replies, other bots, and webhooks/alerts
    if (museId && message.author.id === museId) return true;
    if (message.author.bot || message.webhookId) return true;
    return false;
  }

  _extractReadableContent(message) {
    const parts = [];
    if (message.cleanContent && message.cleanContent.trim()) {
      parts.push(message.cleanContent.trim());
    }
    if (Array.isArray(message.embeds) && message.embeds.length > 0) {
      for (const embed of message.embeds) {
        if (embed.title) parts.push(embed.title);
        if (embed.description) parts.push(embed.description);
      }
    }
    return parts.join('. ').trim();
  }

  // ---------------------------------------------------------------------------
  // INCOMING VOICE: User says "Bé ơi, <lệnh>" -> Forward to Muse AI (Discord + MCP)
  // ---------------------------------------------------------------------------
  async _handleBareWake(info) {
    // Only logged locally — never spams Discord text channel when user just says "Bé ơi"
    if (config.debugIgnoredSpeech) {
      console.log(`[Wake] Bare wake from ${info.displayName}`);
    }
  }

  async _handleVoiceCommand(cmd) {
    let discordMessageUrl = null;
    let discordMessageId = null;

    // 1. Forward to watched text channel (tagging muse-discord bot if MUSE_BOT_ID is configured)
    const watchId = runtimeState.watchTextChannelId;
    if (watchId) {
      try {
        const channel = await this.client.channels.fetch(watchId);
        if (channel?.isTextBased()) {
          const museMention = runtimeState.museBotId ? `<@${runtimeState.museBotId}> ` : '';
          const prefix = config.voiceForwardPrefix ? `${config.voiceForwardPrefix} ` : '';
          const payload = `${museMention}${prefix}**${cmd.displayName}**: ${cmd.command}`;

          const sent = await channel.send({
            content: payload,
            allowedMentions: runtimeState.museBotId
              ? { users: [runtimeState.museBotId] }
              : { parse: [] },
          });
          this._rememberSuppressed(sent.id);
          discordMessageId = sent.id;
          discordMessageUrl = sent.url;
        }
      } catch (err) {
        console.error('[Voice -> Discord] Failed to forward voice command to text channel:', err.message);
      }
    }

    // 2. Push to NEXUS MCP Command Queue (so Muse AI connected via MCP receives it directly too!)
    this.hub.pushVoiceCommand({
      ...cmd,
      channelId: watchId || null,
      discordMessageId,
      discordMessageUrl,
    });
  }

  async _registerSlashCommands(readyClient) {
    const rest = new REST({ version: '10' }).setToken(config.discordToken);
    const body = getSlashCommandPayloads();
    try {
      if (config.guildId) {
        await rest.put(Routes.applicationGuildCommands(readyClient.user.id, config.guildId), { body });
        console.log(`[Discord] Registered /nexus slash commands for guild ${config.guildId}.`);
      } else {
        await rest.put(Routes.applicationCommands(readyClient.user.id), { body });
        console.log('[Discord] Registered global /nexus slash commands.');
      }
    } catch (err) {
      console.warn('[Discord] Failed to register slash commands:', err.message);
    }
  }

  async _handleSlashCommand(interaction) {
    const sub = interaction.options.getSubcommand();

    try {
      if (sub === 'join') {
        await interaction.deferReply({ ephemeral: true });
        const chosen = interaction.options.getChannel('channel') || interaction.member?.voice?.channel;
        if (!chosen) {
          await interaction.editReply('❌ Bạn hãy vào 1 kênh thoại trước hoặc chọn kênh trong `/nexus join channel:#...`.');
          return;
        }
        await this.voice.join(chosen);
        await interaction.editReply(
          `✅ NEXUS đã vào kênh thoại **#${chosen.name}**!\n` +
            `• Chiều đọc: theo dõi kênh ${runtimeState.watchTextChannelId ? `<#${runtimeState.watchTextChannelId}>` : '*(chưa chọn — dùng `/nexus watch`)*'}\n` +
            `• Chiều nghe: gọi **"Bé ơi, ..."** để gửi lệnh cho Muse AI (các câu nói thường sẽ bị bỏ qua).`
        );
        return;
      }

      if (sub === 'leave') {
        this.voice.leave();
        await interaction.reply({ content: '👋 NEXUS đã rời kênh thoại.', ephemeral: true });
        return;
      }

      if (sub === 'watch') {
        const channel = interaction.options.getChannel('channel', true);
        saveRuntimeState({ watchTextChannelId: channel.id });
        await interaction.reply({
          content: `👀 NEXUS sẽ chuyên đọc tin nhắn mới từ kênh <#${channel.id}> bằng giọng Google (chế độ: \`${runtimeState.readMode}\`).`,
          ephemeral: true,
        });
        return;
      }

      if (sub === 'muse') {
        const user = interaction.options.getUser('bot', true);
        saveRuntimeState({ museBotId: user.id });
        await interaction.reply({
          content:
            `🤖 Đã liên kết bot Muse: <@${user.id}>.\n` +
            `Khi bạn nói **"Bé ơi, <lệnh>"**, NEXUS sẽ tự tag <@${user.id}> trong kênh theo dõi!\n` +
            `*(Nhớ bảo Muse đặt \`who.bots = when-addressed\` trong kênh đó để Muse nhận lệnh từ NEXUS nhé!)*`,
          ephemeral: true,
        });
        return;
      }

      if (sub === 'readmode') {
        const mode = interaction.options.getString('mode', true);
        saveRuntimeState({ readMode: mode });
        await interaction.reply({
          content: `🔊 Đã đổi chế độ lọc đọc kênh sang: \`${mode}\`.`,
          ephemeral: true,
        });
        return;
      }

      if (sub === 'say') {
        const text = interaction.options.getString('text', true);
        if (!this.voice.isConnected()) {
          await interaction.reply({
            content: '❌ Bot chưa ở trong kênh thoại nào. Hãy dùng `/nexus join` trước!',
            ephemeral: true,
          });
          return;
        }
        const res = this.voice.speak(text, { source: 'slash-say', force: true });
        await interaction.reply({
          content: res.queued ? `🗣️ Đang đọc bằng giọng Google (${res.chunks} đoạn).` : `⚠️ Không đọc được (${res.reason}).`,
          ephemeral: true,
        });
        return;
      }

      if (sub === 'stop') {
        this.voice.stopSpeaking();
        await interaction.reply({ content: '⏹️ Đã dừng đọc và xóa hàng đợi.', ephemeral: true });
        return;
      }

      if (sub === 'skip') {
        this.voice.skipSpeaking();
        await interaction.reply({ content: '⏭️ Đã bỏ qua đoạn đang đọc.', ephemeral: true });
        return;
      }

      if (sub === 'mute') {
        this.voice.stopSpeaking();
        saveRuntimeState({ ttsMuted: true });
        await interaction.reply({ content: '🔇 Đã tạm tắt giọng đọc Google TTS.', ephemeral: true });
        return;
      }

      if (sub === 'unmute') {
        saveRuntimeState({ ttsMuted: false });
        await interaction.reply({ content: '🔊 Đã bật lại giọng đọc Google TTS.', ephemeral: true });
        return;
      }

      if (sub === 'remind') {
        const seconds = interaction.options.getInteger('seconds', true);
        const msg = interaction.options.getString('message', true);
        const alert = this.hub.scheduleAlert({
          message: msg,
          delaySeconds: seconds,
          speak: true,
          postToChannel: Boolean(runtimeState.watchTextChannelId),
          createdBy: interaction.user.username,
        });
        await interaction.reply({
          content: `⏰ Đã đặt nhắc nhở \`${alert.id}\` sau **${seconds}s**: "${msg}"`,
          ephemeral: true,
        });
        return;
      }

      if (sub === 'status') {
        const st = this.hub.bridge.getStatus();
        const embed = new EmbedBuilder()
          .setTitle('🌐 NEXUS — Personal Cloud AI Assistant')
          .setColor(st.voice.connected ? 0x22c55e : 0xf59e0b)
          .addFields(
            {
              name: '🎙️ Kênh Voice (OpenJarvis)',
              value: st.voice.connected ? `<#${st.voice.voiceChannelId}> (DAVE E2EE)` : 'Chưa kết nối (`/nexus join`)',
              inline: true,
            },
            {
              name: '💬 Kênh Text đang đọc',
              value: st.watchTextChannelId ? `<#${st.watchTextChannelId}>` : 'Chưa chọn (`/nexus watch`)',
              inline: true,
            },
            {
              name: '🤖 Muse Bot (muse-discord)',
              value: st.museBotId ? `<@${st.museBotId}>` : 'Chưa gán (`/nexus muse`)',
              inline: true,
            },
            {
              name: '🗣️ Wake Word',
              value: `\`${st.voice.wakeWords.join('`, `')}\``,
              inline: false,
            },
            {
              name: '🔌 MCP Server (Muse AI)',
              value: config.mcpHttpEnabled
                ? `Online tại \`http://${config.mcpHost}:${config.mcpPort}/mcp\`\nChế độ đọc: \`${st.readMode}\` · TTS Muted: \`${st.voice.tts.muted}\``
                : 'Đã tắt',
              inline: false,
            }
          )
          .setTimestamp();

        await interaction.reply({ embeds: [embed], ephemeral: true });
      }
    } catch (err) {
      const replyText = `❌ Lỗi: ${err.message}`;
      if (interaction.deferred || interaction.replied) {
        await interaction.editReply(replyText);
      } else {
        await interaction.reply({ content: replyText, ephemeral: true });
      }
    }
  }
}
