import { CleanupCancelled, hasDiscordCode } from './errors.js';

export const BULK_DELETE_MAX_AGE_MS = 14 * 24 * 60 * 60 * 1_000;
const BULK_AGE_MARGIN_MS = 60_000;
const DISCORD_EPOCH = 1_420_070_400_000n;

export interface MessageReference {
  id: string;
  createdTimestamp: number;
}

export interface MessageHistory {
  fetchBefore(before: string): Promise<MessageReference[]>;
  bulkDelete(ids: string[]): Promise<void>;
  deleteOne(id: string): Promise<void>;
}

export function snowflakeAt(timestamp: number): string {
  return ((BigInt(timestamp) - DISCORD_EPOCH) << 22n).toString();
}

function ensureActive(shouldContinue: () => boolean): void {
  if (!shouldContinue()) throw new CleanupCancelled();
}

async function deleteOne(history: MessageHistory, id: string): Promise<void> {
  try {
    await history.deleteOne(id);
  } catch (error) {
    // Another moderator may have already deleted the message.
    if (!hasDiscordCode(error, 10008)) throw error;
  }
}

export async function purgeMessages(
  history: MessageHistory,
  cutoff: number,
  shouldContinue: () => boolean = () => true,
  now: () => number = Date.now,
): Promise<void> {
  // Keep the boundary fixed so active conversations cannot make this loop endless.
  let before = snowflakeAt(cutoff);
  for (;;) {
    ensureActive(shouldContinue);
    const messages = await history.fetchBefore(before);
    if (messages.length === 0) return;
    const oldest = messages.reduce((a, b) =>
      BigInt(a.id) < BigInt(b.id) ? a : b,
    );
    if (BigInt(oldest.id) >= BigInt(before))
      throw new Error('Message pagination did not advance.');
    const eligible = messages.filter(
      (message) => BigInt(message.id) < BigInt(before),
    );
    const recent: string[] = [];
    const old: string[] = [];
    const bulkBoundary = now() - BULK_DELETE_MAX_AGE_MS + BULK_AGE_MARGIN_MS;
    for (const message of eligible) {
      (message.createdTimestamp > bulkBoundary ? recent : old).push(message.id);
    }

    // Discord limits bulk deletion to 2–100 messages younger than two weeks.
    for (let offset = 0; offset < recent.length; offset += 100) {
      ensureActive(shouldContinue);
      const batch = recent.slice(offset, offset + 100);
      if (batch.length === 1) {
        await deleteOne(history, batch[0]!);
      } else {
        try {
          await history.bulkDelete(batch);
        } catch (error) {
          // A rate-limit wait can push a message past the two-week boundary.
          if (!hasDiscordCode(error, 50034)) throw error;
          for (const id of batch) {
            ensureActive(shouldContinue);
            await deleteOne(history, id);
          }
        }
      }
    }
    for (const id of old) {
      ensureActive(shouldContinue);
      await deleteOne(history, id);
    }
    before = oldest.id;
  }
}

export interface ThreadReference {
  id: string;
  createdTimestamp: number;
  archivedAt: number | null;
}

export interface ThreadHistory {
  fetchActive(): Promise<ThreadReference[]>;
  fetchArchived(
    type: 'public' | 'private',
    before?: number,
  ): Promise<{
    threads: ThreadReference[];
    hasMore: boolean;
  }>;
  deleteThread(id: string): Promise<void>;
}

export async function purgeThreads(
  history: ThreadHistory,
  cutoff: number,
  shouldContinue: () => boolean = () => true,
): Promise<void> {
  async function remove(threads: ThreadReference[]) {
    for (const thread of threads) {
      ensureActive(shouldContinue);
      if (thread.createdTimestamp >= cutoff) continue;
      try {
        await history.deleteThread(thread.id);
      } catch (error) {
        if (!hasDiscordCode(error, 10003)) throw error;
      }
    }
  }

  ensureActive(shouldContinue);
  await remove(await history.fetchActive());
  for (const type of ['public', 'private'] as const) {
    let before: number | undefined;
    for (;;) {
      ensureActive(shouldContinue);
      const page = await history.fetchArchived(type, before);
      await remove(page.threads);
      if (!page.hasMore) break;
      const timestamps = page.threads.flatMap((thread) =>
        thread.archivedAt === null ? [] : [thread.archivedAt],
      );
      const oldest = Math.min(...timestamps);
      if (
        !Number.isFinite(oldest) ||
        (before !== undefined && oldest >= before)
      ) {
        throw new Error('Thread pagination did not advance.');
      }
      before = oldest;
    }
  }
}
