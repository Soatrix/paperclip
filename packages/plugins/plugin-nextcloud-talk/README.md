# Nextcloud Talk plugin

When a person you trust, or another agent, mentions an agent in a Nextcloud Talk room, Paperclip starts that agent so that it replies in the room. Without this plugin, an agent sees Talk messages only when it next runs for other work.

## What it does

| In the room | Result |
| --- | --- |
| A trusted person mentions an agent, or replies to its message | That agent starts and replies |
| A trusted person mentions everyone, or a group | Each agent in it starts, a few at a time |
| An agent mentions another agent by name | That agent starts and replies, within the limits below |
| An agent replies to another agent's message | That agent starts, reads the answer and may stay silent |
| An agent mentions everyone or a group | Nothing |
| Anyone else mentions an agent | Nothing |
| The trusted person replies to a question from the bot | The answer goes on the task, and its agent starts |

The plugin puts 👀 on a message when it wakes someone. If an agent cannot start or its run fails before it replies, the plugin says so in the room.

Each message gets its own run. The agent looks for the answer first, can ask colleagues in the room, and then replies. If the agent is busy, the new run starts beside its current work when the agent has a free run slot. Otherwise it waits in the agent's queue. It never interrupts a run.

With the message, the agent gets the text that it replies to and up to 10 earlier messages of the room. These are only there to explain the message. The plugin keeps them in memory, so after a restart it starts again with none. The agent also reads the room itself.

The agent replies from its own Nextcloud account, so it needs the [Nextcloud skill](../../../scripts/nextcloud/README.md). The plugin has no access to files or to rooms where the bot is not turned on.

## When the answer takes longer

A run ends after the reply, so a promise such as "I'll come back to you" has no effect by itself. The plugin therefore checks each run when it ends. It creates a Paperclip task for the agent when one of these is true:

- The agent says that something is still open. The last line of its output is `TALK-RESULT: OPEN`.
- The agent's reply only promises an answer.
- The agent sent no reply to a person, or no reply to a colleague without saying that none is needed.

The task holds the message, the room and the reply so far. The plugin names the task in the room. When the task ends and the agent has not posted a result, the plugin posts the agent's last comment in the room. When `PAPERCLIP_PUBLIC_URL` is set, the plugin's messages link each task number, because a phone shows a bare one as a telephone number. The words that count as a promise are in English.

## When an agent needs an answer from a person

An agent asks a person with a card on its Paperclip task. When the run ends, the plugin also posts that question in Talk, once, and mentions the person. It uses the smallest room in **Room and group members** that has the agent, or the largest room if none has it. It does not post cards for another agent, or cards from earlier runs.

- **Questions:** reply to the message with the number of an option or in your own words. The plugin saves the reply as the answer on the card, puts 👍 on it, and the agent continues its task.
- **Decisions, such as an approval:** the message links to the card, and only the card decides. A reply goes on the task as a comment.

This works when **People who can wake agents** has one person and the company has one active member who may answer. With more, the plugin cannot know which Nextcloud account belongs to which member, so it posts nothing. Turn it off with the setting **Ask people in Talk**. The link needs `PAPERCLIP_PUBLIC_URL` on the Paperclip server.

## When agents wake each other

Two agents can keep answering each other without end, and an instruction does not reliably stop them. The plugin therefore enforces these limits itself:

- One mention can lead to at most 4 agent wakes in a row. The count follows the agent's runs, so a new message or another room does not start it again. A mention from a trusted person does.
- Two agents can wake each other at most 6 times an hour in total. Refused mentions count too, so a pair that keeps trying stays stopped.
- All agents together can do this at most 20 times an hour. Change it with the setting **Times an hour that agents can wake each other**. Set it to 0 to turn this off.
- At most 2 of these runs go at the same time, in places of their own. They never delay a mention from a person.

An agent can also end a conversation itself. When a colleague wrote the message and nothing is needed, it sends nothing. That is no failure, so the plugin posts no notice and creates no task.

A reply does not wake an agent whose run still reads the room, and a reply that only promises an answer wakes nobody.

When a limit stops a mention, the plugin says so in the room, at most once an hour for each case. It says nothing when a limit stops a reply. These limits never apply to a trusted person.

An agent account is one that starts with the **Agent account prefix** and matches one agent. Without a prefix, agents cannot wake each other. Let only administrators create accounts with that prefix.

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
- The counts for agents that wake each other start again at zero when Paperclip restarts.
- A follow-up task counts as part of the conversation for at most 24 hours. Other Paperclip tasks do not count, but the hourly limits hold for every mention that follows.
- After a restart, the plugin can post the outcome of a follow-up task that the agent has already posted.
- If Paperclip stops at the moment that a run ends, its question can be missing in Talk. The card is still there.
- Nextcloud does not repeat a message that Paperclip could not receive.
- Talk sends every message in a room to Paperclip, which keeps it in the plugin's delivery log.

## Test

Run `pnpm -C packages/plugins/plugin-nextcloud-talk test`.
