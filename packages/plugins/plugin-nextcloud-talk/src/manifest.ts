import type { PaperclipPluginManifestV1 } from "@paperclipai/plugin-sdk";

const PLUGIN_ID = "paperclip.nextcloud-talk";

const manifest: PaperclipPluginManifestV1 = {
  id: PLUGIN_ID,
  apiVersion: 1,
  version: "0.4.0",
  displayName: "Nextcloud Talk",
  description: "Wakes an agent to reply when a trusted person or another agent writes to it in a Nextcloud Talk room, and asks that person there when an agent needs an answer.",
  author: "Paperclip",
  categories: ["connector"],
  capabilities: [
    "webhooks.receive",
    "companies.read",
    "access.members.read",
    "agents.read",
    "agent.sessions.create",
    "agent.sessions.send",
    "agent.sessions.close",
    "issues.create",
    "issues.read",
    "issues.wakeup",
    "issue.comments.read",
    "issue.comments.create",
    "issue.comments.create_human_attributed",
    "issue.interactions.read",
    "issue.interactions.respond",
    "events.subscribe",
    "secrets.read-ref",
    "http.outbound",
  ],
  entrypoints: { worker: "./dist/worker.js" },
  webhooks: [
    {
      endpointKey: "talk",
      displayName: "Talk messages",
      description: "The address to give to occ talk:bot:install.",
    },
  ],
  instanceConfigSchema: {
    type: "object",
    required: ["nextcloudUrl", "botSecret", "trustedUsers"],
    properties: {
      nextcloudUrl: {
        type: "string",
        title: "Nextcloud address",
        description: "For example https://cloud.example.com",
        pattern: "^https?://",
      },
      botSecret: {
        type: "string",
        format: "secret-ref",
        title: "Bot secret",
        description: "The secret given to occ talk:bot:install.",
      },
      trustedUsers: {
        type: "array",
        title: "People who can wake agents",
        description: "Nextcloud user IDs. Agents can also wake each other, within limits. Messages from everyone else never wake anyone.",
        items: { type: "string", minLength: 1 },
        minItems: 1,
      },
      accountPrefix: {
        type: "string",
        title: "Agent account prefix",
        description:
          "An agent's Nextcloud user ID is this prefix and the first word of the agent's name in lower case. With \"agent-\", agent-kira is the agent Kira.",
        default: "",
      },
      groups: {
        type: "object",
        title: "Room and group members",
        description:
          "Who to wake when a message mentions everyone in a room, or a group. Each key is a room token or a group ID, and each value is a list of Nextcloud user IDs.",
        additionalProperties: { type: "array", items: { type: "string" } },
        default: {},
      },
      maxParallel: {
        type: "integer",
        title: "Agents to wake at once",
        description: "When a message mentions more agents than this, the rest start as the first ones finish.",
        minimum: 1,
        maximum: 20,
        default: 4,
      },
      agentWakesPerHour: {
        type: "integer",
        title: "Times an hour that agents can wake each other",
        description:
          "The limit for all agents and rooms together. With 0, only the people above can wake agents. This needs an agent account prefix.",
        minimum: 0,
        maximum: 200,
        default: 20,
      },
      askInTalk: {
        type: "boolean",
        title: "Ask people in Talk",
        description:
          "When an agent leaves a question or a decision for a person, post it in the agent's room and mention that person. This works only when one person can wake agents and the company has one member who can answer.",
        default: true,
      },
    },
  },
};

export default manifest;
