import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CleanupCancelled } from '../src/errors.js';
import {
  BULK_DELETE_MAX_AGE_MS,
  purgeMessages,
  purgeThreads,
  snowflakeAt,
  type MessageHistory,
  type MessageReference,
  type ThreadHistory,
  type ThreadReference,
} from '../src/purge.js';

const NOW = Date.UTC(2026, 11, 16, 12);
const message = (timestamp: number): MessageReference => ({
  id: snowflakeAt(timestamp),
  createdTimestamp: timestamp,
});

class FakeHistory implements MessageHistory {
  messages: MessageReference[];
  bulkRequests: string[][] = [];
  singleRequests: string[] = [];
  cursors: string[] = [];

  constructor(messages: MessageReference[]) {
    this.messages = [...messages];
  }

  async fetchBefore(before: string) {
    this.cursors.push(before);
    return this.messages
      .filter((item) => BigInt(item.id) < BigInt(before))
      .sort((a, b) => (BigInt(a.id) > BigInt(b.id) ? -1 : 1))
      .slice(0, 100);
  }

  async bulkDelete(ids: string[]) {
    assert.ok(ids.length >= 2 && ids.length <= 100);
    this.bulkRequests.push(ids);
    this.messages = this.messages.filter((item) => !ids.includes(item.id));
  }

  async deleteOne(id: string) {
    this.singleRequests.push(id);
    this.messages = this.messages.filter((item) => item.id !== id);
  }
}

test('clears more than 100 messages while leaving messages posted at or after the reset boundary', async () => {
  const recent = Array.from({ length: 251 }, (_, i) => message(NOW - i - 1));
  const history = new FakeHistory([...recent, message(NOW), message(NOW + 1)]);
  await purgeMessages(history, NOW, undefined, () => NOW);
  assert.deepEqual(
    history.messages.map((item) => item.id),
    [snowflakeAt(NOW), snowflakeAt(NOW + 1)],
  );
  assert.deepEqual(
    history.bulkRequests.map((batch) => batch.length),
    [100, 100, 51],
  );
  assert.equal(history.cursors.length, 4);
});

test('catches up after long downtime using single deletes for old messages, including the age margin', async () => {
  const history = new FakeHistory([
    message(NOW - BULK_DELETE_MAX_AGE_MS - 1),
    message(NOW - BULK_DELETE_MAX_AGE_MS + 30_000),
    message(NOW - 1),
    message(NOW - 2),
  ]);
  await purgeMessages(history, NOW, undefined, () => NOW);
  assert.equal(history.messages.length, 0);
  assert.equal(history.bulkRequests.length, 1);
  assert.equal(history.singleRequests.length, 2);
});

test('uses a single delete for the final message', async () => {
  const history = new FakeHistory([message(NOW - 1)]);
  await purgeMessages(history, NOW, undefined, () => NOW);
  assert.equal(history.singleRequests.length, 1);
  assert.equal(history.bulkRequests.length, 0);
});

test('does not chase new messages arriving while pagination is in progress', async () => {
  const history = new FakeHistory(
    Array.from({ length: 101 }, (_, i) => message(NOW - i - 1)),
  );
  const bulkDelete = history.bulkDelete.bind(history);
  history.bulkDelete = async (ids) => {
    await bulkDelete(ids);
    history.messages.push(message(NOW + 1));
  };
  await purgeMessages(history, NOW, undefined, () => NOW);
  assert.deepEqual(history.messages, [message(NOW + 1)]);
});

test('falls back to single deletion if a rate-limit wait ages the bulk batch', async () => {
  const history = new FakeHistory([message(NOW - 1), message(NOW - 2)]);
  history.bulkDelete = async () => {
    throw { code: 50034 };
  };
  await purgeMessages(history, NOW, undefined, () => NOW);
  assert.equal(history.messages.length, 0);
  assert.equal(history.singleRequests.length, 2);
});

test('ignores a message another moderator has already deleted', async () => {
  const history = new FakeHistory([message(NOW - 1)]);
  history.deleteOne = async () => {
    history.messages = [];
    throw { code: 10008 };
  };
  await purgeMessages(history, NOW, undefined, () => NOW);
});

test('propagates permission failures instead of reporting a successful reset', async () => {
  const history = new FakeHistory([message(NOW - 1)]);
  history.deleteOne = async () => {
    throw { code: 50013 };
  };
  await assert.rejects(
    purgeMessages(history, NOW, undefined, () => NOW),
    { code: 50013 },
  );
});

test('stops issuing deletion requests after cleanup is disabled', async () => {
  let enabled = true;
  const history = new FakeHistory(
    Array.from({ length: 201 }, (_, i) => message(NOW - i - 1)),
  );
  const bulkDelete = history.bulkDelete.bind(history);
  history.bulkDelete = async (ids) => {
    await bulkDelete(ids);
    enabled = false;
  };
  await assert.rejects(
    purgeMessages(
      history,
      NOW,
      () => enabled,
      () => NOW,
    ),
    CleanupCancelled,
  );
  assert.equal(history.bulkRequests.length, 1);
  assert.equal(history.messages.length, 101);
});

test('rejects stuck pagination', async () => {
  const history = new FakeHistory([]);
  history.fetchBefore = async () => [message(NOW)];
  await assert.rejects(
    purgeMessages(history, NOW, undefined, () => NOW),
    /pagination did not advance/,
  );
});

test('empty channels need no delete requests', async () => {
  const history = new FakeHistory([]);
  await purgeMessages(history, NOW);
  assert.equal(history.bulkRequests.length + history.singleRequests.length, 0);
});

test('removes active, archived public, and archived private threads across pages', async () => {
  const removed: string[] = [];
  const requests: string[] = [];
  const thread = (
    id: string,
    createdTimestamp: number,
    archivedAt: number | null,
  ): ThreadReference => ({ id, createdTimestamp, archivedAt });
  const history: ThreadHistory = {
    async fetchActive() {
      return [thread('active', NOW - 1, null), thread('new', NOW + 1, null)];
    },
    async fetchArchived(type, before) {
      requests.push(`${type}:${before}`);
      if (type === 'private')
        return {
          threads: [thread('private', NOW - 1, NOW - 1)],
          hasMore: false,
        };
      return before === undefined
        ? { threads: [thread('public-1', NOW - 10, NOW - 5)], hasMore: true }
        : { threads: [thread('public-2', NOW - 20, NOW - 15)], hasMore: false };
    },
    async deleteThread(id) {
      removed.push(id);
    },
  };
  await purgeThreads(history, NOW);
  assert.deepEqual(removed, ['active', 'public-1', 'public-2', 'private']);
  assert.deepEqual(requests, [
    'public:undefined',
    `public:${NOW - 5}`,
    'private:undefined',
  ]);
});

test('thread cleanup tolerates already deleted threads and rejects missing permissions', async () => {
  const history: ThreadHistory = {
    async fetchActive() {
      return [{ id: 'one', createdTimestamp: NOW - 1, archivedAt: null }];
    },
    async fetchArchived() {
      return { threads: [], hasMore: false };
    },
    async deleteThread() {
      throw { code: 10003 };
    },
  };
  await purgeThreads(history, NOW);
  history.deleteThread = async () => {
    throw { code: 50013 };
  };
  await assert.rejects(purgeThreads(history, NOW), { code: 50013 });
});
