import { ChannelType, SlashCommandBuilder } from 'discord.js';

export const nexusSlashCommand = new SlashCommandBuilder()
  .setName('nexus')
  .setDescription('Điều khiển trợ lý giọng nói NEXUS (OpenJarvis + Muse AI MCP)')
  .addSubcommand((sub) =>
    sub
      .setName('join')
      .setDescription('Gọi NEXUS vào kênh thoại (Voice Channel) để nghe "Bé ơi..." và đọc giọng Google')
      .addChannelOption((opt) =>
        opt
          .setName('channel')
          .setDescription('Kênh thoại cụ thể (để trống = vào kênh thoại bạn đang ngồi)')
          .addChannelTypes(ChannelType.GuildVoice, ChannelType.GuildStageVoice)
          .setRequired(false)
      )
  )
  .addSubcommand((sub) =>
    sub.setName('leave').setDescription('Cho NEXUS rời khỏi kênh thoại hiện tại')
  )
  .addSubcommand((sub) =>
    sub
      .setName('watch')
      .setDescription('Chọn kênh text cụ thể để NEXUS chuyên đọc tin nhắn mới bằng giọng Google')
      .addChannelOption((opt) =>
        opt
          .setName('channel')
          .setDescription('Kênh text cần theo dõi (ví dụ #muse-chat)')
          .addChannelTypes(ChannelType.GuildText, ChannelType.PublicThread, ChannelType.PrivateThread)
          .setRequired(true)
      )
  )
  .addSubcommand((sub) =>
    sub
      .setName('muse')
      .setDescription('Chỉ định bot muse-discord để NEXUS tự @mention khi bạn nói "Bé ơi..."')
      .addUserOption((opt) =>
        opt.setName('bot').setDescription('Chọn bot Muse trên server').setRequired(true)
      )
  )
  .addSubcommand((sub) =>
    sub
      .setName('readmode')
      .setDescription('Chọn đối tượng tin nhắn sẽ được đọc to trong kênh theo dõi')
      .addStringOption((opt) =>
        opt
          .setName('mode')
          .setDescription('Chế độ lọc tin nhắn cần đọc')
          .setRequired(true)
          .addChoices(
            { name: 'Muse & Alerts/Webhook (Khuyên dùng)', value: 'muse_and_alerts' },
            { name: 'Tất cả tin nhắn trong kênh', value: 'all' },
            { name: 'Chỉ riêng bot Muse', value: 'muse_only' }
          )
      )
  )
  .addSubcommand((sub) =>
    sub
      .setName('say')
      .setDescription('Test giọng Google TTS đọc thử 1 câu ngay lập tức')
      .addStringOption((opt) =>
        opt.setName('text').setDescription('Nội dung cần đọc').setRequired(true)
      )
  )
  .addSubcommand((sub) => sub.setName('stop').setDescription('Dừng đọc và xóa toàn bộ hàng đợi giọng Google'))
  .addSubcommand((sub) => sub.setName('skip').setDescription('Bỏ qua câu đang đọc hiện tại'))
  .addSubcommand((sub) => sub.setName('mute').setDescription('Tắt tạm thời giọng đọc Google TTS'))
  .addSubcommand((sub) => sub.setName('unmute').setDescription('Bật lại giọng đọc Google TTS'))
  .addSubcommand((sub) =>
    sub
      .setName('remind')
      .setDescription('Đặt nhắc nhở OpenJarvis (báo bằng giọng Google + tin nhắn kênh)')
      .addIntegerOption((opt) =>
        opt
          .setName('seconds')
          .setDescription('Sau bao nhiêu giây thì nhắc (ví dụ: 300 = 5 phút)')
          .setMinValue(5)
          .setMaxValue(604800)
          .setRequired(true)
      )
      .addStringOption((opt) =>
        opt.setName('message').setDescription('Nội dung nhắc nhở').setRequired(true)
      )
  )
  .addSubcommand((sub) =>
    sub.setName('status').setDescription('Xem trạng thái NEXUS Voice, kênh đang đọc, Muse Bot & MCP Server')
  );

export function getSlashCommandPayloads() {
  return [nexusSlashCommand.toJSON()];
}
