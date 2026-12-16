import {
  ApplicationIntegrationType,
  ChannelType,
  InteractionContextType,
  PermissionFlagsBits,
  SlashCommandBuilder,
} from 'discord.js';

export const temporaryCommand = new SlashCommandBuilder()
  .setName('temporary')
  .setDescription('Manage channels that reset every 12 hours')
  .setContexts(InteractionContextType.Guild)
  .setIntegrationTypes(ApplicationIntegrationType.GuildInstall)
  .setDefaultMemberPermissions(PermissionFlagsBits.ManageChannels)
  .addSubcommand((command) =>
    command
      .setName('create')
      .setDescription(
        'Create a text channel that clears messages, photos, and threads every 12 hours',
      )
      .addStringOption((option) =>
        option
          .setName('name')
          .setDescription('Name of the new channel')
          .setRequired(true)
          .setMinLength(1)
          .setMaxLength(100),
      )
      .addChannelOption((option) =>
        option
          .setName('category')
          .setDescription('Category whose permissions to inherit')
          .addChannelTypes(ChannelType.GuildCategory),
      ),
  )
  .addSubcommand((command) =>
    command
      .setName('enable')
      .setDescription(
        'Schedule an existing text channel to reset every 12 hours',
      )
      .addChannelOption((option) =>
        option
          .setName('channel')
          .setDescription('Channel to clear on each reset')
          .addChannelTypes(ChannelType.GuildText)
          .setRequired(true),
      )
      .addBooleanOption((option) =>
        option
          .setName('confirm')
          .setDescription(
            'Confirm deletion of all messages, photos, pins, and threads on each reset',
          )
          .setRequired(true),
      ),
  )
  .addSubcommand((command) =>
    command
      .setName('clear')
      .setDescription(
        'Force-clear a temporary channel now, including photos, pins, and threads',
      )
      .addChannelOption((option) =>
        option
          .setName('channel')
          .setDescription('Temporary channel to clear now')
          .addChannelTypes(ChannelType.GuildText)
          .setRequired(true),
      )
      .addBooleanOption((option) =>
        option
          .setName('confirm')
          .setDescription(
            'Confirm immediate deletion of all messages, photos, pins, and threads',
          )
          .setRequired(true),
      ),
  )
  .addSubcommand((command) =>
    command
      .setName('reminder')
      .setDescription('Configure a ping one hour before each automatic reset')
      .addChannelOption((option) =>
        option
          .setName('channel')
          .setDescription('Temporary channel to send the reminder in')
          .addChannelTypes(ChannelType.GuildText)
          .setRequired(true),
      )
      .addBooleanOption((option) =>
        option
          .setName('enabled')
          .setDescription('Enable or disable the reminder')
          .setRequired(true),
      )
      .addRoleOption((option) =>
        option
          .setName('role')
          .setDescription('Role to ping; omit to mention @everyone'),
      ),
  )
  .addSubcommand((command) =>
    command
      .setName('disable')
      .setDescription('Stop future resets and keep the channel')
      .addChannelOption((option) =>
        option
          .setName('channel')
          .setDescription('Channel to stop resetting')
          .addChannelTypes(ChannelType.GuildText)
          .setRequired(true),
      ),
  )
  .addSubcommand((command) =>
    command
      .setName('status')
      .setDescription('Show the next reset and any cleanup problems')
      .addChannelOption((option) =>
        option
          .setName('channel')
          .setDescription('Channel to inspect')
          .addChannelTypes(ChannelType.GuildText)
          .setRequired(true),
      ),
  );
