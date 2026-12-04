import assert from "node:assert/strict";
import { test } from "node:test";
import { codeContains, gradeCode, normalizeCode, runChecks, stripComments } from "./codeAnswers.js";

const solution = `fn largest(items: &[i32]) -> Option<i32> {
    items.iter().copied().max()
}`;

test("layout and comments don't change a code answer", () => {
  const given = `// the biggest one
fn largest( items:&[i32] )->Option<i32>
{
  /* iterate */ items.iter()
      .copied()
      .max()
}`;
  assert.equal(gradeCode([solution], given), "correct");
});

test("different code is left for the person to judge", () => {
  const given = `fn largest(items: &[i32]) -> Option<i32> {
    items.iter().max().cloned()
}`;
  assert.equal(gradeCode([solution], given), "review");
});

test("space between two words still separates tokens", () => {
  assert.notEqual(normalizeCode("let mut x = 1;"), normalizeCode("letmut x = 1;"));
  assert.equal(normalizeCode("let  mut\n x=1 ;"), "let mut x=1;");
});

test("a trailing comma before a closing bracket is optional", () => {
  assert.equal(normalizeCode("vec![1, 2, 3,]"), normalizeCode("vec![1, 2, 3]"));
  assert.equal(normalizeCode("Point {\n    x: 1,\n    y: 2,\n}"), normalizeCode("Point { x: 1, y: 2 }"));
});

test("comment markers inside strings are text, and block comments nest", () => {
  assert.equal(stripComments('let url = "http://x"; // gone'), 'let url = "http://x"; ');
  assert.equal(stripComments('let s = "a \\" // b";'), 'let s = "a \\" // b";');
  assert.equal(normalizeCode("a /* outer /* inner */ still */ b"), "a b");
  assert.equal(normalizeCode("fn f<'a>(x: &'a str) {} // lifetime"), "fn f<'a>(x:&'a str){}");
});

test("char literals, lifetimes and raw strings don't confuse the comment stripping", () => {
  assert.equal(stripComments(`if c == '"' { n += 1 } // count quotes`), `if c == '"' { n += 1 } `);
  assert.equal(stripComments(`let q = '\\''; // quote`), `let q = '\\''; `);
  assert.equal(stripComments(`fn f<'a>(x: &'a str) {} // x`), `fn f<'a>(x: &'a str) {} `);
  assert.equal(stripComments(`let s = r#"a "// b" c"#; // gone`), `let s = r#"a "// b" c"#; `);
  assert.equal(stripComments(`let e = '🦀'; // crab`), `let e = '🦀'; `);
  const solution = `fn quotes(s: &str) -> usize {\n    s.chars().filter(|c| *c == '"').count() // count them\n}`;
  assert.equal(gradeCode([solution], `fn quotes(s: &str) -> usize { s.chars().filter(|c| *c == '"').count() }`), "correct");
});

test("checks find their piece of code whatever the layout", () => {
  assert.equal(codeContains(solution, "-> Option<i32>"), true);
  assert.equal(codeContains(solution, ".max ( )"), true);
  assert.deepEqual(runChecks(["copied()", "unwrap()"], solution), [
    { check: "copied()", passed: true },
    { check: "unwrap()", passed: false },
  ]);
});
