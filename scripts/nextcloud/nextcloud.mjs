#!/usr/bin/env node
// One Nextcloud command for agents: files, Office documents and Talk.
// It acts only as the agent whose app password is in the environment.
import { readFileSync, realpathSync, writeFileSync } from "node:fs";
import { basename, extname } from "node:path";
import { setTimeout } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import {
  OfficeError, appendRows, appendToDocx, createDocx, createXlsx, parseCsv, readDocx, readXlsx,
  replaceInDocx, toCsv, unescapeXml, updateXlsx,
} from "./office.mjs";

export class NextcloudError extends Error {}

const USAGE = `Usage: node nextcloud.mjs <command>

  check                                    Show who you are and what this Nextcloud offers

Files
  ls [FOLDER]                              List a folder
  get PATH [--out FILE]                    Print a text file, or save any file
  put PATH --from FILE [--etag ETAG]       Create a file. To replace one, give the ETag you last read
  mkdir FOLDER                             Create a folder inside an existing one
  versions PATH                            List earlier versions of a file
  link PATH                                Get a link that opens the file for people with access

Word documents (.docx), written as Markdown
  doc create PATH --from FILE.md
  doc read PATH
  doc append PATH --from FILE.md
  doc replace PATH --find TEXT --with TEXT [--all]

Excel workbooks (.xlsx)
  sheet create PATH --from FILE.csv|FILE.json [--sheet NAME] [--formulas]
  sheet read PATH [--sheet NAME] [--show-formulas] [--json]
  sheet set PATH B4=120 C4==SUM(B1:B4) [--sheet NAME]
  sheet append PATH --from FILE.csv [--sheet NAME] [--formulas]

  pdf PATH [PDF_PATH]                      Save a PDF copy, made by Nextcloud Office (can take a few minutes)

Talk
  talk rooms                               List your conversations
  talk inbox                               Print unread messages meant for you. They stay unread until you use "seen"
  talk seen ROOM MESSAGE_ID                Mark a room read up to that message
  talk read ROOM [--limit N]               Print recent messages
  talk send ROOM --text TEXT|--from FILE [--to USER[,USER]] [--reply-to ID] [--file PATH]
  talk dm USER --text TEXT|--from FILE [--file PATH]
  talk create NAME --invite USER[,USER]

"--from -" reads standard input. ROOM is a room token or its exact name.
In a room with several people, the inbox prints only messages that mention you or reply to you.
"--to" mentions people, so the message reaches their inbox. "--to all" reaches everyone in the room.
Edits stop with a conflict if someone else saved the file first.`;

const BOOLEAN_FLAGS = new Set(["all", "formulas", "json", "show-formulas"]);
const VALUE_FLAGS = new Set(["etag", "file", "find", "from", "invite", "limit", "out", "reply-to", "sheet", "text", "to", "with"]);

const CONTENT_TYPES = {
  ".csv": "text/csv; charset=utf-8",
  ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  ".json": "application/json",
  ".md": "text/markdown; charset=utf-8",
  ".pdf": "application/pdf",
  ".pptx": "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  ".txt": "text/plain; charset=utf-8",
  ".xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
};

const CONVERSION_TIMEOUT_MS = 90_000;

function fail(message) {
  throw new NextcloudError(message);
}

export function parseArguments(argv) {
  const positional = [];
  const flags = {};
  for (let i = 0; i < argv.length; i += 1) {
    const argument = argv[i];
    if (!argument.startsWith("--")) {
      positional.push(argument);
      continue;
    }
    const [name, inline] = argument.slice(2).split(/=(.*)/s);
    if (BOOLEAN_FLAGS.has(name) && inline === undefined) flags[name] = true;
    else if (VALUE_FLAGS.has(name)) {
      flags[name] = inline ?? argv[++i];
      if (flags[name] === undefined) fail(`--${name} needs a value.`);
    } else fail(`Unknown option --${name}. Run "help" to see the commands.`);
  }
  return { positional, flags };
}

function cleanPath(path) {
  if (typeof path !== "string") fail("Give a path.");
  const segments = path.split("/").filter(Boolean);
  if (segments.some(segment => segment === "." || segment === ".." || /[\u0000-\u001f]/.test(segment))) {
    fail(`"${path}" is not a valid path.`);
  }
  return segments;
}

function filePath(path, extension) {
  const segments = cleanPath(path);
  if (!segments.length) fail("Give the path of a file.");
  if (extension && extname(segments.at(-1)).toLowerCase() !== extension) fail(`The file name must end in ${extension}.`);
  return segments.join("/");
}

export function createClient(env, request = fetch) {
  const { NEXTCLOUD_URL: url, NEXTCLOUD_USERNAME: username, NEXTCLOUD_APP_PASSWORD: password } = env;
  const missing = ["NEXTCLOUD_URL", "NEXTCLOUD_USERNAME", "NEXTCLOUD_APP_PASSWORD"].filter(name => !env[name]?.trim());
  if (missing.length) fail(`You have no Nextcloud account yet. Not set: ${missing.join(", ")}. Report this as a blocker. Do not use another agent's account.`);
  let base;
  try {
    base = new URL(url.trim());
  } catch {
    fail("NEXTCLOUD_URL is not a valid address.");
  }
  if (base.protocol !== "https:" || base.username || base.search || base.hash) fail("NEXTCLOUD_URL must be a plain https:// address.");
  const root = base.href.replace(/\/+$/, "");
  const authorization = `Basic ${Buffer.from(`${username.trim()}:${password.trim()}`).toString("base64")}`;
  let account;

  async function send(method, path, { headers, body, ok = [200], errors = {} } = {}) {
    let response;
    try {
      response = await request(root + path, {
        method, body, redirect: "error", signal: AbortSignal.timeout(60_000),
        headers: { Authorization: authorization, "OCS-APIRequest": "true", Accept: "application/json", ...headers },
      });
    } catch {
      const unsure = ["GET", "PROPFIND"].includes(method) ? "" : " The change may have been saved, so check before you try again.";
      fail(`Nextcloud did not answer.${unsure}`);
    }
    if (ok.includes(response.status)) return response;
    // Response bodies can hold private data, so only the status is reported.
    const message = errors[response.status] ?? {
      401: "Nextcloud rejected the sign-in. The app password may have been revoked. Report this as a blocker.",
      403: "Your Nextcloud account is not allowed to do that. Report it. Do not look for another way in.",
      404: "Nextcloud has nothing there that you can see.",
      412: "Someone else saved this file first, so nothing was changed. Read it again before you decide what to do.",
      // Every read or save can restart the hour that Nextcloud waits before it drops a leftover lock.
      423: "Nextcloud has locked this file. Nothing was changed. Another save may be running, so wait 5 minutes and try once. If it is still locked, the lock may be left over, and each read or save can keep it alive. Leave the file alone for an hour, try once more, then report it.",
      429: "Nextcloud is limiting requests. Wait a few minutes.",
      507: "There is not enough storage space.",
    }[response.status] ?? `Nextcloud answered with HTTP ${response.status}.`;
    throw Object.assign(new NextcloudError(message), { status: response.status });
  }

  async function ocs(method, path, { data, ...options } = {}) {
    const separator = path.includes("?") ? "&" : "?";
    const response = await send(method, `/ocs/v2.php${path}${separator}format=json`, {
      ...options,
      ...(data && { body: JSON.stringify(data), headers: { "Content-Type": "application/json" } }),
    });
    if (response.status === 304) return { data: [], response };
    const payload = await response.json().catch(() => undefined);
    if (!payload?.ocs) fail("Nextcloud sent an answer that could not be read.");
    return { data: payload.ocs.data, response };
  }

  // Every command checks this first, so work is never saved under the wrong name.
  async function identity() {
    if (!account) {
      const { data } = await ocs("GET", "/cloud/user");
      if (data?.id !== username.trim()) fail("The app password belongs to a different account than NEXTCLOUD_USERNAME. Stop and report this.");
      if (data.enabled === false) fail("This Nextcloud account is disabled. Report this as a blocker.");
      account = { id: data.id, name: data.displayname ?? data["display-name"], backend: data.backend, groups: data.groups ?? [] };
    }
    return account;
  }

  async function davPath(path) {
    const { id } = await identity();
    return `/remote.php/dav/files/${[id, ...cleanPath(path)].map(encodeURIComponent).join("/")}`;
  }

  async function propfind(path, depth, options) {
    const response = await send("PROPFIND", path, {
      ok: [207], ...options,
      headers: { Depth: String(depth), "Content-Type": "application/xml", Accept: "application/xml" },
      body: '<?xml version="1.0"?><d:propfind xmlns:d="DAV:" xmlns:oc="http://owncloud.org/ns" xmlns:nc="http://nextcloud.org/ns"><d:prop><d:resourcetype/><oc:fileid/><d:getetag/><d:getlastmodified/><d:getcontentlength/><oc:size/><oc:permissions/><nc:lock/><nc:lock-owner-displayname/></d:prop></d:propfind>',
    });
    const xml = await response.text();
    return [...xml.matchAll(/<d:response>([\s\S]*?)<\/d:response>/g)].map(([, entry]) => {
      const found = [...entry.matchAll(/<d:propstat>([\s\S]*?)<\/d:propstat>/g)].map(match => match[1])
        .filter(status => /<d:status>[^<]* 200 /.test(status)).join("");
      const value = name => {
        const match = new RegExp(`<${name}>([^<]*)</${name}>`).exec(found);
        return match ? unescapeXml(match[1]) : undefined;
      };
      const href = unescapeXml(/<d:href>([^<]*)<\/d:href>/.exec(entry)?.[1] ?? "");
      return {
        href,
        name: decodeURIComponent(href.replace(/\/$/, "").split("/").at(-1)),
        folder: /<d:collection\s*\/?>/.test(found),
        id: value("oc:fileid"), etag: value("d:getetag"), permissions: value("oc:permissions") ?? "",
        modified: value("d:getlastmodified") && new Date(value("d:getlastmodified")).toISOString(),
        size: Number(value("d:getcontentlength") ?? value("oc:size") ?? 0),
        lockedBy: value("nc:lock") === "1" ? value("nc:lock-owner-displayname") || "someone" : undefined,
      };
    });
  }

  async function download(path) {
    // A web server that compresses the download can alter its ETag header, so ask for the
    // ETag first. If the file changes in between, a later save fails instead of overwriting.
    const file = await stat(path);
    if (file.folder) fail("That is a folder, not a file.");
    const response = await send("GET", await davPath(path), { headers: { Accept: "*/*" } });
    return { ...file, content: Buffer.from(await response.arrayBuffer()) };
  }

  // Nextcloud gives its Office server only 5 seconds per conversion, too little when that server is
  // busy or has been idle. This asks the same server directly, without the Nextcloud sign-in.
  // It returns nothing if the server is unreachable, too slow or does not accept requests from here.
  async function convertToPdf(path, office) {
    const server = office?.config?.public_wopi_url || office?.config?.wopi_url;
    if (!server?.startsWith("https://")) return undefined;
    const { content } = await download(path);
    const body = new FormData();
    body.append("data", new Blob([content]), basename(path));
    try {
      const response = await request(`${server.replace(/\/+$/, "")}/cool/convert-to/pdf`, {
        method: "POST", body, redirect: "error", signal: AbortSignal.timeout(CONVERSION_TIMEOUT_MS),
      });
      if (response.status !== 200) return undefined;
      const pdf = Buffer.from(await response.arrayBuffer());
      return pdf.subarray(0, 5).toString("latin1") === "%PDF-" ? pdf : undefined;
    } catch {
      return undefined;
    }
  }

  const stat = async path => (await propfind(await davPath(path), 0))[0] ?? fail("Nextcloud sent an answer that could not be read.");

  return {
    root, identity, ocs, stat, download, convertToPdf,

    async list(path) {
      const [self, ...entries] = await propfind(await davPath(path), 1);
      if (!self?.folder) fail("That is a file, not a folder.");
      return entries;
    },

    async versions(path) {
      const { id } = await identity();
      const file = await stat(path);
      const entries = await propfind(`/remote.php/dav/versions/${encodeURIComponent(id)}/versions/${file.id}`, 1);
      return entries.filter(entry => !entry.folder);
    },

    // Without an ETag this only creates. With one it only replaces that exact version.
    async upload(path, content, etag) {
      if (!path.includes("/")) fail("Save the file inside a folder, not at the top level.");
      const location = await davPath(path);
      await send("PUT", location, {
        body: content, ok: [201, 204],
        headers: {
          "Content-Type": CONTENT_TYPES[extname(path).toLowerCase()] ?? "application/octet-stream",
          ...(etag ? { "If-Match": etag } : { "If-None-Match": "*" }),
        },
        errors: {
          404: "The folder does not exist, or you cannot see it.",
          409: "The folder does not exist, or you cannot see it.",
          ...(!etag && { 412: "A file with that name already exists, so nothing was changed. Read it, then edit it or pick another name." }),
        },
      });
      const saved = await stat(path);
      if (saved.size !== content.length) fail("The saved file does not match what was sent. Check it before you go on.");
      return { path, id: saved.id, etag: saved.etag, link: `${root}/f/${saved.id}` };
    },

    async createFolder(path) {
      await send("MKCOL", await davPath(path), {
        ok: [201], errors: { 405: "That folder already exists.", 409: "The folder that should hold it does not exist." },
      });
      return stat(path);
    },
  };
}

function readInput(flags, stdin) {
  if (!flags.from) fail("Give the content with --from FILE.");
  if (flags.from === "-") return stdin();
  try {
    return readFileSync(flags.from);
  } catch {
    return fail(`The local file "${flags.from}" could not be read.`);
  }
}

async function edit(client, path, etag, change) {
  const current = await client.download(path);
  if (current.lockedBy) fail(`${current.lockedBy} has this file open. Nothing was changed. Try again later.`);
  if (etag && etag !== current.etag) fail("The file has changed since the version you read. Nothing was changed. Read it again.");
  return client.upload(path, change(current.content), current.etag);
}

const saved = (verb, result) => `${verb} ${result.path}\nETag: ${result.etag}\nLink: ${result.link}`;

function tableRows(content, name, flags) {
  const text = content.toString("utf8");
  if (!name.endsWith(".json")) return { sheets: [{ name: flags.sheet ?? "Sheet1", rows: parseCsv(text) }], formulas: Boolean(flags.formulas) };
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    fail("The JSON could not be read.");
  }
  if (Array.isArray(data)) return { sheets: [{ name: flags.sheet ?? "Sheet1", rows: data }], formulas: true };
  return { sheets: data.sheets, formulas: true };
}

async function doc(client, [action, path], flags, stdin) {
  const file = filePath(path, ".docx");
  switch (action) {
    case "create":
      return saved("Created", await client.upload(file, createDocx(readInput(flags, stdin).toString("utf8"))));
    case "read": {
      const { content, etag } = await client.download(file);
      return `${readDocx(content)}\nETag: ${etag}`;
    }
    case "append": {
      const markdown = readInput(flags, stdin).toString("utf8");
      return saved("Updated", await edit(client, file, flags.etag, content => appendToDocx(content, markdown)));
    }
    case "replace": {
      if (flags.find === undefined || flags.with === undefined) fail("Give --find TEXT and --with TEXT.");
      let count;
      const result = await edit(client, file, flags.etag, content => {
        const changed = replaceInDocx(content, flags.find, flags.with, { all: flags.all });
        count = changed.count;
        return changed.content;
      });
      return saved(`Replaced ${count} in`, result);
    }
    default:
      return fail('Use "doc create", "doc read", "doc append" or "doc replace".');
  }
}

async function sheet(client, [action, path, ...cells], flags, stdin) {
  const file = filePath(path, ".xlsx");
  switch (action) {
    case "create": {
      const { sheets, formulas } = tableRows(readInput(flags, stdin), flags.from, flags);
      return saved("Created", await client.upload(file, createXlsx(sheets, { formulas })));
    }
    case "read": {
      const { content, etag } = await client.download(file);
      const table = readXlsx(content, flags.sheet, { formulas: flags["show-formulas"] });
      if (flags.json) return JSON.stringify({ ...table, etag });
      return `${toCsv(table.rows)}\nSheet: ${table.sheet} (of ${table.sheets.join(", ")})\nETag: ${etag}`;
    }
    case "set": {
      const changes = cells.map(cell => {
        const match = /^([A-Za-z]{1,3}\d+)=([\s\S]*)$/.exec(cell) ?? fail(`"${cell}" is not a change. Use a form like B4=120.`);
        return { reference: match[1].toUpperCase(), value: match[2] };
      });
      return saved("Updated", await edit(client, file, flags.etag, content => updateXlsx(content, flags.sheet, changes)));
    }
    case "append": {
      const { sheets: [{ rows }], formulas } = tableRows(readInput(flags, stdin), flags.from, flags);
      let firstRow;
      const result = await edit(client, file, flags.etag, content => {
        const added = appendRows(content, flags.sheet, rows, { formulas });
        firstRow = added.firstRow;
        return added.content;
      });
      return saved(`Added ${rows.length} rows from row ${firstRow} to`, result);
    }
    default:
      return fail('Use "sheet create", "sheet read", "sheet set" or "sheet append".');
  }
}

// Nextcloud Office gives a conversion only a few seconds, and the first one after a quiet spell is often slower.
// A failed try still wakes the conversion service, so a later one can succeed.
const PDF_ATTEMPTS = 3;
const PDF_WAIT_MS = 15_000;

async function pdf(client, [path, target], wait) {
  const source = filePath(path);
  const destination = filePath(target ?? source.replace(/\.[^./]+$/, ".pdf"), ".pdf");
  if (destination === source) fail("That file is already a PDF.");
  const file = await client.stat(source);
  const { data: capabilities } = await client.ocs("GET", "/cloud/capabilities");
  const type = CONTENT_TYPES[extname(source).toLowerCase()]?.split(";")[0];
  const conversions = capabilities.capabilities?.files?.file_conversions ?? [];
  if (!conversions.some(entry => entry.from === type && entry.to === "application/pdf")) {
    fail("Nextcloud Office does not offer a PDF copy of this kind of file here.");
  }
  const taken = await client.stat(destination).catch(error => {
    if (error instanceof NextcloudError && error.message.startsWith("Nextcloud has nothing there")) return undefined;
    throw error;
  });
  if (taken) fail(`${destination} already exists, so nothing was changed. Give another name.`);
  for (let attempt = 1; ; attempt += 1) {
    try {
      await client.ocs("POST", "/apps/files/api/v1/convert", {
        ok: [200, 201], data: { fileId: Number(file.id), targetMimeType: "application/pdf", destination: `/${destination}` },
        errors: { 500: `Nextcloud Office could not make the PDF in ${PDF_ATTEMPTS} tries. Its conversion service may be overloaded or not set up, which only an administrator can fix. Do not retry. Share the original file instead.` },
      });
      break;
    } catch (error) {
      if (error.status !== 500) throw error;
      const content = await client.convertToPdf(source, capabilities.capabilities.richdocuments);
      if (content) return saved("Created", await client.upload(destination, content));
      if (attempt === PDF_ATTEMPTS) throw error;
      await wait(PDF_WAIT_MS);
    }
  }
  const result = await client.stat(destination);
  return saved("Created", { path: destination, etag: result.etag, link: `${client.root}/f/${result.id}` });
}

const ROOM_TYPES = { 1: "direct", 2: "group", 3: "public", 4: "updates", 5: "former direct", 6: "note to self" };
const TALK = "/apps/spreed/api";
const NO_TALK = { 404: "That conversation does not exist, or you are not in it. If every Talk command says this, Talk is not turned on for you." };

function messageText(message) {
  const parameters = message.messageParameters ?? {};
  const text = message.message.replace(/\{([\w-]+)\}/g, (whole, key) => {
    const value = Array.isArray(parameters) ? undefined : parameters[key];
    if (!value) return whole;
    if (value.type === "call") return "@all";
    return value.type === "user" || value.type === "user-group" ? `@${value.name}` : value.link ? `${value.name} (${value.link})` : value.name;
  });
  const reply = message.parent?.id ? ` (reply to ${message.parent.id})` : "";
  const time = new Date(message.timestamp * 1000).toISOString().slice(0, 16).replace("T", " ");
  return `[${message.id}] ${time} UTC ${message.actorDisplayName || message.actorId} <${message.actorId}>${reply}: ${text}`;
}

async function talk(client, [action, target, ...rest], flags, stdin) {
  const me = await client.identity();
  const rooms = async () => (await client.ocs("GET", `${TALK}/v4/room?noStatusUpdate=1`, { errors: NO_TALK })).data;
  const messages = async (token, limit, before) => {
    // These settings leave read markers alone, so only "seen" marks messages read.
    const query = `lookIntoFuture=0&setReadMarker=0&markNotificationsAsRead=0&noStatusUpdate=1&limit=${limit}${before ? `&lastKnownMessageId=${before}` : ""}`;
    const { data } = await client.ocs("GET", `${TALK}/v1/chat/${token}?${query}`, { ok: [200, 304], errors: NO_TALK });
    return [...data].sort((a, b) => a.id - b.id);
  };
  const unreadIn = async room => {
    const found = [];
    for (let page = 0, before; page < 5; page += 1) {
      const list = await messages(room.token, 200, before);
      found.unshift(...list.filter(message => message.id > room.lastReadMessage));
      if (list.length < 200 || list[0].id <= room.lastReadMessage) return { found, complete: true };
      before = list[0].id;
    }
    return { found, complete: false };
  };
  const isDirect = room => ["direct", "former direct"].includes(ROOM_TYPES[room.type]);
  const isForMe = message => message.parent?.actorId === me.id
    || Object.values(message.messageParameters ?? {}).some(value =>
      value.type === "call" || value.type === "user-group" || (value.type === "user" && value.id === me.id));
  const markRead = (room, id) =>
    client.ocs("POST", `${TALK}/v1/chat/${room.token}/read`, { data: { lastReadMessage: id }, errors: NO_TALK });
  const visible = list => list.filter(message => !message.systemMessage && message.messageType !== "comment_deleted");
  const findRoom = async name => {
    if (!name) fail("Give the room token or name.");
    const all = await rooms();
    const exact = all.find(room => room.token === name);
    if (exact) return exact;
    const named = all.filter(room => room.displayName.toLowerCase() === name.toLowerCase());
    if (named.length === 1) return named[0];
    return fail(named.length ? `More than one room is called "${name}". Use its token.` : `You are not in a room called "${name}".`);
  };
  const compose = async () => {
    let text = flags.text ?? (flags.from ? readInput(flags, stdin).toString("utf8").trim() : "");
    // A link keeps the file's own permissions, where a Talk file share would widen them.
    if (flags.file) {
      const file = await client.stat(filePath(flags.file));
      text = `${text}\n\n${basename(flags.file)}: ${client.root}/f/${file.id}`.trim();
    }
    if (!text.trim()) fail("Give the message with --text TEXT or --from FILE.");
    if ([...text].length > 32000) fail("The message is too long. Save it as a file and send the link.");
    return text;
  };
  const post = async (room, message) => {
    const replyTo = flags["reply-to"] === undefined ? undefined : Number(flags["reply-to"]);
    if (replyTo !== undefined && !Number.isInteger(replyTo)) fail("--reply-to needs a message number.");
    const { data } = await client.ocs("POST", `${TALK}/v1/chat/${room.token}`, {
      ok: [201], data: { message, ...(replyTo && { replyTo }) },
      errors: {
        ...NO_TALK, 403: "This conversation is read-only.",
        ...(replyTo && { 400: `Nothing was sent. Message ${replyTo} is not in ${room.displayName}, or it cannot be replied to.` }),
      },
    });
    return `Sent message ${data.id} to ${room.displayName} (${room.token})\nLink: ${client.root}/call/${room.token}#message_${data.id}`;
  };

  switch (action) {
    case "rooms": {
      const list = await rooms();
      if (!list.length) return "You are not in any conversations.";
      return list.map(room => `${room.token}  ${room.displayName}  (${ROOM_TYPES[room.type] ?? "other"}, ${room.unreadMessages} unread${room.unreadMention ? ", you were mentioned" : ""})`).join("\n");
    }
    case "inbox": {
      const output = [];
      for (const room of (await rooms()).filter(entry => entry.unreadMessages > 0 && ROOM_TYPES[entry.type] !== "updates")) {
        const { found, complete } = await unreadIn(room);
        // Nextcloud writes welcome messages as "sample" in each new account.
        const fromOthers = visible(found).filter(message => message.actorId !== me.id && message.actorId !== "sample");
        const forMe = isDirect(room) ? fromOthers : fromOthers.filter(isForMe);
        if (forMe.length) {
          const older = complete ? "" : "\n(Older unread messages are not shown.)";
          const others = fromOthers.length - forMe.length;
          const rest = others ? `\n(${others} more not addressed to you. To see the discussion: talk read ${room.token})` : "";
          // A run can end before its agent acts, so messages stay unread until the agent says so.
          output.push(`${room.displayName} (${room.token})${older}\n${forMe.map(messageText).join("\n")}${rest}\nWhen you have dealt with these: talk seen ${room.token} ${found.at(-1).id}`);
        } else if (found.length && !isDirect(room)) {
          // Nothing here is for this agent. Clearing it keeps a busy room from hiding a later mention.
          await markRead(room, found.at(-1).id);
        }
      }
      return output.join("\n\n") || "No unread messages.";
    }
    case "seen": {
      // Naming the last message printed keeps anything that arrived since then unread.
      const id = Number(rest.at(-1));
      if (!Number.isInteger(id) || id < 1) fail('Give the room and the message number, as "talk inbox" shows them.');
      const room = await findRoom([target, ...rest.slice(0, -1)].join(" "));
      if (id < room.lastReadMessage) return `${room.displayName} is already read past message ${id}.`;
      await markRead(room, id);
      return `Marked ${room.displayName} read up to message ${id}.`;
    }
    case "read": {
      const limit = Number(flags.limit ?? 30);
      if (!Number.isInteger(limit) || limit < 1 || limit > 200) fail("--limit must be between 1 and 200.");
      const room = await findRoom([target, ...rest].filter(Boolean).join(" "));
      const list = visible(await messages(room.token, limit));
      return `${room.displayName} (${room.token})\n${list.map(messageText).join("\n") || "No messages."}`;
    }
    case "send": {
      const text = await compose();
      const room = await findRoom([target, ...rest].filter(Boolean).join(" "));
      const people = (flags.to ?? "").split(",").map(person => person.trim().replace(/^@/, "")).filter(Boolean);
      const named = people.filter(person => person !== "all");
      if (named.length) {
        // Talk accepts a mention of someone outside the room, but that person never gets the message.
        const { data } = await client.ocs("GET", `${TALK}/v4/room/${room.token}/participants`, { errors: NO_TALK });
        const members = new Set(data.filter(entry => entry.actorType === "users").map(entry => entry.actorId));
        const absent = named.filter(person => !members.has(person));
        if (absent.length) fail(`Not in ${room.displayName}: ${absent.join(", ")}. Nothing was sent. Use a room that you share.`);
      }
      return post(room, [...people.map(person => (person === "all" ? "@all" : `@"${person}"`)), text].join(" "));
    }
    case "dm": {
      if (!target || target === me.id) fail("Give the username of the person to message.");
      const text = await compose();
      const { data: room } = await client.ocs("POST", `${TALK}/v4/room`, {
        ok: [200, 201], data: { roomType: 1, invite: target },
        errors: { 404: `There is no Talk user called "${target}".`, 403: "You are not allowed to start that conversation." },
      });
      return post(room, text);
    }
    case "create": {
      const name = [target, ...rest].filter(Boolean).join(" ");
      const people = (flags.invite ?? "").split(",").map(person => person.trim()).filter(Boolean);
      if (!name || !people.length) fail("Give a room name and --invite USER[,USER].");
      const existing = (await rooms()).find(room => room.displayName.toLowerCase() === name.toLowerCase());
      if (existing) fail(`You are already in a room called "${existing.displayName}" (${existing.token}). Use that one.`);
      const { data: room } = await client.ocs("POST", `${TALK}/v4/room`, {
        ok: [201], data: { roomType: 2, roomName: name }, errors: { 403: "You are not allowed to create conversations." },
      });
      const failed = [];
      for (const person of people) {
        await client.ocs("POST", `${TALK}/v4/room/${room.token}/participants`, { data: { newParticipant: person, source: "users" } })
          .catch(error => (error instanceof NextcloudError ? failed.push(person) : Promise.reject(error)));
      }
      return `Created room ${name} (${room.token})${failed.length ? `\nNot added: ${failed.join(", ")}` : ""}\nLink: ${client.root}/call/${room.token}`;
    }
    default:
      return fail('Use "talk rooms", "inbox", "seen", "read", "send", "dm" or "create".');
  }
}

async function check(client) {
  const me = await client.identity();
  const { data } = await client.ocs("GET", "/cloud/capabilities");
  const { files = {}, richdocuments, spreed } = data.capabilities ?? {};
  const pdfTypes = (files.file_conversions ?? []).filter(entry => entry.to === "application/pdf").map(entry => entry.from);
  const makesPdf = extension => pdfTypes.includes(CONTENT_TYPES[extension]);
  return [
    `Signed in as ${me.id} (${me.name}), backend ${me.backend}`,
    `Groups: ${me.groups.join(", ") || "none"}`,
    `Nextcloud ${data.version?.string ?? "version unknown"}`,
    `Nextcloud Office: ${richdocuments ? `on${richdocuments.version ? `, version ${richdocuments.version}` : ""}` : "not available to you"}`,
    `PDF copies: ${makesPdf(".docx") ? "Word" : "no Word"}, ${makesPdf(".xlsx") ? "Excel" : "no Excel"}`,
    `Talk: ${spreed ? `on${spreed.version ? `, version ${spreed.version}` : ""}` : "not available to you"}`,
  ].join("\n");
}

export async function run(argv, { env = process.env, request = fetch, stdin = () => readFileSync(0), wait = setTimeout } = {}) {
  const { positional: [command, ...args], flags } = parseArguments(argv);
  if (!command || command === "help") return USAGE;
  const client = createClient(env, request);
  switch (command) {
    case "check": return check(client);
    case "ls": {
      const folder = args[0] ?? "";
      const entries = await client.list(folder);
      return entries.map(entry => `${entry.folder ? "folder" : "file  "}  ${entry.name}${entry.folder ? "/" : `  (${entry.size} bytes, changed ${entry.modified}${entry.lockedBy ? `, open by ${entry.lockedBy}` : ""})`}  [${entry.permissions}]`).join("\n") || "The folder is empty.";
    }
    case "get": {
      const file = filePath(args[0]);
      const { content, etag } = await client.download(file);
      if (flags.out) {
        writeFileSync(flags.out, content);
        return `Saved ${content.length} bytes to ${flags.out}\nETag: ${etag}`;
      }
      if (content.includes(0)) fail('This is not a text file. Use "doc read", "sheet read" or --out FILE.');
      return `${content.toString("utf8")}\nETag: ${etag}`;
    }
    case "put": {
      const file = filePath(args[0]);
      return saved(flags.etag ? "Updated" : "Created", await client.upload(file, readInput(flags, stdin), flags.etag));
    }
    case "mkdir": {
      const folder = filePath(args[0]);
      if (!folder.includes("/")) fail("Create the folder inside an existing one, not at the top level.");
      const result = await client.createFolder(folder);
      return `Created folder ${folder}\nLink: ${client.root}/f/${result.id}`;
    }
    case "versions": {
      const list = await client.versions(filePath(args[0]));
      return list.map(entry => `${entry.modified}  ${entry.size} bytes  ETag ${entry.etag}`).join("\n") || "There are no earlier versions.";
    }
    case "link": return `${client.root}/f/${(await client.stat(filePath(args[0]))).id}`;
    case "doc": return doc(client, args, flags, stdin);
    case "sheet": return sheet(client, args, flags, stdin);
    case "pdf": return pdf(client, args, wait);
    case "talk": return talk(client, args, flags, stdin);
    default: return fail(`Unknown command "${command}". Run "help" to see the commands.`);
  }
}

// Skill folders can be symbolic links, so compare the real paths.
if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  try {
    console.log(await run(process.argv.slice(2)));
  } catch (error) {
    const known = error instanceof NextcloudError || error instanceof OfficeError;
    console.error(known ? error.message : `The command failed unexpectedly (${error?.name ?? "error"}). Nothing more is known, so check the file before you try again.`);
    process.exitCode = 1;
  }
}
