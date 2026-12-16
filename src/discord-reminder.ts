import { createHash } from 'node:crypto';
import {
  ChannelType,
  PermissionFlagsBits,
  Routes,
  type Client,
  type GuildMember,
  type TextChannel,
} from 'discord.js';
import { hasDiscordCode, UserError } from './errors.js';
import type { ChannelReminder } from './scheduler.js';

export function reminderMention(target: string): string {
  return target === 'everyone' ? '@everyone' : `<@&${target}>`;
}

export async function assertReminderPermissions(
  channel: TextChannel,
  target: string,
  moderator?: GuildMember,
): Promise<void> {
  let needsMentionEveryone = target === 'everyone';
  if (!needsMentionEveryone) {
    const role = await channel.guild.roles.fetch(target, { force: true });
    if (!role || role.id === channel.guildId) {
      throw new UserError('Choose an existing role in this server.');
    }
    needsMentionEveryone = !role.mentionable;
  }
  if (
    moderator &&
    needsMentionEveryone &&
    !channel.permissionsFor(moderator)?.has(PermissionFlagsBits.MentionEveryone)
  ) {
    throw new UserError(
      'You need Mention Everyone in the selected channel to configure this ping, or choose a mentionable role.',
    );
  }
  const bot = await channel.guild.members.fetchMe();
  const permissions = channel.permissionsFor(bot);
  if (
    !permissions?.has([
      PermissionFlagsBits.ViewChannel,
      PermissionFlagsBits.SendMessages,
    ])
  ) {
    throw new UserError(
      'I need View Channel and Send Messages in this channel to send reminders.',
    );
  }
  if (
    needsMentionEveryone &&
    !permissions.has(PermissionFlagsBits.MentionEveryone)
  ) {
    throw new UserError(
      'I need Mention Everyone in this channel for this ping, or choose a mentionable role.',
    );
  }
}

export function createDiscordReminder(client: Client): ChannelReminder {
  return async (record, beforeSend) => {
    if (record.reminderTarget === null) return 'cancelled';
    let channel;
    try {
      channel = await client.channels.fetch(record.channelId, { force: true });
    } catch (error) {
      if (hasDiscordCode(error, 10003)) return 'missing';
      throw error;
    }
    if (!channel) return 'missing';
    if (
      channel.type !== ChannelType.GuildText ||
      channel.guildId !== record.guildId
    ) {
      throw new UserError(
        'This reminder requires its original server text channel.',
      );
    }
    await assertReminderPermissions(channel, record.reminderTarget);
    const timestamp = Math.floor(record.nextCleanupAt / 1_000);
    const nonce = createHash('sha256')
      .update(`${record.channelId}:${record.enabledAt}:${record.nextCleanupAt}`)
      .digest('hex')
      .slice(0, 24);
    // Recheck the schedule and persist the attempt immediately before dispatch.
    if (!beforeSend()) return 'cancelled';
    await client.rest.post(Routes.channelMessages(channel.id), {
      body: {
        content: `${reminderMention(record.reminderTarget)} Reminder: all messages, photos, attachments, pins, and threads in this channel are scheduled for deletion <t:${timestamp}:R> (<t:${timestamp}:F>). The channel itself will remain.`,
        allowed_mentions:
          record.reminderTarget === 'everyone'
            ? { parse: ['everyone'], users: [], roles: [] }
            : { parse: [], users: [], roles: [record.reminderTarget] },
        nonce,
        enforce_nonce: true,
      },
    });
    return 'sent';
  };
}
