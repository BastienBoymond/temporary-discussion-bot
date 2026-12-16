# Temporary Discussion Bot

A self-hosted Discord bot that clears text channels every **12 hours**, with
optional reminders one hour before each reset. Messages, attachments, pins, and
threads are deleted; the channel keeps its ID, category, and permissions.

Built with TypeScript and discord.js. Settings and cleanup deadlines live in a
small JSON file. No database or web server required.

## Setup

Use **Node.js 24 LTS** and npm. Node.js **22.12+** is also supported.

### 1. Create and invite your bot

Create an application in the [Discord Developer Portal](https://discord.com/developers/applications).
Copy its **Application ID** from **General Information** and generate a token under
**Bot**. Privileged Gateway Intents are not required.

In **OAuth2 → URL Generator**, select the `bot` and `applications.commands` scopes
and the following permissions, then open the generated link to invite your bot:

| Permission           | Purpose                                        |
| -------------------- | ---------------------------------------------- |
| View Channel         | Access configured channels.                    |
| Read Message History | Read message IDs for cleanup.                  |
| Manage Messages      | Delete messages, attachments, and pins.        |
| Manage Threads       | Delete active and archived threads.            |
| Manage Channels      | Create channels and add a notice to the topic. |

Reminders also need **Send Messages**. To ping `@everyone` or a role that is not
mentionable, both the bot and the moderator configuring the reminder need
**Mention Everyone** in the target channel. A mentionable role does not require
that extra permission.

Check channel and category overrides if permissions are missing. **Administrator**
is not required. See Discord's [bot authorization guide](https://docs.discord.com/developers/topics/oauth2#bot-authorization-flow)
for more about invitations.

### 2. Configure

Clone this repository, then run these commands from its directory:

```sh
npm ci
test -f .env || cp .env.example .env
chmod 600 .env
```

Edit `.env` and set your bot token and application ID. Keep this file private;
it is ignored by Git.

| Variable                 | Default                | Purpose                                                  |
| ------------------------ | ---------------------- | -------------------------------------------------------- |
| `DISCORD_TOKEN`          | Required               | Your bot token.                                          |
| `DISCORD_APPLICATION_ID` | Required to register   | Your application's ID.                                   |
| `DISCORD_GUILD_ID`       | Unset                  | Limit command registration to one test server.           |
| `STATE_PATH`             | `./data/channels.json` | Persistent settings and cleanup state.                   |
| `CLEANUP_POLL_SECONDS`   | `30`                   | Check interval, from 5 to 300 seconds; resets stay 12 h. |

### 3. Register commands and start

```sh
npm run build
node dist/register-commands.js
npm start
```

Commands register globally by default, for servers where the bot is installed.
`DISCORD_GUILD_ID` only controls registration; the bot gets runtime server IDs
from Discord. Re-run registration after changing command definitions. If switching
from server-specific to global registration, remove the old server command so it
does not shadow global updates.

Keep the process running for scheduled cleanups to take place.

## Commands

Moderators need **Manage Channels**, plus **View Channel** and **Manage Channels**
in the target channel or category. Command replies are visible only to the caller.
Members can chat using the server's normal permissions.

| Command                                                 | Effect                                                                |
| ------------------------------------------------------- | --------------------------------------------------------------------- |
| `/temporary create name:discussion`                     | Create a channel. Optional `category` inherits category permissions.  |
| `/temporary enable channel:#discussion confirm:true`    | Enable scheduled cleanup, including existing history.                 |
| `/temporary clear channel:#discussion confirm:true`     | Immediately clear an enabled channel.                                 |
| `/temporary reminder channel:#discussion enabled:true`  | Enable an `@everyone` reminder. Use `role:@Members` to choose a role. |
| `/temporary reminder channel:#discussion enabled:false` | Disable reminders while keeping scheduled cleanup.                    |
| `/temporary status channel:#discussion`                 | Show the schedule, cleanup progress, reminder status, and errors.     |
| `/temporary disable channel:#discussion`                | Stop cleanup and keep the channel and its remaining content.          |

## How resets work

- The first reset is **12 hours after creation or activation**, then every 12 hours
  from that deadline. This clears the history at each reset, including recent
  messages; it is not a per-message expiration timer. The channel topic shows a
  notice about this behavior.
- Pins and messages older than two weeks are included. Older messages are deleted
  individually, so large histories and Discord rate limits can slow cleanup.
- Parent-channel messages posted after a cleanup starts stay until the next reset.
  Active and archived threads, public or private, created before that boundary are
  deleted in full, including any newer replies.
- Manual cleanup requires `confirm:true`, keeps the next automatic deadline, and
  cannot overlap another cleanup of the same channel. Disabling cleanup stops it
  between requests; deletion requests already sent to Discord may still finish.
- Failed cleanups retry after five minutes. Deadlines and unfinished cleanup
  boundaries survive restarts, so retries do not postpone the schedule or include
  newer parent-channel messages.

Only regular server text channels are supported. Deletion cannot remove copies
already downloaded by members.

### Reminders

Reminders are **off by default**. When enabled, the bot checks for remaining
messages or threads during the hour before a reset. Empty channels stay silent;
new content during that hour can trigger a reminder on the next check. Reminders
show the actual time remaining and are never sent after the deadline or before a
manual cleanup.

The bot records a send attempt before contacting Discord to prevent duplicate
pings after restarts. An unconfirmed send is not retried, so a reminder can be
missed. Failures before sending, such as missing permissions, retry after five
minutes while the reminder window is open. They never delay cleanup.

A role that is missing or can no longer be mentioned is reported as an error,
never replaced with `@everyone`. Changing the target or toggling reminders does
not send a second ping for a deadline already attempted. Use `/temporary status`
to check delivery.

## Hosting

Run the bot as a persistent Node.js process with automatic restarts. Use **one
process per state file**, and preserve `.env` and `data/` across updates. No domain
or inbound HTTP port is needed.

### Docker Compose

After configuring `.env`, you can build, register commands, and run with Docker:

```sh
docker compose build
docker compose run --rm bot node dist/register-commands.js
docker compose up -d
docker compose logs -f bot
```

Compose stores state in the `bot-data` volume and restarts the bot automatically.
Keep that volume when updating; `docker compose down --volumes` deletes it.

For shared hosting, see the optional [o2switch deployment guide](docs/o2switch.md).

### State and privacy

The state file contains IDs, settings, deadlines, reminder delivery status, and
sanitized errors. Message content, attachments, and bot tokens are never written
to state or logs. Back up the state file and keep its directory private.

Writes are atomic. A corrupt state file stops startup without being overwritten;
restore a valid backup before restarting.

## Development

```sh
npm ci
npm run check
```

`check` runs TypeScript checks, offline tests, formatting checks, and a production
build. Tests simulate Discord calls and need no token. CI runs the same checks
on Node.js 22 and 24.

Use `npm run dev` for automatic restarts during development and `npm run format`
to format files. Source lives in `src/`, tests in `test/`, and builds in `dist/`.
Registering commands and starting the bot contact Discord; a real cleanup deletes
the selected channel's content.
