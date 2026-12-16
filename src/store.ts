import { randomUUID } from 'node:crypto';
import {
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { dirname, resolve } from 'node:path';
import { CLEANUP_INTERVAL_MS, REMINDER_LEAD_MS } from './config.js';
import { UserError } from './errors.js';

// null disables reminders; otherwise mention everyone or one Discord role ID.
export type ReminderTarget = string | null;

const REMINDER_DEFAULTS = {
  reminderTarget: null,
  reminderAttemptedFor: null,
  reminderSentAt: null,
  reminderError: null,
  reminderRetryAt: null,
};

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
  reminderTarget: ReminderTarget;
  reminderAttemptedFor: number | null;
  reminderSentAt: number | null;
  reminderError: string | null;
  reminderRetryAt: number | null;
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

function isReminderTarget(value: unknown): value is ReminderTarget {
  return (
    value === null ||
    value === 'everyone' ||
    (typeof value === 'string' && /^\d{17,20}$/.test(value))
  );
}

function isChannel(value: unknown, version: number): value is TemporaryChannel {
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
    (row.lastError === null || typeof row.lastError === 'string') &&
    (version === 1 ||
      (isReminderTarget(row.reminderTarget) &&
        ['reminderAttemptedFor', 'reminderSentAt', 'reminderRetryAt'].every(
          (key) => row[key] === null || timestamp(row[key]),
        ) &&
        (row.reminderError === null || typeof row.reminderError === 'string')))
  );
}

function reminderIsDue(channel: TemporaryChannel, now: number): boolean {
  return (
    channel.reminderTarget !== null &&
    channel.pendingCutoffAt === null &&
    channel.nextCleanupAt > now &&
    channel.nextCleanupAt - REMINDER_LEAD_MS <= now &&
    channel.reminderAttemptedFor !== channel.nextCleanupAt &&
    (channel.reminderRetryAt === null || channel.reminderRetryAt <= now)
  );
}

function sameSchedule(
  current: TemporaryChannel,
  expected: TemporaryChannel,
): boolean {
  return (
    current.guildId === expected.guildId &&
    current.enabledAt === expected.enabledAt &&
    current.nextCleanupAt === expected.nextCleanupAt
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
        (state.version !== 1 && state.version !== 2) ||
        !('channels' in state) ||
        !Array.isArray(state.channels)
      ) {
        throw new Error('Invalid state format.');
      }
      for (const row of state.channels) {
        if (!isChannel(row, state.version)) throw new Error('Invalid channel.');
        if (this.channels.has(row.channelId))
          throw new Error('Duplicate channel.');
        this.channels.set(row.channelId, {
          ...row,
          ...(state.version === 1 ? REMINDER_DEFAULTS : {}),
        });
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
      ...REMINDER_DEFAULTS,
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

  configureReminder(
    channelId: string,
    target: ReminderTarget,
  ): TemporaryChannel {
    if (!isReminderTarget(target))
      throw new UserError('Choose a valid Discord role.');
    const channel = this.get(channelId);
    if (!channel)
      throw new UserError('Enable this channel first with /temporary enable.');
    if (channel.reminderTarget === target) return channel;
    // Keep an existing attempt even when toggled: never ping twice for one deadline.
    this.save({
      ...channel,
      reminderTarget: target,
      reminderRetryAt: null,
      reminderError:
        channel.reminderAttemptedFor === channel.nextCleanupAt
          ? channel.reminderError
          : null,
    });
    return this.get(channelId)!;
  }

  remindersDue(now: number): TemporaryChannel[] {
    this.assertOpen();
    return [...this.channels.values()]
      .filter((channel) => reminderIsDue(channel, now))
      .sort((a, b) => a.nextCleanupAt - b.nextCleanupAt)
      .map((channel) => ({ ...channel }));
  }

  beginReminder(channel: TemporaryChannel, now: number): boolean {
    const current = this.get(channel.channelId);
    if (
      !current ||
      !sameSchedule(current, channel) ||
      current.reminderTarget !== channel.reminderTarget ||
      !reminderIsDue(current, now)
    )
      return false;
    // Persist before sending. An interrupted or uncertain send must not be replayed.
    this.save({
      ...current,
      reminderAttemptedFor: current.nextCleanupAt,
      reminderSentAt: null,
      reminderError: null,
      reminderRetryAt: null,
    });
    return true;
  }

  completeReminder(channel: TemporaryChannel, now: number): void {
    const current = this.get(channel.channelId);
    if (
      !current ||
      !sameSchedule(current, channel) ||
      current.reminderAttemptedFor !== channel.nextCleanupAt
    )
      return;
    this.save({ ...current, reminderSentAt: now, reminderError: null });
  }

  failReminder(channel: TemporaryChannel, message: string, now: number): void {
    const current = this.get(channel.channelId);
    if (
      !current ||
      !sameSchedule(current, channel) ||
      (current.reminderTarget !== channel.reminderTarget &&
        current.reminderAttemptedFor !== channel.nextCleanupAt)
    )
      return;
    this.save({
      ...current,
      reminderError: message,
      // Only failures before dispatch are safe to retry.
      reminderRetryAt:
        current.reminderAttemptedFor === current.nextCleanupAt
          ? null
          : now + 5 * 60 * 1_000,
    });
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
      ...(nextCleanupAt !== current.nextCleanupAt
        ? { ...REMINDER_DEFAULTS, reminderTarget: current.reminderTarget }
        : {}),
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
            { version: 2, channels: [...next.values()] },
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
