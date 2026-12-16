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
      PermissionFlagsBits.ReadMessageHistory,
      PermissionFlagsBits.ManageThreads,
    ])
  ) {
    throw new UserError(
      'I need View Channel, Send Messages, Read Message History, and Manage Threads in this channel to check for content and send reminders.',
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

async function hasContentToClear(channel: TextChannel): Promise<boolean> {
  // Existence is enough: include old messages, pins, and attachment-only messages.
  // Fetch fresh data without keeping message content in the cache.
  const messages = await channel.messages.fetch({ limit: 1, cache: false });
  if (messages.size > 0) return true;

  // A thread can remain even when its parent channel has no messages.
  const active = await channel.threads.fetchActive(false);
  if (active.threads.size > 0) return true;
  for (const type of ['public', 'private'] as const) {
    const archived = await channel.threads.fetchArchived(
      { type, fetchAll: true, limit: 1 },
      false,
    );
    if (archived.threads.size > 0) return true;
  }
  return false;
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
    // Leave the reminder unclaimed so new content can trigger it before the deadline.
    if (!(await hasContentToClear(channel))) return 'cancelled';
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
