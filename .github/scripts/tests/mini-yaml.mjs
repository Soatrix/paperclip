// Soatrix: dependency-free YAML parser for the quality-gate tests.
//
// The CI policy job runs `node --test '.github/scripts/tests/*.test.mjs'`
// without installing node_modules, so these tests cannot import the `yaml`
// package. This module parses the YAML subset that GitHub Actions workflow
// files use and, critically, FAILS CLOSED: any construct it does not
// understand (anchors, aliases, tags, multi-document files, multi-line
// plain scalars, tabs for indentation, duplicate keys, unterminated quotes,
// unbalanced flow collections, `: ` inside a plain scalar, ...) throws with
// the offending line number instead of silently mis-parsing. A workflow
// that GitHub would reject therefore also fails here, which is the property
// nightly-workflow.test.mjs depends on. It is validated against every file
// in .github/workflows and against the yaml package's output in CI.

const INDICATOR_KEY_STARTS = new Set([
  '&', '*', '!', '%', '@', '`', ',', '[', ']', '{', '}', '|', '>',
]);

class YamlError extends Error {}

function err(zeroBasedLine, message) {
  return new YamlError(`YAML error at line ${zeroBasedLine + 1}: ${message}`);
}

function leadingSpaces(line, lineIndex) {
  let i = 0;
  while (i < line.length && line[i] === ' ') i++;
  if (line[i] === '\t') {
    throw err(lineIndex, 'tabs cannot be used for indentation');
  }
  return i;
}

function isBlank(line) {
  return /^[ \t]*(#.*)?$/.test(line);
}

function skipBlank(lines, i) {
  while (i < lines.length && isBlank(lines[i])) i++;
  return i;
}

// A block sequence entry: "-" alone, or "-" followed by whitespace.
function isSeqEntry(rest) {
  return rest[0] === '-' && (rest.length === 1 || rest[1] === ' ' || rest[1] === '\t');
}

// Does `rest` start with a mapping key (plain or quoted), and if so, where
// does its value start? Returns { key, keyQuoted, valueStart } or null.
function keySeparatorInfo(rest, lineIndex) {
  if (rest[0] === '"' || rest[0] === "'") {
    const { value, end } = scanQuoted(rest, 0, lineIndex);
    let j = end;
    while (rest[j] === ' ' || rest[j] === '\t') j++;
    if (rest[j] === ':' && (j + 1 === rest.length || rest[j + 1] === ' ' || rest[j + 1] === '\t')) {
      return { key: value, keyQuoted: true, valueStart: j + 1 };
    }
    return null;
  }
  if (rest.startsWith('? ') || rest === '?') {
    throw err(lineIndex, 'explicit mapping keys ("? ") are not supported');
  }
  if (INDICATOR_KEY_STARTS.has(rest[0])) {
    throw err(lineIndex, `a mapping key cannot start with '${rest[0]}' here`);
  }
  for (let j = 0; j < rest.length; j++) {
    const c = rest[j];
    if (c === '#' && j > 0 && (rest[j - 1] === ' ' || rest[j - 1] === '\t')) break;
    if (c === ':' && (j + 1 === rest.length || rest[j + 1] === ' ' || rest[j + 1] === '\t')) {
      return { key: rest.slice(0, j).trim(), keyQuoted: false, valueStart: j + 1 };
    }
  }
  return null;
}

// Single- and double-quoted scalars. Single-line for block context (the
// caller guarantees the string holds one line); the flow parser joins lines
// first, so quoted scalars may legitimately span newlines there.
function scanQuoted(s, start, lineIndex) {
  const quote = s[start];
  let out = '';
  let i = start + 1;
  while (i < s.length) {
    const c = s[i];
    if (quote === "'") {
      if (c === "'") {
        if (s[i + 1] === "'") {
          out += "'";
          i += 2;
          continue;
        }
        return { value: out, end: i + 1 };
      }
      if (c === '\n') throw err(lineIndex, 'unterminated single-quoted scalar');
      out += c;
      i++;
      continue;
    }
    // double-quoted
    if (c === '"') return { value: out, end: i + 1 };
    if (c === '\\') {
      const e = s[i + 1];
      if (e === '\n') {
        // line continuation: swallow the newline and following indentation
        i += 2;
        while (i < s.length && (s[i] === ' ' || s[i] === '\t')) i++;
        continue;
      }
      if (e === undefined) throw err(lineIndex, 'unterminated escape in double-quoted scalar');
      const simple = {
        '0': '\0', a: '\x07', b: '\x08', t: '\t', n: '\n', v: '\x0b',
        f: '\x0c', r: '\r', e: '\x1b', ' ': ' ', '"': '"', '/': '/', '\\': '\\',
        N: '', _: ' ', L: ' ', P: ' ',
      };
      if (simple[e] !== undefined) {
        out += simple[e];
        i += 2;
        continue;
      }
      const hex = { x: 2, u: 4, U: 8 };
      if (hex[e]) {
        const digits = s.slice(i + 2, i + 2 + hex[e]);
        if (!/^[0-9a-fA-F]+$/.test(digits) || digits.length !== hex[e]) {
          throw err(lineIndex, `invalid \\${e} escape in double-quoted scalar`);
        }
        out += String.fromCodePoint(parseInt(digits, 16));
        i += 2 + hex[e];
        continue;
      }
      throw err(lineIndex, `unsupported escape '\\${e}' in double-quoted scalar`);
    }
    if (c === '\n') throw err(lineIndex, 'unterminated double-quoted scalar');
    out += c;
    i++;
  }
  throw err(lineIndex, `unterminated ${quote === "'" ? 'single' : 'double'}-quoted scalar`);
}

// YAML 1.2 core schema resolution for plain scalars.
function plainScalarValue(s) {
  if (s === '' || s === '~' || s === 'null' || s === 'Null' || s === 'NULL') return null;
  if (s === 'true' || s === 'True' || s === 'TRUE') return true;
  if (s === 'false' || s === 'False' || s === 'FALSE') return false;
  if (/^[-+]?[0-9]+$/.test(s)) return Number(s);
  if (/^[-+]?((\.[0-9]+)|([0-9]+(\.[0-9]*)?))([eE][-+]?[0-9]+)?$/.test(s) && /[.eE]/.test(s)) {
    return Number(s);
  }
  if (/^[-+]?\.(inf|Inf|INF)$/.test(s)) return s[0] === '-' ? -Infinity : Infinity;
  if (/^\.(nan|NaN|NAN)$/.test(s)) return NaN;
  return s;
}

function setKey(map, key, value, lineIndex) {
  if (key === '__proto__' || key === 'constructor' || key === 'prototype') {
    throw err(lineIndex, `forbidden mapping key '${key}'`);
  }
  map[key] = value;
}

// After an inline plain or quoted scalar, the next non-blank line must not
// be deeper than the key (that would be a multi-line scalar, which workflow
// files never use and this parser rejects rather than guesses about).
function checkNoContinuation(lines, i, keyIndent, what) {
  const j = skipBlank(lines, i + 1);
  if (j >= lines.length) return;
  const deeper = leadingSpaces(lines[j], j) > keyIndent;
  if (deeper) {
    throw err(j, `multi-line ${what}s are not supported; use a block scalar (| or >) or quotes`);
  }
}

// Block scalars: | and >, with optional chomping (+/-) and explicit indent.
function parseBlockScalar(lines, i, keyIndent, vpos) {
  const header = lines[i].slice(vpos).trim();
  const m = /^([|>])([+-]?)([1-9]?)([+-]?)$/.exec(header);
  if (!m || (m[2] && m[4])) throw err(i, `invalid block scalar header '${header}'`);
  const style = m[1];
  const chomp = m[2] || m[4]; // '+' or '-' or ''
  const explicit = Number(m[3] || 0);
  let contentIndent = explicit ? keyIndent + explicit : 0;
  const content = [];
  let j = i + 1;
  let pendingBlanks = 0;
  let sawContent = false;
  while (j < lines.length) {
    const line = lines[j];
    // Only pure whitespace is a blank line here: inside a block scalar a
    // line starting with '#' is content, never a comment.
    if (/^[ \t]*$/.test(line)) {
      pendingBlanks++;
      j++;
      continue;
    }
    const indent = leadingSpaces(line, j); // throws if a content line indents with tabs
    if (!contentIndent) {
      if (indent <= keyIndent) break;
      contentIndent = indent;
    }
    if (indent < contentIndent) break;
    for (let b = 0; b < pendingBlanks; b++) content.push('');
    pendingBlanks = 0;
    content.push(line.slice(contentIndent));
    sawContent = true;
    j++;
  }
  // Trailing blank lines belong to the scalar (chomping decides their fate).
  if (sawContent) {
    for (let b = 0; b < pendingBlanks; b++) content.push('');
  }
  let value;
  if (style === '|') {
    value = content.join('\n');
  } else {
    // folded: fold consecutive non-empty, non-more-indented lines with
    // spaces; blank lines and more-indented lines keep their line breaks.
    value = '';
    let prevText = false;
    for (const line of content) {
      if (line === '') {
        value += '\n';
        prevText = false;
        continue;
      }
      const moreIndented = line[0] === ' ' || line[0] === '\t';
      if (moreIndented) {
        if (prevText) value += '\n';
        value += `${line}\n`;
        prevText = false;
        continue;
      }
      value += prevText ? ` ${line}` : line;
      prevText = true;
    }
    if (prevText) value += '\n';
  }
  if (chomp === '-') {
    value = value.replace(/\n+$/, '');
  } else if (chomp === '+') {
    if (content.length) value += '\n';
  } else if (content.length) {
    value = `${value.replace(/\n+$/, '')}\n`;
  }
  return [value, j];
}

// Flow collections ([...] and {...}), possibly spanning multiple lines.
// Consumes whole lines into `text` until brackets balance outside quotes
// and comments, then parses the joined text with a cursor.
function parseFlow(lines, i, vpos) {
  let text = lines[i].slice(vpos);
  let end = i;
  for (;;) {
    const { depth, inS, inD } = flowBalance(text);
    if (depth === 0 && !inS && !inD) break;
    end++;
    if (end >= lines.length) throw err(i, 'unterminated flow collection');
    text += `\n${lines[end]}`;
  }
  let p = 0;
  const lineOf = (pos) => i + (text.slice(0, pos).match(/\n/g) || []).length;

  function ws() {
    while (p < text.length) {
      const c = text[p];
      if (c === ' ' || c === '\t' || c === '\n') {
        p++;
      } else if (c === '#') {
        while (p < text.length && text[p] !== '\n') p++;
      } else {
        break;
      }
    }
  }

  function parseFlowValue() {
    ws();
    const c = text[p];
    const line = lineOf(p);
    if (c === '[') return parseFlowSeq(line);
    if (c === '{') return parseFlowMap(line);
    if (c === '"' || c === "'") {
      const { value, end: qEnd } = scanQuoted(text, p, line);
      p = qEnd;
      return value;
    }
    return parseFlowPlain(line);
  }

  function parseFlowPlain(line) {
    const start = p;
    while (p < text.length) {
      const c = text[p];
      if (c === ',' || c === ']' || c === '}' || c === '\n') break;
      if (c === ':') {
        const n = text[p + 1];
        if (n === undefined || n === ' ' || n === '\t' || n === '\n' || n === ',' || n === ']' || n === '}') {
          break;
        }
      }
      if (c === '#' && p > start && (text[p - 1] === ' ' || text[p - 1] === '\t')) break;
      p++;
    }
    let s = text.slice(start, p).replace(/[ \t]+$/, '');
    if (s.endsWith(':')) {
      throw err(line, "mapping values are not allowed in plain scalars; quote the value");
    }
    if (/(^|[ \t]):([ \t]|$)/.test(s)) {
      throw err(line, "mapping values are not allowed in plain scalars; quote the value");
    }
    return plainScalarValue(s);
  }

  function parseFlowSeq(line) {
    const arr = [];
    p++; // [
    for (;;) {
      ws();
      if (p >= text.length) throw err(line, 'unterminated flow sequence');
      if (text[p] === ']') {
        p++;
        return arr;
      }
      if (text[p] === ',') throw err(lineOf(p), "unexpected ',' in flow sequence");
      const v = parseFlowValue();
      arr.push(v);
      ws();
      if (text[p] === ',') {
        p++;
        continue;
      }
      if (text[p] === ']') {
        p++;
        return arr;
      }
      throw err(lineOf(p), `expected ',' or ']' in flow sequence, got '${text[p] ?? 'end'}'`);
    }
  }

  function parseFlowMap(line) {
    const map = {};
    p++; // {
    for (;;) {
      ws();
      if (p >= text.length) throw err(line, 'unterminated flow mapping');
      if (text[p] === '}') {
        p++;
        return map;
      }
      if (text[p] === ',') throw err(lineOf(p), "unexpected ',' in flow mapping");
      let key;
      if (text[p] === '"' || text[p] === "'") {
        const { value, end: qEnd } = scanQuoted(text, p, lineOf(p));
        key = value;
        p = qEnd;
      } else {
        key = parseFlowPlain(lineOf(p));
      }
      ws();
      if (text[p] !== ':') throw err(lineOf(p), `expected ':' after flow mapping key`);
      p++;
      const value = parseFlowValue();
      setKey(map, String(key), value, lineOf(p));
      ws();
      if (text[p] === ',') {
        p++;
        continue;
      }
      if (text[p] === '}') {
        p++;
        return map;
      }
      throw err(lineOf(p), `expected ',' or '}' in flow mapping, got '${text[p] ?? 'end'}'`);
    }
  }

  const value = parseFlowValue();
  ws(); // trailing whitespace and any comment to the end of the line
  if (p < text.length && text[p] !== '\n') {
    throw err(lineOf(p), `unexpected content after flow collection: '${text.slice(p).trim()}'`);
  }
  // The flow ends on line lineOf(p); structure resumes on the next line.
  return [value, lineOf(p) + 1];
}

// Scan text tracking [ ] { } depth outside quotes and comments.
function flowBalance(text) {
  let depth = 0;
  let inS = false;
  let inD = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (inS) {
      if (c === "'") {
        if (text[i + 1] === "'") i++;
        else inS = false;
      }
      continue;
    }
    if (inD) {
      if (c === '\\') i++;
      else if (c === '"') inD = false;
      continue;
    }
    if (c === "'") inS = true;
    else if (c === '"') inD = true;
    else if (c === '[' || c === '{') depth++;
    else if (c === ']' || c === '}') depth--;
    else if (c === '#' && (i === 0 || text[i - 1] === ' ' || text[i - 1] === '\t' || text[i - 1] === '\n')) {
      while (i < text.length && text[i] !== '\n') i++;
    }
  }
  return { depth, inS, inD };
}

// Inline value after "key:" on the same line. Returns [value, nextLineIndex].
function parseInlineValue(lines, i, keyIndent, vpos) {
  const line = lines[i];
  const vt = line.slice(vpos);
  const trimmed = vt.trimStart();
  const vposTrimmed = vpos + (vt.length - trimmed.length);
  const c = trimmed[0];
  if (c === '&' || c === '*') throw err(i, 'anchors and aliases are not supported');
  if (c === '!') throw err(i, 'tags are not supported');
  if (c === '|' || c === '>') return parseBlockScalar(lines, i, keyIndent, vposTrimmed);
  if (c === '[' || c === '{') return parseFlow(lines, i, vposTrimmed);
  if (c === '"' || c === "'") {
    const rest = line.slice(vposTrimmed);
    const { value, end } = scanQuoted(rest, 0, i);
    const tail = rest.slice(end).trim();
    if (tail !== '' && !tail.startsWith('#')) {
      throw err(i, `unexpected content after quoted scalar: '${tail}'`);
    }
    checkNoContinuation(lines, i, keyIndent, 'quoted scalar');
    return [value, i + 1];
  }
  // plain scalar
  let s = trimmed;
  const hash = s.search(/(^|\s)#/);
  if (hash !== -1) s = s.slice(0, hash);
  s = s.replace(/[ \t]+$/, '');
  // YAML rejects a colon followed by whitespace (or end of scalar) anywhere
  // in a plain scalar: it is a mapping-value indicator. This is exactly how
  // nightly.yml broke with "description: ... (default: master)".
  if (/:(\s|$)/.test(s)) {
    throw err(
      i,
      "mapping values are not allowed in plain scalars; quote the value"
      + " (e.g. description: 'runs nightly (default: master)')",
    );
  }
  checkNoContinuation(lines, i, keyIndent, 'plain scalar');
  return [plainScalarValue(s), i + 1];
}

// A block sequence starting at column `indent` on line i. Returns [value, nextLineIndex].
function parseBlockSeq(lines, i, indent) {
  const arr = [];
  for (;;) {
    i = skipBlank(lines, i);
    if (i >= lines.length) break;
    const line = lines[i];
    const col = leadingSpaces(line, i);
    if (col < indent) break;
    if (col > indent) throw err(i, 'unexpected indentation inside a sequence');
    const rest = line.slice(col);
    if (!isSeqEntry(rest)) break;
    let contentCol = col + 1;
    while (line[contentCol] === ' ' || line[contentCol] === '\t') contentCol++;
    if (contentCol >= line.length || line[contentCol] === '#') {
      const [v, next] = parseNode(lines, i + 1, indent + 1);
      arr.push(v);
      i = next;
      continue;
    }
    // Inline content: shift it to its own column and parse it as a node,
    // so "- name: x" behaves exactly like a mapping indented under the dash.
    const original = line;
    lines[i] = ' '.repeat(contentCol) + line.slice(contentCol);
    let entry;
    try {
      entry = parseNode(lines, i, contentCol);
    } finally {
      lines[i] = original;
    }
    arr.push(entry[0]);
    i = entry[1];
  }
  return [arr, i];
}

// A block mapping whose keys start at column `indent` on line i.
function parseBlockMap(lines, i, indent) {
  const map = {};
  const seen = new Set();
  for (;;) {
    i = skipBlank(lines, i);
    if (i >= lines.length) break;
    const line = lines[i];
    const col = leadingSpaces(line, i);
    if (col < indent) break;
    if (col > indent) throw err(i, 'unexpected indentation inside a mapping');
    const rest = line.slice(col);
    if (rest === '---' || rest === '...') {
      throw err(i, 'multi-document YAML is not supported');
    }
    if (isSeqEntry(rest)) {
      throw err(i, 'a sequence entry cannot appear at the same indentation as mapping keys');
    }
    const sep = keySeparatorInfo(rest, i);
    if (!sep) throw err(i, `expected 'key: value', got '${rest.trim()}'`);
    const key = sep.keyQuoted ? sep.key : plainScalarValue(sep.key);
    // JSON.stringify keeps the string key "true" distinct from a boolean
    // `true` key, which the core schema resolves differently.
    const keyId = JSON.stringify(key);
    if (seen.has(keyId)) throw err(i, `duplicate mapping key ${keyId}`);
    seen.add(keyId);
    const valuePart = rest.slice(sep.valueStart);
    const valueTrim = valuePart.trim();
    if (valueTrim === '' || valueTrim.startsWith('#')) {
      // Empty value: a nested block below, a sequence at this indent, or null.
      const j = skipBlank(lines, i + 1);
      if (j >= lines.length) {
        setKey(map, String(key), null, i);
        i = j;
        break;
      }
      const ncol = leadingSpaces(lines[j], j);
      if (ncol > indent) {
        const [v, next] = parseNode(lines, j, indent + 1);
        setKey(map, String(key), v, i);
        i = next;
      } else if (ncol === indent && isSeqEntry(lines[j].slice(ncol))) {
        const [v, next] = parseBlockSeq(lines, j, indent);
        setKey(map, String(key), v, i);
        i = next;
      } else {
        setKey(map, String(key), null, i);
        i = i + 1;
      }
    } else {
      const [v, next] = parseInlineValue(lines, i, indent, col + sep.valueStart);
      setKey(map, String(key), v, i);
      i = next;
    }
  }
  return [map, i];
}

function parseNode(lines, i, minIndent) {
  i = skipBlank(lines, i);
  if (i >= lines.length) return [null, i];
  const line = lines[i];
  const col = leadingSpaces(line, i);
  if (col < minIndent) return [null, i];
  const rest = line.slice(col);
  if (isSeqEntry(rest)) return parseBlockSeq(lines, i, col);
  if (keySeparatorInfo(rest, i)) return parseBlockMap(lines, i, col);
  return parseInlineValue(lines, i, col, col);
}

// Parse a YAML document. Throws on anything outside the supported subset.
export function parse(text) {
  const lines = String(text).split(/\r\n|\r|\n/);
  // A trailing newline produces one phantom empty element; it is EOF, not a
  // blank content line.
  if (lines.length && lines[lines.length - 1] === '') lines.pop();
  let i = skipBlank(lines, 0);
  if (i < lines.length && lines[i].trim() === '---') {
    i = skipBlank(lines, i + 1);
  }
  const [value, next] = parseNode(lines, i, 0);
  i = skipBlank(lines, next);
  if (i < lines.length) {
    const rest = lines[i].slice(leadingSpaces(lines[i], i));
    if (rest === '---' || rest === '...') {
      throw err(i, 'multi-document YAML is not supported');
    }
    throw err(i, `unexpected content after the document: '${rest.trim()}'`);
  }
  return value;
}
