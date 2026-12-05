/** The long-form prompts: the rules they must carry and their length. */
import { describe, expect, it } from "vitest";

import { FLASHCARD_GUIDELINES, SERVER_INSTRUCTIONS } from "../src/prompts.js";

describe("prompts", () => {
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
