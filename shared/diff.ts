// Word-level comparison for the merge review (documentation/decentralised-sync-plan.md, section 5).
//
// Text is cut into tokens (words, runs of spaces, single punctuation marks) and compared with
// Myers' algorithm, which finds the fewest insertions and deletions. `compareVersions` then lines
// up this peer's text against the incoming one and, from the version both started from, works out
// who changed each passage, so the review can preselect the sensible side.

export type DiffOp = { type: "equal" | "insert" | "delete"; tokens: string[] };

// Words (any script), runs of white space, and each other character on its own.
export function tokenize(text: string): string[] {
  return text.match(/\s+|[\p{L}\p{N}_]+|[^\s\p{L}\p{N}_]/gu) ?? [];
}

// Past this many differences a word-level comparison costs too much memory; the text is then
// compared line by line, and failing that, replaced whole.
const MAX_EDITS = 1000;

// Myers' O(ND) shortest edit script. Answers null when it would need more than `limit` edits.
function myers(a: string[], b: string[], limit: number): DiffOp[] | null {
  const n = a.length;
  const m = b.length;
  const max = Math.min(n + m, limit);
  const offset = max + 1;
  let v = new Int32Array(2 * max + 3);
  // v after each step d, kept to walk back along the path afterwards.
  const trace: Int32Array[] = [];
  for (let d = 0; d <= max; d += 1) {
    trace.push(v.slice());
    const next = v.slice();
    for (let k = -d; k <= d; k += 2) {
      let x = k === -d || (k !== d && v[offset + k - 1]! < v[offset + k + 1]!) ? v[offset + k + 1]! : v[offset + k - 1]! + 1;
      let y = x - k;
      while (x < n && y < m && a[x] === b[y]) {
        x += 1;
        y += 1;
      }
      next[offset + k] = x;
      if (x >= n && y >= m) return backtrack(trace, a, b, d, offset);
    }
    v = next;
  }
  return null;
}

function backtrack(trace: Int32Array[], a: string[], b: string[], dEnd: number, offset: number): DiffOp[] {
  const ops: DiffOp[] = [];
  const push = (type: DiffOp["type"], token: string) => {
    const top = ops[ops.length - 1];
    if (top && top.type === type) top.tokens.push(token);
    else ops.push({ type, tokens: [token] });
  };
  let x = a.length;
  let y = b.length;
  for (let d = dEnd; d > 0; d -= 1) {
    const v = trace[d]!;
    const k = x - y;
    const down = k === -d || (k !== d && v[offset + k - 1]! < v[offset + k + 1]!);
    const prevK = down ? k + 1 : k - 1;
    const prevX = v[offset + prevK]!;
    const prevY = prevX - prevK;
    while (x > prevX && y > prevY) {
      x -= 1;
      y -= 1;
      push("equal", a[x]!);
    }
    if (down) {
      y -= 1;
      push("insert", b[y]!);
    } else {
      x -= 1;
      push("delete", a[x]!);
    }
  }
  while (x > 0 && y > 0) {
    x -= 1;
    y -= 1;
    push("equal", a[x]!);
  }
  ops.reverse();
  for (const op of ops) op.tokens.reverse();
  return ops;
}

// The edits that turn `a` into `b`, as runs of equal, deleted and inserted tokens.
export function diffTokens(a: string[], b: string[]): DiffOp[] {
  // What both start and end with costs nothing to compare.
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start += 1;
  let endA = a.length;
  let endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA -= 1;
    endB -= 1;
  }
  const middleA = a.slice(start, endA);
  const middleB = b.slice(start, endB);
  let middle = myers(middleA, middleB, MAX_EDITS);
  if (!middle) {
    const lines = (tokens: string[]) => tokens.join("").split(/(?<=\n)/);
    const byLine = myers(lines(middleA), lines(middleB), MAX_EDITS);
    middle = byLine ?? [
      { type: "delete", tokens: middleA },
      { type: "insert", tokens: middleB },
    ];
  }
  const ops: DiffOp[] = [];
  const add = (op: DiffOp) => {
    if (op.tokens.length === 0) return;
    const top = ops[ops.length - 1];
    if (top && top.type === op.type) top.tokens.push(...op.tokens);
    else ops.push({ type: op.type, tokens: [...op.tokens] });
  };
  add({ type: "equal", tokens: a.slice(0, start) });
  middle.forEach(add);
  add({ type: "equal", tokens: a.slice(endA) });
  return ops;
}

export function diffText(a: string, b: string): DiffOp[] {
  return diffTokens(tokenize(a), tokenize(b));
}

// Which side changed a passage since the version both started from. "both" when each did, or
// when there's no such version to tell by.
export type ChangedBy = "mine" | "theirs" | "both";
export type Pick = "mine" | "theirs" | "both";

export type Piece =
  | { kind: "same"; text: string }
  | { kind: "change"; mine: string; theirs: string; changedBy: ChangedBy; pick: Pick };

// For each token of `text`: whether it is unchanged from `base`, and, between tokens, whether
// something of the base was taken out there.
function untouched(base: string[], text: string[]): { kept: boolean[]; cut: boolean[] } {
  const kept: boolean[] = [];
  const cut = new Array<boolean>(text.length + 1).fill(false);
  for (const op of diffTokens(base, text)) {
    if (op.type === "delete") cut[kept.length] = true;
    else op.tokens.forEach(() => kept.push(op.type === "equal"));
  }
  return { kept, cut };
}

function untouchedRange(side: { kept: boolean[]; cut: boolean[] }, from: number, to: number): boolean {
  for (let i = from; i < to; i += 1) if (!side.kept[i]) return false;
  for (let i = from; i <= to; i += 1) if (side.cut[i]) return false;
  return true;
}

// This peer's text against the incoming one, in passages: the same on both sides, or changed.
// Each change preselects the side that made it; one both sides changed keeps this peer's text.
export function compareVersions(base: string | null, mine: string, theirs: string): Piece[] {
  const mineTokens = tokenize(mine);
  const theirTokens = tokenize(theirs);
  const baseTokens = base === null ? null : tokenize(base);
  const mineSide = baseTokens ? untouched(baseTokens, mineTokens) : null;
  const theirSide = baseTokens ? untouched(baseTokens, theirTokens) : null;

  const pieces: Piece[] = [];
  let mi = 0;
  let ti = 0;
  let change: { mineFrom: number; mine: string[]; theirFrom: number; theirs: string[] } | null = null;
  const closeChange = () => {
    if (!change) return;
    const mineAsBase = mineSide ? untouchedRange(mineSide, change.mineFrom, change.mineFrom + change.mine.length) : false;
    const theirsAsBase = theirSide ? untouchedRange(theirSide, change.theirFrom, change.theirFrom + change.theirs.length) : false;
    const changedBy: ChangedBy = mineAsBase && !theirsAsBase ? "theirs" : theirsAsBase && !mineAsBase ? "mine" : mineAsBase ? "theirs" : "both";
    pieces.push({
      kind: "change",
      mine: change.mine.join(""),
      theirs: change.theirs.join(""),
      changedBy,
      pick: changedBy === "theirs" ? "theirs" : "mine",
    });
    change = null;
  };
  for (const op of diffTokens(mineTokens, theirTokens)) {
    if (op.type === "equal") {
      closeChange();
      pieces.push({ kind: "same", text: op.tokens.join("") });
      mi += op.tokens.length;
      ti += op.tokens.length;
      continue;
    }
    change ??= { mineFrom: mi, mine: [], theirFrom: ti, theirs: [] };
    if (op.type === "delete") {
      change.mine.push(...op.tokens);
      mi += op.tokens.length;
    } else {
      change.theirs.push(...op.tokens);
      ti += op.tokens.length;
    }
  }
  closeChange();
  return pieces;
}

// The text the pieces make with their current picks.
export function joinPieces(pieces: Piece[]): string {
  return pieces
    .map((piece) =>
      piece.kind === "same" ? piece.text : piece.pick === "mine" ? piece.mine : piece.pick === "theirs" ? piece.theirs : piece.mine + piece.theirs,
    )
    .join("");
}

// One value (a title, the tags, the language) from three versions: the side that changed it, or
// this peer's when both did.
export function pickValue<T>(base: T | null, mine: T, theirs: T, same: (a: T, b: T) => boolean = (a, b) => a === b): T {
  if (same(mine, theirs)) return mine;
  if (base !== null && same(mine, base)) return theirs;
  return mine;
}
