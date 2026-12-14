import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render } from "@testing-library/react";
import { Markdown } from "./Markdown";
import { splitMarkdownBlocks } from "@/lib/markdownBlocks";
import { enablePerfProbe, probeGet, resetPerfProbe } from "@/lib/perfProbe";

vi.mock("@/lib/ipc", () => ({ openExternal: () => Promise.resolve() }));
// Highlighting resolves asynchronously and swaps the code element; keep the
// comparison on the parse itself.
vi.mock("@/lib/highlight", () => ({ highlightCode: () => Promise.resolve(null) }));

// Replies that exercise every construct the splitter has to respect.
const SAMPLES: Record<string, string> = {
  paragraphs: "First paragraph\nwith a break.\n\nSecond **bold** paragraph.\n\n\n\nThird after several blanks.",
  headings: "# Title\n\nSome text.\n\n## Sub\n\nMore text\n===\n\nafter a setext heading",
  fenceWithBlanks: "Here:\n\n```ts\nconst a = 1;\n\n\nconst b = 2;\n```\n\nAnd done.",
  tildeFence: "~~~\n```\nnot a close\n\n~~~\n\ntext",
  unclosedFence: "Start\n\n```py\nprint(1)\n\nprint(2)",
  tightList: "- one\n- two\n- three\n\nAfter the list.",
  looseList: "- one\n\n- two\n\n- three\n\nAfter.",
  orderedLoose: "1. first\n\n2. second\n\n10. tenth\n\nend",
  listContinuation: "- item\n\n  continued paragraph\n\n      indented code inside\n\n- next item",
  indentedCode: "Text\n\n    code line 1\n\n    code line 2\n\nText again",
  quotes: "> quoted\n> more\n\n> a second quote\n\nplain",
  table: "| a | b |\n|---|---|\n| 1 | 2 |\n\nbelow the table",
  tasks: "- [ ] todo\n- [x] done\n\ntext",
  refs: "See [the docs][d].\n\n[d]: https://example.com/docs",
  footnote: "A claim[^1].\n\n[^1]: The source.",
  quotedRef: "see [x]\n\n> [x]: http://e.com",
  listRef: "see [y]\n\n- [y]: http://e.com\n\nafter",
  htmlComment: "<!-- a\n\nb -->\n\ntext",
  mention: "Thanks @you, here it is.\n\nAnd again @you.",
  thematic: "above\n\n---\n\nbelow\n\n* * *\n\nend",
  crlf: "one\r\n\r\ntwo\r\n- a\r\n\r\n- b\r\n",
  nestedList: "- a\n  - b\n\n  - c\n- d\n\nfin",
};

function html(content: string, streaming: boolean) {
  const { container, unmount } = render(<Markdown content={content} streaming={streaming} youName="Mike" youIsMe />);
  const out = container.innerHTML;
  unmount();
  return out;
}

describe("streaming markdown blocks", () => {
  for (const [name, text] of Object.entries(SAMPLES)) {
    it(`renders ${name} exactly as a whole parse`, () => {
      expect(html(text, true)).toBe(html(text, false));
    });
  }

  it("renders every prefix of a reply exactly as a whole parse", () => {
    // Token by token, as a reply streams in.
    const text = Object.values(SAMPLES).slice(0, 12).join("\n\n");
    for (let n = 1; n <= text.length; n += 5) {
      const prefix = text.slice(0, n);
      expect(html(prefix, true)).toBe(html(prefix, false));
    }
  }, 30_000);

  it("splits at blank lines but keeps fences, lists and indented continuations whole", () => {
    expect(splitMarkdownBlocks("a\n\nb")).toEqual(["a", "b"]);
    expect(splitMarkdownBlocks("```\nx\n\ny\n```\n\nz")).toEqual(["```\nx\n\ny\n```", "z"]);
    expect(splitMarkdownBlocks("- a\n\n- b\n\nc")).toEqual(["- a\n\n- b", "c"]);
    expect(splitMarkdownBlocks("p\n\n    code")).toEqual(["p\n\n    code"]);
    expect(splitMarkdownBlocks("x[^1]\n\n[^1]: y")).toEqual(["x[^1]\n\n[^1]: y"]);
  });
});

describe("streaming markdown cache", () => {
  beforeEach(() => {
    resetPerfProbe();
    enablePerfProbe();
  });
  afterEach(() => enablePerfProbe(false));

  it("re-parses only the last block as tokens arrive", () => {
    const finished = Array.from({ length: 30 }, (_, i) => `Paragraph ${i} with some **markdown**.`).join("\n\n");
    const { rerender } = render(<Markdown content={`${finished}\n\nThe last`} streaming />);
    const afterFirst = probeGet("markdown-parse");
    expect(afterFirst).toBe(31);
    for (const tail of [" block", " block grows", " block grows on"]) {
      rerender(<Markdown content={`${finished}\n\nThe last${tail}`} streaming />);
    }
    // One parse per token, not one per block per token.
    expect(probeGet("markdown-parse") - afterFirst).toBe(3);
  });
});
