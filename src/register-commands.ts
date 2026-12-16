import 'dotenv/config';
import { REST, Routes } from 'discord.js';
import { temporaryCommand } from './command-definition.js';
import { readRegistrationConfig } from './config.js';
import { safeError } from './errors.js';

try {
  const { token, applicationId, guildId } = readRegistrationConfig();
  const rest = new REST({ version: '10' }).setToken(token);
  // POST upserts this command by name without removing the app's other commands.
  const route = guildId
    ? Routes.applicationGuildCommands(applicationId, guildId)
    : Routes.applicationCommands(applicationId);
  await rest.post(route, {
    body: temporaryCommand.toJSON(),
  });
  console.log(
    guildId
      ? `Registered /temporary in server ${guildId}.`
      : 'Registered /temporary globally for servers where the bot is installed.',
  );
} catch (error) {
  console.error(safeError(error));
  process.exitCode = 1;
}
