import { CleanupCancelled, safeError, UserError } from './errors.js';
import { ChannelStore, type TemporaryChannel } from './store.js';

export type ChannelCleaner = (
  channel: TemporaryChannel,
  cutoff: number,
  shouldContinue: () => boolean,
) => Promise<'cleaned' | 'missing'>;

export type ChannelReminder = (
  channel: TemporaryChannel,
  beforeSend: () => boolean,
) => Promise<'sent' | 'cancelled' | 'missing'>;

type CleanupResult = 'cleaned' | 'missing' | 'cancelled';

export class CleanupScheduler {
  private timer: ReturnType<typeof setTimeout> | undefined;
  private inFlight: Promise<void> | undefined;
  private stopped = false;
  private readonly activeChannels = new Set<string>();
  private readonly jobs = new Set<Promise<CleanupResult>>();

  constructor(
    private readonly store: ChannelStore,
    private readonly clean: ChannelCleaner,
    private readonly pollMs: number,
    private readonly now: () => number = Date.now,
    private readonly log: (message: string) => void = console.log,
    private readonly remind?: ChannelReminder,
  ) {}

  start(): void {
    if (this.timer || this.inFlight) return;
    this.stopped = false;
    void this.poll();
  }

  async stop(): Promise<void> {
    this.stopped = true;
    clearTimeout(this.timer);
    this.timer = undefined;
    await Promise.allSettled([this.inFlight, ...this.jobs]);
  }

  runOnce(): Promise<void> {
    if (this.inFlight) return this.inFlight;
    this.inFlight = this.sweep().finally(() => {
      this.inFlight = undefined;
    });
    return this.inFlight;
  }

  async forceClear(channelId: string): Promise<void> {
    if (this.stopped)
      throw new UserError(
        'The bot is shutting down. Try again after it restarts.',
      );
    if (!this.store.get(channelId))
      throw new UserError('Enable this temporary channel before clearing it.');
    if (this.activeChannels.has(channelId))
      throw new UserError(
        'This channel is already being cleared or sending a reminder. Check /temporary status.',
      );
    const result = await this.startCleanup(channelId, true);
    if (result === 'missing')
      throw new UserError('This channel no longer exists.');
    if (result === 'cancelled')
      throw new UserError(
        'Cleanup stopped because it was disabled or the bot is shutting down.',
      );
  }

  private async poll(): Promise<void> {
    try {
      await this.runOnce();
    } catch (error) {
      this.log(`Cleanup scheduler: ${safeError(error)}`);
    } finally {
      if (!this.stopped)
        this.timer = setTimeout(() => {
          void this.poll();
        }, this.pollMs);
    }
  }

  private async sweep(): Promise<void> {
    if (this.remind) {
      for (const due of this.store.remindersDue(this.now())) {
        if (this.stopped) break;
        if (this.activeChannels.has(due.channelId)) continue;
        this.activeChannels.add(due.channelId);
        try {
          const result = await this.remind(
            due,
            () => !this.stopped && this.store.beginReminder(due, this.now()),
          );
          if (result === 'sent') this.store.completeReminder(due, this.now());
          // Deleted channels are removed by cleanup, after its own current-state check.
          if (result === 'missing')
            this.store.failReminder(
              due,
              'This channel no longer exists.',
              this.now(),
            );
        } catch (error) {
          const message = safeError(error);
          this.log(`Reminder failed for ${due.channelId}: ${message}`);
          this.store.failReminder(due, message, this.now());
        } finally {
          this.activeChannels.delete(due.channelId);
        }
      }
    }
    for (const due of this.store.due(this.now())) {
      if (this.stopped) break;
      if (this.activeChannels.has(due.channelId)) continue;
      // Another command can disable/re-enable or clear a channel while an earlier one is running.
      if (
        !this.store
          .due(this.now())
          .some((channel) => channel.channelId === due.channelId)
      )
        continue;
      try {
        await this.startCleanup(due.channelId);
      } catch {
        /* The individual cleanup already records the failure for retry. */
      }
    }
  }

  private startCleanup(
    channelId: string,
    force = false,
  ): Promise<CleanupResult> {
    this.activeChannels.add(channelId);
    const job = this.clearChannel(channelId, force)
      .catch((error) => {
        this.log(`Cleanup failed for ${channelId}: ${safeError(error)}`);
        throw error;
      })
      .finally(() => {
        this.activeChannels.delete(channelId);
        this.jobs.delete(job);
      });
    this.jobs.add(job);
    return job;
  }

  private async clearChannel(
    channelId: string,
    force: boolean,
  ): Promise<CleanupResult> {
    const channel = this.store.beginCleanup(channelId, this.now(), force);
    if (!channel || channel.pendingCutoffAt === null) return 'cancelled';
    const shouldContinue = () =>
      !this.stopped &&
      this.store.get(channelId)?.pendingCutoffAt === channel.pendingCutoffAt;
    try {
      const result = await this.clean(
        channel,
        channel.pendingCutoffAt,
        shouldContinue,
      );
      if (!shouldContinue()) return 'cancelled';
      if (result === 'missing') {
        this.store.disable(channelId);
        this.log(`Removed schedule for deleted channel ${channelId}.`);
      } else {
        this.store.completeCleanup(channel, this.now());
        this.log(`Cleaned channel ${channelId}.`);
      }
      return result;
    } catch (error) {
      if (error instanceof CleanupCancelled || !shouldContinue())
        return 'cancelled';
      const message = safeError(error);
      this.store.failCleanup(channel, message, this.now());
      throw error;
    }
  }
}
