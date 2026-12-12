"use strict";

/**
 * Turning raw bytes from a terminal into key names.
 *
 * In raw mode stdin delivers bytes, not events, and one chunk can carry more
 * than one keypress: hold an arrow key and the escape sequences arrive glued
 * together. So this decodes a chunk into a list rather than a single key, which
 * is the difference between a list that scrolls smoothly and one that jumps a
 * row per chunk no matter how long the key was held.
 */

// Only the sequences this tool binds. A terminal emits plenty more: those are
// read in full and dropped, so Shift+Arrow, a function key or Alt with a letter
// can never be mistaken for Escape and close the program.
const CSI = new Map([
  ["A", "up"], ["B", "down"], ["C", "right"], ["D", "left"],
  ["H", "home"], ["F", "end"], ["1~", "home"], ["7~", "home"], ["4~", "end"], ["8~", "end"],
  ["5~", "pageup"], ["6~", "pagedown"], ["Z", "backtab"],
]);
const SINGLE = new Map([
  ["\r", "enter"], ["\n", "enter"], ["\u0003", "ctrl-c"], ["\u0004", "ctrl-d"],
  ["\t", "tab"], ["\u007f", "backspace"], ["\b", "backspace"], [" ", "space"],
]);
// Kept for callers that list the bound sequences.
const SEQUENCES = new Map([
  ...[...CSI].map(([body, name]) => ["\u001b[" + body, name]),
  ["\u001bOA", "up"], ["\u001bOB", "down"], ["\u001bOC", "right"], ["\u001bOD", "left"],
  ["\u001bOH", "home"], ["\u001bOF", "end"],
  ...SINGLE, ["\u001b", "escape"],
]);

/**
 * Decode one chunk into key names. An escape sequence is consumed up to its
 * final byte whether or not it is bound. A lone ESC at the end of a chunk is the
 * Escape key, because a terminal writes a whole sequence at once.
 */
function decode(chunk) {
  const text = typeof chunk === "string" ? chunk : chunk.toString("utf8");
  const keys = [];
  let index = 0;
  while (index < text.length) {
    const character = text[index];
    if (character === "\u001b") {
      const next = text[index + 1];
      if (next === undefined) {
        keys.push("escape");
        index += 1;
      } else if (next === "[" || next === "O") {
        let end = index + 2;
        while (end < text.length && !/[@-~]/.test(text[end])) end += 1;
        const body = text.slice(index + 2, end + 1);
        const name = CSI.get(body);
        if (name) keys.push(name);
        index = end + 1;
      } else if (next === "\u001b") {
        keys.push("escape");
        index += 1;
      } else {
        index += 2; // Alt with a key: not bound.
      }
      continue;
    }
    if (SINGLE.has(character)) {
      keys.push(SINGLE.get(character));
    } else if (character >= " ") {
      // A printable character is reported as itself, lowercased, so a caller
      // can bind "c" without caring about caps lock.
      keys.push(character.toLowerCase());
    }
    index += 1;
  }
  return keys;
}

module.exports = { decode, SEQUENCES };
