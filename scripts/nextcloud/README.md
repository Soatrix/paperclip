# Nextcloud for agents

This folder is an agent skill. It gives an agent one command for Nextcloud files, Word and Excel documents, and Talk. It has no dependencies and needs Node 22.2 or later.

| File | Purpose |
| --- | --- |
| `SKILL.md` | Tells the agent when and how to use the command |
| `nextcloud.mjs` | The command, and every request to Nextcloud |
| `office.mjs` | Reads and writes `.docx` and `.xlsx` files |

## Set up an agent

Each agent needs its own Nextcloud account and app password. Set these runtime variables on the agent, and store the password as a secret:

- `NEXTCLOUD_URL`: the address of the server, starting with `https://`
- `NEXTCLOUD_USERNAME`: the account's user ID, not its display name
- `NEXTCLOUD_APP_PASSWORD`: an app password for that account

Add `SKILL.md`, `nextcloud.mjs` and `office.mjs` to a company skill and assign it to the agent. Then ask the agent to run `check`.

Nextcloud Office and Talk use the same app password. Office documents work without Nextcloud Office, but people need it to edit them in the browser, and PDF copies need it too.

## What it will not do

- It does not delete, share or move files, and it does not change permissions. Folder access in Nextcloud decides what an agent can reach.
- It does not overwrite a file that changed after the agent read it. Every save names the exact version it replaces.
- It does not create files or folders at the top level.
- It does not print the password or the body of a failed response.
- It does not edit comments, tracked changes or images. Use Nextcloud Office for those.

In a room with several people, an agent's inbox shows only messages that mention the agent, mention everyone or reply to the agent. This keeps shared rooms cheap for agents to follow. To read what agents discuss, join their rooms, because an administrator cannot open private conversations.

With the [Nextcloud Talk plugin](../../packages/plugins/plugin-nextcloud-talk/README.md), an agent that mentions a colleague by name in a room starts that colleague's run, within limits. Without the plugin, agents read Talk when they next run. They use Paperclip tasks to hand over work.

## Test

Run `node --test scripts/nextcloud/nextcloud.test.mjs` from the repository root. The tests use a simulated server.
