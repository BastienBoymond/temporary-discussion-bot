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
  assert.equal(JSON.parse(readFileSync(filename, 'utf8')).version, 1);
  assert.deepEqual(readdirSync(join(filename, '..')), ['channels.json']);
  if (process.platform !== 'win32')
    assert.equal(statSync(filename).mode & 0o777, 0o600);
});

test('invalid or unknown JSON formats fail without overwriting existing state', (t) => {
  const filename = stateFile(t);
  for (const text of [
    '{"version":',
    '{"version":2,"channels":[]}',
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
