import { randomUUID } from 'node:crypto';
import {
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { dirname, resolve } from 'node:path';
import { CLEANUP_INTERVAL_MS } from './config.js';
import { UserError } from './errors.js';

export interface TemporaryChannel {
  channelId: string;
  guildId: string;
  createdBy: string;
  enabledAt: number;
  nextCleanupAt: number;
  pendingCutoffAt: number | null;
  lastCleanedAt: number | null;
  lastError: string | null;
  retryAt: number | null;
}

export function nextCleanupTime(
  previousDue: number,
  afterTime: number,
): number {
  const periods = Math.max(
    1,
    Math.floor((afterTime - previousDue) / CLEANUP_INTERVAL_MS) + 1,
  );
  return previousDue + periods * CLEANUP_INTERVAL_MS;
}

function isChannel(value: unknown): value is TemporaryChannel {
  if (!value || typeof value !== 'object') return false;
  const row = value as Record<string, unknown>;
  const timestamp = (item: unknown) =>
    typeof item === 'number' && Number.isSafeInteger(item) && item >= 0;
  return (
    ['channelId', 'guildId', 'createdBy'].every(
      (key) => typeof row[key] === 'string' && row[key].length > 0,
    ) &&
    timestamp(row.enabledAt) &&
    timestamp(row.nextCleanupAt) &&
    ['pendingCutoffAt', 'lastCleanedAt', 'retryAt'].every(
      (key) => row[key] === null || timestamp(row[key]),
    ) &&
    (row.lastError === null || typeof row.lastError === 'string')
  );
}

export class ChannelStore {
  private channels = new Map<string, TemporaryChannel>();
  private readonly path: string | undefined;
  private closed = false;

  constructor(path: string) {
    if (path === ':memory:') return;
    this.path = resolve(path);
    mkdirSync(dirname(this.path), { recursive: true, mode: 0o700 });
    let text: string;
    try {
      text = readFileSync(this.path, 'utf8');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      this.commit(new Map());
      return;
    }
    try {
      const state: unknown = JSON.parse(text);
      if (
        !state ||
        typeof state !== 'object' ||
        !('version' in state) ||
        state.version !== 1 ||
        !('channels' in state) ||
        !Array.isArray(state.channels) ||
        !state.channels.every(isChannel)
      ) {
        throw new Error('Invalid state format.');
      }
      for (const row of state.channels) {
        if (this.channels.has(row.channelId))
          throw new Error('Duplicate channel.');
        this.channels.set(row.channelId, { ...row });
      }
    } catch {
      throw new UserError(
        'The channel state file is invalid. Restore a valid backup before starting; the file was not changed.',
      );
    }
  }

  enable(
    channelId: string,
    guildId: string,
    createdBy: string,
    now: number,
  ): TemporaryChannel {
    const existing = this.get(channelId);
    if (existing) return existing;
    this.save({
      channelId,
      guildId,
      createdBy,
      enabledAt: now,
      nextCleanupAt: now + CLEANUP_INTERVAL_MS,
      pendingCutoffAt: null,
      lastCleanedAt: null,
      lastError: null,
      retryAt: null,
    });
    return this.get(channelId)!;
  }

  get(channelId: string): TemporaryChannel | undefined {
    this.assertOpen();
    const channel = this.channels.get(channelId);
    return channel ? { ...channel } : undefined;
  }

  due(now: number): TemporaryChannel[] {
    this.assertOpen();
    return [...this.channels.values()]
      .filter(
        (channel) =>
          (channel.nextCleanupAt <= now || channel.pendingCutoffAt !== null) &&
          (channel.retryAt === null || channel.retryAt <= now),
      )
      .sort((a, b) => a.nextCleanupAt - b.nextCleanupAt)
      .map((channel) => ({ ...channel }));
  }

  beginCleanup(
    channelId: string,
    now: number,
    force = false,
  ): TemporaryChannel | undefined {
    const channel = this.get(channelId);
    if (!channel) return undefined;
    this.save({
      ...channel,
      pendingCutoffAt: force ? now : (channel.pendingCutoffAt ?? now),
      ...(force ? { retryAt: null, lastError: null } : {}),
    });
    return this.get(channelId);
  }

  completeCleanup(channel: TemporaryChannel, completedAt: number): void {
    const current = this.get(channel.channelId);
    if (
      !current ||
      current.pendingCutoffAt !== channel.pendingCutoffAt ||
      channel.pendingCutoffAt === null
    )
      return;
    // An early force-clear keeps the existing 12-hour deadline.
    const nextCleanupAt =
      current.nextCleanupAt > channel.pendingCutoffAt
        ? current.nextCleanupAt
        : nextCleanupTime(current.nextCleanupAt, channel.pendingCutoffAt);
    this.save({
      ...current,
      nextCleanupAt,
      lastCleanedAt: completedAt,
      pendingCutoffAt: null,
      lastError: null,
      retryAt: null,
    });
  }

  failCleanup(channel: TemporaryChannel, message: string, now: number): void {
    const current = this.get(channel.channelId);
    if (!current || current.pendingCutoffAt !== channel.pendingCutoffAt) return;
    this.save({
      ...current,
      lastError: message,
      retryAt: now + 5 * 60 * 1_000,
    });
  }

  disable(channelId: string): boolean {
    this.assertOpen();
    const next = new Map(this.channels);
    if (!next.delete(channelId)) return false;
    this.commit(next);
    return true;
  }

  close(): void {
    this.closed = true;
  }

  private assertOpen(): void {
    if (this.closed) throw new Error('Channel store is closed.');
  }

  private save(channel: TemporaryChannel): void {
    this.assertOpen();
    const next = new Map(this.channels);
    next.set(channel.channelId, channel);
    this.commit(next);
  }

  private commit(next: Map<string, TemporaryChannel>): void {
    if (this.path) {
      const temporaryPath = `${this.path}.${randomUUID()}.tmp`;
      try {
        writeFileSync(
          temporaryPath,
          JSON.stringify(
            { version: 1, channels: [...next.values()] },
            null,
            2,
          ) + '\n',
          { flag: 'wx', mode: 0o600, flush: true },
        );
        renameSync(temporaryPath, this.path);
      } finally {
        rmSync(temporaryPath, { force: true });
      }
    }
    // Update memory only after the new file is safely in place.
    this.channels = next;
  }
}
