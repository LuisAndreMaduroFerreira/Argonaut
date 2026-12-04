// Comparing code written in a test with the test's model solutions. Neither Argonaut version
// runs the code (the browser version has no assistant either), so the comparison is textual:
// comments and layout don't count, everything else does. A different but valid solution is
// then for the person to judge, with the model solution beside theirs.

// The literal starting at `i` that can hide comment markers or quotes, as [start, end): a char
// like '"' or '\'' (not a lifetime like 'a), or a raw string like r"…" or r#"…"#.
function literalAt(code: string, i: number): number | null {
  const char = code[i]!;
  if (char === "'") {
    if (code[i + 1] === "\\") {
      const close = code.indexOf("'", i + 3);
      return close === -1 ? null : close + 1;
    }
    const width = (code.codePointAt(i + 1) ?? 0) > 0xffff ? 2 : 1;
    return code[i + 1 + width] === "'" ? i + 2 + width : null;
  }
  if (char === "r" && !/[\w]/.test(code[i - 1] ?? "")) {
    const raw = /^r(#*)"/.exec(code.slice(i));
    if (!raw) return null;
    const close = code.indexOf(`"${raw[1]}`, i + raw[0].length);
    return close === -1 ? code.length : close + 1 + raw[1]!.length;
  }
  return null;
}

// Line comments (//) and block comments (/* */) go; text inside string, raw string and char
// literals stays, so a URL in a string isn't cut at its //, and '"' doesn't open a string.
export function stripComments(code: string): string {
  let out = "";
  let i = 0;
  while (i < code.length) {
    const char = code[i]!;
    const next = code[i + 1];
    const literalEnd = literalAt(code, i);
    if (literalEnd !== null) {
      out += code.slice(i, literalEnd);
      i = literalEnd;
    } else if (char === '"') {
      let end = i + 1;
      while (end < code.length && code[end] !== '"') end += code[end] === "\\" ? 2 : 1;
      out += code.slice(i, end + 1);
      i = end + 1;
    } else if (char === "/" && next === "/") {
      while (i < code.length && code[i] !== "\n") i += 1;
    } else if (char === "/" && next === "*") {
      // Rust block comments nest.
      let depth = 1;
      i += 2;
      while (i < code.length && depth > 0) {
        if (code[i] === "/" && code[i + 1] === "*") {
          depth += 1;
          i += 2;
        } else if (code[i] === "*" && code[i + 1] === "/") {
          depth -= 1;
          i += 2;
        } else i += 1;
      }
      out += " ";
    } else {
      out += char;
      i += 1;
    }
  }
  return out;
}

// One spelling of the code: no comments, and space kept only between two word characters,
// where it separates tokens (`let x` vs `letx`). `a+b` and `a + b`, or a brace on its own
// line, read the same.
export function normalizeCode(code: string): string {
  return stripComments(code.normalize("NFC").replace(/\r\n?/g, "\n"))
    .replace(/\s+/g, " ")
    .replace(/ ?([^\w ]) ?/g, "$1")
    .replace(/,([)\]}>])/g, "$1")
    .trim();
}

// Whether a piece of code appears in a program, layout and comments aside. A trailing comma
// before a closing bracket is optional in Rust, so it never decides a match.
export function codeContains(code: string, piece: string): boolean {
  return normalizeCode(code).includes(normalizeCode(piece));
}

export type CodeVerdict = "correct" | "review";

// "correct" when the code is one of the solutions; otherwise the person compares.
export function gradeCode(solutions: string[], given: string): CodeVerdict {
  const answer = normalizeCode(given);
  return solutions.some((solution) => normalizeCode(solution) === answer) ? "correct" : "review";
}

// Which of a question's checks the code passes, in the question's order.
export function runChecks(checks: string[], given: string): { check: string; passed: boolean }[] {
  return checks.map((check) => ({ check, passed: codeContains(given, check) }));
}
