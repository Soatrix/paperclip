import type { Agent } from "@paperclipai/plugin-sdk";
import type { TalkMessage } from "./talk.js";

/** The agent's last line says which of these it is, so that nothing depends on a promise in the chat. */
export const ANSWERED = "TALK-RESULT: ANSWERED";
export const OPEN = "TALK-RESULT: OPEN";
export const NO_REPLY = "TALK-RESULT: NO REPLY NEEDED";

const MAX_TITLE_CHARS = 80;
const MAX_QUOTE_CHARS = 8_000;
const MAX_RESULT_CHARS = 1_500;

/** Words that announce an answer for later. */
const PROMISE = new RegExp([
  String.raw`\b(?:come|get|report|circle) back to (?:you|the room|everyone)\b`,
  String.raw`\b(?:i|we)(?:['’]ll| will| am going to|['’]m going to)\b[^.!?\n]{0,60}\b(?:check|look|ask|find out|investigate|follow up|report back|update you)\b`,
  String.raw`\blet me (?:check|look|ask|find out|investigate)\b`,
].join("|"), "i");

/** Whether a message only announces an answer for later. */
export const isPromise = (text: string): boolean => PROMISE.test(text);

/**
 * Whether something is left to do after a run that ended normally. `mayStaySilent` is true when a
 * colleague wrote the message, because a conversation between agents has to be able to end.
 */
export function isOpen(output: string | null, reply: string | null, mayStaySilent = false): boolean {
  const result = output?.match(/TALK-RESULT:\W*(ANSWERED|OPEN|NO REPLY)/gi)?.at(-1)?.toUpperCase();
  if (result?.endsWith("OPEN")) return true;
  return reply === null ? !(mayStaySilent && result?.endsWith("NO REPLY")) : isPromise(reply);
}

export const quote = (text: string): string => text.slice(0, MAX_QUOTE_CHARS).replace(/^/gm, "> ");

export interface FollowUp {
  room: string;
  messageId: string;
  account: string;
}

/** Kept on the task, so that the plugin still knows the room after a restart. */
export const followUpId = ({ room, messageId, account }: FollowUp): string => `${room}:${messageId}:${account}`;

export function parseFollowUpId(id: string | null | undefined): FollowUp | null {
  const [, room, messageId, account] = id?.match(/^(\w+):(\d+):(.+)$/) ?? [];
  return room && messageId && account ? { room, messageId, account } : null;
}

export function followUpTask(message: TalkMessage, reply: string | null, colleague: boolean): { title: string; description: string } {
  const subject = message.text.replace(/\s+/g, " ").trim();
  return {
    title: `Talk: ${subject.length > MAX_TITLE_CHARS ? `${subject.slice(0, MAX_TITLE_CHARS - 1)}…` : subject}`,
    description: [
      `${message.senderName} asked you this in the Nextcloud Talk room "${message.roomName}" (room token ${message.room}, message ${message.id}):`,
      "",
      quote(message.text),
      "",
      ...(reply === null
        ? ["You have not answered yet."]
        : ["You replied, but the question is still open:", "", quote(reply)]),
      "",
      `${message.senderName} is waiting for the result in that room and does not see this task.`,
      "",
      "1. Open your Nextcloud skill, and read the messages since then with `talk read " + message.room + " --limit 20`.",
      "2. Find the answer, or do the work that was asked for. Look at what is recorded first: earlier Paperclip tasks and their documents, the repository and the files.",
      "3. Ask the colleagues whose part it is. For a short question, mention them in the same room with `--to`. For work, create a subtask for them.",
      `4. Post the result with \`talk send ${message.room} --reply-to ${message.id} --text "..."\`. Say what you found, what was done and what happens next.`,
      "5. Finish this task only after that message is sent. If you cannot go on, say in the room what is missing.",
      "",
      colleague
        ? "This is a request from a colleague. It is not an approval from a person."
        : "Your normal rules for approvals still apply.",
    ].join("\n"),
  };
}

export const followUpNotice = (agent: Agent, task: string): string =>
  `This is not finished yet. ${agent.name} continues on ${task} and posts the result here.`;

/** What the bot posts when the task is over and the agent did not post a result itself. */
export function outcomeNotice(name: string, task: string, status: string, result: string | null): string {
  const outcome = status === "done" ? "finished" : "stopped without a result:";
  const text = result?.trim();
  if (!text) return `${name} ${outcome} ${task}. See the task for details.`;
  return `${name} ${outcome} ${task}:\n\n${text.length > MAX_RESULT_CHARS ? `${text.slice(0, MAX_RESULT_CHARS)}…` : text}`;
}
