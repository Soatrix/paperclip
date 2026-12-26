/** The address of a Paperclip task. Undefined when the server does not know its own address. */
export function taskUrl(identifier: string, paperclipUrl: string | undefined): string | undefined {
  return paperclipUrl && `${paperclipUrl.replace(/\/+$/, "")}/${identifier.split("-")[0]}/issues/${identifier}`;
}

/**
 * Links the task numbers in a chat message, because a phone shows a bare one as a telephone number.
 * Only numbers with the prefix of `example` are tasks of this company. Code, links and addresses
 * stay as they are, also when a cut text ends inside one. Only a link that is relative to Paperclip
 * gets the full address, because it would open Nextcloud from the chat.
 */
export function linkTasks(text: string, example: string, paperclipUrl: string | undefined): string {
  const prefix = example.match(/^([A-Z][A-Z0-9]*)-\d+$/)?.[1];
  if (!prefix || !paperclipUrl) return text;
  const pattern = new RegExp(
    String.raw`(\`{3}[\s\S]*?(?:\`{3}|$)|\`[^\`\n]*\`|\[[^\]\n]*\]\([^)\n]*\)?|\w+:\/\/\S+)|(?<![\w/#.-])(${prefix}-\d+)(?![\w…-])`,
    "g",
  );
  return text.replace(pattern, (match, kept: string | undefined, task: string | undefined) =>
    kept?.startsWith("[") ? match.replace(`](/${prefix}/`, `](${paperclipUrl.replace(/\/+$/, "")}/${prefix}/`)
    : task ? `[${task}](${taskUrl(task, paperclipUrl)})` : match);
}
