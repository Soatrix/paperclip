import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";

/** A chat message, as Talk's bot webhook describes it. */
export interface TalkMessage {
  id: string;
  room: string;
  roomName: string;
  senderId: string;
  senderName: string;
  text: string;
  /** Users named in the message itself. */
  mentions: string[];
  /** Users named in the message, and the author of the message it replies to. */
  users: string[];
  /** The id of the message it replies to, or an empty string. */
  replyTo: string;
  /** Keys in the `groups` setting: the room for "everyone", or a mentioned group. */
  groups: string[];
}

type Json = Record<string, unknown>;

const record = (value: unknown): Json =>
  value && typeof value === "object" && !Array.isArray(value) ? value as Json : {};
const text = (value: unknown): string => (typeof value === "string" || typeof value === "number" ? String(value) : "");
const userId = (actor: unknown): string => {
  const id = text(record(actor).id);
  return id.startsWith("users/") ? id.slice("users/".length) : "";
};

/** Returns null for anything that is not a new message from a signed-in user. */
export function parseTalkMessage(body: unknown): TalkMessage | null {
  const event = record(body);
  const object = record(event.object);
  const target = record(event.target);
  const senderId = userId(event.actor);
  if (event.type !== "Create" || !senderId || !/^\d+$/.test(text(object.id)) || !/^\w+$/.test(text(target.id))) return null;

  let content: Json;
  try {
    content = record(JSON.parse(text(object.content)));
  } catch {
    return null;
  }
  const parameters = record(content.parameters);
  const users = new Set<string>();
  const groups = new Set<string>();
  for (const [key, value] of Object.entries(parameters)) {
    // Other parameters, such as a shared file, are not mentions.
    if (!key.startsWith("mention-")) continue;
    const mention = record(value);
    if (mention.type === "user") users.add(text(mention["mention-id"]) || text(mention.id));
    if (mention.type === "call") groups.add(text(target.id));
    if (mention.type === "user-group") groups.add(text(mention.id));
  }
  const parent = record(object.inReplyTo);
  const repliedTo = userId(parent.actor);
  const mentions = [...users];
  if (repliedTo) users.add(repliedTo);

  return {
    id: text(object.id),
    room: text(target.id),
    roomName: text(target.name),
    senderId,
    senderName: text(record(event.actor).name) || senderId,
    text: text(content.message).replace(/\{([\w-]+)\}/g, (whole, key: string) => {
      const value = record(parameters[key]);
      if (!text(value.name)) return whole;
      return key.startsWith("mention-") ? `@${text(value.name)}` : text(value.name);
    }),
    mentions,
    users: [...users],
    replyTo: text(record(parent.object).id),
    groups: [...groups],
  };
}

const sign = (secret: string, random: string, payload: string) =>
  createHmac("sha256", secret).update(random + payload).digest("hex");

export function isSignedByTalk(
  secret: string,
  headers: Record<string, string | string[]>,
  rawBody: string,
): boolean {
  const random = text(headers["x-nextcloud-talk-random"]);
  const signature = text(headers["x-nextcloud-talk-signature"]).toLowerCase();
  const expected = sign(secret, random, rawBody);
  return Boolean(secret && random) && signature.length === expected.length
    && timingSafeEqual(Buffer.from(signature), Buffer.from(expected));
}

/** The request that makes the bot react to a message, or post one as a reply to it. */
export function botRequest(
  nextcloudUrl: string,
  secret: string,
  message: Pick<TalkMessage, "room" | "id">,
  action: { reaction: string } | { reply: string },
): { url: string; init: RequestInit } {
  const random = randomBytes(32).toString("hex");
  const isReaction = "reaction" in action;
  const signed = isReaction ? action.reaction : action.reply;
  const base = `${nextcloudUrl.replace(/\/+$/, "")}/ocs/v2.php/apps/spreed/api/v1/bot/${message.room}`;
  return {
    url: isReaction ? `${base}/reaction/${message.id}` : `${base}/message`,
    init: {
      method: "POST",
      headers: {
        "OCS-APIRequest": "true",
        "Accept": "application/json",
        "Content-Type": "application/json",
        "X-Nextcloud-Talk-Bot-Random": random,
        "X-Nextcloud-Talk-Bot-Signature": sign(secret, random, signed),
      },
      body: JSON.stringify(isReaction ? { reaction: signed } : { message: signed, replyTo: Number(message.id) }),
    },
  };
}
