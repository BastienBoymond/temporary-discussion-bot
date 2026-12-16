import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { CLEANUP_INTERVAL_MS } from '../src/config.js';
import { CleanupCancelled } from '../src/errors.js';
import { CleanupScheduler } from '../src/scheduler.js';
import { ChannelStore, nextCleanupTime } from '../src/store.js';

const START = Date.UTC(2026, 11, 16);
const quiet = () => {};

test('first cleanup is due 12 hours after enabling; enabling again does not postpone it', (t) => {
  const store = new ChannelStore(':memory:');
  t.after(() => store.close());
  store.enable('channel', 'guild', 'user', START);
  store.enable('channel', 'guild', 'user', START + 10_000);
  assert.deepEqual(store.due(START + CLEANUP_INTERVAL_MS - 1), []);
  assert.equal(store.due(START + CLEANUP_INTERVAL_MS)[0]?.channelId, 'channel');
  assert.equal(
    store.get('channel')?.nextCleanupAt,
    START + CLEANUP_INTERVAL_MS,
  );
});

test('next reset stays on the original 12-hour cadence after downtime', () => {
  const due = START + CLEANUP_INTERVAL_MS;
  assert.equal(nextCleanupTime(due, due), due + CLEANUP_INTERVAL_MS);
  assert.equal(
    nextCleanupTime(due, due + CLEANUP_INTERVAL_MS * 3 + 123),
    due + CLEANUP_INTERVAL_MS * 4,
  );
});

test('schedules and an unfinished cleanup boundary persist across a JSON file reopen', (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'temporary-bot-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const filename = join(directory, 'channels.json');
  let store = new ChannelStore(filename);
  store.enable('channel', 'guild', 'user', START);
  store.beginCleanup('channel', START + CLEANUP_INTERVAL_MS);
  store.close();
  store = new ChannelStore(filename);
  t.after(() => store.close());
  const resumed = store.beginCleanup(
    'channel',
    START + CLEANUP_INTERVAL_MS + 20_000,
  );
  assert.equal(resumed?.pendingCutoffAt, START + CLEANUP_INTERVAL_MS);
  assert.equal(resumed?.createdBy, 'user');
});

test('cleans overdue channels once, then advances the deadline', async (t) => {
  const store = new ChannelStore(':memory:');
  t.after(() => store.close());
  store.enable('channel', 'guild', 'user', START);
  const now = START + CLEANUP_INTERVAL_MS * 4 + 10_000;
  let calls = 0;
  const scheduler = new CleanupScheduler(
    store,
    async (_channel, cutoff) => {
      calls++;
      assert.equal(cutoff, now);
      return 'cleaned';
    },
    30_000,
    () => now,
    quiet,
  );
  await scheduler.runOnce();
  await scheduler.runOnce();
  assert.equal(calls, 1);
  assert.equal(store.get('channel')?.lastCleanedAt, now);
  assert.equal(store.get('channel')?.pendingCutoffAt, null);
  assert.equal(
    store.get('channel')?.nextCleanupAt,
    START + CLEANUP_INTERVAL_MS * 5,
  );
});

test('failed cleanup keeps its boundary and retries after five minutes without blocking another channel', async (t) => {
  const store = new ChannelStore(':memory:');
  t.after(() => store.close());
  for (const id of ['broken', 'healthy'])
    store.enable(id, 'guild', 'user', START);
  let now = START + CLEANUP_INTERVAL_MS;
  const cutoffs: number[] = [];
  let fail = true;
  const scheduler = new CleanupScheduler(
    store,
    async (channel, cutoff) => {
      if (channel.channelId === 'broken') {
        cutoffs.push(cutoff);
        if (fail) throw { code: 50013 };
      }
      return 'cleaned';
    },
    30_000,
    () => now,
    quiet,
  );
  await scheduler.runOnce();
  assert.equal(store.get('healthy')?.lastCleanedAt, now);
  assert.equal(store.get('broken')?.lastCleanedAt, null);
  assert.match(store.get('broken')!.lastError!, /50013/);
  assert.equal(store.get('broken')?.nextCleanupAt, now);
  now += 60_000;
  await scheduler.runOnce();
  assert.equal(cutoffs.length, 1);
  fail = false;
  now += 4 * 60_000;
  await scheduler.runOnce();
  assert.deepEqual(cutoffs, [
    START + CLEANUP_INTERVAL_MS,
    START + CLEANUP_INTERVAL_MS,
  ]);
  assert.equal(store.get('broken')?.lastError, null);
});

test('overlapping scheduler ticks share a single cleanup operation', async (t) => {
  const store = new ChannelStore(':memory:');
  t.after(() => store.close());
  store.enable('channel', 'guild', 'user', START);
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  let calls = 0;
  const scheduler = new CleanupScheduler(
    store,
    async () => {
      calls++;
      await gate;
      return 'cleaned';
    },
    30_000,
    () => START + CLEANUP_INTERVAL_MS,
    quiet,
  );
  const first = scheduler.runOnce();
  const second = scheduler.runOnce();
  assert.equal(calls, 1);
  release();
  await Promise.all([first, second]);
});

test('disabling a channel cancels in-progress cleanup without restoring its schedule', async (t) => {
  const store = new ChannelStore(':memory:');
  t.after(() => store.close());
  store.enable('channel', 'guild', 'user', START);
  const scheduler = new CleanupScheduler(
    store,
    async (_channel, _cutoff, shouldContinue) => {
      store.disable('channel');
      assert.equal(shouldContinue(), false);
      throw new CleanupCancelled();
    },
    30_000,
    () => START + CLEANUP_INTERVAL_MS,
    quiet,
  );
  await scheduler.runOnce();
  assert.equal(store.get('channel'), undefined);
});

test('only confirmed missing channels lose their schedule', async (t) => {
  const store = new ChannelStore(':memory:');
  t.after(() => store.close());
  for (const id of ['deleted', 'inaccessible'])
    store.enable(id, 'guild', 'user', START);
  const scheduler = new CleanupScheduler(
    store,
    async (channel) => {
      if (channel.channelId === 'deleted') return 'missing';
      throw { code: 50001 };
    },
    30_000,
    () => START + CLEANUP_INTERVAL_MS,
    quiet,
  );
  await scheduler.runOnce();
  assert.equal(store.get('deleted'), undefined);
  assert.match(store.get('inaccessible')!.lastError!, /50001/);
});

test('recovery of an old interrupted reset schedules another catch-up for messages posted since its boundary', async (t) => {
  const store = new ChannelStore(':memory:');
  t.after(() => store.close());
  store.enable('channel', 'guild', 'user', START);
  store.beginCleanup('channel', START + CLEANUP_INTERVAL_MS);
  const now = START + CLEANUP_INTERVAL_MS * 4;
  const boundaries: number[] = [];
  const scheduler = new CleanupScheduler(
    store,
    async (_channel, cutoff) => {
      boundaries.push(cutoff);
      return 'cleaned';
    },
    30_000,
    () => now,
    quiet,
  );
  await scheduler.runOnce();
  assert.equal(store.due(now).length, 1);
  await scheduler.runOnce();
  assert.deepEqual(boundaries, [START + CLEANUP_INTERVAL_MS, now]);
  assert.equal(store.get('channel')?.nextCleanupAt, now + CLEANUP_INTERVAL_MS);
});

test('force-clear runs immediately and preserves the upcoming 12-hour deadline', async (t) => {
  const store = new ChannelStore(':memory:');
  t.after(() => store.close());
  store.enable('channel', 'guild', 'moderator', START);
  const now = START + 60_000;
  const cutoffs: number[] = [];
  const scheduler = new CleanupScheduler(
    store,
    async (_channel, cutoff) => {
      cutoffs.push(cutoff);
      return 'cleaned';
    },
    30_000,
    () => now,
    quiet,
  );
  await scheduler.forceClear('channel');
  assert.deepEqual(cutoffs, [now]);
  assert.equal(store.get('channel')?.lastCleanedAt, now);
  assert.equal(
    store.get('channel')?.nextCleanupAt,
    START + CLEANUP_INTERVAL_MS,
  );
  await scheduler.runOnce();
  assert.equal(cutoffs.length, 1);
});

test('a failed force-clear is retried before the next automatic deadline', async (t) => {
  const filename = join(
    mkdtempSync(join(tmpdir(), 'force-clear-')),
    'channels.json',
  );
  t.after(() => rmSync(join(filename, '..'), { recursive: true, force: true }));
  let store = new ChannelStore(filename);
  store.enable('channel', 'guild', 'moderator', START);
  let now = START + 60_000;
  const failed = new CleanupScheduler(
    store,
    async () => {
      throw { code: 50013 };
    },
    30_000,
    () => now,
    quiet,
  );
  await assert.rejects(failed.forceClear('channel'), { code: 50013 });
  assert.equal(store.get('channel')?.lastCleanedAt, null);
  store.close();
  store = new ChannelStore(filename);
  t.after(() => store.close());
  const cutoffs: number[] = [];
  const recovered = new CleanupScheduler(
    store,
    async (_channel, cutoff) => {
      cutoffs.push(cutoff);
      return 'cleaned';
    },
    30_000,
    () => now,
    quiet,
  );
  now += 60_000;
  await recovered.runOnce();
  assert.equal(cutoffs.length, 0);
  now += 4 * 60_000;
  await recovered.runOnce();
  assert.deepEqual(cutoffs, [START + 60_000]);
  assert.equal(
    store.get('channel')?.nextCleanupAt,
    START + CLEANUP_INTERVAL_MS,
  );
});

test('manual cleanup blocks overlapping automatic and manual clears of the same channel', async (t) => {
  const store = new ChannelStore(':memory:');
  t.after(() => store.close());
  store.enable('channel', 'guild', 'moderator', START);
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  let calls = 0;
  const scheduler = new CleanupScheduler(
    store,
    async () => {
      calls++;
      await gate;
      return 'cleaned';
    },
    30_000,
    () => START + CLEANUP_INTERVAL_MS,
    quiet,
  );
  const manual = scheduler.forceClear('channel');
  await scheduler.runOnce();
  await assert.rejects(
    scheduler.forceClear('channel'),
    /already being cleared/,
  );
  assert.equal(calls, 1);
  release();
  await manual;
});

test('force-clear refuses a channel whose automatic reset is running', async (t) => {
  const store = new ChannelStore(':memory:');
  t.after(() => store.close());
  store.enable('channel', 'guild', 'moderator', START);
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  let calls = 0;
  const scheduler = new CleanupScheduler(
    store,
    async () => {
      calls++;
      await gate;
      return 'cleaned';
    },
    30_000,
    () => START + CLEANUP_INTERVAL_MS,
    quiet,
  );
  const automatic = scheduler.runOnce();
  await assert.rejects(
    scheduler.forceClear('channel'),
    /already being cleared/,
  );
  release();
  await automatic;
  assert.equal(calls, 1);
});

test('force-clear rejects unmanaged channels without issuing any deletion requests', async (t) => {
  const store = new ChannelStore(':memory:');
  t.after(() => store.close());
  const scheduler = new CleanupScheduler(
    store,
    async () => {
      assert.fail('Unexpected deletion');
    },
    30_000,
    () => START,
    quiet,
  );
  await assert.rejects(
    scheduler.forceClear('unknown'),
    /Enable this temporary channel/,
  );
});

test('shutdown cancels manual cleanup and waits for its in-flight request', async (t) => {
  const store = new ChannelStore(':memory:');
  t.after(() => store.close());
  store.enable('channel', 'guild', 'moderator', START);
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const scheduler = new CleanupScheduler(
    store,
    async (_channel, _cutoff, shouldContinue) => {
      await gate;
      assert.equal(shouldContinue(), false);
      throw new CleanupCancelled();
    },
    30_000,
    () => START + 60_000,
    quiet,
  );
  const manual = scheduler.forceClear('channel');
  const result = assert.rejects(manual, /Cleanup stopped/);
  let stopped = false;
  const stop = scheduler.stop().then(() => {
    stopped = true;
  });
  await Promise.resolve();
  assert.equal(stopped, false);
  release();
  await Promise.all([result, stop]);
  assert.equal(store.get('channel')?.pendingCutoffAt, START + 60_000);
});

test('a channel re-enabled during a sweep is not cleared using an obsolete due entry', async (t) => {
  const store = new ChannelStore(':memory:');
  t.after(() => store.close());
  for (const id of ['first', 'second'])
    store.enable(id, 'guild', 'moderator', START);
  const now = START + CLEANUP_INTERVAL_MS;
  const cleared: string[] = [];
  const scheduler = new CleanupScheduler(
    store,
    async (channel) => {
      cleared.push(channel.channelId);
      if (channel.channelId === 'first') {
        store.disable('second');
        store.enable('second', 'guild', 'moderator', now);
      }
      return 'cleaned';
    },
    30_000,
    () => now,
    quiet,
  );
  await scheduler.runOnce();
  assert.deepEqual(cleared, ['first']);
});
