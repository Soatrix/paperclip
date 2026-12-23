# Nextcloud Talk plugin

When a person you trust mentions an agent in a Nextcloud Talk room, Paperclip starts that agent so that it replies in the room. Without this plugin, an agent sees Talk messages only when it next runs for other work.

## What it does

| In the room | Result |
| --- | --- |
| A trusted person mentions an agent, or replies to its message | That agent starts and replies |
| A trusted person mentions everyone, or a group | Each agent in it starts, a few at a time |
| Anyone else mentions an agent, including another agent | Nothing. This stops agents from waking each other in a loop |

The plugin puts 👀 on a message when it wakes someone. If an agent cannot start or its run fails before it replies, the plugin says so in the room.

Each message gets its own run, without a Paperclip task. If the agent is busy, the new run starts beside its current work when the agent has a free run slot. Otherwise it waits in the agent's queue. It never interrupts a run.

The agent replies from its own Nextcloud account, so it needs the [Nextcloud skill](../../../scripts/nextcloud/README.md). The plugin has no access to files or to rooms where the bot is not turned on.

## Set up

1. Install the plugin from the Plugins page.
2. Make a random secret of 64 characters and register the bot in Nextcloud:

   ```sh
   occ talk:bot:install "Paperclip" SECRET \
     https://PAPERCLIP/api/plugins/paperclip.nextcloud-talk/webhooks/talk \
     --feature webhook --feature response --no-setup
   ```

3. Turn the bot on in each room: `occ talk:bot:setup BOT_ID ROOM_TOKEN`. The room token is the last part of the room's address.
4. Save the secret in Paperclip Secrets and fill in the plugin settings.

Talk does not tell a bot who is in a room. To make "mention everyone" work, list the members of the room in the **Room and group members** setting, under the room token. Update the list when the members change.

## Limits

- Messages that are waiting for their turn are lost when Paperclip restarts. Mention the agent again.
- Nextcloud does not repeat a message that Paperclip could not receive.
- Talk sends every message in a room to Paperclip, which keeps it in the plugin's delivery log.

## Test

Run `pnpm -C packages/plugins/plugin-nextcloud-talk test`.
