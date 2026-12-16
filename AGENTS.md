# Project

This repository contains a Discord bot for text channels that reset every 12 hours.
Moderators with **Manage Channels** can create or configure these channels. Members
use them under normal Discord channel permissions.

## Development

- TypeScript, ES modules, discord.js v14, and a small JSON state file.
- Keep self-hosting simple; avoid databases, native dependencies, or web servers
  unless the user needs them.
- Use Node.js 24 LTS (Node 22.12+ is also supported) and npm with the committed lockfile.
- Run `npm ci` and `npm run check`. Tests use simulated Discord calls and need no token.
- Source is in `src/`; production output is generated in `dist/`.
- Keep README.md in English, with generic setup, command behavior, permissions,
  and deployment instructions. Keep provider-specific details in docs/.
- Use placeholders in documentation; never include personal server IDs or invite links.

## Behavior to preserve

- Clear entire channel histories on a recurring 12-hour schedule, starting when enabled.
- Preserve the parent channel, its ID, and its permissions. Delete photos and other
  attachments by deleting their messages. Remove active and archived child threads.
- Include pins. Do not silently skip old messages because Discord cannot bulk-delete them.
- `/temporary clear` force-clears an enabled channel after explicit confirmation.
  Enforce the same moderator permissions and prevent overlap with scheduled cleanup.
- Persist cleanup deadlines and unfinished boundaries. Retrying a failed reset must
  not silently postpone the schedule or sweep newer parent-channel messages into the retry.
- Enforce moderator permission checks in code and in slash command defaults. Validate
  permissions on the target channel/category, not just where the command was invoked.
- Register commands globally by default. `DISCORD_GUILD_ID` is optional and only
  selects server-specific registration; runtime server IDs come from Discord.
- Never log or store message content, attachment data, bot tokens, or Discord request bodies.
- Write state atomically and reject corrupt files without overwriting them.
- Run one bot process per state file. The optional o2switch launcher uses flock and
  cPanel cron; its setup is documented in docs/o2switch.md.
- Run the bot as a persistent Node.js process, not a web application.

## Credentials and external actions

- Keep secrets in an ignored `.env` or deployment secret store; `.env.example` contains names only.
- Tests must not contact a real Discord server. Registering commands, connecting a bot,
  or purging a real channel is separate from local validation and needs user authorization.
- Report local checks, CI, Docker builds, and live Discord checks as separate evidence.
