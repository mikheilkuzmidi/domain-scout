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

// Only the sequences this tool binds. A terminal emits plenty more, and an
// unrecognised one is reported as null so the caller can ignore it rather than
// act on a guess.
const SEQUENCES = new Map([
  ["\u001b[A", "up"],
  ["\u001b[B", "down"],
  ["\u001b[C", "right"],
  ["\u001b[D", "left"],
  ["\u001b[H", "home"],
  ["\u001b[F", "end"],
  ["\u001b[5~", "pageup"],
  ["\u001b[6~", "pagedown"],
  ["\u001bOA", "up"],
  ["\u001bOB", "down"],
  ["\u001bOC", "right"],
  ["\u001bOD", "left"],
  ["\r", "enter"],
  ["\n", "enter"],
  ["\u0003", "ctrl-c"],
  ["\u0004", "ctrl-d"],
  ["\u001b", "escape"],
  ["\t", "tab"],
  ["\u007f", "backspace"],
  [" ", "space"],
  ["\b", "backspace"],
]);

/**
 * The longest sequence is four bytes, so a match is attempted longest first.
 * Trying shortest first would read "\u001b[A" as a bare escape followed by two
 * letters, which is a quit followed by two unknown keys.
 */
const LENGTHS = [4, 3, 2, 1];

function decode(chunk) {
  const text = typeof chunk === "string" ? chunk : chunk.toString("utf8");
  const keys = [];
  let index = 0;
  while (index < text.length) {
    let matched = null;
    for (const length of LENGTHS) {
      const slice = text.slice(index, index + length);
      if (slice.length !== length) continue;
      const name = SEQUENCES.get(slice);
      if (name) {
        matched = { name, length };
        break;
      }
    }
    if (matched) {
      keys.push(matched.name);
      index += matched.length;
      continue;
    }
    const character = text[index];
    // A printable character is reported as itself, lowercased, so a caller can
    // bind "c" without caring about caps lock.
    if (character >= " " && character !== "\u007f") {
      keys.push(character.toLowerCase());
    } else {
      keys.push(null);
    }
    index += 1;
  }
  return keys.filter((key) => key !== null);
}

module.exports = { decode, SEQUENCES };
