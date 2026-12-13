import { describe, it, expect } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ToolCallCards } from "./ChatView";

const calls = [
  { id: "c1", name: "read_file", inputJson: '{"path":"a.rs"}', serverId: "fs" },
  { id: "c2", name: "Read", inputJson: '{"file_path":"b.rs"}', serverId: null },
  { id: "c3", name: "run_command", inputJson: '{"command":"cargo test"}', serverId: null },
  { id: "c4", name: "lookup_ticket", inputJson: "{}", serverId: "linear" },
];

describe("ToolCallCards: one line per turn", () => {
  it("sums a turn's calls into one line, with failures", () => {
    render(
      <ToolCallCards
        calls={calls}
        results={[
          { callId: "c1", content: "fn main() {}", isError: false },
          { callId: "c2", content: "fn b() {}", isError: false },
          { callId: "c3", content: "boom", isError: true },
          { callId: "c4", content: "ok", isError: false },
        ]}
      />,
    );
    expect(screen.getByTestId("work-summary").querySelector("summary.work-h")).toHaveTextContent(
      "Read 2 files, ran 1 command, used 1 tool · 1 failed",
    );
  });

  it("opens into a row per call, and a row into its arguments and result", async () => {
    render(<ToolCallCards calls={calls.slice(0, 1)} results={[{ callId: "c1", content: "fn main() {}", isError: false }]} />);
    await userEvent.click(screen.getByText("Read 1 file"));
    const row = screen.getByText("a.rs").closest("summary")!;
    expect(row).toHaveTextContent("Read");
    expect(row).toHaveTextContent("done");
    await userEvent.click(row);
    expect(screen.getByText("read_file")).toBeTruthy();
    expect(screen.getByText(/"path": "a\.rs"/)).toBeTruthy();
    expect(screen.getByText("fn main() {}")).toBeTruthy();
  });

  it("a live turn says what's running now", () => {
    render(<ToolCallCards live calls={calls.slice(2, 3)} results={[]} />);
    expect(screen.getByTestId("work-summary").querySelector("summary.work-h")).toHaveTextContent("Ran 1 command · Ran cargo test…");
  });

  it("a finished turn whose results aren't on this message claims neither running nor failed", () => {
    render(<ToolCallCards calls={calls.slice(2, 3)} results={[]} />);
    const line = screen.getByTestId("work-summary").querySelector("summary.work-h")!;
    expect(line).toHaveTextContent("Ran 1 command");
    expect(line).not.toHaveTextContent("failed");
    expect(line).not.toHaveTextContent("…");
  });
});
