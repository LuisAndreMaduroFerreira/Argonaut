import assert from "node:assert/strict";
import { test } from "node:test";
import { compareVersions, diffText, diffTokens, joinPieces, pickValue, tokenize } from "./diff.js";

// Rebuilds both sides from a diff: the equal and deleted runs make the first text, the equal and
// inserted runs the second.
const sides = (ops: ReturnType<typeof diffTokens>) => ({
  a: ops.filter((op) => op.type !== "insert").map((op) => op.tokens.join("")).join(""),
  b: ops.filter((op) => op.type !== "delete").map((op) => op.tokens.join("")).join(""),
});

test("text is cut into words, spaces and marks, and nothing is lost", () => {
  assert.deepEqual(tokenize("Olá, mundo!  café"), ["Olá", ",", " ", "mundo", "!", "  ", "café"]);
  const text = "line one\n\tline two — with *marks*";
  assert.equal(tokenize(text).join(""), text);
});

test("a diff turns one text into the other, word by word", () => {
  const ops = diffText("the quick brown fox", "the slow brown dog");
  assert.deepEqual(sides(ops), { a: "the quick brown fox", b: "the slow brown dog" });
  assert.deepEqual(
    ops.map((op) => [op.type, op.tokens.join("")]),
    [
      ["equal", "the "],
      ["delete", "quick"],
      ["insert", "slow"],
      ["equal", " brown "],
      ["delete", "fox"],
      ["insert", "dog"],
    ],
  );
  assert.deepEqual(diffText("same", "same"), [{ type: "equal", tokens: ["same"] }]);
  assert.deepEqual(diffText("", ""), []);
  assert.deepEqual(diffText("", "new"), [{ type: "insert", tokens: ["new"] }]);
});

test("the diff is the shortest one", () => {
  const ops = diffTokens([..."abcabba"], [..."cbabac"]);
  const edits = ops.filter((op) => op.type !== "equal").reduce((sum, op) => sum + op.tokens.length, 0);
  assert.equal(edits, 5, "Myers' classic example needs five edits");
  assert.deepEqual(sides(ops), { a: "abcabba", b: "cbabac" });
});

test("a very different long text still compares, by lines or as a whole", () => {
  const a = Array.from({ length: 3000 }, (_, i) => `a${i}`).join(" ");
  const b = Array.from({ length: 3000 }, (_, i) => `b${i}`).join(" ");
  assert.deepEqual(sides(diffText(a, b)), { a, b });
});

test("each change preselects the side that made it", () => {
  const base = "Rust has ownership. Borrowing is checked. Lifetimes are inferred.";
  const mine = "Rust has ownership. Borrowing is checked at compile time. Lifetimes are inferred.";
  const theirs = "Rust has ownership and moves. Borrowing is checked. Lifetimes are inferred.";
  const pieces = compareVersions(base, mine, theirs);
  const changes = pieces.filter((piece) => piece.kind === "change");
  assert.deepEqual(
    changes.map((piece) => [piece.mine, piece.theirs, piece.changedBy, piece.pick]),
    [
      ["", " and moves", "theirs", "theirs"],
      [" at compile time", "", "mine", "mine"],
    ],
  );
  assert.equal(joinPieces(pieces), "Rust has ownership and moves. Borrowing is checked at compile time. Lifetimes are inferred.");
});

test("a passage both sides changed keeps this peer's text until picked", () => {
  const pieces = compareVersions("one two three", "one TWO three", "one deux three");
  const change = pieces.find((piece) => piece.kind === "change");
  assert.ok(change && change.kind === "change");
  assert.equal(change.changedBy, "both");
  assert.equal(joinPieces(pieces), "one TWO three");
  change.pick = "theirs";
  assert.equal(joinPieces(pieces), "one deux three");
  change.pick = "both";
  assert.equal(joinPieces(pieces), "one TWOdeux three");
});

test("with no version to start from, every change keeps this peer's text", () => {
  const pieces = compareVersions(null, "a b", "a c");
  assert.equal(joinPieces(pieces), "a b");
  assert.ok(pieces.every((piece) => piece.kind === "same" || piece.changedBy === "both"));
});

test("a single value goes to the side that changed it", () => {
  assert.equal(pickValue("Old", "Old", "New"), "New");
  assert.equal(pickValue("Old", "Mine", "Old"), "Mine");
  assert.equal(pickValue("Old", "Mine", "Theirs"), "Mine");
  assert.equal(pickValue(null, "Mine", "Theirs"), "Mine");
  const sameTags = (a: string[], b: string[]) => a.join() === b.join();
  assert.deepEqual(pickValue(["x"], ["x"], ["x", "y"], sameTags), ["x", "y"]);
});
