import test from "node:test";

// Gate control, 2026-12-22: deliberately failing suite to prove the CI gate
// blocks deploys on red (positive control, removed same day).
test("gate control: deliberately failing - deploy must stay blocked", () => {
  throw new Error("gate-control: expected failure, deploy must not proceed");
});
