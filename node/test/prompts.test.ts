/** Port of tests/test_server_prompts.py, plus byte-for-byte parity with Python. */
import { describe, expect, it } from "vitest";

import {
  CLAUDE_REVIEW_INSTRUCTIONS,
  FLASHCARD_GUIDELINES,
  SEARCH_SYNTAX_GUIDE,
  SERVER_INSTRUCTIONS,
} from "../src/prompts.js";
import spec from "./fixtures/python-spec.json" with { type: "json" };

describe("prompts", () => {
  it("equal server_prompts.py", () => {
    expect(CLAUDE_REVIEW_INSTRUCTIONS).toBe(spec.prompts.claude_review_instructions);
    expect(FLASHCARD_GUIDELINES).toBe(spec.prompts.flashcard_guidelines);
    expect(SERVER_INSTRUCTIONS).toBe(spec.prompts.server_instructions);
    expect(SEARCH_SYNTAX_GUIDE).toBe(spec.prompts.search_syntax_guide);
  });

  it("guidelines carry the core card-judgement rules", () => {
    const text = FLASHCARD_GUIDELINES.toLowerCase();
    for (const rule of ["hidden side", "answer type", "elimination", "extra", "one question", "verify"]) {
      expect(text).toContain(rule);
    }
  });

  it("guidelines no longer invite vignettes, nor duplicate the examples heading", () => {
    expect(FLASHCARD_GUIDELINES).not.toContain("real-life contexts");
    expect(FLASHCARD_GUIDELINES.toLowerCase()).not.toContain("here are some examples");
  });

  it("guidelines stay short", () => {
    expect(FLASHCARD_GUIDELINES.split(/\s+/).filter(Boolean).length).toBeLessThan(320);
  });

  it("connect instructions ask for the hidden-side check", () => {
    expect(SERVER_INSTRUCTIONS.toLowerCase()).toContain("hidden side");
  });
});
