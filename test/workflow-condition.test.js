"use strict";
/* The `if:` expressions that decide whether a release step runs at all.

   Every harness in `test/` executes a step's shell, but GitHub decides *whether* to run
   that shell from `if:` — and nothing evaluated it. The publish harnesses matched the
   condition with a regular expression, so `env.VERIFY_PUBLISHED != 'True'`, a condition
   naming the wrong variable, or an `||` where `&&` was meant all read as plausible and
   passed the text match. For the read-back that means a run which says nothing about what
   it published, with every check green.

   `scripts/workflow-condition.js` evaluates the subset of GitHub's expression language
   these workflows use. This file holds it to GitHub's documented semantics (strings
   compare case-insensitively, a non-empty string is truthy even when it is "false", null
   compares equal to '' and false, mixed types compare as numbers) and then puts the real
   conditions of `deploy-streamlit.yml` through every run shape: a deploy key, a token, or
   neither, on main or another ref, as a push or a verify-only dispatch. A mistyped gate
   now fails here.

   It also parses every workflow YAML in `.github/workflows` structurally and requires a
   run shape to evaluate every individual job and step `if:` location: a gate that only
   parses — or piggybacks on an identical expression string elsewhere — is a gate nobody
   decided, and a typo in one (a misspelled output, an env name that is never set) is
   invisible until the step it guards stops running.

   `render` is the same language used where GitHub substitutes `${{ … }}` into a step's
   shell; it is held to GitHub's stringification here so the harnesses that execute steps
   can stop carrying their own expression renderer.
*/
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { evaluate, render, parse, equalish, truthy } = require("../scripts/workflow-condition.js");
const { readStep, readJobCondition } = require("../scripts/workflow-step.js");

const root = path.resolve(__dirname, "..");
const workflow = path.join(root, ".github/workflows/deploy-streamlit.yml");

let checks = 0;
function ok(actual, label) {
  assert.ok(actual, label);
  checks++;
}
function equal(actual, expected, label) {
  assert.deepEqual(actual, expected, label);
  checks++;
}
function throws(fn, pattern, label) {
  assert.throws(fn, pattern, label);
  checks++;
}

/* --- YAML 1.2 workflow subset parser (COV-001) ---------------------------- */

function indentOf(line) {
  let i = 0;
  while (i < line.length && line[i] === " ") i++;
  return i;
}

function isDocMarker(line) {
  return /^(?:---|\.\.\.)(?:\s|$)/.test(line);
}

function stripPlainComment(text) {
  for (let i = 0; i < text.length; i++) {
    if (text[i] === "#" && (i === 0 || text[i - 1] === " " || text[i - 1] === "\t")) {
      return text.slice(0, i).trimEnd();
    }
  }
  return text.trimEnd();
}

function cloneAstNode(node) {
  if (!node || typeof node !== "object") return node;
  if (node.type === "scalar") return { ...node };
  if (node.type === "sequence") {
    return { ...node, items: node.items.map((item) => cloneAstNode(item)) };
  }
  if (node.type === "mapping") {
    const entries = new Map();
    for (const [k, v] of node.entries.entries()) {
      entries.set(k, { keyLine: v.keyLine, value: cloneAstNode(v.value) });
    }
    return { ...node, entries };
  }
  return node;
}

function scanSingleQuoted(lines, startLine, startCol, file) {
  let lineIdx = startLine;
  let col = startCol + 1; // skip opening '
  let out = "";
  let lineBuf = "";

  while (lineIdx < lines.length) {
    const line = lines[lineIdx];
    while (col < line.length) {
      if (line[col] === "'") {
        if (col + 1 < line.length && line[col + 1] === "'") {
          lineBuf += "'";
          col += 2;
          continue;
        }
        out += lineBuf;
        return { value: out, lineIdx, col: col + 1 };
      }
      lineBuf += line[col];
      col++;
    }
    out += lineBuf.replace(/[ \t]+$/, "");
    lineBuf = "";
    lineIdx++;
    let emptyLines = 0;
    while (lineIdx < lines.length && /^[ \t]*$/.test(lines[lineIdx])) {
      emptyLines++;
      lineIdx++;
    }
    if (lineIdx >= lines.length || isDocMarker(lines[lineIdx])) break;
    out += emptyLines === 0 ? " " : "\n".repeat(emptyLines);
    col = 0;
    while (col < lines[lineIdx].length && (lines[lineIdx][col] === " " || lines[lineIdx][col] === "\t")) {
      col++;
    }
  }
  throw new Error(`${file} line ${startLine + 1}: unterminated single-quoted YAML scalar`);
}

const DOUBLE_QUOTE_ESCAPES = new Map([
  ['"', '"'],
  ["\\", "\\"],
  ["/", "/"],
  ["b", "\b"],
  ["f", "\f"],
  ["n", "\n"],
  ["r", "\r"],
  ["t", "\t"],
  ["0", "\0"],
  ["a", "\x07"],
  ["v", "\v"],
  ["e", "\x1b"],
  [" ", " "],
  ["_", "\u00a0"],
  ["N", "\u0085"],
  ["L", "\u2028"],
  ["P", "\u2029"],
]);

function scanDoubleQuoted(lines, startLine, startCol, file) {
  let lineIdx = startLine;
  let col = startCol + 1; // skip opening "
  let out = "";
  let safeLen = 0;

  while (lineIdx < lines.length) {
    const line = lines[lineIdx];
    while (col < line.length) {
      const ch = line[col];
      if (ch === '"') {
        return { value: out, lineIdx, col: col + 1 };
      }
      if (ch === "\\") {
        if (col + 1 >= line.length) {
          // Escaped line break joins next line without inserting space or newline.
          lineIdx++;
          if (lineIdx >= lines.length) {
            throw new Error(`${file} line ${startLine + 1}: unterminated double-quoted YAML scalar`);
          }
          col = 0;
          while (col < lines[lineIdx].length && (lines[lineIdx][col] === " " || lines[lineIdx][col] === "\t")) {
            col++;
          }
          safeLen = out.length;
          break;
        }
        const esc = line[col + 1];
        if (DOUBLE_QUOTE_ESCAPES.has(esc)) {
          out += DOUBLE_QUOTE_ESCAPES.get(esc);
          safeLen = out.length;
          col += 2;
          continue;
        }
        if (esc === "x" || esc === "u" || esc === "U") {
          const width = esc === "x" ? 2 : esc === "u" ? 4 : 8;
          const hex = line.slice(col + 2, col + 2 + width);
          if (hex.length !== width || !/^[0-9a-fA-F]+$/.test(hex)) {
            throw new Error(`${file} line ${lineIdx + 1}: invalid \\${esc} escape in double-quoted YAML scalar`);
          }
          out += String.fromCodePoint(Number.parseInt(hex, 16));
          safeLen = out.length;
          col += 2 + width;
          continue;
        }
        throw new Error(`${file} line ${lineIdx + 1}: unknown escape \\${esc} in double-quoted YAML scalar`);
      }
      out += ch;
      if (ch !== " " && ch !== "\t") safeLen = out.length;
      col++;
    }
    if (col < (lines[lineIdx]?.length ?? 0)) {
      // Continued via escaped line break above.
      continue;
    }
    out = out.slice(0, safeLen) + out.slice(safeLen).replace(/[ \t]+$/, "");
    lineIdx++;
    let emptyLines = 0;
    while (lineIdx < lines.length && /^[ \t]*$/.test(lines[lineIdx])) {
      emptyLines++;
      lineIdx++;
    }
    if (lineIdx >= lines.length || isDocMarker(lines[lineIdx])) break;
    out += emptyLines === 0 ? " " : "\n".repeat(emptyLines);
    safeLen = out.length;
    col = 0;
    while (col < lines[lineIdx].length && (lines[lineIdx][col] === " " || lines[lineIdx][col] === "\t")) {
      col++;
    }
  }
  throw new Error(`${file} line ${startLine + 1}: unterminated double-quoted YAML scalar`);
}

function foldBlockLines(contentLines, style, chomp) {
  let lastNonEmpty = contentLines.length - 1;
  while (lastNonEmpty >= 0 && contentLines[lastNonEmpty] === "") lastNonEmpty--;
  if (lastNonEmpty < 0) {
    return chomp === "+" ? "\n".repeat(contentLines.length) : "";
  }
  const trailingCount = contentLines.length - 1 - lastNonEmpty;
  const bodyLines = contentLines.slice(0, lastNonEmpty + 1);

  let body;
  if (style === "|") {
    body = bodyLines.join("\n");
  } else {
    let acc = "";
    let pendingBlank = 0;
    let prevMoreIndented = false;
    let started = false;
    for (const line of bodyLines) {
      if (line === "") {
        pendingBlank++;
        continue;
      }
      const moreIndented = line.startsWith(" ") || line.startsWith("\t");
      if (!started) {
        if (pendingBlank > 0) acc += "\n".repeat(pendingBlank);
        acc += line;
        started = true;
      } else if (prevMoreIndented || moreIndented) {
        acc += "\n".repeat(pendingBlank + 1) + line;
      } else if (pendingBlank > 0) {
        acc += "\n".repeat(pendingBlank) + line;
      } else {
        acc += " " + line;
      }
      pendingBlank = 0;
      prevMoreIndented = moreIndented;
    }
    body = acc;
  }

  if (chomp === "-") return body;
  if (chomp === "+") return body + "\n" + "\n".repeat(trailingCount);
  return body + "\n";
}

function parseBlockScalar(state, headerText, parentIndent, headerLine) {
  const match = /^([|>])([+-]?[1-9]|[1-9][+-]?|[+-])?(?:[ \t]+#.*|[ \t]*)$/.exec(headerText);
  if (!match) return null;
  const style = match[1];
  const modifiers = match[2] || "";
  const chomp = modifiers.includes("-") ? "-" : modifiers.includes("+") ? "+" : "clip";
  const digitMatch = /[1-9]/.exec(modifiers);
  let blockIndent = digitMatch ? parentIndent + Number(digitMatch[0]) : null;

  const rawLines = [];
  while (state.index < state.lines.length) {
    const line = state.lines[state.index];
    if (isDocMarker(line)) break;
    if (/^ *$/.test(line)) {
      rawLines.push(line);
      state.index++;
      continue;
    }
    const ind = indentOf(line);
    if (blockIndent === null) {
      if (ind <= parentIndent) break;
      blockIndent = ind;
    } else if (ind < blockIndent) {
      break;
    }
    rawLines.push(line);
    state.index++;
  }

  const effectiveIndent = blockIndent ?? parentIndent + 1;
  const contentLines = rawLines.map((line) => (line.length <= effectiveIndent ? "" : line.slice(effectiveIndent)));
  return {
    type: "scalar",
    value: foldBlockLines(contentLines, style, chomp),
    line: headerLine + 1,
  };
}

function skipFlowTrivia(lines, lineIdx, col) {
  while (lineIdx < lines.length) {
    const line = lines[lineIdx];
    while (col < line.length && (line[col] === " " || line[col] === "\t")) col++;
    if (col >= line.length || line[col] === "#") {
      lineIdx++;
      col = 0;
      continue;
    }
    return { lineIdx, col };
  }
  return { lineIdx, col };
}

function parseFlowNode(state, startLine, startCol) {
  const { lines, file, anchors } = state;
  const pos = skipFlowTrivia(lines, startLine, startCol);
  let { lineIdx, col } = pos;
  if (lineIdx >= lines.length) {
    throw new Error(`${file} line ${startLine + 1}: unexpected end of flow value`);
  }

  let anchorName = null;
  if (lines[lineIdx][col] === "&") {
    const rest = lines[lineIdx].slice(col + 1);
    const m = /^([^\s[\]{},:]+)/.exec(rest);
    if (!m) throw new Error(`${file} line ${lineIdx + 1}: invalid anchor in flow node`);
    anchorName = m[1];
    col += 1 + anchorName.length;
    ({ lineIdx, col } = skipFlowTrivia(lines, lineIdx, col));
  }

  const register = (node) => {
    if (anchorName) anchors.set(anchorName, node);
    return node;
  };

  const ch = lines[lineIdx][col];
  if (ch === "*") {
    const rest = lines[lineIdx].slice(col + 1);
    const m = /^([^\s[\]{},#]+)/.exec(rest);
    if (!m || !anchors.has(m[1])) {
      throw new Error(`${file} line ${lineIdx + 1}: unknown YAML alias *${m ? m[1] : ""}`);
    }
    return {
      node: register(cloneAstNode(anchors.get(m[1]))),
      lineIdx,
      col: col + 1 + m[1].length,
    };
  }
  if (ch === "'") {
    const res = scanSingleQuoted(lines, lineIdx, col, file);
    return {
      node: register({ type: "scalar", value: res.value, line: lineIdx + 1 }),
      lineIdx: res.lineIdx,
      col: res.col,
    };
  }
  if (ch === '"') {
    const res = scanDoubleQuoted(lines, lineIdx, col, file);
    return {
      node: register({ type: "scalar", value: res.value, line: lineIdx + 1 }),
      lineIdx: res.lineIdx,
      col: res.col,
    };
  }
  if (ch === "[") {
    const openLine = lineIdx;
    const items = [];
    col++;
    while (true) {
      ({ lineIdx, col } = skipFlowTrivia(lines, lineIdx, col));
      if (lineIdx >= lines.length) {
        throw new Error(`${file} line ${openLine + 1}: unterminated flow sequence '['`);
      }
      if (lines[lineIdx][col] === "]") {
        return {
          node: register({ type: "sequence", items, line: openLine + 1 }),
          lineIdx,
          col: col + 1,
        };
      }
      const parsed = parseFlowNode(state, lineIdx, col);
      items.push(parsed.node);
      ({ lineIdx, col } = skipFlowTrivia(lines, parsed.lineIdx, parsed.col));
      if (lineIdx >= lines.length) {
        throw new Error(`${file} line ${openLine + 1}: unterminated flow sequence '['`);
      }
      if (lines[lineIdx][col] === ",") {
        col++;
        continue;
      }
      if (lines[lineIdx][col] === "]") {
        return {
          node: register({ type: "sequence", items, line: openLine + 1 }),
          lineIdx,
          col: col + 1,
        };
      }
      throw new Error(`${file} line ${lineIdx + 1}: expected ',' or ']' in flow sequence`);
    }
  }
  if (ch === "{") {
    const openLine = lineIdx;
    const entries = new Map();
    const pendingMerges = [];
    col++;
    while (true) {
      ({ lineIdx, col } = skipFlowTrivia(lines, lineIdx, col));
      if (lineIdx >= lines.length) {
        throw new Error(`${file} line ${openLine + 1}: unterminated flow mapping '{'`);
      }
      if (lines[lineIdx][col] === "}") {
        applyYamlMerges(entries, pendingMerges, file, openLine + 1);
        return {
          node: register({ type: "mapping", entries, line: openLine + 1 }),
          lineIdx,
          col: col + 1,
        };
      }
      const keyLine = lineIdx + 1;
      let key;
      const kch = lines[lineIdx][col];
      if (kch === "'" || kch === '"') {
        const q =
          kch === "'"
            ? scanSingleQuoted(lines, lineIdx, col, file)
            : scanDoubleQuoted(lines, lineIdx, col, file);
        key = q.value;
        ({ lineIdx, col } = skipFlowTrivia(lines, q.lineIdx, q.col));
        if (lineIdx >= lines.length || lines[lineIdx][col] !== ":") {
          throw new Error(`${file} line ${keyLine}: expected ':' after quoted key in flow mapping`);
        }
        col++;
      } else {
        const start = col;
        while (col < lines[lineIdx].length) {
          const c = lines[lineIdx][col];
          if (c === ":" && (col + 1 >= lines[lineIdx].length || /[\s,}\]]/.test(lines[lineIdx][col + 1]))) {
            break;
          }
          if (c === "," || c === "}") break;
          col++;
        }
        if (col >= lines[lineIdx].length || lines[lineIdx][col] !== ":") {
          throw new Error(`${file} line ${keyLine}: expected ':' after key in flow mapping`);
        }
        key = lines[lineIdx].slice(start, col).trim();
        col++;
      }
      ({ lineIdx, col } = skipFlowTrivia(lines, lineIdx, col));
      let valNode;
      if (lineIdx < lines.length && (lines[lineIdx][col] === "," || lines[lineIdx][col] === "}")) {
        valNode = { type: "scalar", value: "", line: keyLine };
      } else {
        const parsedVal = parseFlowNode(state, lineIdx, col);
        valNode = parsedVal.node;
        lineIdx = parsedVal.lineIdx;
        col = parsedVal.col;
      }
      if (key === "<<") {
        pendingMerges.push({ node: valNode, line: keyLine });
      } else {
        entries.set(key, { keyLine, value: valNode });
      }
      ({ lineIdx, col } = skipFlowTrivia(lines, lineIdx, col));
      if (lineIdx >= lines.length) {
        throw new Error(`${file} line ${openLine + 1}: unterminated flow mapping '{'`);
      }
      if (lines[lineIdx][col] === ",") {
        col++;
        continue;
      }
      if (lines[lineIdx][col] === "}") {
        applyYamlMerges(entries, pendingMerges, file, openLine + 1);
        return {
          node: register({ type: "mapping", entries, line: openLine + 1 }),
          lineIdx,
          col: col + 1,
        };
      }
      throw new Error(`${file} line ${lineIdx + 1}: expected ',' or '}' in flow mapping`);
    }
  }

  // Plain flow scalar up to ',', ']', '}', or ' #' comment.
  const scalarLine = lineIdx + 1;
  let acc = "";
  while (lineIdx < lines.length) {
    const line = lines[lineIdx];
    let seg = "";
    while (col < line.length) {
      const c = line[col];
      if (c === "," || c === "]" || c === "}") {
        const finalVal = (acc ? acc + " " + seg : seg).trim();
        return {
          node: register({ type: "scalar", value: finalVal, line: scalarLine }),
          lineIdx,
          col,
        };
      }
      if (c === "#" && (col === 0 || line[col - 1] === " " || line[col - 1] === "\t")) {
        col = line.length;
        break;
      }
      seg += c;
      col++;
    }
    acc = acc ? acc + " " + seg.trim() : seg.trim();
    const next = skipFlowTrivia(lines, lineIdx + 1, 0);
    lineIdx = next.lineIdx;
    col = next.col;
    if (lineIdx < lines.length && /[,\]}]/.test(lines[lineIdx][col])) {
      return {
        node: register({ type: "scalar", value: acc.trim(), line: scalarLine }),
        lineIdx,
        col,
      };
    }
  }
  throw new Error(`${file} line ${scalarLine}: unterminated flow collection`);
}

function applyYamlMerges(entries, pendingMerges, file, line) {
  for (const merge of pendingMerges) {
    const sources =
      merge.node.type === "mapping"
        ? [merge.node]
        : merge.node.type === "sequence"
          ? merge.node.items
          : null;
    if (!sources || sources.some((s) => s.type !== "mapping")) {
      throw new Error(`${file} line ${merge.line || line}: YAML merge key '<<' requires a mapping or list of mappings`);
    }
    for (const src of sources) {
      for (const [k, v] of src.entries.entries()) {
        if (!entries.has(k)) {
          entries.set(k, { keyLine: v.keyLine, value: cloneAstNode(v.value) });
        }
      }
    }
  }
}

function matchMappingEntry(line, indent, file, lineIdx) {
  const rest = line.slice(indent);
  if (!rest || rest.startsWith("#")) return null;
  if (/^-(?:\s|$)/.test(rest) || /^\?(?:\s|$)/.test(rest)) return null;
  if (rest[0] === "[" || rest[0] === "{" || rest[0] === "|" || rest[0] === ">" || rest[0] === "&" || rest[0] === "*") {
    return null;
  }
  if (rest[0] === "'" || rest[0] === '"') {
    const singleLine = [line];
    let scanned;
    try {
      scanned =
        rest[0] === "'"
          ? scanSingleQuoted(singleLine, 0, indent, file)
          : scanDoubleQuoted(singleLine, 0, indent, file);
    } catch {
      return null;
    }
    let c = scanned.col;
    while (c < line.length && (line[c] === " " || line[c] === "\t")) c++;
    if (c < line.length && line[c] === ":" && (c + 1 === line.length || line[c + 1] === " " || line[c + 1] === "\t")) {
      return { key: scanned.value, valueCol: c + 1, lineNumber: lineIdx + 1 };
    }
    return null;
  }

  for (let i = 0; i < rest.length; i++) {
    if (rest[i] === "#" && (i === 0 || rest[i - 1] === " " || rest[i - 1] === "\t")) {
      return null;
    }
    if (rest[i] === ":" && (i + 1 === rest.length || rest[i + 1] === " " || rest[i + 1] === "\t")) {
      const key = rest.slice(0, i).trimEnd();
      if (!key) return null;
      return { key, valueCol: indent + i + 1, lineNumber: lineIdx + 1 };
    }
  }
  return null;
}

function nextSignificantLine(lines, fromIndex) {
  let i = fromIndex;
  while (i < lines.length) {
    if (/^ *$/.test(lines[i]) || /^ *#/.test(lines[i])) {
      i++;
      continue;
    }
    return i;
  }
  return lines.length;
}

function parsePlainContinuation(state, initialText, parentIndent, startLine) {
  let acc = stripPlainComment(initialText);
  while (state.index < state.lines.length) {
    const line = state.lines[state.index];
    if (isDocMarker(line) || /^ *#/.test(line)) break;
    if (/^ *$/.test(line)) {
      let look = state.index;
      let blanks = 0;
      while (look < state.lines.length && /^ *$/.test(state.lines[look])) {
        blanks++;
        look++;
      }
      if (look >= state.lines.length || isDocMarker(state.lines[look]) || /^ *#/.test(state.lines[look])) {
        break;
      }
      const nextInd = indentOf(state.lines[look]);
      if (nextInd <= parentIndent || /^-(?:\s|$)/.test(state.lines[look].slice(nextInd))) {
        break;
      }
      const strippedNext = stripPlainComment(state.lines[look].slice(nextInd));
      if (/:(?:\s|$)/.test(strippedNext)) {
        throw new Error(`${state.file} line ${look + 1}: mapping ': ' is not allowed inside a plain scalar continuation`);
      }
      acc += "\n".repeat(blanks) + strippedNext;
      state.index = look + 1;
      continue;
    }
    const ind = indentOf(line);
    if (ind <= parentIndent) break;
    const content = line.slice(ind);
    if (/^-(?:\s|$)/.test(content)) break;
    const stripped = stripPlainComment(content);
    if (/:(?:\s|$)/.test(stripped)) {
      throw new Error(
        `${state.file} line ${state.index + 1}: mapping ': ' is not allowed inside a plain scalar continuation`,
      );
    }
    acc = acc ? acc + " " + stripped : stripped;
    state.index++;
  }
  return { type: "scalar", value: acc, line: startLine + 1 };
}

function parseInlineOrNestedValue(state, line, valueCol, parentIndent, lineIdx, allowIndentlessSeq) {
  let col = valueCol;
  while (col < line.length && (line[col] === " " || line[col] === "\t")) col++;
  let rest = line.slice(col);

  let anchorName = null;
  if (rest.startsWith("&")) {
    const m = /^&([^\s[\]{},#]+)(?:[ \t]+(.*))?$/.exec(rest);
    if (!m) throw new Error(`${state.file} line ${lineIdx + 1}: invalid YAML anchor syntax`);
    anchorName = m[1];
    col += 1 + anchorName.length;
    while (col < line.length && (line[col] === " " || line[col] === "\t")) col++;
    rest = line.slice(col);
  }

  const register = (node) => {
    if (anchorName) state.anchors.set(anchorName, node);
    return node;
  };

  if (rest === "" || rest.startsWith("#")) {
    const nextIdx = nextSignificantLine(state.lines, state.index);
    if (nextIdx >= state.lines.length || isDocMarker(state.lines[nextIdx])) {
      return register({ type: "scalar", value: "", line: lineIdx + 1 });
    }
    const nextInd = indentOf(state.lines[nextIdx]);
    if (nextInd < parentIndent) {
      return register({ type: "scalar", value: "", line: lineIdx + 1 });
    }
    if (nextInd === parentIndent) {
      if (allowIndentlessSeq && /^-(?:\s|$)/.test(state.lines[nextIdx].slice(nextInd))) {
        state.index = nextIdx;
        return register(parseBlockSequence(state, nextInd));
      }
      return register({ type: "scalar", value: "", line: lineIdx + 1 });
    }
    state.index = nextIdx;
    return register(parseBlockNode(state, nextInd, parentIndent));
  }

  if (rest.startsWith("*")) {
    const m = /^\*([^\s[\]{},#]+)(?:[ \t]+#.*|[ \t]*)$/.exec(rest);
    if (!m || !state.anchors.has(m[1])) {
      throw new Error(`${state.file} line ${lineIdx + 1}: unknown YAML alias *${m ? m[1] : ""}`);
    }
    return register(cloneAstNode(state.anchors.get(m[1])));
  }

  if (rest[0] === "|" || rest[0] === ">") {
    const block = parseBlockScalar(state, rest, parentIndent, lineIdx);
    if (!block) {
      throw new Error(`${state.file} line ${lineIdx + 1}: malformed block scalar header \`${rest}\``);
    }
    return register(block);
  }

  if (rest[0] === "'" || rest[0] === '"') {
    const scanned =
      rest[0] === "'"
        ? scanSingleQuoted(state.lines, lineIdx, col, state.file)
        : scanDoubleQuoted(state.lines, lineIdx, col, state.file);
    const tail = state.lines[scanned.lineIdx].slice(scanned.col);
    if (!/^[ \t]*(?:#.*)?$/.test(tail)) {
      throw new Error(`${state.file} line ${scanned.lineIdx + 1}: unexpected trailing content after quoted YAML scalar`);
    }
    state.index = scanned.lineIdx + 1;
    return register({ type: "scalar", value: scanned.value, line: lineIdx + 1 });
  }

  if (rest[0] === "[" || rest[0] === "{") {
    const parsed = parseFlowNode(state, lineIdx, col);
    const tail = state.lines[parsed.lineIdx].slice(parsed.col);
    if (!/^[ \t]*(?:#.*)?$/.test(tail)) {
      throw new Error(`${state.file} line ${parsed.lineIdx + 1}: unexpected trailing content after YAML flow collection`);
    }
    state.index = parsed.lineIdx + 1;
    return register(parsed.node);
  }

  return register(parsePlainContinuation(state, rest, parentIndent, lineIdx));
}

function parseBlockMapping(state, mapIndent, virtualFirstLine = null) {
  const entries = new Map();
  const pendingMerges = [];
  const startLine = state.index + 1;
  let useVirtual = virtualFirstLine !== null;

  while (state.index < state.lines.length) {
    const lineIdx = state.index;
    const rawLine = useVirtual ? virtualFirstLine : state.lines[lineIdx];
    if (!useVirtual) {
      if (/^ *$/.test(rawLine) || /^ *#/.test(rawLine)) {
        state.index++;
        continue;
      }
      if (isDocMarker(rawLine)) break;
      const ind = indentOf(rawLine);
      if (ind < mapIndent) break;
      if (ind > mapIndent) {
        throw new Error(`${state.file} line ${lineIdx + 1}: unexpected indentation (${ind}, expected ${mapIndent})`);
      }
    }

    const entry = matchMappingEntry(rawLine, mapIndent, state.file, lineIdx);
    if (!entry) {
      if (useVirtual) {
        throw new Error(`${state.file} line ${lineIdx + 1}: expected mapping entry`);
      }
      break;
    }

    // Temporarily swap virtual line into state.lines[lineIdx] so quoted/flow column positions match.
    const savedLine = state.lines[lineIdx];
    if (useVirtual) state.lines[lineIdx] = rawLine;
    state.index = lineIdx + 1;
    let valueNode;
    try {
      valueNode = parseInlineOrNestedValue(state, rawLine, entry.valueCol, mapIndent, lineIdx, true);
    } finally {
      if (useVirtual) state.lines[lineIdx] = savedLine;
      useVirtual = false;
    }

    if (entry.key === "<<") {
      pendingMerges.push({ node: valueNode, line: entry.lineNumber });
    } else {
      entries.set(entry.key, { keyLine: entry.lineNumber, value: valueNode });
    }
  }

  applyYamlMerges(entries, pendingMerges, state.file, startLine);
  return { type: "mapping", entries, line: startLine };
}

function parseBlockSequence(state, seqIndent) {
  const items = [];
  const startLine = state.index + 1;

  while (state.index < state.lines.length) {
    const lineIdx = state.index;
    const line = state.lines[lineIdx];
    if (/^ *$/.test(line) || /^ *#/.test(line)) {
      state.index++;
      continue;
    }
    if (isDocMarker(line)) break;
    const ind = indentOf(line);
    if (ind < seqIndent) break;
    if (ind > seqIndent) {
      throw new Error(`${state.file} line ${lineIdx + 1}: unexpected indentation in YAML sequence`);
    }
    const rest = line.slice(seqIndent);
    if (!/^-(?:\s|$)/.test(rest)) break;

    let contentCol = seqIndent + 1;
    while (contentCol < line.length && line[contentCol] === " ") contentCol++;
    const afterDash = line.slice(contentCol);

    if (afterDash === "" || afterDash.startsWith("#")) {
      state.index = lineIdx + 1;
      const nextIdx = nextSignificantLine(state.lines, state.index);
      if (nextIdx >= state.lines.length || isDocMarker(state.lines[nextIdx])) {
        items.push({ type: "scalar", value: "", line: lineIdx + 1 });
        continue;
      }
      const nextInd = indentOf(state.lines[nextIdx]);
      if (nextInd <= seqIndent) {
        items.push({ type: "scalar", value: "", line: lineIdx + 1 });
        continue;
      }
      state.index = nextIdx;
      items.push(parseBlockNode(state, nextInd, seqIndent));
      continue;
    }

    const virtualLine = " ".repeat(contentCol) + afterDash;
    if (/^-(?:\s|$)/.test(afterDash)) {
      const saved = state.lines[lineIdx];
      state.lines[lineIdx] = virtualLine;
      try {
        items.push(parseBlockSequence(state, contentCol));
      } finally {
        state.lines[lineIdx] = saved;
      }
      continue;
    }
    if (matchMappingEntry(virtualLine, contentCol, state.file, lineIdx)) {
      items.push(parseBlockMapping(state, contentCol, virtualLine));
      continue;
    }
    state.index = lineIdx + 1;
    items.push(parseInlineOrNestedValue(state, line, contentCol, seqIndent, lineIdx, false));
  }

  return { type: "sequence", items, line: startLine };
}

function parseBlockNode(state, nodeIndent, parentIndent) {
  const lineIdx = state.index;
  const line = state.lines[lineIdx];
  const rest = line.slice(nodeIndent);
  if (/^-(?:\s|$)/.test(rest)) {
    return parseBlockSequence(state, nodeIndent);
  }
  if (matchMappingEntry(line, nodeIndent, state.file, lineIdx)) {
    return parseBlockMapping(state, nodeIndent);
  }
  state.index = lineIdx + 1;
  return parseInlineOrNestedValue(state, line, nodeIndent, parentIndent, lineIdx, false);
}

function parseYamlDocument(source, file = "<yaml>") {
  const normalized = source.replace(/^\uFEFF/, "");
  const lines = normalized.split(/\r?\n/);
  const state = { lines, index: 0, file, anchors: new Map() };

  while (state.index < lines.length) {
    const line = lines[state.index];
    if (/^ *$/.test(line) || /^ *#/.test(line) || /^---(?:\s+#.*|\s*)$/.test(line)) {
      state.index++;
      continue;
    }
    break;
  }
  if (state.index >= lines.length || /^\.\.\.(?:\s|$)/.test(lines[state.index])) {
    return { type: "mapping", entries: new Map(), line: 1 };
  }
  const rootIndent = indentOf(lines[state.index]);
  const doc = parseBlockNode(state, rootIndent, -1);

  const trailing = nextSignificantLine(lines, state.index);
  if (trailing < lines.length && !/^\.\.\.(?:\s|$)/.test(lines[trailing])) {
    throw new Error(`${file} line ${trailing + 1}: unexpected trailing YAML content`);
  }
  return doc;
}

/* --- Workflow AST extraction & location-bound gate registry (COV-002) ----- */

const GATE_BRAND = Symbol("workflow-gate");
const MUTANT_BRAND = Symbol("workflow-mutant");

function findUnexpectedIfKeys(node, recognizedIfValueNodes, pathLabels, issues) {
  if (!node || typeof node !== "object") return;
  if (node.type === "sequence") {
    node.items.forEach((item, idx) =>
      findUnexpectedIfKeys(item, recognizedIfValueNodes, [...pathLabels, `[${idx}]`], issues),
    );
    return;
  }
  if (node.type === "mapping") {
    for (const [key, entry] of node.entries.entries()) {
      if (key === "if" && !recognizedIfValueNodes.has(entry.value)) {
        issues.push({
          line: entry.keyLine,
          path: [...pathLabels, "if"].join("."),
        });
      }
      findUnexpectedIfKeys(entry.value, recognizedIfValueNodes, [...pathLabels, key], issues);
    }
  }
}

function extractWorkflowMetadata(source, workflowPath) {
  const relFile = path.isAbsolute(workflowPath)
    ? path.relative(root, workflowPath).split(path.sep).join("/")
    : workflowPath.split(path.sep).join("/");
  const file = path.basename(relFile);
  const doc = parseYamlDocument(source, file);
  if (doc.type !== "mapping") {
    throw new Error(`${file} line ${doc.line}: workflow root must be a YAML mapping`);
  }

  const recognizedIfNodes = new Set();
  const jobs = new Map();
  const gates = [];

  const jobsEntry = doc.entries.get("jobs");
  if (jobsEntry) {
    if (jobsEntry.value.type !== "mapping") {
      throw new Error(`${file} line ${jobsEntry.keyLine}: \`jobs\` must be a YAML mapping`);
    }
    for (const [jobId, jobEntry] of jobsEntry.value.entries.entries()) {
      const jobNode = jobEntry.value;
      if (jobNode.type !== "mapping") {
        throw new Error(`${file} line ${jobEntry.keyLine}: job \`${jobId}\` must be a YAML mapping`);
      }

      const outputs = new Set();
      const outputsEntry = jobNode.entries.get("outputs");
      if (outputsEntry) {
        if (outputsEntry.value.type !== "mapping") {
          throw new Error(`${file} line ${outputsEntry.keyLine}: \`jobs.${jobId}.outputs\` must be a YAML mapping`);
        }
        for (const outName of outputsEntry.value.entries.keys()) {
          outputs.add(outName);
        }
      }

      let jobGateObj = null;
      const jobIfEntry = jobNode.entries.get("if");
      if (jobIfEntry) {
        if (jobIfEntry.value.type !== "scalar") {
          throw new Error(
            `${file} line ${jobIfEntry.keyLine}: \`jobs.${jobId}.if\` must be a scalar expression, got ${jobIfEntry.value.type}`,
          );
        }
        recognizedIfNodes.add(jobIfEntry.value);
        jobGateObj = Object.freeze({
          [GATE_BRAND]: true,
          gateId: `${relFile}::job::${jobId}`,
          kind: "job",
          file,
          relFile,
          job: jobId,
          stepIndex: null,
          stepName: null,
          stepId: null,
          line: jobIfEntry.keyLine,
          condition: jobIfEntry.value.value.trim(),
        });
        gates.push(jobGateObj);
      }

      const steps = [];
      const stepsEntry = jobNode.entries.get("steps");
      if (stepsEntry) {
        if (stepsEntry.value.type !== "sequence") {
          throw new Error(`${file} line ${stepsEntry.keyLine}: \`jobs.${jobId}.steps\` must be a YAML sequence`);
        }
        stepsEntry.value.items.forEach((stepNode, stepIndex) => {
          if (stepNode.type !== "mapping") {
            throw new Error(
              `${file} line ${stepNode.line}: step #${stepIndex + 1} in job \`${jobId}\` must be a YAML mapping`,
            );
          }
          const nameEntry = stepNode.entries.get("name");
          const idEntry = stepNode.entries.get("id");
          const stepName = nameEntry?.value.type === "scalar" ? nameEntry.value.value : null;
          const stepId = idEntry?.value.type === "scalar" ? idEntry.value.value : null;

          let stepGateObj = null;
          const stepIfEntry = stepNode.entries.get("if");
          if (stepIfEntry) {
            if (stepIfEntry.value.type !== "scalar") {
              throw new Error(
                `${file} line ${stepIfEntry.keyLine}: step \`if\` in job \`${jobId}\` must be a scalar expression, got ${stepIfEntry.value.type}`,
              );
            }
            recognizedIfNodes.add(stepIfEntry.value);
            stepGateObj = Object.freeze({
              [GATE_BRAND]: true,
              gateId: `${relFile}::job::${jobId}::step::${stepIndex}`,
              kind: "step",
              file,
              relFile,
              job: jobId,
              stepIndex,
              stepName,
              stepId,
              line: stepIfEntry.keyLine,
              condition: stepIfEntry.value.value.trim(),
            });
            gates.push(stepGateObj);
          }
          steps.push({ stepIndex, stepName, stepId, gate: stepGateObj });
        });
      }

      jobs.set(jobId, { jobId, outputs, gate: jobGateObj, steps });
    }
  }

  // Allow non-gate top-level `x-*` reusable anchor blocks unless merged into `jobs`,
  // while flagging any misplaced `if:` inside `jobs` or top-level workflow mappings.
  const unexpectedIfs = [];
  for (const [topKey, topEntry] of doc.entries.entries()) {
    if (topKey.startsWith("x-")) continue;
    if (topKey === "if") {
      unexpectedIfs.push({ line: topEntry.keyLine, path: "if" });
      continue;
    }
    findUnexpectedIfKeys(topEntry.value, recognizedIfNodes, [topKey], unexpectedIfs);
  }
  if (unexpectedIfs.length > 0) {
    const first = unexpectedIfs[0];
    throw new Error(`${file} line ${first.line}: unexpected \`if:\` key at \`${first.path}\``);
  }

  return { file, relFile, jobs, gates };
}

/* --- Expression lexer & needs.<job>.outputs.<name> analyzer (COV-003) ----- */

function tokenizeExpressionSurface(rawCondition) {
  const tokens = [];
  let i = 0;

  while (i < rawCondition.length) {
    const ch = rawCondition[i];
    if (/\s/.test(ch)) {
      i++;
      continue;
    }
    if (rawCondition.startsWith("${{", i)) {
      tokens.push({ type: "LPAREN", value: "${{" });
      i += 3;
      continue;
    }
    if (rawCondition.startsWith("}}", i)) {
      tokens.push({ type: "RPAREN", value: "}}" });
      i += 2;
      continue;
    }
    if (ch === "'") {
      let j = i + 1;
      let str = "";
      let closed = false;
      while (j < rawCondition.length) {
        if (rawCondition[j] === "'") {
          if (j + 1 < rawCondition.length && rawCondition[j + 1] === "'") {
            str += "'";
            j += 2;
            continue;
          }
          closed = true;
          j++;
          break;
        }
        str += rawCondition[j];
        j++;
      }
      if (!closed) {
        throw new Error("unterminated string literal in workflow condition");
      }
      tokens.push({ type: "STRING", value: str });
      i = j;
      continue;
    }
    if (ch === ".") {
      tokens.push({ type: "DOT", value: "." });
      i++;
      continue;
    }
    if (ch === "[") {
      tokens.push({ type: "LBRACKET", value: "[" });
      i++;
      continue;
    }
    if (ch === "]") {
      tokens.push({ type: "RBRACKET", value: "]" });
      i++;
      continue;
    }
    if (ch === "(") {
      tokens.push({ type: "LPAREN", value: "(" });
      i++;
      continue;
    }
    if (ch === ")") {
      tokens.push({ type: "RPAREN", value: ")" });
      i++;
      continue;
    }
    if (ch === ",") {
      tokens.push({ type: "COMMA", value: "," });
      i++;
      continue;
    }
    if (ch === "*") {
      tokens.push({ type: "STAR", value: "*" });
      i++;
      continue;
    }
    const twoCharOp = rawCondition.slice(i, i + 2);
    if (["==", "!=", "<=", ">=", "&&", "||"].includes(twoCharOp)) {
      tokens.push({ type: "OP", value: twoCharOp });
      i += 2;
      continue;
    }
    if (["!", "<", ">"].includes(ch)) {
      tokens.push({ type: "OP", value: ch });
      i++;
      continue;
    }
    if (/[0-9]/.test(ch) || (ch === "-" && /[0-9]/.test(rawCondition[i + 1] || ""))) {
      const m = /^-?(?:0x[0-9a-fA-F]+|\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)/.exec(rawCondition.slice(i));
      if (m) {
        tokens.push({ type: "NUMBER", value: m[0] });
        i += m[0].length;
        continue;
      }
    }
    if (/[A-Za-z_]/.test(ch)) {
      const m = /^[A-Za-z_][A-Za-z0-9_-]*/.exec(rawCondition.slice(i));
      tokens.push({ type: "IDENT", value: m[0] });
      i += m[0].length;
      continue;
    }
    tokens.push({ type: "OTHER", value: ch });
    i++;
  }
  return tokens;
}

function extractNeedsOutputRefs(rawCondition) {
  const tokens = tokenizeExpressionSurface(rawCondition);
  const refs = [];
  let pos = 0;

  function recordIfNeedsChain(chain) {
    if (!chain || chain.kind !== "root" || chain.name.toLowerCase() !== "needs") return;
    const segs = chain.segments;
    if (segs.length < 2) return;
    const jobSeg = segs[0];
    const outProp = segs[1];
    if (outProp.type !== "prop" || outProp.value.toLowerCase() !== "outputs") return;
    const nameSeg = segs[2];
    if (!nameSeg) return;

    if (jobSeg.type === "prop" && nameSeg.type === "prop") {
      refs.push({ kind: "exact", job: jobSeg.value, output: nameSeg.value });
    } else if ((jobSeg.type === "wildcard" || jobSeg.type === "dynamic") && nameSeg.type === "prop") {
      refs.push({ kind: "any_job_output", output: nameSeg.value });
    } else if (jobSeg.type === "prop" && (nameSeg.type === "dynamic" || nameSeg.type === "wildcard")) {
      refs.push({ kind: "dynamic_output", job: jobSeg.value });
    }
  }

  function parsePrimaryAndPostfix() {
    if (pos >= tokens.length) return null;
    const tok = tokens[pos];
    let base = null;

    if (tok.type === "IDENT") {
      pos++;
      if (pos < tokens.length && tokens[pos].type === "LPAREN") {
        pos++; // consume '('
        parseUntil("RPAREN");
        if (pos < tokens.length && tokens[pos].type === "RPAREN") pos++;
        base = { kind: "call", segments: [] };
      } else {
        base = { kind: "root", name: tok.value, segments: [] };
      }
    } else if (tok.type === "LPAREN") {
      pos++;
      const innerItems = parseUntil("RPAREN");
      if (pos < tokens.length && tokens[pos].type === "RPAREN") pos++;
      base = innerItems.length === 1 ? innerItems[0] : { kind: "group", segments: [] };
    } else if (tok.type === "STRING") {
      pos++;
      base = { kind: "string", value: tok.value, segments: [] };
    } else if (tok.type === "NUMBER") {
      pos++;
      base = { kind: "number", value: tok.value, segments: [] };
    } else {
      pos++;
      return null;
    }

    while (pos < tokens.length) {
      if (tokens[pos].type === "DOT") {
        pos++;
        if (pos < tokens.length && tokens[pos].type === "IDENT") {
          base.segments.push({ type: "prop", value: tokens[pos].value });
          pos++;
        } else if (pos < tokens.length && tokens[pos].type === "STAR") {
          base.segments.push({ type: "wildcard" });
          pos++;
        }
        continue;
      }
      if (tokens[pos].type === "LBRACKET") {
        pos++;
        const indexItems = parseUntil("RBRACKET");
        if (pos < tokens.length && tokens[pos].type === "RBRACKET") pos++;
        if (indexItems.length === 1 && indexItems[0]?.kind === "string" && indexItems[0].segments.length === 0) {
          base.segments.push({ type: "prop", value: indexItems[0].value });
        } else {
          base.segments.push({ type: "dynamic" });
        }
        continue;
      }
      break;
    }

    recordIfNeedsChain(base);
    return base;
  }

  function parseUntil(stopType) {
    const items = [];
    while (pos < tokens.length && tokens[pos].type !== stopType) {
      if (tokens[pos].type === "OP" || tokens[pos].type === "COMMA" || tokens[pos].type === "OTHER") {
        pos++;
        continue;
      }
      const item = parsePrimaryAndPostfix();
      if (item) items.push(item);
    }
    return items;
  }

  parseUntil(null);
  return refs;
}

/* --- Coverage tracker & mutation isolation (COV-002 & COV-004) ------------ */

function createCoverageTracker(initialWorkflows = []) {
  const canonicalGates = new Map();
  const coveredGateIds = new Set();

  function registerWorkflow(workflowMeta) {
    for (const gate of workflowMeta.gates) {
      canonicalGates.set(gate.gateId, gate);
    }
  }

  for (const wf of initialWorkflows) registerWorkflow(wf);

  function record(gate) {
    if (!gate || typeof gate !== "object" || gate[MUTANT_BRAND] || !gate[GATE_BRAND] || typeof gate.gateId !== "string") {
      throw new TypeError(
        "runs() requires an unmodified workflow gate from stepGate() or jobGate(); use runsMutant() or evaluate() for mutated/ad-hoc conditions",
      );
    }
    const canonical = canonicalGates.get(gate.gateId);
    if (!canonical) {
      throw new Error(`unregistered workflow gate \`${gate.gateId}\``);
    }
    if (gate.condition !== canonical.condition) {
      throw new Error(
        `refusing to record coverage for \`${gate.gateId}\`: condition was altered from canonical workflow YAML`,
      );
    }
    coveredGateIds.add(canonical.gateId);
  }

  function isCovered(gate) {
    const canonical = canonicalGates.get(gate.gateId);
    return Boolean(canonical && canonical.condition === gate.condition && coveredGateIds.has(gate.gateId));
  }

  return { registerWorkflow, record, isCovered, coveredGateIds };
}

function describeGateLocation(gate) {
  if (gate.kind === "job") return `job \`${gate.job}\``;
  const label = gate.stepName ? `"${gate.stepName}"` : gate.stepId ? `id \`${gate.stepId}\`` : "<unnamed>";
  return `job \`${gate.job}\`, step #${gate.stepIndex + 1} (${label})`;
}

function verifyWorkflowGates(workflows, tracker) {
  for (const wf of workflows) {
    tracker.registerWorkflow(wf);
    for (const gate of wf.gates) {
      try {
        parse(gate.condition);
      } catch (error) {
        throw new Error(`${wf.file} line ${gate.line} (${describeGateLocation(gate)}): ${error.message}`);
      }
      if (!tracker.isCovered(gate)) {
        throw new Error(
          `${wf.file} line ${gate.line} (${describeGateLocation(gate)}): no run shape evaluates \`${gate.condition}\` at this location. Add a case that decides it in test/workflow-condition.test.js.`,
        );
      }
      for (const ref of extractNeedsOutputRefs(gate.condition)) {
        if (ref.kind === "exact") {
          const targetJob = wf.jobs.get(ref.job);
          if (!targetJob || !targetJob.outputs.has(ref.output)) {
            throw new Error(
              `${wf.file} line ${gate.line}: \`${gate.condition}\` reads needs.${ref.job}.outputs.${ref.output}, but job \`${ref.job}\` declares no such output.`,
            );
          }
        } else if (ref.kind === "any_job_output") {
          const anyDeclares = [...wf.jobs.values()].some((j) => j.outputs.has(ref.output));
          if (!anyDeclares) {
            throw new Error(
              `${wf.file} line ${gate.line}: \`${gate.condition}\` reads needs.*.outputs.${ref.output}, but no job in ${wf.file} declares output \`${ref.output}\`.`,
            );
          }
        } else if (ref.kind === "dynamic_output") {
          const targetJob = wf.jobs.get(ref.job);
          if (!targetJob || targetJob.outputs.size === 0) {
            throw new Error(
              `${wf.file} line ${gate.line}: \`${gate.condition}\` indexes needs.${ref.job}.outputs, but job \`${ref.job}\` declares no outputs.`,
            );
          }
        }
      }
    }
  }
}

const WORKFLOW_CACHE = new Map();
const REPO_TRACKER = createCoverageTracker();

function loadWorkflowMetadata(workflowPath) {
  const resolved = path.resolve(workflowPath);
  if (!WORKFLOW_CACHE.has(resolved)) {
    const meta = extractWorkflowMetadata(fs.readFileSync(resolved, "utf8"), resolved);
    REPO_TRACKER.registerWorkflow(meta);
    WORKFLOW_CACHE.set(resolved, meta);
  }
  return WORKFLOW_CACHE.get(resolved);
}

function stepGate(workflowPath, job, stepSelector) {
  const meta = loadWorkflowMetadata(workflowPath);
  const jobMeta = meta.jobs.get(job);
  if (!jobMeta) throw new Error(`${meta.file}: unknown job \`${job}\``);

  let matched;
  if (typeof stepSelector === "number") {
    matched = jobMeta.steps[stepSelector];
    if (!matched) throw new Error(`${meta.file}: job \`${job}\` has no step at index ${stepSelector}`);
  } else if (stepSelector && typeof stepSelector === "object" && typeof stepSelector.id === "string") {
    const matches = jobMeta.steps.filter((s) => s.stepId === stepSelector.id);
    if (matches.length !== 1) {
      throw new Error(
        `${meta.file}: expected unique step id \`${stepSelector.id}\` in job \`${job}\`, found ${matches.length}`,
      );
    }
    matched = matches[0];
  } else {
    const matches = jobMeta.steps.filter((s) => s.stepName === stepSelector);
    if (matches.length === 0) {
      throw new Error(`${meta.file}: job \`${job}\` has no step named "${stepSelector}"`);
    }
    if (matches.length > 1) {
      throw new Error(
        `${meta.file}: job \`${job}\` has ${matches.length} steps named "${stepSelector}"; disambiguate by step index or id`,
      );
    }
    matched = matches[0];
  }
  if (!matched.gate) {
    throw new Error(`${meta.file}: step in job \`${job}\` (${JSON.stringify(stepSelector)}) has no \`if:\` gate`);
  }
  const base = typeof stepSelector === "string" ? readStep(workflowPath, job, stepSelector) : {};
  return Object.freeze({
    ...base,
    ...matched.gate,
    [GATE_BRAND]: true,
  });
}

function jobGate(workflowPath, job) {
  const meta = loadWorkflowMetadata(workflowPath);
  const jobMeta = meta.jobs.get(job);
  if (!jobMeta) throw new Error(`${meta.file}: unknown job \`${job}\``);
  if (!jobMeta.gate) throw new Error(`${meta.file}: job \`${job}\` has no job-level \`if:\` gate`);
  readJobCondition(workflowPath, job);
  return jobMeta.gate;
}

function conditionOf(target) {
  const raw = typeof target === "string" ? target : target?.condition;
  if (typeof raw !== "string") {
    throw new TypeError("expected a condition string or a gate object with a `condition` string");
  }
  return raw.trim();
}

function runs(gate, ctx, state = {}, tracker = REPO_TRACKER) {
  tracker.record(gate);
  return evaluate(gate.condition, ctx, state);
}

function mutant(target, from, to) {
  const condition = conditionOf(target);
  if (!condition.includes(from)) throw new Error("mutation matched nothing: " + from);
  return Object.freeze({
    [MUTANT_BRAND]: true,
    condition: condition.replace(from, to),
    sourceGateId: target?.gateId ?? null,
  });
}

function runsMutant(target, from, to, ctx, state = {}) {
  return evaluate(mutant(target, from, to).condition, ctx, state);
}

/* --- the semantics this evaluator has to get right ------------------------ */

equal(evaluate("${{ always() }}", {}), true, "always() is true");
equal(evaluate("always()", {}), true, "a bare condition parses the same as a wrapped one");
equal(evaluate("${{ success() }}", {}), true, "a successful run satisfies success()");
equal(evaluate("${{ success() }}", {}, { success: false }), false, "and a failed one does not");
equal(evaluate("${{ failure() }}", {}, { failure: true }), true, "failure() follows the run");
equal(evaluate("${{ cancelled() }}", {}, { cancelled: true }), true, "cancelled() follows the run");

equal(evaluate("true || false && false", {}), true, "&& binds tighter than ||");
equal(evaluate("(true || false) && false", {}), false, "parentheses override it");
equal(evaluate("!false", {}), true, "not() negates truthiness");
equal(evaluate("!''", {}), true, "and the empty string is not truthy");
equal(evaluate("env.X", { env: { X: "false" } }), true, "a non-empty string is truthy even when it is \"false\"");
equal(evaluate("env.X", { env: { X: "" } }), false, "while the empty string is not");

equal(evaluate("env.X == 'TRUE'", { env: { X: "true" } }), true, "string comparison is case-insensitive");
equal(evaluate("env.X == 'true'", { env: { X: "false" } }), false, "and it still compares the values");
equal(evaluate("'' == false", {}), true, "the empty string equals false, as GitHub documents");
equal(evaluate("'true' == true", {}), false, "but a string 'true' is not the boolean true");
equal(evaluate("null == ''", {}), true, "null equals the empty string");
equal(evaluate("env.MISSING == ''", {}), true, "a missing context property is null, so it equals ''");
equal(evaluate("env.MISSING != ''", {}), false, "which is the same fact, negated");

equal(
  evaluate("${{ steps.check.outcome == 'success' && env.CHANNEL == 'latest' }}", {
    steps: { check: { outcome: "success" } },
    env: { CHANNEL: "latest" },
  }),
  true,
  "nested context lookups (steps.*.outcome) are read",
);
equal(
  evaluate("${{ needs.canary.result == 'success' && needs.canary.outputs.ceiling_needed == 'true' }}", {
    needs: { canary: { result: "success", outputs: { ceiling_needed: "true" } } },
  }),
  true,
  "and so are needs.*.result and needs.*.outputs.*",
);
equal(
  evaluate("${{ needs.canary.result == 'success' }}", { needs: { canary: {} } }),
  false,
  "a missing output is null, not the string 'null'",
);

equal(truthy(0), false, "zero is falsy");
equal(equalish("A", "a"), true, "equalish is the comparison used everywhere");

throws(() => parse(""), /empty condition/, "an empty condition is refused");
throws(() => parse("env.X =="), /ended early/, "a truncated comparison is refused");
throws(() => parse("env.X == 'open"), /unterminated string/, "an unterminated string is refused");
throws(() => parse("mystery()"), /unknown function/, "an unknown function is refused");
throws(() => parse("a b"), /trailing input/, "trailing input is refused rather than ignored");
throws(() => parse("env.X == 'a' 'b'"), /trailing input/, "so is a missing operator");

/* --- rendering: the other use of the same language ------------------------ */

equal(
  render("ref ${{ github.ref }}", { github: { ref: "refs/heads/main" } }),
  "ref refs/heads/main",
  "render substitutes an expression inside text",
);
equal(
  render("${{ env.A }}/${{ env.B }}", { env: { A: "one", B: "two" } }),
  "one/two",
  "and every expression in the string, not only the first",
);
equal(render("${{ env.ON }}", { env: { ON: true } }), "true", "a boolean renders as its literal form");
equal(render("${{ env.OFF }}", { env: { OFF: false } }), "false", "including false, not the string 'false'");
equal(render("${{ env.N }}", { env: { N: 42 } }), "42", "a number renders as its digits");
equal(render("[${{ env.MISSING }}]", {}), "[]", "an absent value renders as the empty string, as GitHub does");
equal(
  render("${{ env.A == 'x' }}", { env: { A: "X" } }),
  "true",
  "rendering uses the same comparison semantics as a condition",
);
equal(render("${{ true && 'yes' || 'no' }}"), "yes", "the ternary idiom renders the chosen operand, not a boolean");
equal(render("${{ false && 'yes' || 'no' }}"), "no", "including the fallback");
equal(render("${{ 'a' && 'b' }}"), "b", "&& returns its last operand");
equal(render("${{ env.MISSING || 'default' }}"), "default", "|| returns the first truthy operand, so a default works");
equal(render("${{ 0 || 'zero-is-falsy' }}"), "zero-is-falsy", "including when the left is the number zero");
equal(evaluate("${{ 'a' && 'b' }}"), true, "while a condition only asks whether the operand is truthy");
throws(
  () => render("${{ env.MISSING }}", {}, {}, { strict: true }),
  /has no value in this render's context/,
  "strict rendering refuses a value the context does not have",
);
throws(() => render("${{ open"), /unterminated/, "an unterminated expression is refused, never left for bash");
throws(() => render("${{ }}"), /empty `\$\{\{ \}\}` expression/, "an empty expression is refused");
throws(() => render("${{ mystery() }}"), /unknown function/, "an unknown function is refused by the renderer too");

/* --- value functions, relational operators and index access (HCE-022) ----- */

equal(
  render("${{ toJSON(needs) }}", { needs: { a: 1, b: "x" } }),
  '{"a":1,"b":"x"}',
  "toJSON renders the JSON of a context value",
);
equal(evaluate("${{ github.run_number >= 5 }}", { github: { run_number: 5 } }), true, ">= compares numerically at boundary");
equal(
  evaluate("${{ github.run_number >= 5 }}", { github: { run_number: 10 } }),
  true,
  ">= compares multi-digit numbers numerically, not lexicographically",
);
equal(evaluate("${{ github.run_number >= 5 }}", { github: { run_number: 4 } }), false, ">= rejects values below threshold");
equal(evaluate("${{ github.run_number < 5 }}", { github: { run_number: 5 } }), false, "< compares numerically");
equal(evaluate("${{ github.run_number < 5 }}", { github: { run_number: 4 } }), true, "< accepts values below threshold");
equal(evaluate("${{ github.run_number <= 5 }}", { github: { run_number: 5 } }), true, "<= includes the boundary");
equal(evaluate("${{ contains(github.ref, 'main') }}", { github: { ref: "refs/heads/main" } }), true, "contains(...) is evaluated");
equal(
  evaluate("${{ contains(github.ref, 'main') }}", { github: { ref: "refs/heads/feature" } }),
  false,
  "contains(...) is false when the substring is absent",
);
equal(
  evaluate("${{ startsWith(github.ref, 'refs/heads/') }}", { github: { ref: "refs/heads/main" } }),
  true,
  "startsWith(...) is evaluated",
);
equal(
  evaluate("${{ startsWith(github.ref, 'refs/tags/') }}", { github: { ref: "refs/heads/main" } }),
  false,
  "startsWith(...) is false when the prefix does not match",
);
equal(
  evaluate("${{ steps['check']['outcome'] == 'success' }}", { steps: { check: { outcome: "success" } } }),
  true,
  "bracket index access reads a context value",
);
equal(
  evaluate("${{ github['ref'] == 'refs/heads/main' }}", { github: { ref: "refs/heads/main" } }),
  true,
  "a single bracket index reads a context value",
);

/* --- sweep hardening: YAML forms, gate identity, output refs, mutants ----- */

{
  // COV-001: diverse valid YAML representations of workflow `if:` gates and `run: |` isolation.
  const yamlSample = [
    "name: YAML Forms",
    "x-gate: &shared_gate",
    "  if: env.SHARED == 'true'",
    "jobs:",
    "  build:",
    "    if: >-",
    "      github.ref == 'refs/heads/main' &&",
    "      env.ENABLED != 'false'",
    "    outputs: { ready: '${{ steps.prep.outputs.ready }}' }",
    "    steps:",
    "    - if: 'env.MODE == ''canary''' # compact sequence item with `- if:` first and single-quote escape",
    "      name: Single-quoted compact step",
    "      run: |",
    "        # Embedded `if:` inside a literal block scalar is shell text, not a workflow gate:",
    "        if: not_a_yaml_gate",
    '    - name: Double-quoted step',
    '      if: "env.FLAG == \\"on\\" &&\\n  always()"',
    "      run: echo ok",
    "    - name: Literal block step",
    "      if: |-",
    "        steps.prep.outcome == 'success'",
    "        && always()",
    "      run: echo ok",
    "    - name: Next-line plain scalar step",
    "      if:",
    "        github.ref == 'refs/heads/main' # inline comment with: colon",
    "        && env.READY == '1'",
    "      run: echo ok",
    "    - { name: Flow step, \"if\": \"always()\", run: echo flow }",
    "    - name: Merged anchor step",
    "      <<: *shared_gate",
    "      run: echo merged",
  ].join("\r\n");

  const parsedMeta = extractWorkflowMetadata(yamlSample, ".github/workflows/synthetic-forms.yml");
  equal(
    parsedMeta.gates.map((g) => g.condition),
    [
      "github.ref == 'refs/heads/main' && env.ENABLED != 'false'",
      "env.MODE == 'canary'",
      'env.FLAG == "on" &&\n  always()',
      "steps.prep.outcome == 'success'\n&& always()",
      "github.ref == 'refs/heads/main' && env.READY == '1'",
      "always()",
      "env.SHARED == 'true'",
    ],
    "COV-001: YAML parser extracts folded, literal, quoted, multi-line plain, flow, compact `- if:`, merged, and CRLF gates while ignoring `run: |` lines",
  );
  equal(parsedMeta.jobs.get("build").outputs.has("ready"), true, "COV-001: flow-style job outputs are parsed");

  throws(
    () =>
      extractWorkflowMetadata(
        "jobs:\n  bad:\n    if:\n      nested: mapping\n    steps: []\n",
        ".github/workflows/bad-if.yml",
      ),
    /must be a scalar expression/,
    "COV-001: a non-scalar `if:` mapping is rejected rather than skipped",
  );
  throws(
    () =>
      extractWorkflowMetadata(
        "jobs:\n  bad:\n    steps:\n      - name: Misplaced\n        env:\n          if: always()\n",
        ".github/workflows/misplaced-if.yml",
      ),
    /unexpected `if:` key/,
    "COV-001: an unexpected `if:` key outside job/step level is rejected",
  );

  // COV-002: duplicate expression strings at distinct locations require separate evaluations.
  const duplicateGateWf = extractWorkflowMetadata(
    [
      "jobs:",
      "  release:",
      "    steps:",
      "      - name: First summary",
      "        if: always()",
      "        run: echo one",
      "      - name: Second summary",
      "        if: always()",
      "        run: echo two",
    ].join("\n"),
    ".github/workflows/duplicate-gates.yml",
  );
  const dupTracker = createCoverageTracker([duplicateGateWf]);
  const [firstGate, secondGate] = duplicateGateWf.gates;
  equal(runs(firstGate, {}, {}, dupTracker), true, "COV-002: first `always()` gate runs");
  throws(
    () => verifyWorkflowGates([duplicateGateWf], dupTracker),
    /Second summary.*no run shape evaluates `always\(\)` at this location/,
    "COV-002: covering one `always()` gate does not cover a second step with the identical expression",
  );
  equal(runs(secondGate, {}, {}, dupTracker), true, "COV-002: second `always()` gate runs at its own location");
  verifyWorkflowGates([duplicateGateWf], dupTracker);

  // COV-003: quoted literals and non-root `.needs` properties vs genuine `needs.<job>.outputs.<name>` references.
  equal(
    extractNeedsOutputRefs(
      "env.MSG != 'needs.ghost.outputs.fake' && env.DOC != 'it''s needs.ghost.outputs.escaped' && steps.needs.outputs.local == 'ok'",
    ),
    [],
    "COV-003: string literals (including escaped quotes) and `steps.needs.outputs.*` are not misread as cross-job output refs",
  );
  equal(
    extractNeedsOutputRefs(
      "toJSON((needs)['propose-ceiling'].outputs['ceiling_needed']) != '' && NEEDS.canary.OUTPUTS.flag == 'true'",
    ),
    [
      { kind: "exact", job: "propose-ceiling", output: "ceiling_needed" },
      { kind: "exact", job: "canary", output: "flag" },
    ],
    "COV-003: parenthesized, bracket-indexed, function-wrapped, and case-insensitive `needs.*.outputs.*` paths are extracted",
  );

  const outputContractWf = extractWorkflowMetadata(
    [
      "jobs:",
      "  producer:",
      "    outputs:",
      "      declared_out: ${{ steps.s.outputs.v }}",
      "    steps:",
      "      - id: s",
      "        run: echo ok",
      "  consumer_ok:",
      "    needs: producer",
      "    if: \"env.NOTE != 'needs.producer.outputs.undeclared' && needs['producer'].outputs['declared_out'] == '1'\"",
      "    steps: []",
    ].join("\n"),
    ".github/workflows/output-ok.yml",
  );
  const outOkTracker = createCoverageTracker([outputContractWf]);
  runs(outputContractWf.gates[0], { env: { NOTE: "x" }, needs: { producer: { outputs: { declared_out: "1" } } } }, {}, outOkTracker);
  verifyWorkflowGates([outputContractWf], outOkTracker);

  const brokenOutputWf = extractWorkflowMetadata(
    [
      "jobs:",
      "  producer:",
      "    outputs:",
      "      declared_out: ${{ steps.s.outputs.v }}",
      "    steps: []",
      "  consumer_bad:",
      "    needs: producer",
      "    if: toJSON(needs['producer']['outputs']['missing_out']) != ''",
      "    steps: []",
    ].join("\n"),
    ".github/workflows/output-bad.yml",
  );
  const outBadTracker = createCoverageTracker([brokenOutputWf]);
  runs(brokenOutputWf.gates[0], { needs: { producer: { outputs: {} } } }, {}, outBadTracker);
  throws(
    () => verifyWorkflowGates([brokenOutputWf], outBadTracker),
    /reads needs\.producer\.outputs\.missing_out, but job `producer` declares no such output/,
    "COV-003: undeclared bracket-referenced job output inside function call is rejected by sweep",
  );

  // COV-004: intentionally broken/mutated conditions cannot satisfy repository coverage.
  const mutantWf = extractWorkflowMetadata(
    [
      "jobs:",
      "  deploy:",
      "    steps:",
      "      - name: Guarded publish",
      "        if: env.TOKEN != '' && env.VERIFY != 'true'",
      "        run: echo publish",
      "      - name: Fallback gate",
      "        if: env.TOKEN != '' || env.VERIFY != 'true'",
      "        run: echo fallback",
    ].join("\n"),
    ".github/workflows/mutant-isolation.yml",
  );
  const mutTracker = createCoverageTracker([mutantWf]);
  const [publishGate] = mutantWf.gates;

  // Mutating `publishGate` (`&&` -> `||`) produces the exact expression string of `Fallback gate`,
  // yet neither `Guarded publish` nor `Fallback gate` receives coverage credit.
  equal(
    runsMutant(publishGate, "&&", "||", { env: { TOKEN: "", VERIFY: "false" } }),
    true,
    "COV-004: runsMutant evaluates the broken operator expression",
  );
  throws(
    () => runs(mutant(publishGate, "&&", "||"), { env: { TOKEN: "t", VERIFY: "false" } }, {}, mutTracker),
    /requires an unmodified workflow gate/,
    "COV-004: passing a mutant() result directly to runs() is refused",
  );
  throws(
    () =>
      runs(
        { ...publishGate, [GATE_BRAND]: true, condition: "env.TOKEN != '' || env.VERIFY != 'true'" },
        { env: { TOKEN: "t", VERIFY: "false" } },
        {},
        mutTracker,
      ),
    /condition was altered from canonical workflow YAML/,
    "COV-004: passing a forged gate descriptor with an altered condition to runs() is refused",
  );
  equal(mutTracker.coveredGateIds.size, 0, "COV-004: zero gates were credited by mutant evaluations");
  throws(
    () => verifyWorkflowGates([mutantWf], mutTracker),
    /Guarded publish.*no run shape evaluates/,
    "COV-004: repository coverage verification still fails after mutant evaluations",
  );
}

/* --- the real conditions, in every run shape ------------------------------ */

const readback = stepGate(workflow, "deploy", "Read back what the deployed repository now holds");
const gate = stepGate(workflow, "deploy", "Fail when no push credential is configured (main)");
const warning = stepGate(workflow, "deploy", "Explain the skipped push on a non-main ref");
const summary = stepGate(workflow, "deploy", "Summarise what this run published");
const push = stepGate(workflow, "deploy", "Commit and push (triggers Streamlit Cloud redeploy)");

// The job maps both credentials from secrets and the dispatch input to env, so a step sees
// them as strings: '' when the secret is absent, 'true'/'false' for the boolean input.
// There are two credentials because the one this repository has is a deploy key on the
// deployed repository; a token also works, and either is enough to push.
function context({ token = "", key = "", verify = "false", ref = "refs/heads/main" } = {}) {
  return {
    env: { STREAMLIT_PUSH_TOKEN: token, STREAMLIT_DEPLOY_KEY: key, VERIFY_PUBLISHED: verify },
    github: { ref },
  };
}

const shapes = [
  {
    name: "a push on main with the token",
    context: context({ token: "token" }),
    runs: { readback: true, gate: false, warning: false, summary: true, push: true },
  },
  {
    name: "a verify-only dispatch on main",
    context: context({ verify: "true" }),
    runs: { readback: true, gate: false, warning: false, summary: true, push: false },
  },
  {
    // The token is configured, but the dispatch says verify only. The read-back needs
    // the token; the push must not take it as permission to publish.
    name: "a verify-only dispatch on main with a token configured",
    context: context({ token: "token", verify: "true" }),
    runs: { readback: true, gate: false, warning: false, summary: true, push: false },
  },
  {
    name: "a push on main with the deploy key",
    context: context({ key: "KEY" }),
    runs: { readback: true, gate: false, warning: false, summary: true, push: true },
  },
  {
    // The push is a publish in both credential shapes; the key only changes how it
    // authenticates, never whether a verify-only dispatch may publish.
    name: "a verify-only dispatch on main with a deploy key configured",
    context: context({ key: "KEY", verify: "true" }),
    runs: { readback: true, gate: false, warning: false, summary: true, push: false },
  },
  {
    // No credential at all: the one shape that may not push, and may not let the read-back
    // stand for a push either.
    name: "a push on main without any credential",
    context: context({}),
    runs: { readback: false, gate: true, warning: false, summary: true, push: false },
  },
  {
    name: "a push on another ref with the deploy key",
    context: context({ key: "KEY", ref: "refs/heads/feature" }),
    runs: { readback: true, gate: false, warning: false, summary: true, push: false },
  },
  {
    name: "a push on another ref without any credential",
    context: context({ ref: "refs/heads/feature" }),
    runs: { readback: false, gate: false, warning: true, summary: true, push: false },
  },
  {
    // The warning explains a push that was skipped for want of a credential, not one
    // nobody asked for: a verify-only dispatch carries none on any ref, and the summary
    // already says "Verified, not published". It is the non-main half of the gate
    // above, so it has the gate's dispatch clause.
    name: "a verify-only dispatch on another ref",
    context: context({ verify: "true", ref: "refs/heads/feature" }),
    runs: { readback: true, gate: false, warning: false, summary: true, push: false },
  },
  {
    // `inputs.verify_published` is a boolean input defaulting to false, so an unmapped
    // value is the string "false" here; '' must behave the same way.
    name: "a push on main where the input is unset",
    context: context({ verify: "", key: "KEY" }),
    runs: { readback: true, gate: false, warning: false, summary: true, push: true },
  },
  {
    name: "a push on main where the input is unset and no credential is configured",
    context: context({ verify: "" }),
    runs: { readback: false, gate: true, warning: false, summary: true, push: false },
  },
];

const steps = { readback, gate, warning, summary, push };
for (const shape of shapes) {
  for (const [name, step] of Object.entries(steps)) {
    equal(
      runs(step, shape.context),
      shape.runs[name],
      `${shape.name}: ${name} should ${shape.runs[name] ? "run" : "not run"} (${step.condition})`,
    );
  }
}

// A condition that is "almost right" is the failure this file exists for: an `||` where
// `&&` was meant, a negated comparison dropped. These mutate the real conditions — the
// same text with one operator changed — and require the shape that should have run to
// stop running, so a matrix that could not distinguish them would fail here.
//
// The read-back's own dispatch clause, not the first `||` in it: with two credentials
// before it, flipping the first operator leaves `verify == 'true'` deciding the result
// and the mutant would read as correct. The clause that lets a verify-only run read the
// deployment is the one this mutates.
equal(
  runsMutant(
    readback,
    "|| env.VERIFY_PUBLISHED == 'true'",
    "&& env.VERIFY_PUBLISHED == 'true'",
    context({ verify: "true" }),
  ),
  false,
  "a verify dispatch stops running the read-back when its own clause becomes &&",
);
equal(
  runsMutant(
    readback,
    "|| env.VERIFY_PUBLISHED == 'true'",
    "&& env.VERIFY_PUBLISHED == 'true'",
    context({ token: "token", verify: "true" }),
  ),
  true,
  "and a run that has a token reads the deployment whatever the operator: the credential is what it reads with",
);
equal(
  runsMutant(gate, "env.VERIFY_PUBLISHED != 'true'", "env.VERIFY_PUBLISHED == 'true'", context({ verify: "true" })),
  true,
  "a verify dispatch would trip the token gate if its negation were dropped",
);
equal(
  runsMutant(warning, "github.ref != 'refs/heads/main'", "github.ref == 'refs/heads/main'", context({})),
  true,
  "a tokenless main run would take the non-main warning if its comparison were flipped",
);
equal(
  runsMutant(
    warning,
    " && env.VERIFY_PUBLISHED != 'true'",
    "",
    context({ verify: "true", ref: "refs/heads/feature" }),
  ),
  true,
  "without its dispatch clause the warning would annotate a verify-only run it was not asked to publish",
);
equal(
  runsMutant(push, " && env.VERIFY_PUBLISHED != 'true'", "", context({ token: "token", verify: "true" })),
  true,
  "without its dispatch clause the push would publish from a verify-only dispatch",
);

/* --- the other workflows' gates, decided rather than read ----------------- */

// The release's remaining conditions: which staging checkout runs, and the summary that
// must run even after something above it failed.
const stagingClone = stepGate(workflow, "deploy", "Check out streamlit repo for staging (no token needed)");
const tokenClone = stepGate(workflow, "deploy", "Check out streamlit repo (health_app.py)");
const verified = stepGate(workflow, "deploy", "Publish the verification to the run summary");
equal(runs(stagingClone, context({})), true, "the public staging clone runs without a token");
equal(runs(stagingClone, context({ token: "token" })), false, "and is skipped when the token can clone with credentials");
equal(runs(tokenClone, context({ token: "token" })), true, "the credentialed checkout runs with a token");
equal(runs(tokenClone, context({})), false, "and not without one");
equal(runs(verified, {}, { success: false, failure: true }), true, "the verification summary is published even when the run failed");

// The canary's gates. Neither is on the release path, and a typo in either would stop
// the tamper self-test or the ceiling review without a parse error: exactly the kind of
// gate the old sweep read and believed.
const canaryWorkflow = path.join(root, ".github/workflows/streamlit-canary.yml");
const tamper = stepGate(canaryWorkflow, "canary", "Tamper the fetched pair (self-test only)");
const ceiling = stepGate(canaryWorkflow, "canary", "Decide whether the ceiling should move");
const proposal = jobGate(canaryWorkflow, "propose-ceiling");
const liftGate = stepGate(canaryWorkflow, "propose-ceiling", "Fail when a warranted lift cannot be proposed");

equal(runs(tamper, { env: { SELF_TEST: "true" } }), true, "the canary tampers the pair when the dispatch asks");
equal(runs(tamper, { env: { SELF_TEST: "false" } }), false, "and not on an ordinary run");
equal(
  runs(ceiling, { env: { CHANNEL: "latest", SELF_TEST: "false" }, steps: { check: { outcome: "success" } } }),
  true,
  "a green stable canary decides whether to move the ceiling",
);
equal(
  runs(ceiling, { env: { CHANNEL: "prerelease", SELF_TEST: "false" }, steps: { check: { outcome: "success" } } }),
  false,
  "a prerelease does not",
);
equal(
  runs(ceiling, { env: { CHANNEL: "latest", SELF_TEST: "false" }, steps: { check: { outcome: "failure" } } }),
  false,
  "nor does a failed check",
);
equal(
  runs(ceiling, { env: { CHANNEL: "latest", SELF_TEST: "true" }, steps: { check: { outcome: "success" } } }),
  false,
  "nor a self-test run",
);
equal(
  runs(proposal, { needs: { canary: { result: "success", outputs: { ceiling_needed: "true" } } } }),
  true,
  "the proposal job runs when the canary says the ceiling should move",
);
equal(
  runs(proposal, { needs: { canary: { result: "failure", outputs: { ceiling_needed: "true" } } } }),
  false,
  "but not when the canary failed",
);
equal(
  runs(proposal, { needs: { canary: { result: "success", outputs: { ceiling_needed: "false" } } } }),
  false,
  "nor when it says the ceiling should not move",
);
equal(runs(proposal, { needs: { canary: { result: "success", outputs: {} } } }), false, "nor when the output is missing");
equal(runs(liftGate, { env: { STREAMLIT_PUSH_TOKEN: "" } }), true, "a warranted lift without a token fails instead of passing quietly");
equal(runs(liftGate, { env: { STREAMLIT_PUSH_TOKEN: "token" } }), false, "and with one it does not");

// Parsing cannot see these: both conditions are well-formed and both decide false.
// Evaluation in a shape where the gate should run is what makes them fail here.
equal(
  runsMutant(
    proposal,
    "ceiling_needed",
    "ceiling_need",
    { needs: { canary: { result: "success", outputs: { ceiling_needed: "true" } } } },
  ),
  false,
  "a misspelled output name stops the proposal it should have started",
);
equal(
  runsMutant(
    ceiling,
    "env.CHANNEL",
    "env.CHANEL",
    { env: { CHANNEL: "latest", SELF_TEST: "false" }, steps: { check: { outcome: "success" } } },
  ),
  false,
  "and a misspelled env name stops the ceiling decision",
);

// The credential check's alert job: runs on main whether the check failed (to open or
// update the issue) or passed (to close it), and stays off other refs so a branch
// dispatch cannot run with the job's issues-write token.
const credentialWorkflow = path.join(root, ".github/workflows/streamlit-credential.yml");
const credentialAlert = jobGate(credentialWorkflow, "alert");
equal(
  runs(credentialAlert, { github: { ref: "refs/heads/main" } }, { success: false, failure: true }),
  true,
  "the credential alert runs on main when the check fails",
);
equal(
  runs(credentialAlert, { github: { ref: "refs/heads/main" } }, { success: true }),
  true,
  "the credential alert also runs on main when the check passes, so it can close an open issue",
);
equal(
  runs(credentialAlert, { github: { ref: "refs/heads/feature" } }, { success: false, failure: true }),
  false,
  "a branch dispatch does not run the credential alert on failure",
);
equal(
  runs(credentialAlert, { github: { ref: "refs/heads/feature" } }, { success: true }),
  false,
  "nor does a branch dispatch run it on success",
);
equal(
  runsMutant(
    credentialAlert,
    "&&",
    "||",
    { github: { ref: "refs/heads/feature" } },
    { success: false, failure: true },
  ),
  true,
  "with || instead of &&, a branch dispatch would run the alert job",
);
equal(
  runsMutant(
    credentialAlert,
    "always()",
    "success()",
    { github: { ref: "refs/heads/main" } },
    { success: false, failure: true },
  ),
  false,
  "without always(), a failed credential check would skip the alert that reports it",
);

/* --- every gate location in the repository parses and is decided ---------- */

const workflowDir = path.join(root, ".github/workflows");
const files = fs.readdirSync(workflowDir).filter((name) => /\.ya?ml$/.test(name)).sort();
const allWorkflows = files.map((file) => loadWorkflowMetadata(path.join(workflowDir, file)));

verifyWorkflowGates(allWorkflows, REPO_TRACKER);

const allGates = allWorkflows.flatMap((wf) => wf.gates);
equal(
  allGates.filter((g) => !REPO_TRACKER.isCovered(g)).map((g) => g.gateId),
  [],
  `every job and step gate location in the repository was decided by a run shape (${allGates.length} gates)`,
);
ok(allGates.length >= 15, `and the sweep saw every workflow, not one of them (${files.length} files)`);
equal(files.includes("deploy-streamlit.yml"), true, "the sweep includes the release workflow");

console.log("Passed " + checks + " workflow-condition assertions.");
