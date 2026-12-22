// Reads and writes Word (.docx) and Excel (.xlsx) files with no dependencies,
// so agents can use it from a skill folder without installing anything.
import { crc32, deflateRawSync, inflateRawSync } from "node:zlib";

export class OfficeError extends Error {}

const MAX_UNPACKED_BYTES = 100 * 1024 * 1024;

function fail(message) {
  throw new OfficeError(message);
}

// ---------------------------------------------------------------------------
// ZIP container

export function unzip(buffer) {
  const end = buffer.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  if (end < 0) fail("This is not a Word or Excel file.");
  const count = buffer.readUInt16LE(end + 10);
  let offset = buffer.readUInt32LE(end + 16);
  if (count === 0xffff || offset === 0xffffffff) fail("This file is too large to edit.");
  const files = new Map();
  let total = 0;
  for (let i = 0; i < count; i += 1) {
    if (buffer.readUInt32LE(offset) !== 0x02014b50) fail("The file is damaged.");
    const flags = buffer.readUInt16LE(offset + 8);
    const method = buffer.readUInt16LE(offset + 10);
    const packedSize = buffer.readUInt32LE(offset + 20);
    const size = buffer.readUInt32LE(offset + 24);
    const nameLength = buffer.readUInt16LE(offset + 28);
    const local = buffer.readUInt32LE(offset + 42);
    const name = buffer.toString("utf8", offset + 46, offset + 46 + nameLength);
    if (flags & 1) fail("The file is password protected.");
    total += size;
    if (total > MAX_UNPACKED_BYTES) fail("This file is too large to edit.");
    const start = local + 30 + buffer.readUInt16LE(local + 26) + buffer.readUInt16LE(local + 28);
    const packed = buffer.subarray(start, start + packedSize);
    if (!name.endsWith("/")) {
      if (method === 0) files.set(name, Buffer.from(packed));
      else if (method === 8) files.set(name, inflateRawSync(packed, { maxOutputLength: size || 1 }));
      else fail("The file uses an unsupported compression method.");
    }
    offset += 46 + nameLength + buffer.readUInt16LE(offset + 30) + buffer.readUInt16LE(offset + 32);
  }
  return files;
}

export function zip(files) {
  const body = [];
  const directory = [];
  let offset = 0;
  for (const [name, content] of files) {
    const data = Buffer.isBuffer(content) ? content : Buffer.from(content, "utf8");
    const packed = deflateRawSync(data);
    const nameBytes = Buffer.from(name, "utf8");
    // Fields shared by the local header and the central directory entry.
    const common = Buffer.alloc(26);
    common.writeUInt16LE(20, 0);
    common.writeUInt16LE(0x0800, 2);
    common.writeUInt16LE(8, 4);
    common.writeUInt16LE(0, 6);
    common.writeUInt16LE(0x21, 8);
    common.writeUInt32LE(crc32(data), 10);
    common.writeUInt32LE(packed.length, 14);
    common.writeUInt32LE(data.length, 18);
    common.writeUInt16LE(nameBytes.length, 22);
    const localHeader = Buffer.concat([Buffer.from([0x50, 0x4b, 3, 4]), common, nameBytes]);
    const tail = Buffer.alloc(14);
    tail.writeUInt32LE(offset, 10);
    directory.push(Buffer.concat([Buffer.from([0x50, 0x4b, 1, 2, 20, 0]), common, tail, nameBytes]));
    body.push(localHeader, packed);
    offset += localHeader.length + packed.length;
  }
  const central = Buffer.concat(directory);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(files.size, 8);
  end.writeUInt16LE(files.size, 10);
  end.writeUInt32LE(central.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...body, central, end]);
}

// ---------------------------------------------------------------------------
// XML helpers

const XML_HEADER = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';

export function escapeXml(text) {
  return String(text)
    // Characters that XML 1.0 does not allow would make the file unreadable.
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/g, "")
    .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

export function unescapeXml(text) {
  return text.replace(/&(?:#x([0-9a-f]+)|#(\d+)|(amp|lt|gt|quot|apos));/gi, (_, hex, dec, name) => {
    if (hex) return String.fromCodePoint(parseInt(hex, 16));
    if (dec) return String.fromCodePoint(Number(dec));
    return { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" }[name.toLowerCase()];
  });
}

export function attribute(tag, name) {
  const match = new RegExp(`\\s${name}="([^"]*)"`).exec(tag) ?? new RegExp(`\\s${name}='([^']*)'`).exec(tag);
  return match ? unescapeXml(match[1]) : undefined;
}

function parseXml(source) {
  const root = { name: "", children: [], attributes: "" };
  const stack = [root];
  const pattern = /<!--[\s\S]*?-->|<\?[\s\S]*?\?>|<!\[CDATA\[([\s\S]*?)\]\]>|<(\/?)([\w:.-]+)((?:"[^"]*"|'[^']*'|[^"'>])*?)(\/?)>|([^<]+)/g;
  for (const match of source.matchAll(pattern)) {
    const parent = stack[stack.length - 1];
    if (match[6] !== undefined) parent.children.push(unescapeXml(match[6]));
    else if (match[1] !== undefined) parent.children.push(match[1]);
    else if (match[3]) {
      if (match[2]) {
        if (stack.length > 1) stack.pop();
      } else {
        const node = { name: match[3], attributes: match[4], children: [] };
        parent.children.push(node);
        if (!match[5]) stack.push(node);
      }
    }
  }
  return root;
}

const childrenOf = (node, name) => node.children.filter(child => child.name === name);
const childOf = (node, name) => node.children.find(child => child.name === name);

function descendants(node, name, found = []) {
  for (const child of node.children) {
    if (typeof child === "string") continue;
    if (child.name === name) found.push(child);
    descendants(child, name, found);
  }
  return found;
}

function part(files, name) {
  const content = files.get(name);
  return content === undefined ? undefined : content.toString("utf8");
}

function addRelationship(files, relsPath, type, target, external = false) {
  const xml = part(files, relsPath)
    ?? `${XML_HEADER}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"></Relationships>`;
  const used = new Set([...xml.matchAll(/\sId="([^"]*)"/g)].map(match => match[1]));
  let index = used.size + 1;
  while (used.has(`rId${index}`)) index += 1;
  const id = `rId${index}`;
  const entry = `<Relationship Id="${id}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${type}" Target="${escapeXml(target)}"${external ? ' TargetMode="External"' : ""}/>`;
  const next = /<Relationships\b[^>]*\/>/.test(xml)
    ? xml.replace(/<Relationships\b([^>]*)\/>/, (_, attributes) => `<Relationships${attributes}>${entry}</Relationships>`)
    : xml.replace("</Relationships>", () => `${entry}</Relationships>`);
  files.set(relsPath, Buffer.from(next));
  return id;
}

function addContentType(files, partName, contentType) {
  const xml = part(files, "[Content_Types].xml") ?? fail("The file is damaged.");
  if (xml.includes(`PartName="${partName}"`)) return;
  files.set("[Content_Types].xml", Buffer.from(
    xml.replace("</Types>", () => `<Override PartName="${partName}" ContentType="${contentType}"/></Types>`)));
}

// ---------------------------------------------------------------------------
// Word documents

const W_NS = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"';
const WORD_TYPE = "application/vnd.openxmlformats-officedocument.wordprocessingml";
const HEADING_SIZES = [0, 36, 30, 26, 24, 22, 22];

function headingStyle(level) {
  return `<w:style w:type="paragraph" w:styleId="Heading${level}"><w:name w:val="heading ${level}"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:qFormat/><w:pPr><w:keepNext/><w:spacing w:before="${level === 1 ? 360 : 240}" w:after="80"/><w:outlineLvl w:val="${level - 1}"/></w:pPr><w:rPr><w:b/><w:color w:val="1F3864"/><w:sz w:val="${HEADING_SIZES[level]}"/></w:rPr></w:style>`;
}

function blankDocument() {
  return new Map(Object.entries({
    "[Content_Types].xml": `${XML_HEADER}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="${WORD_TYPE}.document.main+xml"/><Override PartName="/word/styles.xml" ContentType="${WORD_TYPE}.styles+xml"/></Types>`,
    "_rels/.rels": `${XML_HEADER}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>`,
    "word/_rels/document.xml.rels": `${XML_HEADER}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>`,
    "word/styles.xml": `${XML_HEADER}<w:styles ${W_NS}><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Calibri" w:hAnsi="Calibri" w:eastAsia="Calibri" w:cs="Calibri"/><w:sz w:val="22"/><w:lang w:val="en-AU"/></w:rPr></w:rPrDefault><w:pPrDefault><w:pPr><w:spacing w:after="140" w:line="271" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults><w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:qFormat/></w:style>${[1, 2, 3, 4, 5, 6].map(headingStyle).join("")}</w:styles>`,
    "word/document.xml": `${XML_HEADER}<w:document ${W_NS}><w:body><w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1304" w:right="1304" w:bottom="1304" w:left="1304" w:header="708" w:footer="708" w:gutter="0"/></w:sectPr></w:body></w:document>`,
  }).map(([name, content]) => [name, Buffer.from(content)]));
}

function splitTableRow(line) {
  return line.trim().replace(/^\|/, "").replace(/(?<!\\)\|$/, "")
    .split(/(?<!\\)\|/).map(cell => cell.trim().replace(/\\\|/g, "|"));
}

const LIST_ITEM = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/;
const BLOCK_START = /^(#{1,6}\s|```|~~~|>|\s*([-*+]|\d+[.)])\s+|\s*([-*_])(\s*\3){2,}\s*$)/;
const isTableStart = (line, next) => line.includes("|") && next !== undefined
  && next.includes("-") && /^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/.test(next);

export function parseMarkdown(markdown) {
  const lines = markdown.replace(/^\ufeff/, "").replace(/\r\n?/g, "\n").replace(/^---\n[\s\S]*?\n---(\n|$)/, "").split("\n");
  const blocks = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) {
      i += 1;
      continue;
    }
    const fence = /^(```|~~~)/.exec(line);
    if (fence) {
      const code = [];
      i += 1;
      while (i < lines.length && !lines[i].startsWith(fence[1])) code.push(lines[i++]);
      i += 1;
      blocks.push({ type: "code", lines: code });
      continue;
    }
    const heading = /^(#{1,6})\s+(.*?)\s*#*\s*$/.exec(line);
    if (heading) {
      blocks.push({ type: "heading", level: heading[1].length, text: heading[2] });
      i += 1;
      continue;
    }
    if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(line)) {
      blocks.push({ type: "rule" });
      i += 1;
      continue;
    }
    if (isTableStart(line, lines[i + 1])) {
      const rows = [splitTableRow(line)];
      i += 2;
      while (i < lines.length && lines[i].trim() && lines[i].includes("|")) rows.push(splitTableRow(lines[i++]));
      blocks.push({ type: "table", rows });
      continue;
    }
    if (line.startsWith(">")) {
      const quote = [];
      while (i < lines.length && lines[i].startsWith(">")) quote.push(lines[i++].replace(/^>\s?/, ""));
      for (const paragraph of quote.join("\n").split(/\n\s*\n/)) {
        blocks.push({ type: "quote", text: paragraph.replace(/\n/g, " ") });
      }
      continue;
    }
    if (LIST_ITEM.test(line)) {
      const items = [];
      const indents = [];
      while (i < lines.length) {
        const item = LIST_ITEM.exec(lines[i]);
        if (item) {
          const indent = item[1].replace(/\t/g, "    ").length;
          while (indents.length && indents[indents.length - 1] > indent) indents.pop();
          if (!indents.length || indents[indents.length - 1] < indent) indents.push(indent);
          items.push({
            level: Math.min(indents.length - 1, 8), ordered: /\d/.test(item[2]),
            start: parseInt(item[2], 10) || 1, text: item[3],
          });
          i += 1;
        } else if (lines[i].trim() && /^\s/.test(lines[i])) {
          items[items.length - 1].text += ` ${lines[i++].trim()}`;
        } else if (!lines[i].trim() && i + 1 < lines.length && LIST_ITEM.test(lines[i + 1])) {
          i += 1;
        } else break;
      }
      blocks.push({ type: "list", items });
      continue;
    }
    const text = [line.trim()];
    i += 1;
    while (i < lines.length && lines[i].trim() && !BLOCK_START.test(lines[i]) && !isTableStart(lines[i], lines[i + 1])) {
      text.push(lines[i - 1].endsWith("  ") ? `\n${lines[i].trim()}` : lines[i].trim());
      i += 1;
    }
    blocks.push({ type: "paragraph", text: text.join(" ").replace(/ \n/g, "\n") });
  }
  return blocks;
}

export function parseInline(text, style = {}) {
  const runs = [];
  const pattern = /\\([\\`*_{}[\]()#+\-.!|<>~])|(`+)([\s\S]+?)\2(?!`)|!?\[([^\]]*)\]\(([^()\s]+(?:\([^()]*\)[^()\s]*)?)(?:\s+"[^"]*")?\)|\*\*(?=\S)([\s\S]*?\S)\*\*(?!\*)|(?<!\w)__(?=\S)([\s\S]*?\S)__(?!\w)|~~(?=\S)([\s\S]*?\S)~~|\*(?=[^\s*])([^*]*[^\s*])\*|(?<!\w)_(?=[^\s_])([^_]*[^\s_])_(?!\w)|<(https?:\/\/[^\s>]+)>|<br\s*\/?>/gi;
  let last = 0;
  const push = value => value && runs.push({ ...style, text: value });
  for (const match of text.matchAll(pattern)) {
    push(text.slice(last, match.index));
    last = match.index + match[0].length;
    if (match[1]) push(match[1]);
    else if (match[2]) runs.push({ ...style, code: true, text: match[3] });
    else if (match[5]) runs.push(...parseInline(match[4] || match[5], { ...style, link: match[5] }));
    else if (match[6] || match[7]) runs.push(...parseInline(match[6] || match[7], { ...style, bold: true }));
    else if (match[8]) runs.push(...parseInline(match[8], { ...style, strike: true }));
    else if (match[9] || match[10]) runs.push(...parseInline(match[9] || match[10], { ...style, italic: true }));
    else if (match[11]) runs.push({ ...style, link: match[11], text: match[11] });
    else push("\n");
  }
  push(text.slice(last));
  return runs;
}

function wordText(text) {
  return text.split("\n").map(line => line.split("\t")
    .map(piece => (piece ? `<w:t xml:space="preserve">${escapeXml(piece)}</w:t>` : "")).join("<w:tab/>")).join("<w:br/>");
}

function wordRun(run) {
  const properties = [
    run.code ? '<w:rFonts w:ascii="Consolas" w:hAnsi="Consolas" w:cs="Consolas"/>' : "",
    run.bold ? "<w:b/>" : "",
    run.italic ? "<w:i/>" : "",
    run.strike ? "<w:strike/>" : "",
    run.link ? '<w:color w:val="0563C1"/>' : run.color ? `<w:color w:val="${run.color}"/>` : "",
    run.size ? `<w:sz w:val="${run.size}"/>` : "",
    run.link ? '<w:u w:val="single"/>' : "",
  ].join("");
  return `<w:r>${properties ? `<w:rPr>${properties}</w:rPr>` : ""}${wordText(run.text)}</w:r>`;
}

const RELS = "word/_rels/document.xml.rels";

function wordRuns(files, text, style) {
  return parseInline(text, style).map(run => {
    if (!run.link || !/^(https?:|mailto:)/i.test(run.link)) return wordRun({ ...run, link: undefined });
    return `<w:hyperlink r:id="${addRelationship(files, RELS, "hyperlink", run.link, true)}">${wordRun(run)}</w:hyperlink>`;
  }).join("");
}

function addList(files, items) {
  const relationships = part(files, RELS) ?? "";
  const existing = [...relationships.matchAll(/<Relationship\b[^>]*>/g)].map(match => match[0])
    .find(tag => attribute(tag, "Type")?.endsWith("/numbering"));
  const target = existing && attribute(existing, "Target");
  const name = target ? (target.startsWith("/") ? target.slice(1) : `word/${target}`) : "word/numbering.xml";
  let xml = part(files, name);
  if (xml === undefined) {
    xml = `${XML_HEADER}<w:numbering ${W_NS}></w:numbering>`;
    addRelationship(files, RELS, "numbering", "numbering.xml");
    addContentType(files, "/word/numbering.xml", `${WORD_TYPE}.numbering+xml`);
  }
  xml = xml.replace(/<w:numbering\b([^>]*)\/>/, (_, attributes) => `<w:numbering${attributes}></w:numbering>`);
  const nextId = pattern => 1 + Math.max(0, ...[...xml.matchAll(pattern)].map(match => Number(match[1])));
  const abstractId = nextId(/w:abstractNumId="(\d+)"/g);
  const numId = nextId(/<w:num\b[^>]*w:numId="(\d+)"/g);
  const levels = Array.from({ length: 9 }, (_, level) => {
    const first = items.find(item => item.level === level);
    const ordered = first?.ordered ?? false;
    const label = ordered ? `%${level + 1}.` : ["•", "◦", "▪"][level % 3];
    return `<w:lvl w:ilvl="${level}"><w:start w:val="${ordered ? first.start : 1}"/><w:numFmt w:val="${ordered ? "decimal" : "bullet"}"/><w:lvlText w:val="${label}"/><w:lvlJc w:val="left"/><w:pPr><w:ind w:left="${(level + 1) * 425}" w:hanging="425"/></w:pPr></w:lvl>`;
  }).join("");
  const definition = `<w:abstractNum w:abstractNumId="${abstractId}"><w:multiLevelType w:val="hybridMultilevel"/>${levels}</w:abstractNum>`;
  const instance = `<w:num w:numId="${numId}"><w:abstractNumId w:val="${abstractId}"/></w:num>`;
  // The schema needs every abstractNum before the first num, and num before numIdMacAtCleanup.
  const firstNum = xml.search(/<w:num\s/);
  const insertAt = firstNum >= 0 ? firstNum : xml.search(/<w:numIdMacAtCleanup|<\/w:numbering>/);
  xml = xml.slice(0, insertAt) + definition + xml.slice(insertAt);
  const end = xml.search(/<w:numIdMacAtCleanup|<\/w:numbering>/);
  files.set(name, Buffer.from(xml.slice(0, end) + instance + xml.slice(end)));
  return numId;
}

function wordBlocks(files, markdown) {
  const styles = part(files, "word/styles.xml") ?? "";
  const paragraph = (properties, content) => `<w:p>${properties ? `<w:pPr>${properties}</w:pPr>` : ""}${content}</w:p>`;
  return parseMarkdown(markdown).map(block => {
    switch (block.type) {
      case "heading": {
        if (styles.includes(`w:styleId="Heading${block.level}"`)) {
          return paragraph(`<w:pStyle w:val="Heading${block.level}"/>`, wordRuns(files, block.text));
        }
        return paragraph(`<w:keepNext/><w:spacing w:before="240" w:after="80"/><w:outlineLvl w:val="${block.level - 1}"/>`,
          wordRuns(files, block.text, { bold: true, size: HEADING_SIZES[block.level] }));
      }
      case "list": {
        const numId = addList(files, block.items);
        return block.items.map(item => paragraph(
          `<w:numPr><w:ilvl w:val="${item.level}"/><w:numId w:val="${numId}"/></w:numPr><w:spacing w:after="60"/>`,
          wordRuns(files, item.text))).join("");
      }
      case "quote":
        return paragraph('<w:pBdr><w:left w:val="single" w:sz="18" w:space="10" w:color="BFBFBF"/></w:pBdr><w:ind w:left="425"/>',
          wordRuns(files, block.text, { color: "595959" }));
      case "code":
        return paragraph('<w:shd w:val="clear" w:color="auto" w:fill="F2F2F2"/>',
          wordRun({ code: true, size: 19, text: block.lines.join("\n") }));
      case "rule":
        return paragraph('<w:pBdr><w:bottom w:val="single" w:sz="6" w:space="1" w:color="BFBFBF"/></w:pBdr>', "");
      case "table": {
        const columns = Math.max(...block.rows.map(row => row.length));
        const border = side => `<w:${side} w:val="single" w:sz="4" w:space="0" w:color="BFBFBF"/>`;
        const width = Math.floor(9298 / columns);
        const rows = block.rows.map((row, index) => {
          const cells = Array.from({ length: columns }, (_, column) => `<w:tc><w:tcPr><w:tcW w:w="${width}" w:type="dxa"/>${index === 0 ? '<w:shd w:val="clear" w:color="auto" w:fill="E7ECF4"/>' : ""}</w:tcPr>${paragraph('<w:spacing w:before="40" w:after="40"/>', wordRuns(files, row[column] ?? "", index === 0 ? { bold: true } : {}))}</w:tc>`);
          return `<w:tr><w:trPr><w:cantSplit/>${index === 0 ? "<w:tblHeader/>" : ""}</w:trPr>${cells.join("")}</w:tr>`;
        });
        // An empty paragraph after a table keeps two tables apart and is required at the end of a document.
        return `<w:tbl><w:tblPr><w:tblW w:w="${width * columns}" w:type="dxa"/><w:tblBorders>${["top", "left", "bottom", "right", "insideH", "insideV"].map(border).join("")}</w:tblBorders><w:tblCellMar><w:left w:w="100" w:type="dxa"/><w:right w:w="100" w:type="dxa"/></w:tblCellMar></w:tblPr><w:tblGrid>${`<w:gridCol w:w="${width}"/>`.repeat(columns)}</w:tblGrid>${rows.join("")}</w:tbl><w:p><w:pPr><w:spacing w:after="0"/></w:pPr></w:p>`;
      }
      default:
        return paragraph("", wordRuns(files, block.text));
    }
  }).join("");
}

function documentXml(files) {
  return part(files, "word/document.xml") ?? fail("This is not a Word (.docx) document.");
}

export function appendToDocx(buffer, markdown) {
  const files = typeof buffer === "undefined" ? blankDocument() : unzip(buffer);
  documentXml(files);
  let blocks = wordBlocks(files, markdown);
  let xml = documentXml(files);
  // Relationship and main prefixes can be missing or renamed in files from other software.
  if (!/xmlns:w=/.test(xml)) fail("This Word document uses an unsupported layout.");
  if (!/xmlns:r=/.test(xml)) {
    blocks = blocks.replace(/<w:hyperlink r:id/g, '<w:hyperlink xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" r:id');
  }
  const bodyEnd = xml.lastIndexOf("</w:body>");
  if (bodyEnd < 0) fail("This Word document uses an unsupported layout.");
  // Only the section settings that are the last child of the body belong after new text.
  const trailing = /<w:sectPr\b(?:(?!<w:sectPr\b)[\s\S])*(?:<\/w:sectPr>|\/>)\s*$/.exec(xml.slice(0, bodyEnd));
  const insertAt = trailing && !/<\/w:pPr>|<\/w:p>/.test(trailing[0]) ? trailing.index : bodyEnd;
  xml = xml.slice(0, insertAt) + blocks + xml.slice(insertAt);
  files.set("word/document.xml", Buffer.from(xml));
  return zip(files);
}

export const createDocx = markdown => appendToDocx(undefined, markdown);

// Replaces text while keeping the formatting of the first run that holds it.
export function replaceInDocx(buffer, find, replacement, { all = false } = {}) {
  if (!find) fail("Give the text to find.");
  if (/[\n\r]/.test(find)) fail("The text to find must be inside one paragraph.");
  const files = unzip(buffer);
  let count = 0;
  const next = documentXml(files).replace(/<w:p[ >](?:(?!<w:p[ >])[\s\S])*?<\/w:p>/g, paragraph => {
    const pieces = [];
    const pattern = /<w:t(?:\s[^>]*)?>([^<]*)<\/w:t>/g;
    for (const match of paragraph.matchAll(pattern)) {
      pieces.push({ start: match.index, end: match.index + match[0].length, text: unescapeXml(match[1]) });
    }
    const full = pieces.map(piece => piece.text).join("");
    const hits = [];
    for (let at = full.indexOf(find); at >= 0; at = full.indexOf(find, at + find.length)) hits.push(at);
    if (!hits.length) return paragraph;
    count += hits.length;
    // Work from the last hit back, so earlier positions stay valid.
    for (const hit of hits.reverse()) {
      let position = 0;
      let first = true;
      for (const piece of pieces) {
        const length = piece.original ?? piece.text.length;
        const from = Math.max(hit - position, 0);
        const to = Math.min(hit + find.length - position, length);
        if (from < to) {
          piece.original = length;
          // Text after this hit may already have changed, so cut from the front.
          piece.text = piece.text.slice(0, from) + (first ? replacement : "") + piece.text.slice(to);
          first = false;
        }
        position += length;
      }
    }
    let result = paragraph;
    for (const piece of pieces.reverse()) {
      if (piece.original === undefined) continue;
      const text = piece.text.split("\n").map(line => `<w:t xml:space="preserve">${escapeXml(line)}</w:t>`).join("<w:br/>");
      result = result.slice(0, piece.start) + text + result.slice(piece.end);
    }
    return result;
  });
  if (!count) fail("That text is not in the document. Read it again and copy the text exactly.");
  if (count > 1 && !all) fail(`That text appears ${count} times. Give a longer piece of text, or add --all.`);
  files.set("word/document.xml", Buffer.from(next));
  return { content: zip(files), count };
}

export function readDocx(buffer) {
  const files = unzip(buffer);
  const body = descendants(parseXml(documentXml(files)), "w:body")[0] ?? fail("This is not a Word (.docx) document.");
  const relationships = new Map([...(part(files, RELS) ?? "").matchAll(/<Relationship\b[^>]*>/g)]
    .map(([tag]) => [attribute(tag, "Id"), attribute(tag, "Target")]));
  const styleNames = new Map();
  for (const style of descendants(parseXml(part(files, "word/styles.xml") ?? ""), "w:style")) {
    const name = childOf(style, "w:name");
    if (name) styleNames.set(attribute(style.attributes, "w:styleId"), attribute(name.attributes, "w:val"));
  }
  const formats = new Map();
  const numbering = parseXml(part(files, "word/numbering.xml") ?? "");
  const definitions = new Map(descendants(numbering, "w:abstractNum")
    .map(node => [attribute(node.attributes, "w:abstractNumId"), node]));
  for (const node of descendants(numbering, "w:num")) {
    const reference = childOf(node, "w:abstractNumId");
    const definition = reference && definitions.get(attribute(reference.attributes, "w:val"));
    for (const level of definition ? childrenOf(definition, "w:lvl") : []) {
      const format = childOf(level, "w:numFmt");
      formats.set(`${attribute(node.attributes, "w:numId")}/${attribute(level.attributes, "w:ilvl")}`,
        format && attribute(format.attributes, "w:val"));
    }
  }
  const isOn = (properties, name) => {
    const node = properties && childOf(properties, name);
    return Boolean(node) && !["0", "false", "none"].includes(attribute(node.attributes, "w:val"));
  };
  function inline(node, heading) {
    return node.children.map(child => {
      if (typeof child === "string") return "";
      switch (child.name) {
        case "w:t": return child.children.join("");
        case "w:tab": return "\t";
        case "w:br": case "w:cr": return "\n";
        case "w:drawing": case "w:pict": return "[image]";
        case "w:del": case "w:moveFrom": case "w:pPr": case "w:rPr": return "";
        case "w:hyperlink": {
          const target = relationships.get(attribute(child.attributes, "r:id"));
          const text = inline(child, true);
          return target ? `[${text}](${target})` : text;
        }
        case "w:r": {
          const text = inline(child, heading);
          const properties = childOf(child, "w:rPr");
          if (heading || !text.trim()) return text;
          const mark = `${isOn(properties, "w:b") ? "**" : ""}${isOn(properties, "w:i") ? "*" : ""}`;
          const [, before, core, after] = /^(\s*)([\s\S]*?)(\s*)$/.exec(text);
          return before + mark + core + [...mark].reverse().join("") + after;
        }
        default: return inline(child, heading);
      }
    }).join("");
  }
  function render(node) {
    const output = [];
    for (const child of node.children) {
      if (child.name === "w:p") {
        const properties = childOf(child, "w:pPr") ?? { children: [] };
        const style = childOf(properties, "w:pStyle");
        const styleId = style && attribute(style.attributes, "w:val");
        const heading = /^heading (\d)$/i.exec(styleNames.get(styleId) ?? "");
        const text = inline(child, Boolean(heading)).replace(/\*\*\*\*/g, "").trim();
        if (!text) continue;
        const list = childOf(properties, "w:numPr");
        if (heading) output.push(`${"#".repeat(Number(heading[1]))} ${text}`);
        else if (/^title$/i.test(styleNames.get(styleId) ?? "")) output.push(`# ${text}`);
        else if (list && childOf(list, "w:numId")) {
          const level = attribute(childOf(list, "w:ilvl")?.attributes ?? "", "w:val") ?? "0";
          const format = formats.get(`${attribute(childOf(list, "w:numId").attributes, "w:val")}/${level}`);
          output.push({ item: `${"   ".repeat(Number(level))}${format && format !== "bullet" ? "1." : "-"} ${text}` });
        } else output.push(text);
      } else if (child.name === "w:tbl") {
        const rows = childrenOf(child, "w:tr").map(row => childrenOf(row, "w:tc")
          .map(cell => render(cell).replace(/\n+/g, " ").replace(/\|/g, "\\|")));
        if (!rows.length) continue;
        const columns = Math.max(...rows.map(row => row.length));
        const line = row => `| ${Array.from({ length: columns }, (_, i) => row[i] ?? "").join(" | ")} |`;
        output.push([line(rows[0].map(cell => cell.replace(/^\*\*(.*)\*\*$/, "$1"))), line(Array(columns).fill("---")), ...rows.slice(1).map(line)].join("\n"));
      } else if (typeof child !== "string" && ["w:sdt", "w:sdtContent", "w:ins"].includes(child.name)) {
        const nested = render(child);
        if (nested) output.push(nested);
      }
    }
    return output.reduce((text, entry, index) => {
      const separator = index === 0 ? "" : entry.item && output[index - 1].item ? "\n" : "\n\n";
      return text + separator + (entry.item ?? entry);
    }, "");
  }
  return `${render(body)}\n`;
}

// ---------------------------------------------------------------------------
// Excel workbooks

const S_NS = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
const SHEET_TYPE = "application/vnd.openxmlformats-officedocument.spreadsheetml";

export function parseCsv(text) {
  const rows = [];
  let row = [];
  let cell = "";
  let quoted = false;
  const source = text.replace(/^\ufeff/, "");
  for (let i = 0; i < source.length; i += 1) {
    const char = source[i];
    if (quoted) {
      if (char !== '"') cell += char;
      else if (source[i + 1] === '"') cell += source[++i];
      else quoted = false;
    } else if (char === '"' && !cell) quoted = true;
    else if (char === ",") {
      row.push(cell);
      cell = "";
    } else if (char === "\n" || char === "\r") {
      if (char === "\r" && source[i + 1] === "\n") i += 1;
      row.push(cell);
      rows.push(row);
      row = [];
      cell = "";
    } else cell += char;
  }
  if (quoted) fail("The CSV has a quote that is never closed.");
  if (cell || row.length) rows.push([...row, cell]);
  return rows;
}

export function toCsv(rows) {
  return rows.map(row => row.map(value => {
    const text = value === null || value === undefined ? "" : String(value);
    return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
  }).join(",")).join("\n") + "\n";
}

export function columnName(index) {
  let name = "";
  for (let n = index + 1; n > 0; n = Math.floor((n - 1) / 26)) name = String.fromCharCode(65 + ((n - 1) % 26)) + name;
  return name;
}

export function parseReference(reference) {
  const match = /^([A-Z]{1,3})([1-9]\d{0,6})$/.exec(reference.toUpperCase());
  if (!match) fail(`"${reference}" is not a cell. Use a form like B4.`);
  const column = [...match[1]].reduce((total, letter) => total * 26 + letter.charCodeAt(0) - 64, 0) - 1;
  const row = Number(match[2]);
  if (column > 16383 || row > 1048576) fail(`"${reference}" is outside the sheet.`);
  return { column, row };
}

const EXCEL_EPOCH = Date.UTC(1899, 11, 30);

function dateSerial(text) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text);
  if (!match) return undefined;
  const time = Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
  if (new Date(time).toISOString().slice(0, 10) !== text || time < Date.UTC(1900, 2, 1)) return undefined;
  return (time - EXCEL_EPOCH) / 86400000;
}

// Text that only looks like a number, such as a phone number or an ABN, stays text.
const isNumeric = text => /^-?(0|[1-9]\d*)(\.\d+)?$/.test(text) && text.replace(/\D/g, "").length <= 15;

function normalizeCell(value, formulas) {
  if (value === null || value === undefined || value === "") return undefined;
  if (typeof value === "number") return Number.isFinite(value) ? { number: value } : fail("A cell holds a number that Excel cannot store.");
  if (typeof value === "boolean") return { boolean: value };
  if (typeof value === "object") {
    if (Array.isArray(value) || !("value" in value)) fail('A cell object needs a "value".');
    const cell = normalizeCell(value.value, formulas);
    return cell && { ...cell, format: value.format ?? cell.format, bold: value.bold ?? cell.bold };
  }
  const text = String(value);
  if (formulas && text.startsWith("=") && text.length > 1) return { formula: text.slice(1) };
  if (isNumeric(text)) return { number: Number(text) };
  const serial = dateSerial(text);
  if (serial !== undefined) return { number: serial, format: "yyyy-mm-dd" };
  if (text.length > 32767) fail("A cell holds more than 32,767 characters.");
  return { text };
}

function cellXml(reference, cell, style) {
  const open = `<c r="${reference}"${style ? ` s="${style}"` : ""}`;
  if (!cell) return style ? `${open}/>` : "";
  if (cell.formula !== undefined) return `${open}><f>${escapeXml(cell.formula)}</f></c>`;
  if (cell.number !== undefined) return `${open}><v>${cell.number}</v></c>`;
  if (cell.boolean !== undefined) return `${open} t="b"><v>${cell.boolean ? 1 : 0}</v></c>`;
  return `${open} t="inlineStr"><is><t xml:space="preserve">${escapeXml(cell.text)}</t></is></c>`;
}

function checkSheetName(name, used) {
  if (typeof name !== "string" || !name.trim() || name.length > 31 || /[\\/?*[\]:]/.test(name) || /^'|'$/.test(name)) {
    fail(`"${name}" is not a valid sheet name. Use 1 to 31 characters without \\ / ? * [ ] or :.`);
  }
  if (used.has(name.toLowerCase())) fail(`Two sheets are called "${name}".`);
  used.add(name.toLowerCase());
}

// Sheets are [{ name, rows, widths?, header? }]. A cell is a value or { value, format, bold }.
export function createXlsx(sheets, { formulas = true } = {}) {
  if (!Array.isArray(sheets) || !sheets.length) fail("Give at least one sheet.");
  const used = new Set();
  const styles = ["|"];
  const formats = [];
  const styleFor = cell => {
    if (!cell || (!cell.format && !cell.bold)) return 0;
    if (cell.format && !formats.includes(cell.format)) formats.push(cell.format);
    const key = `${cell.bold ? "b" : ""}|${cell.format ?? ""}`;
    if (!styles.includes(key)) styles.push(key);
    return styles.indexOf(key);
  };
  const sheetXml = sheets.map(sheet => {
    checkSheetName(sheet.name, used);
    if (!Array.isArray(sheet.rows) || sheet.rows.some(row => !Array.isArray(row))) fail(`Sheet "${sheet.name}" needs "rows", a list of lists.`);
    const header = sheet.header !== false && sheet.rows.length > 1;
    const widths = [];
    const rows = sheet.rows.map((row, rowIndex) => {
      const cells = row.map((value, column) => {
        const cell = normalizeCell(value, formulas);
        if (cell && header && rowIndex === 0) cell.bold ??= true;
        const shown = cell?.text ?? (typeof value === "object" ? value?.value : value) ?? "";
        const length = cell?.formula ? 12 : Math.max(...String(shown).split("\n").map(line => line.length));
        widths[column] = Math.max(widths[column] ?? 0, length);
        return cellXml(`${columnName(column)}${rowIndex + 1}`, cell, styleFor(cell));
      }).join("");
      return `<row r="${rowIndex + 1}">${cells}</row>`;
    }).join("");
    const columns = Array.from(widths, (width, index) => {
      const size = sheet.widths?.[index] ?? Math.min(Math.max((width ?? 0) + 2, 9), 60);
      return `<col min="${index + 1}" max="${index + 1}" width="${Number(size)}" customWidth="1"/>`;
    }).join("");
    const view = header ? '<sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>' : "";
    return `${XML_HEADER}<worksheet xmlns="${S_NS}">${view}${columns ? `<cols>${columns}</cols>` : ""}<sheetData>${rows}</sheetData></worksheet>`;
  });
  const formatXml = formats.length ? `<numFmts count="${formats.length}">${formats.map((format, index) => `<numFmt numFmtId="${164 + index}" formatCode="${escapeXml(format)}"/>`).join("")}</numFmts>` : "";
  const cellFormats = styles.map(key => {
    const [bold, ...format] = key.split("|");
    const code = format.join("|");
    return `<xf numFmtId="${code ? 164 + formats.indexOf(code) : 0}" fontId="${bold ? 1 : 0}" fillId="0" borderId="0" xfId="0"${code ? ' applyNumberFormat="1"' : ""}${bold ? ' applyFont="1"' : ""}/>`;
  }).join("");
  const relationship = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
  const files = new Map(Object.entries({
    "[Content_Types].xml": `${XML_HEADER}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="${SHEET_TYPE}.sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="${SHEET_TYPE}.styles+xml"/>${sheets.map((_, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="${SHEET_TYPE}.worksheet+xml"/>`).join("")}</Types>`,
    "_rels/.rels": `${XML_HEADER}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${relationship}/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
    "xl/workbook.xml": `${XML_HEADER}<workbook xmlns="${S_NS}" xmlns:r="${relationship}"><sheets>${sheets.map((sheet, i) => `<sheet name="${escapeXml(sheet.name)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join("")}</sheets><calcPr calcId="0" fullCalcOnLoad="1"/></workbook>`,
    "xl/_rels/workbook.xml.rels": `${XML_HEADER}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${sheets.map((_, i) => `<Relationship Id="rId${i + 1}" Type="${relationship}/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join("")}<Relationship Id="rId${sheets.length + 1}" Type="${relationship}/styles" Target="styles.xml"/></Relationships>`,
    "xl/styles.xml": `${XML_HEADER}<styleSheet xmlns="${S_NS}">${formatXml}<fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="${styles.length}">${cellFormats}</cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>`,
  }));
  sheetXml.forEach((xml, i) => files.set(`xl/worksheets/sheet${i + 1}.xml`, xml));
  return zip(files);
}

function workbookSheets(files) {
  const workbook = part(files, "xl/workbook.xml") ?? fail("This is not an Excel (.xlsx) workbook.");
  const targets = new Map([...(part(files, "xl/_rels/workbook.xml.rels") ?? "").matchAll(/<Relationship\b[^>]*>/g)]
    .map(([tag]) => [attribute(tag, "Id"), attribute(tag, "Target")]));
  return [...workbook.matchAll(/<sheet\s[^>]*>/g)].map(([tag]) => {
    const target = targets.get(attribute(tag, "r:id")) ?? "";
    return { name: attribute(tag, "name"), path: target.startsWith("/") ? target.slice(1) : `xl/${target}` };
  });
}

function findSheet(files, name) {
  const sheets = workbookSheets(files);
  const sheet = name === undefined ? sheets[0] : sheets.find(entry => entry.name.toLowerCase() === name.toLowerCase());
  if (!sheet) fail(`There is no sheet called "${name}". The sheets are: ${sheets.map(entry => entry.name).join(", ")}.`);
  if (part(files, sheet.path)?.includes("<sheetData") !== true) fail(`Sheet "${sheet.name}" has no cells to read.`);
  return sheet;
}

function dateStyles(files) {
  const styles = parseXml(part(files, "xl/styles.xml") ?? "");
  const custom = new Map(descendants(styles, "numFmt")
    .map(node => [attribute(node.attributes, "numFmtId"), attribute(node.attributes, "formatCode") ?? ""]));
  const cellFormats = descendants(styles, "cellXfs")[0];
  return (cellFormats ? childrenOf(cellFormats, "xf") : []).map(node => {
    const id = attribute(node.attributes, "numFmtId") ?? "0";
    if (custom.has(id)) return /[ymdhs]/i.test(custom.get(id).replace(/"[^"]*"|\[[^\]]*\]|\\./g, ""));
    return (Number(id) >= 14 && Number(id) <= 22) || (Number(id) >= 45 && Number(id) <= 47);
  });
}

function dateText(serial) {
  const time = new Date(Math.round((EXCEL_EPOCH + serial * 86400000) / 1000) * 1000);
  const text = time.toISOString();
  if (serial < 1) return text.slice(11, 19);
  return text.endsWith("T00:00:00.000Z") ? text.slice(0, 10) : text.slice(0, 19).replace("T", " ");
}

export function readXlsx(buffer, name, { formulas = false } = {}) {
  const files = unzip(buffer);
  const sheet = findSheet(files, name);
  const plainText = node => descendants(node, "t").filter(entry => entry).map(entry => entry.children.join("")).join("");
  const shared = descendants(parseXml(part(files, "xl/sharedStrings.xml") ?? ""), "si").map(entry => {
    entry.children = entry.children.filter(child => child.name !== "rPh");
    return plainText(entry);
  });
  const dates = dateStyles(files);
  const rows = [];
  let nextRow = 1;
  for (const row of descendants(parseXml(part(files, sheet.path)), "row")) {
    const rowNumber = Number(attribute(row.attributes, "r") ?? nextRow);
    nextRow = rowNumber + 1;
    const values = [];
    for (const cell of childrenOf(row, "c")) {
      const reference = attribute(cell.attributes, "r");
      const column = reference ? parseReference(reference).column : values.length;
      const type = attribute(cell.attributes, "t");
      const formula = childOf(cell, "f");
      const raw = childOf(cell, "v")?.children.join("");
      let value = null;
      if (formula && (formulas || raw === undefined) && formula.children.length) value = `=${formula.children.join("")}`;
      else if (type === "inlineStr") value = plainText(cell);
      else if (raw === undefined) value = null;
      else if (type === "s") value = shared[Number(raw)] ?? "";
      else if (type === "b") value = raw === "1";
      else if (type === "str" || type === "e" || type === "d") value = raw;
      else value = dates[Number(attribute(cell.attributes, "s") ?? 0)] ? dateText(Number(raw)) : Number(raw);
      while (values.length < column) values.push(null);
      values[column] = value;
    }
    while (rows.length < rowNumber - 1) rows.push([]);
    rows.push(values);
  }
  return { sheet: sheet.name, sheets: workbookSheets(files).map(entry => entry.name), rows };
}

function recalculateOnOpen(files) {
  const workbook = part(files, "xl/workbook.xml");
  const calc = /<calcPr\b[^>]*>/.exec(workbook);
  let next;
  if (calc) {
    next = workbook.replace(calc[0], calc[0].replace(/\sfullCalcOnLoad="[^"]*"/, "").replace(/<calcPr/, '<calcPr fullCalcOnLoad="1"'));
  } else {
    // calcPr follows definedNames when there are any, and sheets when there are not.
    const anchor = workbook.includes("</definedNames>") ? "</definedNames>" : "</sheets>";
    next = workbook.replace(anchor, `${anchor}<calcPr fullCalcOnLoad="1"/>`);
  }
  files.set("xl/workbook.xml", Buffer.from(next));
  // Saved results are out of date after an edit. Without them a reader sees the formula, not a wrong total.
  for (const { path } of workbookSheets(files)) {
    const xml = part(files, path);
    if (xml?.includes("<f")) {
      files.set(path, Buffer.from(xml.replace(/(<f\b[^>]*\/>|<f\b[^>]*>[^<]*<\/f>)\s*(?:<v>[^<]*<\/v>|<v\s*\/>)/g, "$1")));
    }
  }
  // A calculation chain that names a changed cell makes Excel report a damaged file.
  if (files.delete("xl/calcChain.xml")) {
    for (const [name, pattern] of [["[Content_Types].xml", /<Override\b[^>]*calcChain[^>]*\/>/], ["xl/_rels/workbook.xml.rels", /<Relationship\b[^>]*calcChain[^>]*\/>/]]) {
      files.set(name, Buffer.from(part(files, name).replace(pattern, "")));
    }
  }
}

// Adds a year-month-day format to the workbook and returns its style number. The built-in
// date format would show 3 January as 01/03 for some readers.
function addDateStyle(files) {
  const styles = part(files, "xl/styles.xml");
  const formats = /<cellXfs\b[^>]*>([\s\S]*?)<\/cellXfs>/.exec(styles ?? "");
  if (!formats) return "";
  const count = [...formats[1].matchAll(/<xf\b/g)].length;
  const id = 1 + Math.max(163, ...[...styles.matchAll(/<numFmt\b[^>]*\bnumFmtId="(\d+)"/g)].map(match => Number(match[1])));
  const entry = `<xf numFmtId="${id}" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>`;
  const format = `<numFmt numFmtId="${id}" formatCode="yyyy-mm-dd"/>`;
  const next = styles.replace(formats[0], () => `<cellXfs count="${count + 1}">${formats[1]}${entry}</cellXfs>`);
  // numFmts is the first child of styleSheet when it is present.
  files.set("xl/styles.xml", Buffer.from(/<numFmts\b[^>]*>/.test(next)
    ? next.replace(/<numFmts\b[^>]*>([\s\S]*?)<\/numFmts>/, (_, inner) => `<numFmts count="${[...inner.matchAll(/<numFmt\b/g)].length + 1}">${inner}${format}</numFmts>`)
    : next.replace(/<styleSheet\b[^>]*>/, open => `${open}<numFmts count="1">${format}</numFmts>`)));
  return String(count);
}

function setCells(files, xml, changes) {
  const dates = dateStyles(files);
  let dateStyle;
  const body = /<sheetData\s*\/>|<sheetData\b[^>]*>([\s\S]*?)<\/sheetData>/.exec(xml);
  const rows = new Map();
  let implicitRow = 1;
  for (const match of (body[1] ?? "").matchAll(/<row\b((?:"[^"]*"|[^">])*?)(?:\/>|>([\s\S]*?)<\/row>)/g)) {
    const number = Number(attribute(match[1], "r") ?? implicitRow);
    implicitRow = number + 1;
    const cells = new Map();
    let implicitColumn = 0;
    for (const cell of (match[2] ?? "").matchAll(/<c\b((?:"[^"]*"|[^">])*?)(?:\/>|>[\s\S]*?<\/c>)/g)) {
      const reference = attribute(cell[1], "r");
      const column = reference ? parseReference(reference).column : implicitColumn;
      implicitColumn = column + 1;
      cells.set(column, reference ? cell[0] : cell[0].replace("<c", `<c r="${columnName(column)}${number}"`));
    }
    rows.set(number, { attributes: match[1].replace(/\sspans="[^"]*"/, "").replace(/\sr="[^"]*"/, ""), cells });
  }
  const styleOf = cell => attribute(/^<c\b[^>]*>/.exec(cell ?? "")?.[0] ?? "", "s");
  for (const { reference, cell, styleFromRow } of changes) {
    const { column, row } = parseReference(reference);
    if (!rows.has(row)) rows.set(row, { attributes: "", cells: new Map() });
    const { cells } = rows.get(row);
    const existing = cells.get(column) ?? "";
    if (/<f\b[^>]*\bref=/.test(existing)) fail(`${reference} holds a formula that other cells share. Edit it in Nextcloud Office.`);
    let style = styleOf(existing) ?? styleOf(rows.get(styleFromRow)?.cells.get(column));
    if (cell?.format && !dates[Number(style ?? 0)]) style = dateStyle ??= addDateStyle(files);
    cells.set(column, cellXml(reference.toUpperCase(), cell, style && style !== "0" ? style : ""));
  }
  const ordered = map => [...map].sort(([a], [b]) => a - b);
  const data = ordered(rows).map(([number, row]) => `<row r="${number}"${row.attributes}>${ordered(row.cells).map(([, cell]) => cell).join("")}</row>`).join("");
  const start = body.index;
  return (xml.slice(0, start) + `<sheetData>${data}</sheetData>` + xml.slice(start + body[0].length))
    .replace(/<dimension\b[^>]*\/>/, "");
}

// Changes are [{ reference: "B4", value }]. The style of an existing cell is kept.
export function updateXlsx(buffer, name, changes, { formulas = true } = {}) {
  if (!changes.length) fail("Give at least one cell to change.");
  const files = unzip(buffer);
  const sheet = findSheet(files, name);
  const cells = changes.map(({ value, ...change }) => ({ ...change, cell: normalizeCell(value, formulas) }));
  files.set(sheet.path, Buffer.from(setCells(files, part(files, sheet.path), cells)));
  recalculateOnOpen(files);
  return zip(files);
}

export function appendRows(buffer, name, newRows, options) {
  const { rows } = readXlsx(buffer, name);
  let last = rows.length;
  while (last > 0 && rows[last - 1].every(value => value === null || value === "")) last -= 1;
  const changes = newRows.flatMap((row, i) => row.map((value, column) => ({
    reference: `${columnName(column)}${last + i + 1}`, value, styleFromRow: last > 1 ? last : undefined,
  }))).filter(change => change.value !== "" && change.value !== null);
  return { content: updateXlsx(buffer, name, changes, options), firstRow: last + 1 };
}
