import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  ChannelType,
  InteractionContextType,
  MessageFlags,
  PermissionFlagsBits,
  PermissionsBitField,
  type ChatInputCommandInteraction,
} from 'discord.js';
import { temporaryCommand } from '../src/command-definition.js';
import { handleCommand, TEMPORARY_NOTICE } from '../src/commands.js';
import { ChannelStore } from '../src/store.js';
import { CleanupScheduler } from '../src/scheduler.js';
import { CleanupCancelled } from '../src/errors.js';

const noForceClear = {
  async forceClear() {
    throw new Error('Unexpected cleanup request');
  },
};

function fixture(subcommand: string) {
  const replies: unknown[] = [];
  const moderator = {
    id: 'moderator',
    permissions: new PermissionsBitField(PermissionFlagsBits.Administrator),
  };
  const bot = {
    id: 'bot',
    permissions: new PermissionsBitField(PermissionFlagsBits.Administrator),
  };
  const role = { id: '12345678901234567', mentionable: true };
  const guild = {
    id: 'guild',
    roles: {
      async fetch(_id: string, _options: unknown): Promise<typeof role | null> {
        return role;
      },
    },
    members: {
      async fetch() {
        return moderator;
      },
      async fetchMe() {
        return bot;
      },
    },
    channels: {
      async fetch(_id: string, _options: unknown) {
        return channel;
      },
      async create(_options: unknown) {
        return channel;
      },
    },
  };
  const channel = {
    id: 'channel',
    guildId: 'guild',
    type: ChannelType.GuildText,
    guild,
    topic: 'Existing topic',
    permissionsFor(member: { permissions: PermissionsBitField }) {
      return member.permissions;
    },
    async setTopic(topic: string) {
      this.topic = topic;
    },
  };
  const interaction = {
    commandName: 'temporary',
    guild,
    user: moderator,
    memberPermissions: moderator.permissions,
    deferred: false,
    replied: false,
    inGuild: () => true,
    options: {
      getSubcommand: () => subcommand,
      getChannel: (name: string) => (name === 'channel' ? channel : null),
      getString: () => 'Temporary room',
      getBoolean: () => true,
      getRole: (): typeof role | null => null,
    },
    async deferReply(options: unknown) {
      this.deferred = true;
      replies.push(options);
    },
    async editReply(content: string) {
      replies.push(content);
    },
    async reply(options: unknown) {
      this.replied = true;
      replies.push(options);
    },
  };
  return {
    guild,
    channel,
    moderator,
    bot,
    role,
    interaction,
    replies,
    command: interaction as unknown as ChatInputCommandInteraction,
  };
}

test('slash commands are server-only and restricted to Manage Channels', () => {
  const definition = temporaryCommand.toJSON();
  assert.equal(
    definition.default_member_permissions,
    PermissionFlagsBits.ManageChannels.toString(),
  );
  assert.deepEqual(definition.contexts, [InteractionContextType.Guild]);
});

test('runtime permissions reject ordinary members even if command visibility is overridden', async (t) => {
  const store = new ChannelStore(':memory:');
  t.after(() => store.close());
  const f = fixture('create');
  f.interaction.memberPermissions = new PermissionsBitField(
    PermissionFlagsBits.ViewChannel,
  );
  let created = false;
  f.guild.channels.create = async () => {
    created = true;
    return f.channel;
  };
  await handleCommand(f.command, store, noForceClear);
  assert.equal(created, false);
  assert.deepEqual(f.replies, [
    {
      content: 'You need Manage Channels to manage temporary channels.',
      flags: MessageFlags.Ephemeral,
    },
  ]);
});

test('also checks moderator permissions in the target channel', async (t) => {
  const store = new ChannelStore(':memory:');
  t.after(() => store.close());
  const f = fixture('enable');
  f.channel.permissionsFor = (member) =>
    member === f.moderator
      ? new PermissionsBitField(PermissionFlagsBits.ViewChannel)
      : member.permissions;
  await handleCommand(f.command, store, noForceClear);
  assert.equal(store.get('channel'), undefined);
  assert.match(String(f.replies.at(-1)), /in the selected channel/);
});

test('existing channels require explicit deletion confirmation', async (t) => {
  const store = new ChannelStore(':memory:');
  t.after(() => store.close());
  const f = fixture('enable');
  f.interaction.options.getBoolean = () => false;
  await handleCommand(f.command, store, noForceClear);
  assert.equal(store.get('channel'), undefined);
  assert.equal(f.channel.topic, 'Existing topic');
  assert.match(String(f.replies.at(-1)), /confirm to true/);
});

test('missing bot permissions prevent enabling cleanup', async (t) => {
  const store = new ChannelStore(':memory:');
  t.after(() => store.close());
  const f = fixture('enable');
  f.bot.permissions = new PermissionsBitField([
    PermissionFlagsBits.ViewChannel,
    PermissionFlagsBits.ManageMessages,
  ]);
  await handleCommand(f.command, store, noForceClear);
  assert.equal(store.get('channel'), undefined);
  assert.match(String(f.replies.at(-1)), /Read Message History/);
});

test('enabling preserves the existing topic and exposes the destructive schedule', async (t) => {
  const store = new ChannelStore(':memory:');
  t.after(() => store.close());
  const f = fixture('enable');
  await handleCommand(f.command, store, noForceClear);
  assert.equal(f.channel.topic, `Existing topic\n${TEMPORARY_NOTICE}`);
  assert.equal(store.get('channel')?.guildId, 'guild');
  assert.match(
    String(f.replies.at(-1)),
    /Existing history, photos, pins, and threads/,
  );
});

test('disabling stops cleanup even if editing the topic is no longer permitted', async (t) => {
  const store = new ChannelStore(':memory:');
  t.after(() => store.close());
  store.enable('channel', 'guild', 'user', Date.now());
  const f = fixture('disable');
  f.channel.topic = TEMPORARY_NOTICE;
  f.channel.setTopic = async () => {
    throw { code: 50013 };
  };
  await handleCommand(f.command, store, noForceClear);
  assert.equal(store.get('channel'), undefined);
  assert.match(String(f.replies.at(-1)), /manually/);
});

test('creating a channel records its schedule and sets a visible notice', async (t) => {
  const store = new ChannelStore(':memory:');
  t.after(() => store.close());
  const f = fixture('create');
  let options: unknown;
  f.guild.channels.create = async (value) => {
    options = value;
    return f.channel;
  };
  await handleCommand(f.command, store, noForceClear);
  assert.deepEqual(options, {
    name: 'temporary-room',
    type: ChannelType.GuildText,
    topic: TEMPORARY_NOTICE,
    reason: 'Temporary channel requested by moderator',
  });
  assert.equal(store.get('channel')?.createdBy, 'moderator');
});

test('invalid channel names never dispatch channel creation', async (t) => {
  const store = new ChannelStore(':memory:');
  t.after(() => store.close());
  const f = fixture('create');
  f.interaction.options.getString = () => '   ';
  let created = false;
  f.guild.channels.create = async () => {
    created = true;
    return f.channel;
  };
  await handleCommand(f.command, store, noForceClear);
  assert.equal(created, false);
});

test('a disable command waits for an in-progress enable so it cannot leave cleanup running', async (t) => {
  const store = new ChannelStore(':memory:');
  t.after(() => store.close());
  const enable = fixture('enable');
  const disable = fixture('disable');
  disable.guild.channels.fetch = async () => enable.channel;
  let release!: () => void;
  let topicStarted!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const started = new Promise<void>((resolve) => {
    topicStarted = resolve;
  });
  enable.channel.setTopic = async (topic) => {
    topicStarted();
    await gate;
    enable.channel.topic = topic;
  };
  const enabling = handleCommand(enable.command, store, noForceClear);
  await started;
  const disabling = handleCommand(disable.command, store, noForceClear);
  release();
  await Promise.all([enabling, disabling]);
  assert.equal(store.get('channel'), undefined);
  assert.equal(enable.channel.topic, 'Existing topic');
  assert.match(String(disable.replies.at(-1)), /Stopped future resets/);
});

test('force-clear requires moderator permission, confirmation, and an enabled channel', async (t) => {
  const store = new ChannelStore(':memory:');
  t.after(() => store.close());
  const ordinary = fixture('clear');
  ordinary.interaction.memberPermissions = new PermissionsBitField(
    PermissionFlagsBits.ViewChannel,
  );
  await handleCommand(ordinary.command, store, noForceClear);
  assert.match(JSON.stringify(ordinary.replies), /You need Manage Channels/);
  const unconfirmed = fixture('clear');
  unconfirmed.interaction.options.getBoolean = () => false;
  await handleCommand(unconfirmed.command, store, noForceClear);
  assert.match(String(unconfirmed.replies.at(-1)), /confirm to true/);
  const unmanaged = fixture('clear');
  await handleCommand(unmanaged.command, store, noForceClear);
  assert.match(String(unmanaged.replies.at(-1)), /Enable this channel first/);
});

test('force-clear checks target moderator and bot permissions before dispatch', async (t) => {
  const store = new ChannelStore(':memory:');
  t.after(() => store.close());
  store.enable('channel', 'guild', 'moderator', Date.now());
  const f = fixture('clear');
  f.channel.permissionsFor = (member) =>
    member === f.moderator
      ? new PermissionsBitField(PermissionFlagsBits.ViewChannel)
      : member.permissions;
  await handleCommand(f.command, store, noForceClear);
  assert.match(String(f.replies.at(-1)), /in the selected channel/);
  const missingBotPermission = fixture('clear');
  missingBotPermission.bot.permissions = new PermissionsBitField(
    PermissionFlagsBits.ViewChannel,
  );
  await handleCommand(missingBotPermission.command, store, noForceClear);
  assert.match(
    String(missingBotPermission.replies.at(-1)),
    /Read Message History/,
  );
});

test('confirmed force-clear acknowledges completion only after cleanup succeeds', async (t) => {
  const store = new ChannelStore(':memory:');
  t.after(() => store.close());
  store.enable('channel', 'guild', 'moderator', Date.now());
  const f = fixture('clear');
  const cleared: string[] = [];
  await handleCommand(f.command, store, {
    async forceClear(id) {
      cleared.push(id);
    },
  });
  assert.deepEqual(cleared, ['channel']);
  assert.match(String(f.replies.at(-1)), /^Cleared <#channel>/);
});

test('status and disable stay responsive during force-clear, and cancellation is not reported as success', async (t) => {
  const store = new ChannelStore(':memory:');
  t.after(() => store.close());
  store.enable('channel', 'guild', 'moderator', Date.now());
  let release!: () => void;
  let started!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const beginning = new Promise<void>((resolve) => {
    started = resolve;
  });
  const scheduler = new CleanupScheduler(
    store,
    async (_channel, _cutoff, shouldContinue) => {
      started();
      await gate;
      if (!shouldContinue()) throw new CleanupCancelled();
      return 'cleaned';
    },
    30_000,
    Date.now,
    () => {},
  );
  const clear = fixture('clear');
  const clearing = handleCommand(clear.command, store, scheduler);
  await beginning;
  const status = fixture('status');
  await handleCommand(status.command, store, scheduler);
  assert.match(String(status.replies.at(-1)), /in progress/);
  const disable = fixture('disable');
  await handleCommand(disable.command, store, scheduler);
  assert.equal(store.get('channel'), undefined);
  release();
  await clearing;
  assert.match(String(clear.replies.at(-1)), /Cleanup stopped/);
});

test('reminder command enables everyone or a selected role without changing the cleanup deadline', async (t) => {
  const store = new ChannelStore(':memory:');
  t.after(() => store.close());
  const deadline = store.enable(
    'channel',
    'guild',
    'moderator',
    Date.now(),
  ).nextCleanupAt;
  const everyone = fixture('reminder');
  await handleCommand(everyone.command, store, noForceClear);
  assert.equal(store.get('channel')?.reminderTarget, 'everyone');
  assert.match(String(everyone.replies.at(-1)), /@everyone, 1 hour before/);
  const role = fixture('reminder');
  role.interaction.options.getRole = () => role.role;
  await handleCommand(role.command, store, noForceClear);
  assert.equal(store.get('channel')?.reminderTarget, role.role.id);
  assert.equal(store.get('channel')?.nextCleanupAt, deadline);
  const status = fixture('status');
  await handleCommand(status.command, store, noForceClear);
  assert.match(
    String(status.replies.at(-1)),
    /Reminder: <@&12345678901234567>/,
  );
});

test('reminder rejects unmanaged channels and requires moderator permission in the target channel', async (t) => {
  const store = new ChannelStore(':memory:');
  t.after(() => store.close());
  const unmanaged = fixture('reminder');
  await handleCommand(unmanaged.command, store, noForceClear);
  assert.match(String(unmanaged.replies.at(-1)), /Enable this channel first/);
  store.enable('channel', 'guild', 'moderator', Date.now());
  const forbidden = fixture('reminder');
  forbidden.channel.permissionsFor = (member) =>
    member === forbidden.moderator
      ? new PermissionsBitField(PermissionFlagsBits.ViewChannel)
      : member.permissions;
  await handleCommand(forbidden.command, store, noForceClear);
  assert.equal(store.get('channel')?.reminderTarget, null);
  assert.match(String(forbidden.replies.at(-1)), /in the selected channel/);
});

test('reminder checks read, send, thread, and mention permissions in the target channel before saving', async (t) => {
  const store = new ChannelStore(':memory:');
  t.after(() => store.close());
  store.enable('channel', 'guild', 'moderator', Date.now());
  for (const [permissions, message] of [
    [[PermissionFlagsBits.ViewChannel], /Send Messages/],
    [
      [
        PermissionFlagsBits.ViewChannel,
        PermissionFlagsBits.SendMessages,
        PermissionFlagsBits.ManageThreads,
        PermissionFlagsBits.MentionEveryone,
      ],
      /Read Message History/,
    ],
    [
      [
        PermissionFlagsBits.ViewChannel,
        PermissionFlagsBits.SendMessages,
        PermissionFlagsBits.ReadMessageHistory,
        PermissionFlagsBits.MentionEveryone,
      ],
      /Manage Threads/,
    ],
    [
      [
        PermissionFlagsBits.ViewChannel,
        PermissionFlagsBits.SendMessages,
        PermissionFlagsBits.ReadMessageHistory,
        PermissionFlagsBits.ManageThreads,
      ],
      /Mention Everyone/,
    ],
  ] as const) {
    const f = fixture('reminder');
    f.channel.permissionsFor = (member) =>
      member === f.bot
        ? new PermissionsBitField([...permissions])
        : member.permissions;
    await handleCommand(f.command, store, noForceClear);
    assert.match(String(f.replies.at(-1)), message);
    assert.equal(store.get('channel')?.reminderTarget, null);
  }
});

test('moderators cannot configure mentions they cannot make, but can choose a mentionable role', async (t) => {
  const store = new ChannelStore(':memory:');
  t.after(() => store.close());
  store.enable('channel', 'guild', 'moderator', Date.now());
  const f = fixture('reminder');
  f.channel.permissionsFor = (member) =>
    member === f.moderator
      ? new PermissionsBitField([
          PermissionFlagsBits.ViewChannel,
          PermissionFlagsBits.ManageChannels,
        ])
      : new PermissionsBitField([
          PermissionFlagsBits.ViewChannel,
          PermissionFlagsBits.SendMessages,
          PermissionFlagsBits.ReadMessageHistory,
          PermissionFlagsBits.ManageThreads,
        ]);
  await handleCommand(f.command, store, noForceClear);
  assert.match(String(f.replies.at(-1)), /You need Mention Everyone/);
  assert.equal(store.get('channel')?.reminderTarget, null);
  f.interaction.options.getRole = () => f.role;
  await handleCommand(f.command, store, noForceClear);
  assert.equal(store.get('channel')?.reminderTarget, f.role.id);
});

test('disabling reminders requires no bot send or mention permissions and keeps cleanup enabled', async (t) => {
  const store = new ChannelStore(':memory:');
  t.after(() => store.close());
  const original = store.enable('channel', 'guild', 'moderator', Date.now());
  store.configureReminder('channel', 'everyone');
  const f = fixture('reminder');
  f.interaction.options.getBoolean = () => false;
  f.bot.permissions = new PermissionsBitField();
  await handleCommand(f.command, store, noForceClear);
  assert.equal(store.get('channel')?.reminderTarget, null);
  assert.equal(store.get('channel')?.nextCleanupAt, original.nextCleanupAt);
  assert.match(String(f.replies.at(-1)), /Reminder: disabled/);
});

test('status distinguishes a confirmed reminder from an uncertain send', async (t) => {
  const store = new ChannelStore(':memory:');
  t.after(() => store.close());
  const now = Date.now();
  store.enable('channel', 'guild', 'moderator', now - 11 * 60 * 60 * 1_000);
  const record = store.configureReminder('channel', 'everyone');
  store.beginReminder(record, now);
  store.failReminder(record, 'Request failed (code ETIMEDOUT).', now);
  const uncertain = fixture('status');
  await handleCommand(uncertain.command, store, noForceClear);
  assert.match(String(uncertain.replies.at(-1)), /unconfirmed/);
  assert.match(String(uncertain.replies.at(-1)), /ETIMEDOUT/);
  store.completeReminder(record, now);
  const confirmed = fixture('status');
  await handleCommand(confirmed.command, store, noForceClear);
  assert.match(
    String(confirmed.replies.at(-1)),
    /Reminder for this reset sent/,
  );
  assert.doesNotMatch(String(confirmed.replies.at(-1)), /ETIMEDOUT/);
});
