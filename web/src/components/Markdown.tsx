import { Fragment, memo, isValidElement, useEffect, useMemo, useState, type ReactNode } from "react";
import ReactMarkdown, { type Components } from "react-markdown";
import remarkBreaks from "remark-breaks";
import remarkGfm from "remark-gfm";
import { highlightCode } from "@/lib/highlight";
import { remarkYouMention } from "@/lib/mentions";
import { openExternal } from "@/lib/ipc";
import { splitMarkdownBlocks } from "@/lib/markdownBlocks";
import { probeCount } from "@/lib/perfProbe";

/// Pull the fence language ("language-ts" → "ts") off the inner <code> element
/// that react-markdown puts inside <pre>, so the block can label + highlight it.
function codeLanguage(children: ReactNode): string {
  const el = Array.isArray(children) ? children[0] : children;
  if (isValidElement(el)) {
    const cls = (el.props as { className?: string }).className ?? "";
    const m = /language-([\w-]+)/.exec(cls);
    if (m) return m[1];
  }
  return "";
}

/// Recursively collect the text of a React node tree — used to copy a fenced code
/// block's SOURCE (what the user actually wants) rather than reading the rendered
/// DOM's `innerText` (which jsdom doesn't implement, so tests passed vacuously, and
/// which is layout-normalized rather than the literal source). #97
export function nodeText(node: ReactNode): string {
  if (node == null || typeof node === "boolean") return "";
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(nodeText).join("");
  if (isValidElement(node)) {
    return nodeText((node.props as { children?: ReactNode }).children);
  }
  return "";
}

/// The text the Copy button puts on the clipboard for a code block's source.
///
/// A fenced code block's source always ends with a newline. Pasting that into a
/// terminal runs the command immediately instead of leaving it at the prompt, so
/// strip every trailing line break (LF or CRLF). Interior blank lines, leading
/// indentation and trailing spaces before the final break are kept.
export function copyText(source: string): string {
  return source.replace(/(?:\r?\n)+$/, "");
}

/// Only open links with a safe scheme. react-markdown's default urlTransform
/// already neutralizes `javascript:`/`data:` hrefs, but this is defense-in-depth
/// so a future config change (adding rehype-raw or a custom urlTransform) can't
/// turn a synced/agent-authored link into a code-execution or exfil vector.
const SAFE_LINK = /^(https?:|mailto:)/i;

/// Open a link that passed `safeHref` in the system browser (`window.open`
/// never reaches it from the Tauri webview). Only http(s): the backend
/// refuses anything else, so a mailto: link stays inert.
function openLink(safe: string) {
  if (/^https?:/i.test(safe)) void openExternal(safe).catch(() => {});
}
function safeHref(href: string | undefined): string | null {
  const h = href?.trim();
  // Require an explicit safe scheme. Anything else — javascript:/data:/vbscript:,
  // scheme-relative, or bare relative — is not opened.
  return h && SAFE_LINK.test(h) ? h : null;
}

/// The host of a URL for a label, or null when it doesn't parse. Synced text
/// can carry a malformed URL, and a throw here would take the chat view down.
function hostOf(url: string): string | null {
  try {
    return new URL(url).host || null;
  } catch {
    return null;
  }
}

/// How each element renders. Module-level so it is the same object on every
/// render (react-markdown treats a new one as a change).
const COMPONENTS: Components = {
  a: ({ href, children }) => {
    const safe = safeHref(href);
    return (
      <a
        href={safe ?? undefined}
        // Never let a link navigate the app's own webview away; only open
        // links that pass the scheme allowlist in a new window.
        onClick={(e) => {
          e.preventDefault();
          if (safe) openLink(safe);
        }}
        className="underline decoration-dotted underline-offset-2"
        style={{ color: "var(--ligus-accent-ink)" }}
      >
        {children}
      </a>
    );
  },
  // Never load a remote image on render: message text is agent or
  // member authored, and ![](https://host/?q=<secret>) would send the
  // secret with no click (the CSP allows https: images). Show it as a
  // link the reader can choose to open.
  img: ({ src, alt }) => {
    const safe = safeHref(typeof src === "string" ? src : undefined);
    const label = `image: ${alt || (safe && hostOf(safe)) || "unavailable"}`;
    return safe ? (
      <a
        href={safe}
        onClick={(e) => {
          e.preventDefault();
          openLink(safe);
        }}
        className="underline decoration-dotted underline-offset-2"
        style={{ color: "var(--ligus-accent-cool)" }}
      >
        [{label}]
      </a>
    ) : (
      <span>[{label}]</span>
    );
  },
  pre: ({ children }) => <CodeBlock>{children}</CodeBlock>,
  code: ({ className, children }) => (
    // Inline code (block code is handled by the `pre` wrapper above).
    <code
      className={className}
      style={{
        background: "color-mix(in srgb, var(--ligus-ink) 18%, transparent)",
        borderRadius: "4px",
        padding: "0.1em 0.35em",
        fontSize: "0.9em",
      }}
    >
      {children}
    </code>
  ),
};

const PLUGINS = [remarkGfm, remarkBreaks];

/// One react-markdown parse of `content`. Memoized, so a block whose text is
/// unchanged is not parsed again.
const MarkdownTree = memo(function MarkdownTree({
  content,
  youName,
  youIsMe,
}: {
  content: string;
  youName?: string;
  youIsMe: boolean;
}) {
  probeCount("markdown-parse");
  const plugins = useMemo(
    () => (youName ? [...PLUGINS, remarkYouMention({ name: youName, me: youIsMe })] : PLUGINS),
    [youName, youIsMe],
  );
  return (
    <ReactMarkdown remarkPlugins={plugins} components={COMPONENTS}>
      {content}
    </ReactMarkdown>
  );
});

/// GitHub-flavored markdown for chat messages. Memoized on `content` so it only
/// re-parses when the text actually changes.
///
/// `streaming`: the text is a reply still arriving, growing at its end. It is
/// split into top-level blocks (lib/markdownBlocks) and each is parsed on its
/// own, so a new token re-parses only the last block rather than the whole
/// reply. The split never changes what renders: a finished reply renders the
/// same either way, and the persisted copy is parsed whole.
///
/// `remark-breaks` keeps single newlines as line breaks. Runtime output (Claude
/// Code especially) uses bare newlines for meaningful line structure, and plain
/// markdown would reflow those into one run-on paragraph — which also made text
/// visibly re-wrap the moment a streaming bubble retired into its persisted copy.
///
/// `youName`: for an agent's reply that writes `@you`, the requester it
/// addresses — each `@you` is shown as `@<youName>` (mention styling; marked
/// "mentions you" when `youIsMe`). Display only; `content` is not changed.
export const Markdown = memo(function Markdown({
  content,
  youName,
  youIsMe = false,
  size = "md",
  className = "",
  streaming = false,
}: {
  content: string;
  youName?: string;
  youIsMe?: boolean;
  /// Type size: `md` for chat turns, `sm`/`xs` for denser cards (Review).
  size?: "md" | "sm" | "xs";
  className?: string;
  streaming?: boolean;
}) {
  const sizeClass =
    size === "xs"
      ? "text-xs leading-[1.5]"
      : size === "sm"
        ? "text-sm leading-6"
        : "text-[length:var(--ligus-text-md)] leading-[1.6]";
  const blocks = useMemo(() => (streaming ? splitMarkdownBlocks(content) : null), [streaming, content]);
  return (
    <div className={`ligus-md ${sizeClass} ${className}`}>
      {blocks ? (
        // Keyed by position: a finished block keeps its key and its text, so its
        // memoized parse is reused. The newline between blocks is what a whole
        // parse puts between top-level elements.
        blocks.map((b, i) => (
          <Fragment key={i}>
            {i > 0 && "\n"}
            <MarkdownTree content={b} youName={youName} youIsMe={youIsMe} />
          </Fragment>
        ))
      ) : (
        <MarkdownTree content={content} youName={youName} youIsMe={youIsMe} />
      )}
    </div>
  );
});

function CodeBlock({ children }: { children: ReactNode }) {
  const [copied, setCopied] = useState(false);
  // Copy the block's source text (derived from the node tree), not the rendered
  // DOM — testable and faithful to what was written. #97
  const source = nodeText(children);
  const hint = codeLanguage(children);

  // Lazily syntax-highlight. Renders plain first, then upgrades once
  // highlight.js resolves — so a huge log or a streaming block never blocks.
  const [hl, setHl] = useState<{ html: string; language: string } | null>(null);
  useEffect(() => {
    let alive = true;
    if (!source.trim()) return;
    void highlightCode(source, hint || undefined).then((r) => {
      if (alive && r) setHl(r);
    });
    return () => {
      alive = false;
    };
  }, [source, hint]);

  const language = hl?.language || hint;

  return (
    <div className="group/code relative my-2 overflow-hidden rounded-xl border" style={{ borderColor: "var(--ligus-line)" }}>
      {/* Header bar: language label (left) + Copy (right). */}
      <div
        className="flex items-center justify-between px-3 py-1 text-[11px]"
        style={{ background: "var(--ligus-panel)", borderBottom: "1px solid var(--ligus-line)", color: "var(--ligus-ink-soft)" }}
      >
        <span className="font-mono lowercase">{language || "text"}</span>
        <button
          className="rounded-md px-1.5 py-0.5 opacity-0 transition-opacity group-hover/code:opacity-80 group-focus-within/code:opacity-80 focus-visible:!opacity-100 hover:!opacity-100"
          style={{ color: copied ? "var(--ligus-success-ink)" : undefined }}
          onClick={() => {
            void navigator.clipboard.writeText(copyText(source));
            setCopied(true);
            window.setTimeout(() => setCopied(false), 1500);
          }}
          data-tip="Copy code"
          aria-label="Copy code"
        >
          {copied ? "Copied ✓" : "Copy"}
        </button>
      </div>
      <pre
        className="hljs overflow-x-auto p-3 text-[0.85rem] leading-6"
        style={{ background: "var(--ligus-overlay)" }}
      >
        {hl ? (
          <code className={`hljs language-${language}`} dangerouslySetInnerHTML={{ __html: hl.html }} />
        ) : (
          children
        )}
      </pre>
    </div>
  );
}
