import {
  ChannelType,
  MessageFlags,
  PermissionFlagsBits,
  type ChatInputCommandInteraction,
  type Guild,
  type TextChannel,
} from 'discord.js';
import {
  assertCleanupPermissions,
  CLEANUP_PERMISSIONS,
} from './discord-cleaner.js';
import { safeError, UserError } from './errors.js';
import { ChannelStore, type TemporaryChannel } from './store.js';
import type { CleanupScheduler } from './scheduler.js';
import { REMINDER_LEAD_MS } from './config.js';
import {
  assertReminderPermissions,
  reminderMention,
} from './discord-reminder.js';

export const TEMPORARY_NOTICE =
  'Temporary channel: all messages, photos, attachments, pins, and threads are deleted every 12 hours.';

const pendingChannelCommands = new Map<string, Promise<void>>();

async function serializeChannelCommand(
  key: string,
  operation: () => Promise<void>,
): Promise<void> {
  const previous = pendingChannelCommands.get(key) ?? Promise.resolve();
  const current = previous.catch(() => {}).then(operation);
  pendingChannelCommands.set(key, current);
  try {
    await current;
  } finally {
    if (pendingChannelCommands.get(key) === current)
      pendingChannelCommands.delete(key);
  }
}

function discordTime(timestamp: number): string {
  return `<t:${Math.floor(timestamp / 1_000)}:F>`;
}

function reminderStatus(record: TemporaryChannel): string {
  if (record.reminderTarget === null) return 'Reminder: disabled.';
  const setting = `Reminder: ${reminderMention(record.reminderTarget)}, 1 hour before each automatic reset if messages or threads remain.`;
  let delivery: string;
  if (record.reminderAttemptedFor === record.nextCleanupAt) {
    delivery =
      record.reminderSentAt !== null
        ? `Reminder for this reset sent: ${discordTime(record.reminderSentAt)}.`
        : 'Reminder delivery is in progress or unconfirmed; no further ping will be sent for this reset.';
  } else if (record.nextCleanupAt <= Date.now()) {
    delivery = 'The reminder window for this reset has passed.';
  } else {
    delivery = `Next reminder: ${discordTime(record.nextCleanupAt - REMINDER_LEAD_MS)}.`;
  }
  return [
    setting,
    delivery,
    record.reminderError ? `Reminder problem: ${record.reminderError}` : '',
    record.reminderRetryAt !== null &&
    record.reminderRetryAt < record.nextCleanupAt
      ? `Reminder retry: ${discordTime(record.reminderRetryAt)}.`
      : '',
  ]
    .filter(Boolean)
    .join('\n');
}

async function selectedChannel(
  interaction: ChatInputCommandInteraction,
  guild: Guild,
): Promise<TextChannel> {
  const selected = interaction.options.getChannel('channel', true);
  const channel = await guild.channels.fetch(selected.id, { force: true });
  if (!channel || channel.type !== ChannelType.GuildText) {
    throw new UserError('Choose a regular text channel in this server.');
  }
  const member = await guild.members.fetch(interaction.user.id);
  if (
    !channel
      .permissionsFor(member)
      ?.has([
        PermissionFlagsBits.ViewChannel,
        PermissionFlagsBits.ManageChannels,
      ])
  ) {
    throw new UserError(
      'You need View Channel and Manage Channels in the selected channel.',
    );
  }
  return channel;
}

async function createChannel(
  interaction: ChatInputCommandInteraction,
  guild: Guild,
  store: ChannelStore,
): Promise<string> {
  const name = interaction.options
    .getString('name', true)
    .trim()
    .toLowerCase()
    .replace(/\s+/g, '-');
  if (!/^[\p{L}\p{N}_-]{1,100}$/u.test(name)) {
    throw new UserError(
      'Use letters, numbers, spaces, hyphens, or underscores for the channel name.',
    );
  }
  const selectedCategory = interaction.options.getChannel('category');
  const category = selectedCategory
    ? await guild.channels.fetch(selectedCategory.id, { force: true })
    : null;
  if (
    selectedCategory &&
    (!category || category.type !== ChannelType.GuildCategory)
  ) {
    throw new UserError('Choose a category in this server.');
  }
  const member = await guild.members.fetch(interaction.user.id);
  const bot = await guild.members.fetchMe();
  const memberPermissions = category
    ? category.permissionsFor(member)
    : member.permissions;
  const botPermissions = category
    ? category.permissionsFor(bot)
    : bot.permissions;
  if (
    !memberPermissions?.has([
      PermissionFlagsBits.ViewChannel,
      PermissionFlagsBits.ManageChannels,
    ])
  ) {
    throw new UserError(
      'You need View Channel and Manage Channels in the destination.',
    );
  }
  if (
    !botPermissions?.has([
      ...CLEANUP_PERMISSIONS,
      PermissionFlagsBits.ManageChannels,
    ])
  ) {
    throw new UserError(
      'I need View Channel, Manage Channels, Read Message History, Manage Messages, and Manage Threads in the destination.',
    );
  }

  const channel = await guild.channels.create({
    name,
    type: ChannelType.GuildText,
    topic: TEMPORARY_NOTICE,
    ...(category ? { parent: category.id } : {}),
    reason: `Temporary channel requested by ${interaction.user.id}`,
  });
  try {
    await assertCleanupPermissions(channel);
    const record = store.enable(
      channel.id,
      guild.id,
      interaction.user.id,
      Date.now(),
    );
    return `Created <#${channel.id}>. Its first reset is ${discordTime(record.nextCleanupAt)}, then every 12 hours. Messages, photos, pins, and threads will be deleted.`;
  } catch (error) {
    console.error(
      `Setup failed for created channel ${channel.id}: ${safeError(error)}`,
    );
    // Keep an already-created channel: users may have started posting in it.
    throw new UserError(
      `Created <#${channel.id}>, but automatic cleanup could not be enabled. Fix permissions or storage, then use /temporary enable for this channel.`,
    );
  }
}

export async function handleCommand(
  interaction: ChatInputCommandInteraction,
  store: ChannelStore,
  scheduler: Pick<CleanupScheduler, 'forceClear'>,
): Promise<void> {
  if (interaction.commandName !== 'temporary') return;
  try {
    if (!interaction.inGuild() || !interaction.guild) {
      throw new UserError('Use this command inside a server.');
    }
    if (
      !interaction.memberPermissions?.has(PermissionFlagsBits.ManageChannels)
    ) {
      throw new UserError(
        'You need Manage Channels to manage temporary channels.',
      );
    }
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    const guild = interaction.guild;
    const subcommand = interaction.options.getSubcommand();
    if (subcommand === 'create') {
      await interaction.editReply(
        await createChannel(interaction, guild, store),
      );
      return;
    }
    const channelId = interaction.options.getChannel('channel', true).id;
    const execute = async () => {
      const channel = await selectedChannel(interaction, guild);
      const record = store.get(channel.id);
      if (subcommand === 'status') {
        if (!record) {
          await interaction.editReply(
            `<#${channel.id}> is not scheduled for cleanup.`,
          );
          return;
        }
        await interaction.editReply(
          [
            `<#${channel.id}> resets every 12 hours. Next scheduled reset: ${discordTime(record.nextCleanupAt)}.`,
            reminderStatus(record),
            record.lastCleanedAt
              ? `Last completed reset: ${discordTime(record.lastCleanedAt)}.`
              : 'No reset has completed yet.',
            record.lastError
              ? `Last reset failed: ${record.lastError} Retry: ${discordTime(record.retryAt!)}.`
              : '',
            record.pendingCutoffAt && !record.lastError
              ? 'A reset is in progress or awaiting recovery.'
              : '',
          ]
            .filter(Boolean)
            .join('\n'),
        );
      } else if (subcommand === 'reminder') {
        if (!record)
          throw new UserError(
            'Enable this channel first with /temporary enable.',
          );
        const enabled = interaction.options.getBoolean('enabled', true);
        let target: string | null = null;
        if (enabled) {
          const role = interaction.options.getRole('role');
          target = role && role.id !== guild.id ? role.id : 'everyone';
          const member = await guild.members.fetch(interaction.user.id);
          await assertReminderPermissions(channel, target, member);
        }
        const updated = store.configureReminder(channel.id, target);
        await interaction.editReply(
          `<#${channel.id}>\n${reminderStatus(updated)}`,
        );
      } else if (subcommand === 'clear') {
        if (!interaction.options.getBoolean('confirm', true)) {
          throw new UserError(
            'Set confirm to true to delete all messages, photos, pins, and threads now.',
          );
        }
        if (!record)
          throw new UserError(
            'Enable this channel first with /temporary enable.',
          );
        await assertCleanupPermissions(channel);
        await interaction.editReply(
          `Clearing <#${channel.id}> now. Large histories can take a while; /temporary status shows the result.`,
        );
        await scheduler.forceClear(channel.id);
        const next = store.get(channel.id);
        await interaction.editReply(
          `Cleared <#${channel.id}>.${next ? ` Next automatic reset: ${discordTime(next.nextCleanupAt)}.` : ''}`,
        );
      } else if (subcommand === 'enable') {
        if (!interaction.options.getBoolean('confirm', true)) {
          throw new UserError(
            'Set confirm to true to schedule deletion of all messages, photos, pins, and threads every 12 hours.',
          );
        }
        if (record) {
          await interaction.editReply(
            `Already enabled for <#${channel.id}>. Next reset: ${discordTime(record.nextCleanupAt)}.`,
          );
          return;
        }
        await assertCleanupPermissions(channel);
        const bot = await guild.members.fetchMe();
        if (
          !channel.permissionsFor(bot)?.has(PermissionFlagsBits.ManageChannels)
        ) {
          throw new UserError(
            'I need Manage Channels here to add the reset notice to the channel topic.',
          );
        }
        const topic = channel.topic ?? '';
        const newTopic = topic.includes(TEMPORARY_NOTICE)
          ? topic
          : [topic, TEMPORARY_NOTICE].filter(Boolean).join('\n');
        if (newTopic.length > 1_024) {
          throw new UserError(
            'Shorten the channel topic so I can add the reset notice.',
          );
        }
        await channel.setTopic(
          newTopic,
          `Temporary cleanup enabled by ${interaction.user.id}`,
        );
        const enabled = store.enable(
          channel.id,
          guild.id,
          interaction.user.id,
          Date.now(),
        );
        await interaction.editReply(
          `Enabled for <#${channel.id}>. First reset: ${discordTime(enabled.nextCleanupAt)}, then every 12 hours. Existing history, photos, pins, and threads are included.`,
        );
      } else if (subcommand === 'disable') {
        const disabled = store.disable(channel.id);
        if (!disabled) {
          await interaction.editReply(
            `<#${channel.id}> is not scheduled for cleanup.`,
          );
          return;
        }
        let note = '';
        if (channel.topic?.includes(TEMPORARY_NOTICE)) {
          try {
            await channel.setTopic(
              channel.topic.replace(TEMPORARY_NOTICE, '').trim(),
              'Temporary cleanup disabled',
            );
          } catch {
            note = ' Remove the reset notice from the channel topic manually.';
          }
        }
        await interaction.editReply(
          `Stopped future resets for <#${channel.id}>. Deletion requests already sent to Discord may still finish.${note}`,
        );
      }
    };
    // Status and disable remain usable while a manual cleanup is running.
    if (subcommand === 'clear' || subcommand === 'status') await execute();
    else await serializeChannelCommand(`${guild.id}:${channelId}`, execute);
  } catch (error) {
    const message = safeError(error);
    if (!(error instanceof UserError))
      console.error(`Command failed: ${message}`);
    if (interaction.deferred || interaction.replied) {
      await interaction.editReply(message);
    } else {
      await interaction.reply({
        content: message,
        flags: MessageFlags.Ephemeral,
      });
    }
  }
}
