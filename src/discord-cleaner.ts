import {
  ChannelType,
  PermissionFlagsBits,
  Routes,
  type Client,
  type TextChannel,
} from 'discord.js';
import { hasDiscordCode, UserError } from './errors.js';
import { purgeMessages, purgeThreads, type ThreadReference } from './purge.js';
import type { ChannelCleaner } from './scheduler.js';

export const CLEANUP_PERMISSIONS = [
  PermissionFlagsBits.ViewChannel,
  PermissionFlagsBits.ReadMessageHistory,
  PermissionFlagsBits.ManageMessages,
  PermissionFlagsBits.ManageThreads,
];

export async function assertCleanupPermissions(
  channel: TextChannel,
): Promise<void> {
  const bot = await channel.guild.members.fetchMe();
  if (!channel.permissionsFor(bot)?.has(CLEANUP_PERMISSIONS)) {
    throw new UserError(
      'I need View Channel, Read Message History, Manage Messages, and Manage Threads in this channel.',
    );
  }
}

export function createDiscordCleaner(client: Client): ChannelCleaner {
  return async (record, cutoff, shouldContinue) => {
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
        'This schedule requires its original server text channel.',
      );
    }
    await assertCleanupPermissions(channel);

    await purgeThreads(
      {
        async fetchActive() {
          const page = await channel.threads.fetchActive(false);
          return [...page.threads.values()].map(toThreadReference);
        },
        async fetchArchived(type, before) {
          const page = await channel.threads.fetchArchived(
            {
              type,
              fetchAll: true,
              limit: 100,
              ...(before === undefined ? {} : { before: new Date(before) }),
            },
            false,
          );
          return {
            threads: [...page.threads.values()].map(toThreadReference),
            hasMore: page.hasMore ?? false,
          };
        },
        async deleteThread(id) {
          await client.rest.delete(Routes.channel(id), {
            reason: 'Scheduled 12-hour temporary channel reset',
          });
        },
      },
      cutoff,
      shouldContinue,
    );

    await purgeMessages(
      {
        async fetchBefore(before) {
          const messages = await channel.messages.fetch({
            limit: 100,
            before,
            cache: false,
          });
          return [...messages.values()].map((message) => ({
            id: message.id,
            createdTimestamp: message.createdTimestamp,
          }));
        },
        async bulkDelete(ids) {
          await channel.bulkDelete(ids);
        },
        async deleteOne(id) {
          await channel.messages.delete(id);
        },
      },
      cutoff,
      shouldContinue,
    );
    return 'cleaned';
  };
}

function toThreadReference(thread: {
  id: string;
  createdTimestamp: number | null;
  archiveTimestamp: number | null;
}): ThreadReference {
  return {
    id: thread.id,
    createdTimestamp:
      thread.createdTimestamp ??
      Number(BigInt(thread.id) >> 22n) + 1_420_070_400_000,
    archivedAt: thread.archiveTimestamp,
  };
}
