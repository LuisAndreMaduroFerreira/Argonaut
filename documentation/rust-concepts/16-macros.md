# 16 · Macros: code that writes code

**Goal.** After this page, you can read and write a declarative macro with `macro_rules!`. You can explain what happens when the compiler expands `println!` or `vec!`, and use repetition (`$(...),*`) to accept any number of arguments. You can also say when a macro is the right tool and when a plain function is better.

## Prerequisites

- Page 05 (pattern matching): a `match` tries patterns in order and runs the first that fits.
- Page 07 (traits) and page 04 (`#[derive(Debug)]` above a struct).
- Rust installed (`cargo --version` prints a version).
- An **expression** is a piece of code that produces a value, like `2 + 3` or `x.len()`.

## The big picture

A function receives *values* while the program runs. A **macro** receives *pieces of code* while the program is being built, and turns them into other code. The `!` marks a macro: `println!`, `vec!`, `assert_eq!`.

Think of a rubber stamp with blanks. You write `vec![1, 2, 3]`; before compiling, the compiler presses the `vec!` stamp, fills in the blanks with `1`, `2` and `3`, and leaves ordinary Rust code in its place. Then it compiles that code like any other. People call this **expansion**.

```mermaid
flowchart LR
    W["1. You write<br/>square!(4 + 1)"] --> M["2. The compiler matches the input<br/>against the macro's rules"]
    M --> E["3. The compiler writes the rule's output,<br/>filling in $x = 4 + 1:<br/>{ let v = 4 + 1; v * v }"]
    E --> C["4. The compiler type-checks and<br/>compiles the expanded code"]
    C --> R["5. At run time, the program<br/>computes 25"]
```

**What the diagram shows.** In step 1, you call a macro with some code inside it. In step 2, at build time, the compiler compares that code against the macro's rules, from top to bottom, like a `match`. In step 3, it takes the first rule that fits and writes that rule's output, putting the matched pieces (here `$x`, the code `4 + 1`) where the output names them. In step 4, the compiler checks and compiles the result as ordinary Rust; a type error shows up here, in the expanded code. In step 5, at run time, only the expanded code exists: the macro itself left no trace. The program computes 25.

## Writing a macro with `macro_rules!`

A `macro_rules!` macro is a list of rules. Each rule is `(pattern) => { output };`. In the pattern, `$name:kind` captures a piece of code of a given **fragment kind**:

| Fragment | Matches | Example |
|---|---|---|
| `expr` | an expression | `4 + 1`, `x.len()` |
| `ident` | a name | `total`, `Point` |
| `ty` | a type | `u32`, `Vec<String>` |
| `tt` | a single token, or a group in `( )`, `[ ]` or `{ }` | `+`, `(a, b)` |
| `literal` | a literal value | `42`, `"hi"` |

```rust
macro_rules! square {
    ($x:expr) => {{
        let v = $x;   // evaluate the input once, then reuse it
        v * v
    }};
}

fn main() {
    println!("{}", square!(4 + 1));   // prints: 25
    let mut calls = 0;
    let mut next = || { calls += 1; 3 };
    println!("{}", square!(next()));  // prints: 9
    println!("{calls}");              // prints: 1 (next ran once, thanks to `let v`)
}
```

Why the `let v = $x;`? The macro pastes *code*, not a value. (An `expr` fragment is pasted as one grouped unit, as if in parentheses: `square!(4 + 1)` never becomes `4 + 1 * 4 + 1`.) A naive rule `$x * $x` would paste `next() * next()`, calling the closure twice. A function would never have this problem; macros can, so careful macro writers bind the input once. In `{{ ... }}`, the outer braces belong to the rule's syntax and the inner ones are part of the output: a block, so the `let` stays inside it and the whole call is one expression. A macro that produces items (a struct, an `impl`) needs no inner block.

## Several rules, and repetition

A macro can have several rules for different shapes of input. `$( ... ),*` means "this part, repeated zero or more times, separated by commas"; `+` instead of `*` means "one or more", and `?` means "zero or one". In the output, the compiler writes the part inside `$( ... )*` once per match, optionally with a separator, as in `$($rest),+`.

```rust
macro_rules! max_of {
    ($x:expr) => { $x };                           // one value: it is the max
    ($x:expr, $($rest:expr),+) => {{              // a first value, then one or more others
        let a = $x;
        let b = max_of!($($rest),+);               // the macro calls itself on the rest
        if a > b { a } else { b }
    }};
}

macro_rules! make_map {
    ($($key:expr => $value:expr),* $(,)?) => {{   // $(,)? accepts an optional trailing comma
        let mut map = std::collections::HashMap::new();
        $( map.insert($key, $value); )*            // one insert per key => value pair
        map
    }};
}

fn main() {
    println!("{}", max_of!(3, 9, 4));               // prints: 9
    let ages = make_map! { "ana" => 31, "rui" => 28, };
    println!("{:?}", ages.get("rui"));              // prints: Some(28)
}
```

This is how `vec![1, 2, 3]` works: its rule repeats one `push` per element. Brackets, parentheses and braces are interchangeable when calling a macro: `vec![..]`, `vec!(..)` and `vec!{..}` are the same; people pick whichever reads best.

## Hygiene: names don't leak

A variable created inside a macro's output doesn't clash with a variable of the same name at the call site. The compiler keeps them apart: people call this **hygiene**.

```rust
macro_rules! add_ten {
    ($e:expr) => {{
        let x = 10;   // the macro's own x
        $e + x
    }};
}

fn main() {
    let x = 1;
    println!("{}", add_ten!(x * 2)); // prints: 12, not 30: inside $e, x still means main's x
}
```

Without hygiene, `x * 2` pasted next to the macro's `let x = 10;` would read the macro's `x` and give 30.

## Procedural macros, in one paragraph

`#[derive(Debug)]` is also a macro, of a second kind: a **procedural macro**. It is a Rust program, in its own crate (a separately compiled library), that receives your code as a stream of tokens and returns new code, here an `impl Debug` for your type. Libraries use them for `#[derive(Serialize)]` (serde) or `#[tokio::main]` (page 15). Writing one needs the `syn` and `quote` crates and is a topic of its own; using them is just a `derive` or an attribute.

## When to use a macro

- Use a **function** whenever one can do the job: functions are type-checked as written, show up clearly in error messages, and are easier to read.
- Use a **macro** when a function can't: a variable number of arguments (`println!`, `vec!`), code that must see the *text* of its input (`assert_eq!` prints the expressions that failed), generating repetitive items (many similar `impl` blocks), or small languages inside Rust (`make_map!` above).

## Make your own or adapt the existing

You will write a macro that generates several similar structs, each with a constructor.

1. **Create a project.** You open a terminal in any folder and run `cargo new macros-lab`, then `cd macros-lab`.
2. **Write the code.** You open `src/main.rs` (inside `macros-lab`) and replace everything in it with:
   ```rust
   macro_rules! unit_type {
       ($name:ident, $suffix:literal) => {
           #[derive(Debug, Clone, Copy)]
           struct $name(f64);

           impl $name {
               fn show(&self) -> String {
                   format!("{} {}", self.0, $suffix)
               }
           }
       };
   }

   unit_type!(Meters, "m");
   unit_type!(Seconds, "s");
   unit_type!(Kilograms, "kg");

   fn main() {
       let d = Meters(100.0);
       let t = Seconds(9.58);
       let m = Kilograms(94.0);
       println!("{}, {}, {}", d.show(), t.show(), m.show());
       println!("{:.2} m/s", d.0 / t.0);
   }
   ```
   Each `unit_type!` line expands into a struct and its `impl` block, three times over, from one definition.
3. **Run it.** You run `cargo run`.
4. **Check.** The program prints `100 m, 9.58 s, 94 kg`, then `10.44 m/s`.

**Adapt.**
- You add `unit_type!(Celsius, "°C");` below the other three, and `println!("{}", Celsius(21.5).show());` at the end of `main`. It prints `21.5 °C`: one line made a new type.
- You let one call define several types. The file becomes the code below, and it prints the same. The top rule accepts `Name, "suffix"` pairs separated by `;` and calls the macro once per pair with a marker, `@one`. Only the second rule's pattern starts with `@one`, so those inner calls can't match the top rule again; without the marker, the top rule would match its own inner calls forever, and the compiler would stop with ``recursion limit reached``.
   ```rust
   macro_rules! unit_type {
       ($($name:ident, $suffix:literal);+ $(;)?) => {
           $( unit_type!(@one $name, $suffix); )+
       };
       (@one $name:ident, $suffix:literal) => {
           #[derive(Debug, Clone, Copy)]
           struct $name(f64);

           impl $name {
               fn show(&self) -> String {
                   format!("{} {}", self.0, $suffix)
               }
           }
       };
   }

   unit_type!(Meters, "m"; Seconds, "s"; Kilograms, "kg");

   fn main() {
       let d = Meters(100.0);
       let t = Seconds(9.58);
       let m = Kilograms(94.0);
       println!("{}, {}, {}", d.show(), t.show(), m.show());
       println!("{:.2} m/s", d.0 / t.0);
   }
   ```
- You call `unit_type!(Meters);`, leaving out the suffix. The compiler refuses with ``unexpected end of macro invocation`` and points at the missing `$suffix:literal`. You remove the line.

**Common problems.**
| Symptom | Cause | Fix |
|---|---|---|
| ``no rules expected the token `x` `` | Your call doesn't fit any rule's pattern. | Compare the call with each rule; check commas, `;` and fragment kinds. |
| ``cannot find macro `name` in this scope`` | Your code uses the macro above its definition. The compiler reads `macro_rules!` macros in file order, unlike functions. | Define `macro_rules!` before its first use in the file. |
| A side effect happens twice | Your macro output repeats `$x`, so the input code runs twice. | Bind it once: `let v = $x;`, then use `v`. |
| A type error points inside the macro | The expanded code doesn't type-check. | Run `cargo expand`, an optional extra tool (`cargo install cargo-expand`) that prints your code after expansion; or write out by hand what the macro should produce, and compile that. |
| ``recursion limit reached while expanding`` | Your macro calls itself without reaching a base rule. | Make sure every recursive call shrinks the input toward a rule that doesn't recurse. |

## One-minute review

- A macro turns code into code at build time; the `!` marks a call.
- `macro_rules!` has rules `(pattern) => { output };`, tried from top to bottom.
- `$x:expr`, `$n:ident`, `$t:ty`, `$t:tt`, `$l:literal` capture pieces of code.
- `$( ... ),*` repeats in the pattern; `$( ... )*` repeats in the output.
- Macros paste code, not values: bind `$x` once to avoid double evaluation.
- Hygiene keeps a macro's internal variable names from clashing with yours.
- `#[derive(...)]` and attributes like `#[tokio::main]` are procedural macros.
- Prefer a function; reach for a macro for variable arguments, repetitive items or mini-languages.

## Glossary

- **Macro:** code that generates code at build time; called with a `!`.
- **Declarative macro (`macro_rules!`):** a macro defined by pattern → output rules.
- **Procedural macro:** a macro written as a Rust program in its own crate, like `derive` macros.
- **Expansion:** the compiler replacing a macro call with the code its rule produces.
- **Fragment kind:** the type of code a macro variable captures: `expr`, `ident`, `ty`, `tt`, `literal`…
- **Repetition (`$(...),*`):** a pattern part that matches any number of times.
- **Hygiene:** the compiler keeping names created inside a macro separate from names at the call site.
- **Token:** the smallest unit of code the compiler reads: a name, a number, a symbol.
- **Expression:** code that produces a value.
