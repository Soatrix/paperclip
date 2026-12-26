import { linkTasks, taskUrl } from "./link.js";
import type { Agent, AskUserQuestionsAnswer, AskUserQuestionsQuestion, Issue, IssueThreadInteraction } from "@paperclipai/plugin-sdk";

const MAX_FIELD_CHARS = 1_500;
const MAX_ASK_CHARS = 20_000;

/** Cards that a person decides with a button, so a reply in the chat does not decide them. */
const DECISIONS = ["request_confirmation", "request_checkbox_confirmation", "request_item_verdicts", "request_decision_view", "suggest_tasks"];

/** Whether this run left the card for the person. Older cards, and cards for an agent, are not repeated. */
export function isAskFor(card: IssueThreadInteraction, runId: string, personId: string): boolean {
  return card.status === "pending" && card.sourceRunId === runId && !card.dismissedAt
    && !card.addresseeAgentId && (!card.addresseeUserId || card.addresseeUserId === personId)
    && (card.kind === "ask_user_questions" || DECISIONS.includes(card.kind));
}

/** An agent's text must not mention more people than the one that the question is for. */
const plain = (value: string | null | undefined): string =>
  (value ?? "").trim().slice(0, MAX_FIELD_CHARS).replace(/@(?=[\w"])/g, "@\u200b");

/** A free-text field is an option in some cards. People see it as "in your own words". */
const listed = (question: AskUserQuestionsQuestion) => question.options.filter(option => !option.freeText);
const takesText = (question: AskUserQuestionsQuestion): boolean =>
  question.allowOther !== false || question.options.some(option => option.freeText);

const reference = (task: Issue, card: IssueThreadInteraction) => `${task.identifier} · card ${card.id.slice(0, 8)}`;

/** The task and the card are in the message itself, so a reply still works after a restart. */
export function parseReference(text: string): { task: string; card: string } | null {
  const [, task, card] = text.trimEnd().match(/([A-Z][A-Z0-9]*-\d+)(?:\]\([^\s)]*\))? · card ([0-9a-f]{8})$/) ?? [];
  return task && card ? { task, card } : null;
}

export function askMessage(person: string, agent: Pick<Agent, "name">, task: Issue, card: IssueThreadInteraction, paperclipUrl: string | undefined): string {
  const url = taskUrl(task.identifier!, paperclipUrl);
  const theCard = url ? `[the card](${url}#interaction-${card.id})` : "the card in Paperclip";
  const lines: string[] = [];
  if (card.kind === "ask_user_questions") {
    const { questions } = card.payload;
    lines.push(`@"${person}" ${agent.name} needs an answer from you for "${plain(task.title)}".`);
    for (const [index, question] of questions.entries()) {
      lines.push("", `**${questions.length > 1 ? `${index + 1}. ` : ""}${plain(question.prompt)}**`);
      if (question.helpText) lines.push(plain(question.helpText));
      lines.push(...listed(question).map((option, position) =>
        `${questions.length > 1 ? "-" : `${position + 1}.`} ${plain(option.label)}${option.description ? `: ${plain(option.description)}` : ""}`));
    }
    const only = questions.length === 1 ? questions[0]! : null;
    const canType = questions.every(takesText);
    lines.push("", only && listed(only).length
      ? `Reply to this message with ${only.selectionMode === "multi" ? "one or more numbers" : "a number"}${canType ? " or in your own words" : ""}, or use ${theCard}.`
      : canType ? `Reply to this message in your own words, or use ${theCard}.` : `Please answer on ${theCard}.`);
  } else {
    const payload = card.payload as { prompt?: string; title?: string };
    lines.push(
      `@"${person}" ${agent.name} needs your decision for "${plain(task.title)}".`,
      "",
      `**${plain(payload.prompt || payload.title || card.title || card.summary) || "See the card."}**`,
      "",
      `Please decide on ${theCard}. A reply to this message reaches ${agent.name} as a comment, but it does not decide.`,
    );
  }
  return linkTasks(`${lines.join("\n").slice(0, MAX_ASK_CHARS)}\n\n${reference(task, card)}`, task.identifier!, paperclipUrl);
}

/** Null means that the questions take only the listed answers, and the reply is not one of them. */
export function answersFrom(questions: AskUserQuestionsQuestion[], reply: string): AskUserQuestionsAnswer[] | null {
  const text = reply.trim();
  const only = questions.length === 1 ? questions[0]! : null;
  if (only) {
    const options = listed(only);
    const chosen = /^\d+(?:\s*(?:,|and|&)\s*\d+)*[.)]?$/i.test(text)
      ? text.match(/\d+/g)!.map(number => options[Number(number) - 1])
      : [options.find(option => option.label.trim().toLowerCase() === text.toLowerCase())];
    if (chosen.every(option => option) && (chosen.length === 1 || only.selectionMode === "multi")) {
      return [{ questionId: only.id, optionIds: chosen.map(option => option!.id) }];
    }
  }
  if (!text || !questions.every(takesText)) return null;
  // One reply can answer several questions. The agent reads it with each of them.
  return questions.map(question => {
    const field = question.options.find(option => option.freeText);
    return { questionId: question.id, optionIds: field ? [field.id] : [], otherText: text };
  });
}
