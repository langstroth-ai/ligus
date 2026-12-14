// Splitting a markdown reply into top-level blocks, so a streaming reply can
// re-parse only its last (still growing) block and keep the finished ones as
// they are. The split must never change what the reply renders as: each block
// parsed alone has to give exactly what the same text gives inside the whole
// document. So it is conservative, and anything it can't be sure of stays in
// one block (merging is always safe; it only costs a bigger re-parse).
//
// A block boundary is a blank line outside a fenced code block, unless the
// next line could continue what came before it:
//   - it is indented (a list item's continuation, an indented code block);
//   - it starts a list item and the block so far has one (a loose list).
// A document that uses constructs that reach across blank lines by reference
// (link reference definitions, footnotes) or raw HTML blocks that may contain
// blank lines is not split at all.

const FENCE_OPEN = /^ {0,3}(`{3,}|~{3,})(.*)$/;
const LIST_ITEM = /^\s*(?:[-+*]|\d{1,9}[.)])(?:\s|$)/;
const BLANK = /^\s*$/;
// Link reference definitions and footnotes bind across the whole document,
// including a definition inside a blockquote or list item (`> [x]: url`,
// `- [x]: url`); these HTML block kinds run until their end tag, across blank
// lines.
const UNSPLITTABLE =
  /^[ \t]*(?:(?:>|[-+*]|\d{1,9}[.)])[ \t]*)*\[[^\]\n]+\]:|\[\^|^ {0,3}<(?:pre|script|style|textarea|!--|\?|![A-Za-z]|!\[CDATA\[)/im;

export function splitMarkdownBlocks(src: string): string[] {
  if (!src) return [];
  if (UNSPLITTABLE.test(src)) return [src];
  const lines = src.split("\n");
  const blocks: string[] = [];
  let cur: string[] = [];
  let curHasList = false;
  // Blank lines seen since the last content line (outside a fence).
  let gap: string[] = [];
  // The open fence: its character and length.
  let fence: { ch: string; len: number } | null = null;

  const flush = () => {
    if (cur.length) blocks.push(cur.join("\n"));
    cur = [];
    curHasList = false;
  };

  for (const line of lines) {
    if (fence) {
      cur.push(line);
      const close = new RegExp(`^ {0,3}${fence.ch === "`" ? "`" : "~"}{${fence.len},}\\s*$`);
      if (close.test(line)) fence = null;
      continue;
    }
    if (BLANK.test(line)) {
      if (cur.length) gap.push(line);
      continue;
    }
    if (gap.length) {
      const continues = /^[ \t]/.test(line) || (curHasList && LIST_ITEM.test(line));
      if (continues) cur.push(...gap);
      else flush();
      gap = [];
    }
    cur.push(line);
    if (LIST_ITEM.test(line)) curHasList = true;
    const open = FENCE_OPEN.exec(line);
    if (open && !(open[1][0] === "`" && open[2].includes("`"))) fence = { ch: open[1][0], len: open[1].length };
  }
  flush();
  return blocks;
}
