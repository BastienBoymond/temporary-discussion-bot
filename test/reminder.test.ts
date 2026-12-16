import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import {
  ChannelType,
  Collection,
  PermissionFlagsBits,
  PermissionsBitField,
  Routes,
  type Client,
  type RESTPostAPIChannelMessageJSONBody,
} from 'discord.js';
import { CLEANUP_INTERVAL_MS, REMINDER_LEAD_MS } from '../src/config.js';
import { createDiscordReminder } from '../src/discord-reminder.js';
import { CleanupScheduler } from '../src/scheduler.js';
import { ChannelStore } from '../src/store.js';

const START = Date.UTC(2026, 11, 16);
const DUE = START + CLEANUP_INTERVAL_MS;
const REMINDER_AT = DUE - REMINDER_LEAD_MS;
const ROLE = '12345678901234567';

function fixture(t: TestContext) {
  const store = new ChannelStore(':memory:');
  t.after(() => store.close());
  store.enable('channel', 'guild', 'moderator', START);
  store.configureReminder('channel', 'everyone');
  const clock = { now: REMINDER_AT };
  const posts: RESTPostAPIChannelMessageJSONBody[] = [];
  const cleanups: { channelId: string; cutoff: number }[] = [];
  const logs: string[] = [];
  const bot = {
    permissions: new PermissionsBitField(PermissionFlagsBits.Administrator),
  };
  const role = { id: ROLE, mentionable: true };
  const content = {
    messages: new Collection<string, { id: string }>([
      ['message', { id: 'message' }],
    ]),
    active: new Collection<string, { id: string }>(),
    public: new Collection<string, { id: string }>(),
    private: new Collection<string, { id: string }>(),
  };
  const reads: string[] = [];
  const channel = {
    id: 'channel',
    guildId: 'guild',
    type: ChannelType.GuildText,
    guild: {
      members: {
        async fetchMe() {
          return bot;
        },
      },
      roles: {
        async fetch(): Promise<typeof role | null> {
          return role;
        },
      },
    },
    permissionsFor: () => bot.permissions,
    messages: {
      // Intentionally stale: the reminder must use the server response.
      cache: new Collection<string, { id: string }>([
        ['stale', { id: 'stale' }],
      ]),
      async fetch(options: { limit: number; cache: boolean }) {
        assert.deepEqual(options, { limit: 1, cache: false });
        reads.push('messages');
        return content.messages;
      },
    },
    threads: {
      async fetchActive(cache: boolean) {
        assert.equal(cache, false);
        reads.push('active');
        return { threads: content.active };
      },
      async fetchArchived(
        options: {
          type: 'public' | 'private';
          fetchAll: boolean;
          limit: number;
        },
        cache: boolean,
      ) {
        assert.equal(cache, false);
        assert.equal(options.limit, 1);
        assert.equal(options.fetchAll, true);
        reads.push(options.type);
        return { threads: content[options.type] };
      },
    },
  };
  const client = {
    channels: {
      async fetch(): Promise<typeof channel | null> {
        return channel;
      },
    },
    rest: {
      async post(
        route: string,
        options: { body: RESTPostAPIChannelMessageJSONBody },
      ) {
        assert.equal(route, Routes.channelMessages('channel'));
        assert.equal(
          store.get('channel')?.reminderAttemptedFor,
          store.get('channel')?.nextCleanupAt,
        );
        posts.push(options.body);
      },
    },
  };
  const scheduler = new CleanupScheduler(
    store,
    async (record, cutoff) => {
      cleanups.push({ channelId: record.channelId, cutoff });
      return 'cleaned';
    },
    30_000,
    () => clock.now,
    (message) => logs.push(message),
    createDiscordReminder(client as unknown as Client),
  );
  return {
    store,
    clock,
    posts,
    cleanups,
    logs,
    bot,
    role,
    channel,
    client,
    scheduler,
    content,
    reads,
  };
}

test('one everyone ping per deadline starts exactly one hour before cleanup and repeats next cycle', async (t) => {
  const f = fixture(t);
  f.clock.now = REMINDER_AT - 1;
  await f.scheduler.runOnce();
  assert.equal(f.posts.length, 0);
  f.clock.now++;
  await Promise.all([f.scheduler.runOnce(), f.scheduler.runOnce()]);
  await f.scheduler.runOnce();
  assert.equal(f.posts.length, 1);
  assert.match(f.posts[0]!.content!, /^@everyone Reminder:/);
  assert.match(f.posts[0]!.content!, new RegExp(`<t:${DUE / 1_000}:R>`));
  assert.deepEqual(f.posts[0]!.allowed_mentions, {
    parse: ['everyone'],
    users: [],
    roles: [],
  });
  assert.equal(f.posts[0]!.enforce_nonce, true);
  assert.ok(String(f.posts[0]!.nonce).length <= 25);
  assert.equal(f.store.get('channel')?.reminderSentAt, REMINDER_AT);
  assert.equal(f.store.get('channel')?.nextCleanupAt, DUE);
  assert.deepEqual(f.cleanups, []);
  f.clock.now = DUE;
  await f.scheduler.runOnce();
  assert.deepEqual(f.cleanups, [{ channelId: 'channel', cutoff: DUE }]);
  assert.equal(f.posts.length, 1);
  f.clock.now = REMINDER_AT + CLEANUP_INTERVAL_MS;
  await f.scheduler.runOnce();
  assert.equal(f.posts.length, 2);
  assert.notEqual(f.posts[0]!.nonce, f.posts[1]!.nonce);
});

test('a mentionable role needs no Mention Everyone permission and only that role may be pinged', async (t) => {
  const f = fixture(t);
  f.store.configureReminder('channel', ROLE);
  f.bot.permissions = new PermissionsBitField([
    PermissionFlagsBits.ViewChannel,
    PermissionFlagsBits.SendMessages,
    PermissionFlagsBits.ReadMessageHistory,
    PermissionFlagsBits.ManageThreads,
  ]);
  await f.scheduler.runOnce();
  assert.equal(f.posts.length, 1);
  assert.match(f.posts[0]!.content!, /^<@&12345678901234567> Reminder:/);
  assert.deepEqual(f.posts[0]!.allowed_mentions, {
    parse: [],
    users: [],
    roles: [ROLE],
  });
});

test('disabled reminders and overdue resets send no ping', async (t) => {
  const f = fixture(t);
  assert.equal(
    f.store.enable('disabled', 'guild', 'moderator', START).reminderTarget,
    null,
  );
  f.store.configureReminder('channel', null);
  await f.scheduler.runOnce();
  assert.equal(f.posts.length, 0);
  f.store.configureReminder('channel', 'everyone');
  f.clock.now = DUE;
  await f.scheduler.runOnce();
  assert.equal(f.posts.length, 0);
  assert.equal(f.cleanups.length, 2);
});

test('a late restart or activation warns with the real deadline while the reminder window is open', async (t) => {
  const f = fixture(t);
  f.clock.now = DUE - 5 * 60 * 1_000;
  await f.scheduler.runOnce();
  assert.equal(f.posts.length, 1);
  assert.match(f.posts[0]!.content!, new RegExp(`<t:${DUE / 1_000}:F>`));
  assert.doesNotMatch(f.posts[0]!.content!, /in (one|1) hour/);
  assert.equal(f.store.get('channel')?.nextCleanupAt, DUE);
});

test('empty channels stay silent without consuming the reminder or postponing cleanup', async (t) => {
  const f = fixture(t);
  f.content.messages.clear();
  await f.scheduler.runOnce();
  assert.deepEqual(f.reads, ['messages', 'active', 'public', 'private']);
  f.clock.now += 30_000;
  await f.scheduler.runOnce();
  assert.equal(f.posts.length, 0);
  assert.equal(f.store.get('channel')?.reminderAttemptedFor, null);
  assert.equal(f.store.get('channel')?.reminderSentAt, null);
  assert.equal(f.store.get('channel')?.reminderError, null);
  assert.equal(f.store.get('channel')?.nextCleanupAt, DUE);
  f.clock.now = DUE;
  await f.scheduler.runOnce();
  assert.deepEqual(f.cleanups, [{ channelId: 'channel', cutoff: DUE }]);
  assert.equal(f.posts.length, 0);
  assert.equal(
    f.store.get('channel')?.nextCleanupAt,
    DUE + CLEANUP_INTERVAL_MS,
  );
});

test('content arriving after an empty check can trigger one reminder with the remaining time', async (t) => {
  for (const source of ['messages', 'active', 'public', 'private'] as const) {
    const f = fixture(t);
    f.content.messages.clear();
    await f.scheduler.runOnce();
    assert.equal(f.posts.length, 0);
    f.clock.now = DUE - 5 * 60_000;
    f.content[source].set('new', { id: 'new' });
    await f.scheduler.runOnce();
    await f.scheduler.runOnce();
    assert.equal(f.posts.length, 1);
    assert.match(f.posts[0]!.content!, new RegExp(`<t:${DUE / 1_000}:R>`));
    assert.equal(f.store.get('channel')?.reminderSentAt, f.clock.now);
    assert.equal(f.store.get('channel')?.nextCleanupAt, DUE);
  }
});

test('old pinned and attachment-only messages still trigger a reminder without inspecting their content', async (t) => {
  for (const kind of ['pin', 'attachment'] as const) {
    const f = fixture(t);
    f.content.messages.clear();
    const message = {
      id: kind,
      createdTimestamp: START - 30 * 24 * 60 * 60 * 1_000,
      pinned: kind === 'pin',
      get content() {
        return assert.fail('Message content must not be inspected.');
      },
      get attachments() {
        return assert.fail('Attachment data must not be inspected.');
      },
    };
    f.content.messages.set(kind, message);
    await f.scheduler.runOnce();
    assert.equal(f.posts.length, 1);
    assert.deepEqual(f.reads, ['messages']);
  }
});

test('missing history or thread access is an error, not evidence that the channel is empty', async (t) => {
  for (const missing of [
    PermissionFlagsBits.ReadMessageHistory,
    PermissionFlagsBits.ManageThreads,
  ]) {
    const f = fixture(t);
    f.bot.permissions = new PermissionsBitField([
      PermissionFlagsBits.ViewChannel,
      PermissionFlagsBits.SendMessages,
      PermissionFlagsBits.MentionEveryone,
      PermissionFlagsBits.ReadMessageHistory,
      PermissionFlagsBits.ManageThreads,
    ]).remove(missing);
    await f.scheduler.runOnce();
    assert.equal(f.posts.length, 0);
    assert.deepEqual(f.reads, []);
    assert.equal(f.store.get('channel')?.reminderAttemptedFor, null);
    assert.match(
      f.store.get('channel')!.reminderError!,
      /Read Message History.*Manage Threads/,
    );
    assert.equal(
      f.store.get('channel')?.reminderRetryAt,
      REMINDER_AT + 5 * 60_000,
    );
  }
});

test('failed content checks do not ping and retry safely after five minutes', async (t) => {
  for (const source of ['messages', 'active', 'public', 'private'] as const) {
    const f = fixture(t);
    f.content.messages.clear();
    const error = {
      code: 'ECONNRESET',
      requestBody: { content: 'private content' },
    };
    const fetchMessages = f.channel.messages.fetch;
    const fetchActive = f.channel.threads.fetchActive;
    const fetchArchived = f.channel.threads.fetchArchived;
    if (source === 'messages')
      f.channel.messages.fetch = async () => {
        throw error;
      };
    else if (source === 'active')
      f.channel.threads.fetchActive = async () => {
        throw error;
      };
    else
      f.channel.threads.fetchArchived = async (options, cache) => {
        if (options.type === source) throw error;
        return fetchArchived(options, cache);
      };
    await f.scheduler.runOnce();
    assert.equal(f.posts.length, 0);
    assert.equal(f.store.get('channel')?.reminderAttemptedFor, null);
    assert.match(f.store.get('channel')!.reminderError!, /ECONNRESET/);
    assert.doesNotMatch(
      JSON.stringify([f.logs, f.store.get('channel')]),
      /private content/,
    );
    assert.equal(f.store.get('channel')?.nextCleanupAt, DUE);
    f.channel.messages.fetch = fetchMessages;
    f.channel.threads.fetchActive = fetchActive;
    f.channel.threads.fetchArchived = fetchArchived;
    f.content.messages.set('new', { id: 'new' });
    f.clock.now += 60_000;
    await f.scheduler.runOnce();
    assert.equal(f.posts.length, 0);
    f.clock.now += 4 * 60_000;
    await f.scheduler.runOnce();
    assert.equal(f.posts.length, 1);
    assert.equal(f.store.get('channel')?.reminderError, null);
  }
});

test('a disable or expired deadline during content inspection cancels dispatch', async (t) => {
  for (const change of ['disable', 'deadline'] as const) {
    const f = fixture(t);
    const fetchMessages = f.channel.messages.fetch;
    f.channel.messages.fetch = async (options) => {
      const messages = await fetchMessages(options);
      if (change === 'disable') f.store.configureReminder('channel', null);
      else f.clock.now = DUE;
      return messages;
    };
    await f.scheduler.runOnce();
    assert.equal(f.posts.length, 0);
    assert.equal(f.store.get('channel')?.reminderAttemptedFor, null);
    if (change === 'deadline') assert.equal(f.cleanups.length, 1);
  }
});

test('preflight permission failures retry after five minutes without affecting cleanup or its errors', async (t) => {
  const f = fixture(t);
  f.bot.permissions = new PermissionsBitField(PermissionFlagsBits.ViewChannel);
  await f.scheduler.runOnce();
  assert.equal(f.posts.length, 0);
  assert.equal(f.store.get('channel')?.reminderAttemptedFor, null);
  assert.match(f.store.get('channel')!.reminderError!, /Send Messages/);
  assert.equal(f.store.get('channel')?.lastError, null);
  assert.equal(f.store.get('channel')?.retryAt, null);
  f.bot.permissions = new PermissionsBitField(
    PermissionFlagsBits.Administrator,
  );
  f.clock.now += 60_000;
  await f.scheduler.runOnce();
  assert.equal(f.posts.length, 0);
  f.clock.now += 4 * 60_000;
  await f.scheduler.runOnce();
  assert.equal(f.posts.length, 1);
  assert.equal(f.store.get('channel')?.reminderError, null);
  f.clock.now = DUE;
  await f.scheduler.runOnce();
  assert.equal(f.cleanups.length, 1);
});

test('uncertain send failures are sanitized and never replayed, and other cleanup still runs', async (t) => {
  const f = fixture(t);
  f.store.enable('other', 'guild', 'moderator', START - REMINDER_LEAD_MS);
  let requests = 0;
  f.client.rest.post = async () => {
    requests++;
    throw {
      code: 'ETIMEDOUT',
      message: 'private message',
      requestBody: { content: 'private content', token: 'private token' },
    };
  };
  await f.scheduler.runOnce();
  f.clock.now += 5 * 60_000;
  await f.scheduler.runOnce();
  assert.equal(requests, 1);
  assert.equal(f.store.get('channel')?.reminderSentAt, null);
  assert.equal(f.store.get('channel')?.reminderRetryAt, null);
  assert.match(f.store.get('channel')!.reminderError!, /ETIMEDOUT/);
  assert.doesNotMatch(
    JSON.stringify([f.logs, f.store.get('channel')]),
    /private/,
  );
  assert.deepEqual(f.cleanups, [{ channelId: 'other', cutoff: REMINDER_AT }]);
  f.clock.now = DUE;
  await f.scheduler.runOnce();
  assert.equal(requests, 1);
  assert.equal(
    f.store.get('channel')?.nextCleanupAt,
    DUE + CLEANUP_INTERVAL_MS,
  );
});

test('deleted or unmentionable roles never fall back to everyone', async (t) => {
  for (const deleted of [false, true]) {
    const f = fixture(t);
    f.store.configureReminder('channel', ROLE);
    f.role.mentionable = false;
    f.bot.permissions = new PermissionsBitField([
      PermissionFlagsBits.ViewChannel,
      PermissionFlagsBits.SendMessages,
      PermissionFlagsBits.ReadMessageHistory,
      PermissionFlagsBits.ManageThreads,
    ]);
    if (deleted) f.channel.guild.roles.fetch = async () => null;
    await f.scheduler.runOnce();
    assert.equal(f.posts.length, 0);
    assert.equal(f.store.get('channel')?.reminderAttemptedFor, null);
    assert.match(
      f.store.get('channel')!.reminderError!,
      deleted ? /existing role/ : /Mention Everyone/,
    );
  }
});

test('channel lookup failures never dispatch a message or remove a schedule', async (t) => {
  for (const code of [10003, 50001]) {
    const f = fixture(t);
    f.client.channels.fetch = async () => {
      throw { code };
    };
    await f.scheduler.runOnce();
    assert.equal(f.posts.length, 0);
    assert.equal(f.store.get('channel')?.nextCleanupAt, DUE);
  }
});

test('a changed target, disabled channel, or expired deadline during preparation cancels the send', async (t) => {
  for (const change of ['target', 'disable', 'reenable', 'deadline'] as const) {
    const f = fixture(t);
    f.channel.guild.members.fetchMe = async () => {
      if (change === 'target') f.store.configureReminder('channel', ROLE);
      if (change === 'disable' || change === 'reenable')
        f.store.disable('channel');
      if (change === 'reenable') {
        f.store.enable('channel', 'guild', 'moderator', f.clock.now);
        f.store.configureReminder('channel', 'everyone');
      }
      if (change === 'deadline') f.clock.now = DUE;
      return f.bot;
    };
    await f.scheduler.runOnce();
    assert.equal(f.posts.length, 0);
    if (change === 'deadline') assert.equal(f.cleanups.length, 1);
  }
});

test('force-clear cannot overlap a reminder and does not cause a second ping for the same deadline', async (t) => {
  const f = fixture(t);
  let started!: () => void;
  let release!: () => void;
  const beginning = new Promise<void>((resolve) => {
    started = resolve;
  });
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const post = f.client.rest.post;
  f.client.rest.post = async (route, options) => {
    started();
    await gate;
    await post(route, options);
  };
  const reminding = f.scheduler.runOnce();
  await beginning;
  await assert.rejects(f.scheduler.forceClear('channel'), /sending a reminder/);
  release();
  await reminding;
  await f.scheduler.forceClear('channel');
  await f.scheduler.runOnce();
  assert.equal(f.posts.length, 1);
  assert.equal(f.cleanups.length, 1);
  assert.equal(f.store.get('channel')?.nextCleanupAt, DUE);
});

test('changing the target during an in-flight send preserves its result without pinging again', async (t) => {
  for (const fail of [false, true]) {
    const f = fixture(t);
    const post = f.client.rest.post;
    f.client.rest.post = async (route, options) => {
      f.store.configureReminder('channel', null);
      f.store.configureReminder('channel', ROLE);
      if (fail) throw { code: 'ETIMEDOUT' };
      await post(route, options);
    };
    await f.scheduler.runOnce();
    await f.scheduler.runOnce();
    const record = f.store.get('channel')!;
    assert.equal(record.reminderTarget, ROLE);
    assert.equal(record.reminderAttemptedFor, DUE);
    assert.equal(record.reminderSentAt, fail ? null : REMINDER_AT);
    assert.equal(f.posts.length, fail ? 0 : 1);
    if (fail) assert.match(record.reminderError!, /ETIMEDOUT/);
  }
});

test('an unfinished cleanup suppresses the reminder until cleanup has recovered', async (t) => {
  const f = fixture(t);
  const pending = f.store.beginCleanup('channel', REMINDER_AT - 1_000, true)!;
  f.store.failCleanup(pending, 'Request failed (code 50013).', REMINDER_AT);
  await f.scheduler.runOnce();
  assert.equal(f.posts.length, 0);
  assert.equal(f.cleanups.length, 0);
  f.clock.now += 5 * 60_000;
  await f.scheduler.runOnce();
  assert.equal(f.posts.length, 0);
  assert.equal(f.cleanups[0]?.cutoff, REMINDER_AT - 1_000);
  await f.scheduler.runOnce();
  assert.equal(f.posts.length, 1);
});

test('shutdown waits for preparation and cancels dispatch', async (t) => {
  const f = fixture(t);
  let started!: () => void;
  let release!: () => void;
  const beginning = new Promise<void>((resolve) => {
    started = resolve;
  });
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  f.channel.guild.members.fetchMe = async () => {
    started();
    await gate;
    return f.bot;
  };
  const reminding = f.scheduler.runOnce();
  await beginning;
  let stopped = false;
  const stopping = f.scheduler.stop().then(() => {
    stopped = true;
  });
  await Promise.resolve();
  assert.equal(stopped, false);
  release();
  await Promise.all([reminding, stopping]);
  assert.equal(f.posts.length, 0);
  assert.equal(f.store.get('channel')?.reminderAttemptedFor, null);
});
