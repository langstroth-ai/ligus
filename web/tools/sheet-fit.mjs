#!/usr/bin/env node
// Small-window check against the mock: opens the app's sheets and dialogs
// in headless Chrome at small window sizes and checks every one fits.
//
//   fits         the dialog's panel is inside the window
//   reachable    every button in it can be scrolled into view and clicked
//                (nothing cut off below the window or clipped by its panel)
//   add an agent the Add an agent sheet's body scrolls, and its header and
//                actions stay put while it does
//
//   bun run dev:mock &                       # serves http://localhost:5199/
//   node tools/sheet-fit.mjs [--sizes 800x600,1024x640] [--out DIR]
//
// Options: --base URL (default http://localhost:5199/), --sizes (default
// 800x600,1024x640), --out DIR (a screenshot of each), --chrome PATH (or
// CHROME_PATH; default: the installed Google Chrome or Chromium). Exit 0 when
// every dialog fits, 1 when one doesn't, 2 on a usage error.

import { existsSync, mkdirSync } from "node:fs";
import path from "node:path";
import { chromium } from "playwright-core";

const setup = (flow) => async (p) => {
  await p.evaluate((f) => window.dispatchEvent(new CustomEvent("ligus:open-setup", { detail: f })), flow);
};
const settings = (tab) => async (p) => {
  await p.keyboard.press("Meta+,");
  await p.waitForTimeout(300);
  await p.getByRole("dialog").getByRole("button", { name: tab, exact: true }).first().click();
};

/// [name, query, open]
export const SURFACES = [
  ["add-agent", "", setup("agent")],
  ["setup-tool", "", setup("tool")],
  ["setup-folder", "", setup("folder")],
  ["setup-box", "", setup("box")],
  ["setup-phone", "", setup("phone")],
  ["setup-invite", "", setup("invite")],
  ["setup-relay", "", setup("relay")],
  ["add-workspace", "", async (p) => {
    await p.getByRole("button", { name: /^Apiary/ }).first().click();
    await p.getByText("Create or join a workspace…").first().click();
  }],
  ["shortcuts", "", (p) => p.keyboard.press("Meta+/")],
  ["settings-setup", "", settings("Set up Ligus")],
  ["settings-passkeys", "", settings("Passkeys & keys")],
  ["settings-models", "", settings("Models & runtimes")],
  ["register-passkey", "", async (p) => {
    await settings("Passkeys & keys")(p);
    await p.getByRole("button", { name: "Register a passkey" }).first().click();
  }],
  ["approval-sheet", "approvals=box", async (p) => {
    await p.getByRole("button", { name: /^Inbox/ }).first().click();
    await p.waitForTimeout(400);
    await p.getByText(/A box asks to join/).first().click();
  }],
];

function args(argv) {
  const out = { base: "http://localhost:5199/", sizes: "800x600,1024x640", out: null, chrome: process.env.CHROME_PATH ?? null };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const [k, inline] = a.includes("=") ? [a.slice(0, a.indexOf("=")), a.slice(a.indexOf("=") + 1)] : [a, null];
    const val = () => inline ?? argv[++i];
    if (k === "--base") out.base = val();
    else if (k === "--sizes") out.sizes = val();
    else if (k === "--out") out.out = val();
    else if (k === "--chrome") out.chrome = val();
    else {
      console.error(`sheet-fit: unknown option ${a}`);
      process.exit(2);
    }
  }
  return out;
}

function findChrome(explicit) {
  return [
    explicit,
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/usr/bin/google-chrome",
    "/usr/bin/google-chrome-stable",
    "/usr/bin/chromium",
    "/usr/bin/chromium-browser",
  ].filter(Boolean).find((c) => existsSync(c)) ?? null;
}

/// Runs in the page: the top-most dialog, and any of its buttons that can't
/// be brought into view and hit.
function measure() {
  const panels = [...document.querySelectorAll('[aria-modal="true"]')];
  const panel = panels[panels.length - 1];
  if (!panel) return { open: false };
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const r = panel.getBoundingClientRect();
  const fits = r.top >= -0.5 && r.left >= -0.5 && r.bottom <= vh + 0.5 && r.right <= vw + 0.5;
  const unreachable = [];
  for (const b of panel.querySelectorAll("button")) {
    if (b.getClientRects().length === 0) continue; // not rendered (display: none)
    b.scrollIntoView({ block: "nearest", inline: "nearest" });
    const br = b.getBoundingClientRect();
    const x = Math.min(vw - 1, Math.max(0, br.left + br.width / 2));
    const y = Math.min(vh - 1, Math.max(0, br.top + br.height / 2));
    const inView = br.bottom > 0 && br.top < vh && br.right > 0 && br.left < vw;
    const hit = document.elementFromPoint(x, y);
    if (!inView || !hit || !(b === hit || b.contains(hit))) unreachable.push((b.getAttribute("aria-label") || b.textContent || "").trim().slice(0, 40) || "(button)");
  }
  return { open: true, fits, panel: { top: Math.round(r.top), bottom: Math.round(r.bottom), height: Math.round(r.height) }, unreachable };
}

/// Runs in the page: the Add an agent sheet's parts, before and after its body
/// scrolls to the end.
function sheetParts() {
  const panels = [...document.querySelectorAll('[aria-modal="true"]')];
  const panel = panels[panels.length - 1];
  const body = panel?.querySelector('[data-testid="sheet-body"]');
  const header = panel?.querySelector("header");
  const footer = panel?.querySelector('[data-testid="sheet-footer"]');
  if (!body || !header || !footer) return { found: false };
  const vh = window.innerHeight;
  const box = (el) => {
    const r = el.getBoundingClientRect();
    return { top: Math.round(r.top), bottom: Math.round(r.bottom) };
  };
  const submit = [...footer.querySelectorAll("button")].pop();
  const before = { header: box(header), footer: box(footer), submit: box(submit) };
  const overflow = body.scrollHeight > body.clientHeight;
  body.scrollTop = body.scrollHeight;
  const after = { header: box(header), footer: box(footer), scrollTop: body.scrollTop };
  const visible = (b) => b.top >= 0 && b.bottom <= vh;
  return {
    found: true,
    overflowY: getComputedStyle(body).overflowY,
    overflow,
    scrolled: after.scrollTop > 0,
    submitVisible: visible(before.submit),
    submitLabel: submit?.textContent?.trim(),
    pinned: before.header.top === after.header.top && before.footer.top === after.footer.top && visible(after.footer) && visible(after.header),
  };
}

async function main() {
  const opt = args(process.argv.slice(2));
  const chrome = findChrome(opt.chrome);
  if (!chrome) {
    console.error("sheet-fit: no Chrome or Chromium found; pass --chrome PATH or set CHROME_PATH");
    process.exit(2);
  }
  const sizes = opt.sizes.split(",").map((s) => s.split("x").map(Number));
  if (sizes.some(([w, h]) => !(w > 0 && h > 0))) {
    console.error("sheet-fit: --sizes is a list of WxH");
    process.exit(2);
  }
  if (opt.out) mkdirSync(opt.out, { recursive: true });
  const browser = await chromium.launch({ executablePath: chrome, headless: true });
  let failed = 0;
  for (const [w, h] of sizes) {
    const ctx = await browser.newContext({ viewport: { width: w, height: h }, reducedMotion: "reduce" });
    for (const [name, query, open] of SURFACES) {
      const page = await ctx.newPage();
      page.setDefaultTimeout(5000);
      await page.addInitScript(() => localStorage.clear());
      await page.goto(opt.base + (query ? `?${query}` : ""));
      await page.waitForTimeout(900);
      const problems = [];
      try {
        await open(page);
        await page.waitForTimeout(700);
        const m = await page.evaluate(measure);
        if (!m.open) problems.push("no dialog opened");
        else {
          if (!m.fits) problems.push(`panel outside the window (${m.panel.top}..${m.panel.bottom} of ${h})`);
          if (m.unreachable.length) problems.push(`unreachable: ${m.unreachable.join(", ")}`);
        }
        if (name === "add-agent") {
          await page.evaluate(() => document.querySelector('[aria-modal="true"] [data-testid="sheet-body"]')?.scrollTo(0, 0));
          const s = await page.evaluate(sheetParts);
          if (!s.found) problems.push("no sheet body or footer");
          else {
            if (s.overflowY !== "auto" && s.overflowY !== "scroll") problems.push(`body doesn't scroll (overflow-y ${s.overflowY})`);
            if (!s.submitVisible) problems.push(`"${s.submitLabel}" not visible`);
            if (s.overflow && !s.scrolled) problems.push("body overflows but didn't scroll");
            if (!s.pinned) problems.push("header or actions moved when the body scrolled");
            if (!problems.length) problems.push(`ok: "${s.submitLabel}" visible, body ${s.overflow ? "scrolls" : "fits"}, header and actions pinned`);
          }
        }
      } catch (e) {
        problems.push(`couldn't open: ${String(e.message).split("\n")[0]}`);
      }
      if (opt.out) await page.screenshot({ path: path.join(opt.out, `${name}-${w}x${h}.png`) });
      await page.close();
      const bad = problems.filter((p) => !p.startsWith("ok:"));
      if (bad.length) failed++;
      console.error(`${bad.length ? "FAIL" : "ok  "} ${`${name} ${w}x${h}`.padEnd(30)} ${problems.join("; ")}`);
    }
    await ctx.close();
  }
  await browser.close();
  process.exit(failed ? 1 : 0);
}

await main();
