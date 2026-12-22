import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { run } from "./nextcloud.mjs";
import {
  appendRows, appendToDocx, createDocx, createXlsx, parseCsv, readDocx, readXlsx, replaceInDocx, unzip, updateXlsx, zip,
} from "./office.mjs";

const env = {
  NEXTCLOUD_URL: "https://cloud.example.org/", NEXTCLOUD_USERNAME: "agent-one", NEXTCLOUD_APP_PASSWORD: "app-secret",
};
const escape = text => text.replace(/&/g, "&amp;").replace(/"/g, "&quot;");

// A small Nextcloud that keeps files and Talk messages in memory.
function fakeNextcloud({ uid = "agent-one", conversions = [], conversionFailures = 0, conversionStatus = 500, office } = {}) {
  const files = new Map();
  const folders = new Set(["", "Team"]);
  const rooms = [];
  const calls = [];
  const state = { files, folders, rooms, calls, beforePut: undefined, locks: new Set(), leftoverLocks: new Set(), waits: [] };
  let nextId = 100;
  const ocs = (data, status = 200) => Response.json({ ocs: { meta: { status: "ok" }, data } }, { status });
  const save = (path, content) => {
    const id = files.get(path)?.id ?? nextId++;
    const etag = `"${createHash("sha256").update(content).digest("hex").slice(0, 20)}"`;
    files.set(path, { id, etag, content: Buffer.from(content) });
  };
  state.save = save;
  const describe = path => {
    const file = files.get(path);
    const props = file
      ? `<d:resourcetype/><oc:fileid>${file.id}</oc:fileid><d:getetag>${escape(file.etag)}</d:getetag><d:getcontentlength>${file.content.length}</d:getcontentlength>${state.locks.has(path) ? "<nc:lock>1</nc:lock><nc:lock-owner-displayname>Sam</nc:lock-owner-displayname>" : "<nc:lock/>"}`
      : `<d:resourcetype><d:collection/></d:resourcetype><oc:fileid>7</oc:fileid><d:getetag>&quot;folder&quot;</d:getetag>`;
    const href = `/remote.php/dav/files/agent-one/${path.split("/").map(encodeURIComponent).join("/")}${file ? "" : "/"}`;
    return `<d:response><d:href>${href}</d:href><d:propstat><d:prop>${props}<d:getlastmodified>Tue, 01 Dec 2026 10:00:00 GMT</d:getlastmodified><oc:permissions>RGDNVW</oc:permissions></d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response>`;
  };
  state.request = async (address, options) => {
    const url = new URL(address);
    const method = options.method;
    calls.push({ method, path: url.pathname, body: options.body, headers: options.headers });
    if (office && url.origin === "https://office.example.org") {
      assert.equal(options.redirect, "error");
      assert.equal(options.headers, undefined);
      return office(options.body.get("data"));
    }
    assert.equal(url.origin, "https://cloud.example.org");
    assert.equal(options.redirect, "error");
    assert.equal(options.headers.Authorization, `Basic ${Buffer.from("agent-one:app-secret").toString("base64")}`);
    const path = url.pathname;
    const body = typeof options.body === "string" && options.body.startsWith("{") ? JSON.parse(options.body) : undefined;
    if (path === "/ocs/v2.php/cloud/user") return ocs({ id: uid, displayname: "Agent One", enabled: true, backend: "user_oidc", groups: ["Sales"] });
    if (path === "/ocs/v2.php/cloud/capabilities") {
      return ocs({ version: { string: "32.0.1" }, capabilities: { files: { file_conversions: conversions }, richdocuments: { version: "9.0.0", config: office && { wopi_url: "http://office.internal", public_wopi_url: "https://office.example.org/" } }, spreed: { version: "22.0.0" } } });
    }
    if (path === "/ocs/v2.php/apps/files/api/v1/convert") {
      if (conversionFailures-- > 0) return ocs([], conversionStatus);
      save(body.destination.slice(1), "%PDF");
      return ocs({ path: body.destination }, 201);
    }
    const dav = "/remote.php/dav/files/agent-one";
    if (path.startsWith(dav)) {
      const name = path.slice(dav.length + 1).split("/").map(decodeURIComponent).join("/");
      const parent = name.split("/").slice(0, -1).join("/");
      const file = files.get(name);
      if (method === "PROPFIND") {
        if (!file && !folders.has(name)) return new Response("", { status: 404 });
        const inside = options.headers.Depth === "1" ? [...files.keys(), ...folders].filter(entry => entry && entry.split("/").slice(0, -1).join("/") === name) : [];
        return new Response(`<?xml version="1.0"?><d:multistatus>${[name, ...inside].map(describe).join("")}</d:multistatus>`, { status: 207 });
      }
      if (method === "GET") return file ? new Response(file.content, { headers: { etag: file.etag.replace(/"$/, '-gzip"') } }) : new Response("", { status: 404 });
      if (method === "MKCOL") {
        if (folders.has(name)) return new Response("", { status: 405 });
        folders.add(name);
        return new Response("", { status: 201 });
      }
      if (method === "PUT") {
        if (state.leftoverLocks.has(name)) return new Response("", { status: 423 });
        state.beforePut?.();
        const current = files.get(name);
        if (!folders.has(parent)) return new Response("", { status: 409 });
        if (options.headers["If-None-Match"] === "*" && current) return new Response("", { status: 412 });
        if (options.headers["If-Match"] && options.headers["If-Match"] !== current?.etag) return new Response("", { status: 412 });
        save(name, options.body);
        return new Response(null, { status: current ? 204 : 201 });
      }
    }
    const talk = "/ocs/v2.php/apps/spreed/api";
    if (path === `${talk}/v4/room`) {
      if (method === "GET") return ocs(rooms);
      if (body.roomType === 1 && body.invite === "nobody") return ocs([], 404);
      const room = { token: `room${rooms.length}`, displayName: body.roomName ?? body.invite, type: body.roomType, unreadMessages: 0, lastReadMessage: 0, messages: [], people: [] };
      rooms.push(room);
      return ocs(room, 201);
    }
    const match = /\/(v4\/room|v1\/chat)\/(\w+)(?:\/(participants|read))?$/.exec(path);
    const room = rooms.find(entry => entry.token === match?.[2]);
    if (!room) return ocs([], 404);
    if (match[3] === "participants" && method === "GET") {
      return ocs(room.people.map(actorId => ({ actorType: "users", actorId })));
    }
    if (match[3] === "participants") {
      if (body.newParticipant === "nobody") return ocs([], 404);
      room.people.push(body.newParticipant);
      return ocs({});
    }
    if (match[3] === "read") {
      room.lastReadMessage = body.lastReadMessage;
      room.unreadMessages = 0;
      return ocs({});
    }
    if (method === "POST") {
      const message = { id: 900 + room.messages.length, actorId: "agent-one", message: body.message, replyTo: body.replyTo };
      room.messages.push(message);
      return ocs(message, 201);
    }
    assert.equal(url.searchParams.get("setReadMarker"), "0");
    const before = Number(url.searchParams.get("lastKnownMessageId") ?? Infinity);
    const recent = room.messages.filter(entry => entry.id < before).slice(-Number(url.searchParams.get("limit"))).reverse();
    return recent.length ? ocs(recent) : new Response(null, { status: 304 });
  };
  return state;
}

const command = (cloud, args, input = "") => run(args, {
  env, request: cloud.request, stdin: () => Buffer.from(input), wait: async ms => { cloud.waits.push(ms); },
});

const conversionCalls = cloud => cloud.calls.filter(call => call.path.endsWith("/convert")).length;

const REPORT = `# Quarterly *plan*

An opening with **bold**, *italic*, \`code\` and a [link](https://example.org/a?b=1&c=2).

## Steps

1. First
2. Second
   - Nested & <escaped>

| Item | Cost |
| --- | --- |
| Laptop \\| spare | $20 |

> A quote

Closing text.
`;

test("a Word document keeps its structure from Markdown and back", () => {
  const text = readDocx(createDocx(REPORT));
  assert.match(text, /^# Quarterly plan$/m);
  assert.match(text, /with \*\*bold\*\*, \*italic\*, code and a \[link\]\(https:\/\/example\.org\/a\?b=1&c=2\)\./);
  assert.match(text, /^1\. First\n1\. Second\n {3}- Nested & <escaped>$/m);
  assert.match(text, /^\| Item \| Cost \|\n\| --- \| --- \|\n\| Laptop \\\| spare \| \$20 \|$/m);
  assert.match(text, /^A quote$/m);
});

test("Markdown edge cases stay literal", () => {
  const text = readDocx(createDocx("snake_case_name and 2 * 3 * 4\n\n\\*not italic\\*\n\n```\n# not a heading\n```\n"));
  assert.match(text, /^snake_case_name and 2 \* 3 \* 4$/m);
  assert.match(text, /^\*not italic\*$/m);
  assert.match(text, /^# not a heading$/m);
});

test("appending keeps earlier content, lists and the page settings", () => {
  const first = createDocx("# One\n\n- a\n- b\n");
  const files = unzip(appendToDocx(first, "## Two\n\n1. c\n\n[site](https://example.org)\n"));
  const xml = files.get("word/document.xml").toString();
  assert.match(xml, /<w:sectPr>(?:(?!<w:p>)[\s\S])*<\/w:sectPr><\/w:body>/);
  const numbering = files.get("word/numbering.xml").toString();
  assert.equal([...numbering.matchAll(/<w:num /g)].length, 2);
  assert.ok(numbering.lastIndexOf("<w:abstractNum ") < numbering.indexOf("<w:num "));
  assert.match(readDocx(zip(files)), /# One\n\n- a\n- b\n\n## Two\n\n1\. c\n\n\[site\]\(https:\/\/example\.org\)/);
});

test("replacing text works across formatting and refuses unclear matches", () => {
  const source = createDocx("The **price is $5** today.\n\nDraft. Draft.\n");
  const { content, count } = replaceInDocx(source, "The price is $5 today", "It costs $& more <now>");
  assert.equal(count, 1);
  assert.match(readDocx(content), /^It costs \$& more <now>\.$/m);
  assert.throws(() => replaceInDocx(source, "Draft", "Final"), /appears 2 times/);
  assert.match(readDocx(replaceInDocx(source, "Draft", "Final", { all: true }).content), /^Final\. Final\.$/m);
  assert.throws(() => replaceInDocx(source, "missing", "x"), /not in the document/);
});

test("CSV keeps identifiers as text and dates as dates", () => {
  const rows = parseCsv('Name,Phone,Total,Due\r\n"Smith, Jo",0412345678,12.5,2027-01-05\n"He said ""hi""",51824753556123456,-3,\n=1+1,,,\n');
  const table = readXlsx(createXlsx([{ name: "Data", rows }], { formulas: false }));
  assert.deepEqual(table.rows, [
    ["Name", "Phone", "Total", "Due"],
    ["Smith, Jo", "0412345678", 12.5, "2027-01-05"],
    ['He said "hi"', "51824753556123456", -3],
    ["=1+1"],
  ]);
});

test("workbook edits change only the named cells and ask for recalculation", () => {
  const source = createXlsx([
    { name: "Budget", rows: [["Item", "Cost"], ["Bins", { value: 40, format: "$#,##0.00" }], ["Total", "=SUM(B2:B2)"]] },
    { name: "Notes", rows: [["Keep"]] },
  ]);
  const edited = updateXlsx(source, "budget", [{ reference: "B2", value: "55" }, { reference: "D9", value: "2026-12-22" }, { reference: "A2", value: "Bins & lids" }]);
  const table = readXlsx(edited, "Budget");
  assert.deepEqual(table.rows[1], ["Bins & lids", 55]);
  assert.equal(table.rows[2][1], "=SUM(B2:B2)");
  assert.equal(table.rows[8][3], "2026-12-22");
  assert.deepEqual(readXlsx(edited, "Notes").rows, [["Keep"]]);
  const files = unzip(edited);
  assert.match(files.get("xl/worksheets/sheet1.xml").toString(), /<c r="B2" s="[1-9]"><v>55<\/v>/);
  assert.match(files.get("xl/workbook.xml").toString(), /fullCalcOnLoad="1"/);
  assert.throws(() => updateXlsx(source, "Nope", [{ reference: "A1", value: 1 }]), /sheets are: Budget, Notes/);
});

test("appended rows follow the last used row and its formats", () => {
  const source = createXlsx([{ name: "Log", rows: [["When", "Cost"], ["2026-12-01", { value: 4, format: "$0.00" }]] }]);
  const { content, firstRow } = appendRows(source, undefined, [["2026-12-02", 5], ["", 6]]);
  assert.equal(firstRow, 3);
  assert.deepEqual(readXlsx(content).rows.slice(2), [["2026-12-02", 5], [null, 6]]);
  assert.match(unzip(content).get("xl/worksheets/sheet1.xml").toString(), /<c r="B4" s="\d"><v>6<\/v>/);
});

test("shared formulas and stale calculation chains are handled", () => {
  const files = unzip(createXlsx([{ name: "S", rows: [["=1", 2]] }]));
  const sheet = files.get("xl/worksheets/sheet1.xml").toString();
  files.set("xl/worksheets/sheet1.xml", sheet.replace("<f>1</f>", '<f t="shared" ref="A1:A3" si="0">1</f>'));
  files.set("xl/calcChain.xml", "<calcChain/>");
  files.set("[Content_Types].xml", files.get("[Content_Types].xml").toString().replace("</Types>", '<Override PartName="/xl/calcChain.xml" ContentType="x"/></Types>'));
  const source = zip(files);
  assert.throws(() => updateXlsx(source, "S", [{ reference: "A1", value: 1 }]), /share/);
  const edited = unzip(updateXlsx(source, "S", [{ reference: "B1", value: 3 }]));
  assert.equal(edited.has("xl/calcChain.xml"), false);
  assert.doesNotMatch(edited.get("[Content_Types].xml").toString(), /calcChain/);
});

test("an edit drops saved results that would now be wrong", () => {
  const files = unzip(createXlsx([{ name: "S", rows: [["A", 2], ["Total", "=SUM(B1:B1)"]] }]));
  files.set("xl/worksheets/sheet1.xml", files.get("xl/worksheets/sheet1.xml").toString().replace("</f>", "</f><v>2</v>"));
  const source = zip(files);
  assert.equal(readXlsx(source).rows[1][1], 2);
  assert.equal(readXlsx(updateXlsx(source, "S", [{ reference: "B1", value: 9 }])).rows[1][1], "=SUM(B1:B1)");
});

test("a leftover lock tells the agent to stop trying", async () => {
  const cloud = fakeNextcloud();
  cloud.save("Team/a.docx", createDocx("Old"));
  const before = cloud.files.get("Team/a.docx").content;
  cloud.leftoverLocks.add("Team/a.docx");
  await assert.rejects(command(cloud, ["doc", "append", "Team/a.docx", "--from", "-"], "New"), /Leave the file alone for an hour/);
  assert.equal(cloud.files.get("Team/a.docx").content, before);
  assert.equal(cloud.calls.filter(call => call.method === "PUT").length, 1);
});

test("files that are not Office files are refused", () => {
  assert.throws(() => readDocx(Buffer.from("plain text")), /not a Word or Excel file/);
  assert.throws(() => readDocx(createXlsx([{ name: "S", rows: [[1]] }])), /not a Word/);
});

test("documents are created once, read back and edited in place", async () => {
  const cloud = fakeNextcloud();
  const created = await command(cloud, ["doc", "create", "Team/Q1 plan.docx", "--from", "-"], REPORT);
  assert.match(created, /^Created Team\/Q1 plan\.docx\nETag: "[^"]+"\nLink: https:\/\/cloud\.example\.org\/f\/100$/);
  await assert.rejects(command(cloud, ["doc", "create", "Team/Q1 plan.docx", "--from", "-"], "x"), /already exists/);
  assert.match(await command(cloud, ["doc", "replace", "Team/Q1 plan.docx", "--find", "Closing", "--with", "Final"]), /^Replaced 1 in/);
  await command(cloud, ["doc", "append", "Team/Q1 plan.docx", "--from", "-"], "## Added\n");
  assert.match(await command(cloud, ["doc", "read", "Team/Q1 plan.docx"]), /Final text\.\n\n## Added\n/);
  assert.equal(cloud.files.get("Team/Q1 plan.docx").id, 100);
  assert.match(await command(cloud, ["ls", "Team"]), /^file {4}Q1 plan\.docx {2}\(\d+ bytes/);
});

test("an edit never overwrites a change made meanwhile", async () => {
  const cloud = fakeNextcloud();
  await command(cloud, ["doc", "create", "Team/a.docx", "--from", "-"], "one");
  const theirs = createDocx("their edit");
  cloud.beforePut = () => cloud.save("Team/a.docx", theirs);
  await assert.rejects(command(cloud, ["doc", "append", "Team/a.docx", "--from", "-"], "two"), /Someone else saved/);
  assert.deepEqual(cloud.files.get("Team/a.docx").content, theirs);
  cloud.beforePut = undefined;
  await assert.rejects(command(cloud, ["doc", "append", "Team/a.docx", "--etag", '"old"', "--from", "-"], "two"), /changed since/);
  cloud.locks.add("Team/a.docx");
  await assert.rejects(command(cloud, ["doc", "append", "Team/a.docx", "--from", "-"], "two"), /Sam has this file open/);
});

test("workbooks can be created, changed and read", async () => {
  const cloud = fakeNextcloud();
  await command(cloud, ["sheet", "create", "Team/b.xlsx", "--from", "-", "--sheet", "Costs"], "Item,Cost\nBins,40\n");
  await command(cloud, ["sheet", "set", "Team/b.xlsx", "b2=45", "B3==SUM(B2:B2)"]);
  assert.match(await command(cloud, ["sheet", "append", "Team/b.xlsx", "--from", "-"], "Lids,5\n"), /Added 1 rows from row 4/);
  const table = JSON.parse(await command(cloud, ["sheet", "read", "Team/b.xlsx", "--json"]));
  assert.deepEqual(table.rows, [["Item", "Cost"], ["Bins", 45], [null, "=SUM(B2:B2)"], ["Lids", 5]]);
});

test("PDF copies need support on the server and never replace a file", async () => {
  await assert.rejects(async () => {
    const cloud = fakeNextcloud();
    cloud.save("Team/a.docx", "x");
    await command(cloud, ["pdf", "Team/a.docx"]);
  }, /does not offer/);
  const conversions = [{ from: "application/vnd.openxmlformats-officedocument.wordprocessingml.document", to: "application/pdf" }];
  const broken = fakeNextcloud({ conversions, conversionFailures: Infinity });
  broken.save("Team/a.docx", "x");
  await assert.rejects(command(broken, ["pdf", "Team/a.docx"]), /only an administrator can fix/);
  assert.equal(conversionCalls(broken), 3);
  const cloud = fakeNextcloud({ conversions });
  cloud.save("Team/a.docx", "x");
  assert.match(await command(cloud, ["pdf", "Team/a.docx"]), /^Created Team\/a\.pdf/);
  await assert.rejects(command(cloud, ["pdf", "Team/a.docx"]), /already exists/);
});

test("a slow first PDF copy is tried again, but a refused one is not", async () => {
  const conversions = [{ from: "application/vnd.openxmlformats-officedocument.wordprocessingml.document", to: "application/pdf" }];
  const slow = fakeNextcloud({ conversions, conversionFailures: 2 });
  slow.save("Team/a.docx", "x");
  assert.match(await command(slow, ["pdf", "Team/a.docx"]), /^Created Team\/a\.pdf/);
  assert.equal(conversionCalls(slow), 3);
  assert.deepEqual(slow.waits, [15_000, 15_000]);
  const refused = fakeNextcloud({ conversions, conversionFailures: 1, conversionStatus: 403 });
  refused.save("Team/a.docx", "x");
  await assert.rejects(command(refused, ["pdf", "Team/a.docx"]), /not allowed to do that/);
  assert.equal(conversionCalls(refused), 1);
  assert.deepEqual(refused.waits, []);
});

test("when Nextcloud stops waiting, its Office server makes the PDF directly", async () => {
  const conversions = [{ from: "application/vnd.openxmlformats-officedocument.wordprocessingml.document", to: "application/pdf" }];
  const start = office => {
    const cloud = fakeNextcloud({ conversions, conversionFailures: Infinity, office });
    cloud.save("Team/a.docx", "original");
    return cloud;
  };
  let sent;
  const cloud = start(async file => {
    sent = [file.name, await file.text()];
    return new Response("%PDF-1.7 copy");
  });
  assert.match(await command(cloud, ["pdf", "Team/a.docx"]), /^Created Team\/a\.pdf/);
  assert.deepEqual(sent, ["a.docx", "original"]);
  assert.equal(cloud.files.get("Team/a.pdf").content.toString(), "%PDF-1.7 copy");
  assert.equal(conversionCalls(cloud), 1);

  const raced = start(() => {
    raced.save("Team/a.pdf", "someone else's");
    return new Response("%PDF-1.7 copy");
  });
  await assert.rejects(command(raced, ["pdf", "Team/a.docx"]), /already exists/);
  assert.equal(raced.files.get("Team/a.pdf").content.toString(), "someone else's");

  for (const answer of [() => new Response("", { status: 403 }), () => new Response("<html>"), () => { throw new TypeError("offline"); }]) {
    const unavailable = start(answer);
    await assert.rejects(command(unavailable, ["pdf", "Team/a.docx"]), /only an administrator can fix/);
    assert.equal(conversionCalls(unavailable), 3);
    assert.equal(unavailable.files.has("Team/a.pdf"), false);
  }
});

test("Talk messages can be sent, read and replied to", async () => {
  const cloud = fakeNextcloud();
  cloud.save("Team/plan.docx", "x");
  assert.match(await command(cloud, ["talk", "create", "Leads", "--invite", "agent-two,nobody"]), /Created room Leads \(room0\)\nNot added: nobody/);
  assert.deepEqual(cloud.rooms[0].people, ["agent-two"]);
  await assert.rejects(command(cloud, ["talk", "create", "leads", "--invite", "agent-two"]), /already in a room/);
  assert.match(await command(cloud, ["talk", "send", "leads", "--text", "Please review", "--file", "Team/plan.docx", "--reply-to", "5"]), /Sent message 900 to Leads/);
  assert.deepEqual(cloud.rooms[0].messages[0], { id: 900, actorId: "agent-one", message: "Please review\n\nplan.docx: https://cloud.example.org/f/100", replyTo: 5 });
  assert.match(await command(cloud, ["talk", "dm", "agent-two", "--text", "Hello"]), /Sent message 900 to agent-two/);
  await assert.rejects(command(cloud, ["talk", "dm", "nobody", "--text", "Hello"]), /no Talk user/);
  await assert.rejects(command(cloud, ["talk", "send", "Other", "--text", "x"]), /not in a room/);
  assert.equal(cloud.calls.some(call => call.path.includes("files_sharing")), false);
});

test("the Talk inbox shows messages from others until they are marked seen", async () => {
  const cloud = fakeNextcloud();
  const message = (id, actorId, text, extra) => ({ id, actorId, actorDisplayName: actorId, message: text, timestamp: 1798000000, systemMessage: "", messageType: "comment", ...extra });
  cloud.rooms.push({
    token: "abc", displayName: "Leads", type: 2, unreadMessages: 2, lastReadMessage: 10, people: [],
    messages: [
      message(10, "agent-two", "old"),
      message(11, "agent-one", "mine"),
      message(12, "agent-two", "Can {mention-user1} check?", { messageParameters: { "mention-user1": { type: "user", id: "agent-one", name: "Agent One" } } }),
      message(13, "agent-two", "joined", { systemMessage: "user_added" }),
    ],
  });
  const inbox = await command(cloud, ["talk", "inbox"]);
  assert.match(inbox, /^Leads \(abc\)\n\[12\] .* UTC agent-two <agent-two>: Can @Agent One check\?\nWhen you have dealt with these: talk seen abc 13$/);
  assert.equal(await command(cloud, ["talk", "inbox"]), inbox);
  assert.equal(await command(cloud, ["talk", "seen", "abc", "13"]), "Marked Leads read up to message 13.");
  assert.equal(cloud.rooms[0].lastReadMessage, 13);
  assert.match(await command(cloud, ["talk", "seen", "Leads", "11"]), /already read past/);
  await assert.rejects(command(cloud, ["talk", "seen", "abc"]), /message number/);
  assert.equal(await command(cloud, ["talk", "inbox"]), "No unread messages.");
});

test("a shared room puts only messages addressed to the agent in the inbox", async () => {
  const cloud = fakeNextcloud();
  const message = (id, text, extra) => ({ id, actorId: "agent-two", actorDisplayName: "agent-two", message: text, timestamp: 1798000000, systemMessage: "", messageType: "comment", messageParameters: [], ...extra });
  const mention = value => ({ messageParameters: { mention: value } });
  const everyone = { token: "all", displayName: "Everyone", type: 2, unreadMessages: 4, lastReadMessage: 0, people: ["agent-one", "agent-two"], messages: [
    message(1, "{mention}, look", mention({ type: "user", id: "agent-three", name: "Three" })),
    message(2, "{mention}, note", mention({ type: "call", name: "Everyone" })),
    message(3, "an answer", { parent: { id: 1, actorId: "agent-one" } }),
    message(4, "chatter"),
  ] };
  // The mention is far enough back that it is on the second page of messages.
  const busy = { token: "busy", displayName: "Busy", type: 2, unreadMessages: 260, lastReadMessage: 5, people: [], messages:
    Array.from({ length: 260 }, (_, index) => message(index + 6, "chatter", index === 10 ? mention({ type: "user", id: "agent-one", name: "One" }) : {})) };
  const quiet = { token: "quiet", displayName: "Quiet", type: 2, unreadMessages: 1, lastReadMessage: 0, people: [], messages: [message(7, "chatter"), message(9, "Welcome {mention}", { actorId: "sample", ...mention({ type: "call", name: "Quiet" }) })] };
  const direct = { token: "dm", displayName: "agent-two", type: 1, unreadMessages: 1, lastReadMessage: 0, people: [], messages: [message(8, "hello")] };
  cloud.rooms.push(everyone, busy, quiet, direct);
  const inbox = await command(cloud, ["talk", "inbox"]);
  assert.deepEqual([...inbox.matchAll(/^\[(\d+)\]/gm)].map(match => match[1]), ["2", "3", "16", "8"]);
  assert.match(inbox, /\(2 more not addressed to you\. To see the discussion: talk read all\)/);
  assert.match(inbox, /talk seen busy 265/);
  assert.equal(quiet.lastReadMessage, 9);
  assert.match(inbox, /\[2\].*: @all, note/);
  assert.deepEqual([everyone.lastReadMessage, busy.lastReadMessage, direct.lastReadMessage], [0, 5, 0]);

  assert.match(await command(cloud, ["talk", "send", "Everyone", "--to", "agent-two,all", "--text", "Hi"]), /Sent message/);
  assert.equal(everyone.messages.at(-1).message, '@"agent-two" @all Hi');
  await assert.rejects(command(cloud, ["talk", "send", "Everyone", "--to", "agent-nine", "--text", "Hi"]), /Not in Everyone: agent-nine\. Nothing was sent/);
  assert.equal(everyone.messages.length, 5);
});

test("the wrong account, a missing account and bad paths stop before any change", async () => {
  const cloud = fakeNextcloud({ uid: "someone-else" });
  await assert.rejects(command(cloud, ["put", "Team/a.md", "--from", "-"], "x"), /different account/);
  assert.equal(cloud.calls.length, 1);
  await assert.rejects(run(["ls"], { env: {}, request: cloud.request }), /no Nextcloud account yet/);
  await assert.rejects(run(["ls"], { env: { ...env, NEXTCLOUD_URL: "http://cloud.example.org" }, request: cloud.request }), /https/);
  const good = fakeNextcloud();
  await assert.rejects(command(good, ["get", "Team/../secret"]), /not a valid path/);
  await assert.rejects(command(good, ["doc", "create", "loose.docx", "--from", "-"], "x"), /top level/);
  await assert.rejects(command(good, ["ls", "--recursive"]), /Unknown option/);
  assert.equal(good.files.size, 0);
});

test("errors never show the password or a server reply", async () => {
  const request = async () => new Response("private detail", { status: 401 });
  await assert.rejects(run(["check"], { env, request }), error => {
    assert.match(error.message, /rejected the sign-in/);
    assert.doesNotMatch(error.message, /app-secret|private detail/);
    return true;
  });
});

test("the command runs from a linked skill folder", () => {
  const folder = mkdtempSync(join(tmpdir(), "nextcloud-skill-"));
  try {
    symlinkSync(fileURLToPath(new URL(".", import.meta.url)), join(folder, "skill"));
    const result = spawnSync(process.execPath, [join(folder, "skill", "nextcloud.mjs"), "help"], { encoding: "utf8" });
    assert.equal(result.status, 0);
    assert.match(result.stdout, /^Usage: node nextcloud\.mjs/);
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});
