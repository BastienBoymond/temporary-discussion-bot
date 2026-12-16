import assert from 'node:assert/strict';
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { ChannelStore } from '../src/store.js';
import { CLEANUP_INTERVAL_MS, REMINDER_LEAD_MS } from '../src/config.js';

function stateFile(t: TestContext) {
  const directory = mkdtempSync(join(tmpdir(), 'temporary-json-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  return join(directory, 'channels.json');
}

test('JSON stores survive reopening and leave no partial temporary files', (t) => {
  const filename = stateFile(t);
  const first = new ChannelStore(filename);
  first.enable('channel', 'guild', 'moderator', Date.now());
  first.close();
  const second = new ChannelStore(filename);
  t.after(() => second.close());
  assert.equal(second.get('channel')?.createdBy, 'moderator');
  assert.equal(JSON.parse(readFileSync(filename, 'utf8')).version, 2);
  assert.deepEqual(readdirSync(join(filename, '..')), ['channels.json']);
  if (process.platform !== 'win32')
    assert.equal(statSync(filename).mode & 0o777, 0o600);
});

test('invalid or unknown JSON formats fail without overwriting existing state', (t) => {
  const filename = stateFile(t);
  for (const text of [
    '{"version":',
    '{"version":3,"channels":[]}',
    '{"version":1,"channels":[{}]}',
  ]) {
    writeFileSync(filename, text);
    assert.throws(() => new ChannelStore(filename), /state file is invalid/);
    assert.equal(readFileSync(filename, 'utf8'), text);
  }
});

test('duplicate channel records are rejected', (t) => {
  const filename = stateFile(t);
  const memory = new ChannelStore(':memory:');
  const record = memory.enable('channel', 'guild', 'moderator', Date.now());
  writeFileSync(
    filename,
    JSON.stringify({ version: 1, channels: [record, record] }),
  );
  assert.throws(() => new ChannelStore(filename), /state file is invalid/);
});

test('a failed file replacement does not commit an in-memory change', (t) => {
  const filename = stateFile(t);
  const store = new ChannelStore(filename);
  t.after(() => store.close());
  store.enable('first', 'guild', 'moderator', Date.now());
  const backup = `${filename}.backup`;
  renameSync(filename, backup);
  mkdirSync(filename);
  assert.throws(() => store.enable('second', 'guild', 'moderator', Date.now()));
  assert.equal(store.get('second'), undefined);
  assert.equal(store.get('first')?.channelId, 'first');
  assert.ok(
    readdirSync(join(filename, '..')).every((name) => !name.endsWith('.tmp')),
  );
  rmSync(filename, { recursive: true });
  renameSync(backup, filename);
  store.disable('first');
  const reopened = new ChannelStore(filename);
  t.after(() => reopened.close());
  assert.equal(reopened.get('first'), undefined);
});

test('reading a channel cannot mutate the persisted schedule', (t) => {
  const store = new ChannelStore(stateFile(t));
  t.after(() => store.close());
  const channel = store.enable('channel', 'guild', 'moderator', Date.now());
  channel.nextCleanupAt = 0;
  assert.notEqual(store.get('channel')?.nextCleanupAt, 0);
});

test('legacy state keeps deadlines and unfinished boundaries with reminders disabled', (t) => {
  const filename = stateFile(t);
  const legacy = {
    channelId: 'channel',
    guildId: 'guild',
    createdBy: 'moderator',
    enabledAt: 1_000,
    nextCleanupAt: 1_000 + CLEANUP_INTERVAL_MS,
    pendingCutoffAt: 2_000,
    lastCleanedAt: null,
    lastError: 'Request failed (code 50013).',
    retryAt: 302_000,
  };
  const original = JSON.stringify({ version: 1, channels: [legacy] });
  writeFileSync(filename, original);
  const store = new ChannelStore(filename);
  t.after(() => store.close());
  assert.equal(store.get('channel')?.reminderTarget, null);
  for (const [key, value] of Object.entries(legacy)) {
    assert.equal(store.get('channel')![key as keyof typeof legacy], value);
  }
  assert.equal(readFileSync(filename, 'utf8'), original);
  store.configureReminder('channel', 'everyone');
  assert.equal(JSON.parse(readFileSync(filename, 'utf8')).version, 2);
  const reopened = new ChannelStore(filename);
  t.after(() => reopened.close());
  assert.equal(
    reopened.get('channel')?.pendingCutoffAt,
    legacy.pendingCutoffAt,
  );
  assert.equal(reopened.get('channel')?.reminderTarget, 'everyone');
});

test('invalid reminder fields reject the state without changing the file', (t) => {
  const filename = stateFile(t);
  const store = new ChannelStore(':memory:');
  t.after(() => store.close());
  const record = store.enable('channel', 'guild', 'moderator', 1_000);
  for (const invalid of [
    { reminderTarget: '@everyone' },
    { reminderTarget: {} },
    { reminderAttemptedFor: -1 },
    { reminderSentAt: 'yesterday' },
    { reminderRetryAt: 1.5 },
    { reminderError: [] },
    { reminderTarget: undefined },
  ]) {
    const original = JSON.stringify({
      version: 2,
      channels: [{ ...record, ...invalid }],
    });
    writeFileSync(filename, original);
    assert.throws(() => new ChannelStore(filename), /state file is invalid/);
    assert.equal(readFileSync(filename, 'utf8'), original);
  }
});

test('sent and interrupted reminders survive a restart and cannot ping the same deadline again', (t) => {
  const filename = stateFile(t);
  const first = new ChannelStore(filename);
  const start = 1_000;
  const now = start + CLEANUP_INTERVAL_MS - REMINDER_LEAD_MS;
  for (const id of ['sent', 'interrupted']) {
    first.enable(id, 'guild', 'moderator', start);
    const record = first.configureReminder(id, 'everyone');
    assert.equal(first.beginReminder(record, now), true);
    if (id === 'sent') first.completeReminder(record, now);
  }
  first.close();
  const reopened = new ChannelStore(filename);
  t.after(() => reopened.close());
  assert.equal(reopened.get('sent')?.reminderSentAt, now);
  assert.equal(reopened.get('interrupted')?.reminderSentAt, null);
  assert.deepEqual(reopened.remindersDue(now), []);
  reopened.configureReminder('sent', null);
  reopened.configureReminder('sent', '12345678901234567');
  assert.deepEqual(reopened.remindersDue(now + 1_000), []);
});

test('failed reminder persistence cannot claim an attempt or change its target', (t) => {
  const filename = stateFile(t);
  const store = new ChannelStore(filename);
  t.after(() => store.close());
  store.enable('channel', 'guild', 'moderator', 1_000);
  const record = store.configureReminder('channel', 'everyone');
  const backup = `${filename}.backup`;
  renameSync(filename, backup);
  mkdirSync(filename);
  assert.throws(() =>
    store.beginReminder(record, record.nextCleanupAt - REMINDER_LEAD_MS),
  );
  assert.throws(() => store.configureReminder('channel', null));
  assert.equal(store.get('channel')?.reminderAttemptedFor, null);
  assert.equal(store.get('channel')?.reminderTarget, 'everyone');
});
