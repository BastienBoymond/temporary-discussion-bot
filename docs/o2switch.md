# Deploying on o2switch

The included [launcher](../scripts/o2switch.sh) runs the bot directly with Node.js.
A cPanel cron job restarts it when needed, and `flock` prevents duplicate
instances. Passenger / **Setup Node.js App** is intended for web applications;
this bot does not need it. See o2switch's [Node.js hosting documentation](https://faq.o2switch.fr/cpanel/logiciels/hebergement-nodejs-multi-version/).

## Install

Clone or upload the repository to `~/temporary-discussion-bot`, outside
`public_html`. In SSH:

```sh
export PATH="/opt/alt/alt-nodejs24/root/usr/bin:$PATH"
cd ~/temporary-discussion-bot
npm ci
npm run build
test -f .env || cp .env.example .env
chmod 600 .env
```

Configure `.env` and invite your bot using the [setup instructions](../README.md#setup),
then register its commands:

```sh
node dist/register-commands.js
```

If Node.js 24 is unavailable, use the Node.js 22 path instead; the version must be
at least 22.12. The launcher tries both paths, or you can set `BOT_NODE_BIN` in the
cron environment to an executable path.

## Keep the bot running

In **cPanel → Cron Jobs**, select **Once Per Minute** (`* * * * *`). From the
repository directory, print the command to paste into the **Command** field:

```sh
printf '/bin/bash "%s/scripts/o2switch.sh" run\n' "$PWD"
```

The first invocation starts the bot; the lock prevents later invocations from
starting another instance. After a stop or crash, cron starts it again within a
minute. The cleanup schedule remains every 12 hours. See o2switch's
[cron documentation](https://faq.o2switch.fr/cpanel/outils-avances/tache-planifiee-cron/).

Check the process and logs:

```sh
bash scripts/o2switch.sh status
tail -n 30 data/bot.log
```

`Logged in` confirms a connection to Discord. Use `/temporary status` on a
configured channel to inspect its schedule and errors.

## Update or stop

Pause the bot and confirm it has stopped before changing files:

```sh
bash scripts/o2switch.sh pause
bash scripts/o2switch.sh status
```

Back up the state file, update the repository, then run `npm ci` and
`npm run build`. Preserve `.env` and `data/`. Re-register commands if their
definitions changed, then resume:

```sh
bash scripts/o2switch.sh resume
```

The next cron invocation starts the bot. Leave it paused to keep it stopped.
Run only one bot process per state file; do not start a separate `npm start`,
process manager, or Docker instance using the same state.
