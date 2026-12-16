import { UserError } from './errors.js';

export const CLEANUP_INTERVAL_MS = 12 * 60 * 60 * 1_000;
export const REMINDER_LEAD_MS = 60 * 60 * 1_000;

export function requiredEnv(env: NodeJS.ProcessEnv, name: string): string {
  const value = env[name]?.trim();
  if (!value)
    throw new UserError(`Set ${name} in your environment or .env file.`);
  return value;
}

export function readConfig(env: NodeJS.ProcessEnv = process.env) {
  const pollSeconds = Number(env.CLEANUP_POLL_SECONDS ?? '30');
  if (!Number.isInteger(pollSeconds) || pollSeconds < 5 || pollSeconds > 300) {
    throw new UserError(
      'CLEANUP_POLL_SECONDS must be an integer between 5 and 300.',
    );
  }

  return {
    token: requiredEnv(env, 'DISCORD_TOKEN'),
    statePath: env.STATE_PATH?.trim() || './data/channels.json',
    pollMs: pollSeconds * 1_000,
  };
}

export function readRegistrationConfig(env: NodeJS.ProcessEnv = process.env) {
  const applicationId = requiredEnv(env, 'DISCORD_APPLICATION_ID');
  const guildId = env.DISCORD_GUILD_ID?.trim() || undefined;
  for (const [name, id] of Object.entries({
    applicationId,
    ...(guildId ? { guildId } : {}),
  })) {
    if (!/^\d{17,20}$/.test(id))
      throw new UserError(`${name} must be a Discord ID.`);
  }
  return { token: requiredEnv(env, 'DISCORD_TOKEN'), applicationId, guildId };
}
