import 'dotenv/config';
import { Client, Events, GatewayIntentBits } from 'discord.js';
import { handleCommand } from './commands.js';
import { readConfig } from './config.js';
import { createDiscordCleaner } from './discord-cleaner.js';
import { createDiscordReminder } from './discord-reminder.js';
import { safeError } from './errors.js';
import { CleanupScheduler } from './scheduler.js';
import { ChannelStore } from './store.js';

async function main() {
  const config = readConfig();
  const store = new ChannelStore(config.statePath);
  // Message content and member-list access are not needed to delete by message ID.
  const client = new Client({
    intents: [GatewayIntentBits.Guilds],
    allowedMentions: { parse: [] },
  });
  const scheduler = new CleanupScheduler(
    store,
    createDiscordCleaner(client),
    config.pollMs,
    Date.now,
    console.log,
    createDiscordReminder(client),
  );
  let stopping = false;
  const pendingCommands = new Set<Promise<void>>();

  async function shutdown() {
    if (stopping) return;
    stopping = true;
    console.log('Stopping the bot.');
    await scheduler.stop();
    await Promise.allSettled(pendingCommands);
    await client.destroy();
    store.close();
  }

  for (const signal of ['SIGINT', 'SIGTERM'] as const) {
    process.once(signal, () => {
      void shutdown().catch((error) => {
        console.error(`Shutdown failed: ${safeError(error)}`);
        process.exitCode = 1;
      });
    });
  }
  client.once(Events.ClientReady, (readyClient) => {
    if (stopping) return;
    console.log(
      `Logged in as ${readyClient.user.tag}. Checking due channels every ${config.pollMs / 1_000}s.`,
    );
    scheduler.start();
  });
  client.on(Events.InteractionCreate, (interaction) => {
    if (stopping || !interaction.isChatInputCommand()) return;
    const task = handleCommand(interaction, store, scheduler)
      .catch((error) => {
        console.error(`Could not respond to command: ${safeError(error)}`);
      })
      .finally(() => {
        pendingCommands.delete(task);
      });
    pendingCommands.add(task);
  });
  client.on(Events.Error, (error) =>
    console.error(`Discord connection error: ${safeError(error)}`),
  );
  try {
    await client.login(config.token);
  } catch (error) {
    await shutdown();
    throw error;
  }
}

main().catch((error) => {
  console.error(safeError(error));
  process.exitCode = 1;
});
