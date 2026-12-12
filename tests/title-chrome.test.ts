import { describe, expect, it } from "bun:test";
import { stripWindowTitleLines } from "../src/memory/ingest";

describe("window title chrome stripping", () => {
  it("drops the document-title + URL line when the prefix is the captured title", () => {
    const content = [
      "SEENEVAL Title 7 - Google Chrome",
      "SEENEVAL Title 7: http://title.seen.eval.localhost:7788/title",
      "Evaluation surface: changing window title",
      "The body of this page never changes.",
    ].join("\n");
    const stripped = stripWindowTitleLines(content, "SEENEVAL Title 7 - Google Chrome");
    expect(stripped).not.toContain("SEENEVAL Title 7: http");
    expect(stripped).toContain("Evaluation surface: changing window title");
    expect(stripped).toContain("The body of this page never changes.");
  });

  it("tolerates a title stamp that changed between the title read and the UIA walk", () => {
    const content = [
      "SEENEVAL Title 3 - Google Chrome",
      "SEENEVAL Title 3: http://title.seen.eval.localhost:7788/title",
      "SEENEVAL Title 3 - Memory usage - 18.4 MB",
      "Evaluation surface: changing window title",
    ].join("\n");
    const stripped = stripWindowTitleLines(content, "SEENEVAL Title 2 - Google Chrome");
    expect(stripped).toBe("Evaluation surface: changing window title");
  });

  it("drops a title-bar line when the prefix is title-like and uses a real browser suffix", () => {
    const stripped = stripWindowTitleLines("Release Notes 4 - Microsoft Edge\nBody text", "Release Notes 4 - Microsoft Edge");
    expect(stripped).toBe("Body text");
  });

  it("strips the title-URL line when the window title omits the browser suffix", () => {
    const content = "Fixture Docs 12: https://docs.example.test/release\nRelease checklist body";
    const stripped = stripWindowTitleLines(content, "Fixture Docs 12");
    expect(stripped).toBe("Release checklist body");
  });

  it("keeps a lookalike 'Reference: url' body line when the prefix is not the title", () => {
    const content = "Workspace Notes\nReference: https://example.com/a\nAnother line";
    const stripped = stripWindowTitleLines(content, "Workspace Notes - Google Chrome");
    expect(stripped).toContain("Reference: https://example.com/a");
    expect(stripped).toContain("Another line");
  });

  it("keeps a lookalike 'Status - Brave' body line when the prefix is not the title", () => {
    const content = "Workspace Notes\nStatus - Brave\nAnother line";
    const stripped = stripWindowTitleLines(content, "Workspace Notes - Google Chrome");
    expect(stripped).toContain("Status - Brave");
    expect(stripped).toContain("Another line");
  });

  it("keeps a lookalike 'Status - Brave' body line when the title stem differs", () => {
    const content = "Workspace Notes\nStatus - Brave";
    const stripped = stripWindowTitleLines(content, "Status Report 12 - Google Chrome");
    expect(stripped).toContain("Status - Brave");
  });

  it("keeps prose lines that mention a URL unless their prefix is the window title", () => {
    const content = "See https://example.test/plan for the fixture plan\nAnother line";
    const stripped = stripWindowTitleLines(content, "Fixture Plan - Google Chrome");
    expect(stripped).toContain("https://example.test/plan");
  });

  it("keeps real content that starts with the title but is not a title-URL line", () => {
    const content = "Release notes: the fixture checklist starts here with a long explanation that is content";
    const stripped = stripWindowTitleLines(content, "Release notes - Google Chrome");
    expect(stripped).toBe(content);
  });
});
