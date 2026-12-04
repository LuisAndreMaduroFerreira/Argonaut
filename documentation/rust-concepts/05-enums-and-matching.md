# 05 · Enums and pattern matching: one of several shapes

**Goal.** After this page, you can define an enum whose variants carry data, and handle every variant with `match`. You can also use `if let` and `let else` for the one-variant case, and explain why the compiler insists that a `match` covers every case.

## Prerequisites

- Page 04 (structs): fields, `impl` blocks, methods with `&self`.
- Page 02 (borrowing): `&T` lends a value to look at.
- Rust installed (`cargo --version` prints a version).
- `{x:?}` inside `println!` prints `x` in its **debug form**; `#[derive(Debug)]` above a type asks the compiler to write that printing code. An empty `{}` prints the next value after the text.
- `u32` is a whole number from 0 up; `i32` is a whole number that can be negative.

## The big picture

A struct says "a value has **all** of these parts". An **enum** (short for enumeration) says "a value is **one** of these shapes". Think of a parcel at the post office. It is either a letter, or a package with a weight, or a tube with a length. Each shape carries its own details. A clerk looks at the parcel's shape first, then reads the details that come with that shape. In Rust, a `match` expression plays the clerk.

```mermaid
flowchart LR
    V["a Parcel value"] --> M{"match parcel"}
    M -->|"Letter"| A["arm 1 runs:<br/>price 1"]
    M -->|"Package { weight }"| B["arm 2 runs with weight:<br/>price 2 + weight"]
    M -->|"Tube(_)"| C["arm 3 runs:<br/>price 3, whatever the length"]
    X["Compiler, at build time"] -.->|"checks that the arms cover<br/>Letter, Package and Tube"| M
```

**What the diagram shows.** At run time, the program runs `match parcel`. It compares the value with each **arm** (a pattern plus the code to run) from top to bottom. It runs the first arm whose pattern fits. A pattern like `Package { weight }` also **binds** the data inside: it creates a variable `weight` that holds the package's weight, for that arm's code to use. The diagram draws the arms side by side, but the program tries them in order, top to bottom, and the first that fits wins. The dotted arrow is a separate check that the compiler does before the program ever runs, at build time. It makes sure the arms cover every variant. If you forget one, the compiler refuses to build the program. People call this property **exhaustive**. An arm with a guard (an `if`, below) doesn't count for this check, because the compiler can't know whether the condition will hold.

## Defining an enum

Each option of an enum is a **variant**. A variant can carry no data, named fields like a struct, or unnamed fields like a tuple.

```rust
#[derive(Debug)]
enum Parcel {
    Letter,               // no data
    Package { weight: u32 },  // named field
    Tube(u32),            // one unnamed field: the length
}

fn price(parcel: &Parcel) -> u32 {
    match parcel {
        Parcel::Letter => 1,
        Parcel::Package { weight } => 2 + weight, // weight is bound to the package's weight
        Parcel::Tube(_) => 3,                 // _ means "any value; I don't need it"
    }
}

fn main() {
    let parcels = [Parcel::Letter, Parcel::Package { weight: 5 }, Parcel::Tube(80)];
    for p in &parcels {
        println!("{p:?} costs {}", price(p));
    }
}
```

This prints `Letter costs 1`, then `Package { weight: 5 } costs 7`, then `Tube(80) costs 3`. The loop says `for p in &parcels` so that it borrows each parcel; without the `&`, the loop would move the parcels out of the array, and the array would be unusable afterwards.

`price` takes `&Parcel`, a reference, so it matches on a reference. The arms still say `Parcel::Letter`, without `&`: when your code matches a reference against a pattern without `&`, the compiler looks through the reference for you. In exchange, every variable the pattern binds becomes a reference into the original value: `weight` is a `&u32`, so nothing gets moved or copied out. The standard library defines `+` for a number plus a reference to a number, so `2 + weight` works and produces a plain `u32`. It defines `<` and `==` only between two values of the same kind, so a comparison needs `*` (the exercise below shows one). Your code names a variant with the enum's name, two colons, and the variant: `Parcel::Letter`. A `match` is an **expression**: it produces a value, here the price, which `price` returns.

## More patterns

A pattern can do more than name a variant:

```rust
fn describe(n: i32) -> &'static str {
    match n {
        0 => "zero",
        1 | 2 => "one or two",            // | means "or"
        3..=9 => "a few",                  // 3..=9: from 3 to 9, both included
        x if x < 0 => "negative",          // x matches any value and names it; the guard adds a condition
        _ => "many",                       // the catch-all for everything else
    }
}

fn main() {
    for n in [0, 2, 7, -4, 50] {
        println!("{n}: {}", describe(n));
    }
}
```

This prints `0: zero`, `2: one or two`, `7: a few`, `-4: negative`, `50: many`. The return type `&'static str` is a borrowed text that stays valid for the whole run (the apostrophe marks a lifetime name; page 11). Text in quotes, like `"zero"`, is always like that, because the compiler stores it inside the program file (page 03). The catch-all `_` makes this `match` exhaustive. Without it, the compiler would refuse the `match`: the arms above don't cover every possible `i32`, and the guarded arm doesn't count.

## `if let` and `let else`: when one shape matters

Sometimes your code cares about one variant only. `if let` runs a block when the pattern fits, and skips it otherwise:

```rust
enum Parcel { Letter, Package { weight: u32 } }

fn main() {
    let p = Parcel::Package { weight: 12 };
    if let Parcel::Package { weight } = p {
        println!("a package of {weight} kg");      // prints: a package of 12 kg
    }
    let q = Parcel::Letter;
    if let Parcel::Package { weight } = q {
        println!("never printed: {weight}");   // q is a Letter, so this block is skipped
    }
    // p is still usable here: the pattern only copied the u32 out of it.
}
```

With `if let`, the code that uses the data sits inside the block. `let else` is shaped the other way: the code that uses the data comes *after* it, at the normal level. It binds the data when the pattern fits. Otherwise it runs its `else` block, and that block must not fall through to the next line (carry on as if nothing happened): it must `return` from the function, `break` or `continue` a loop, or stop the program with `panic!` (a macro that ends the program with a message). If the block could fall through, the compiler refuses to build. The rest of the function then works with the data, without extra nesting:

```rust
enum Parcel { Letter, Package { weight: u32 } }

fn package_weight(p: Parcel) -> u32 {
    let Parcel::Package { weight } = p else {
        return 0; // not a package: leave the function now
    };
    weight * 2    // here, weight is always there; p was taken by value, so weight is a plain u32
}

fn main() {
    println!("{}", package_weight(Parcel::Package { weight: 4 })); // prints: 8
    println!("{}", package_weight(Parcel::Letter));           // prints: 0
}
```

## Methods on enums

An enum can have an `impl` block, like a struct. When your code calls `light.next()`, the method receives `light` as `self`, and `match self` looks at it:

```rust
enum Light { Red, Yellow, Green }

impl Light {
    fn next(&self) -> Light {
        match self {
            Light::Red => Light::Green,
            Light::Green => Light::Yellow,
            Light::Yellow => Light::Red,
        }
    }
    fn seconds(&self) -> u32 {
        match self {
            Light::Red => 30,
            Light::Yellow => 3,
            Light::Green => 25,
        }
    }
}

fn main() {
    let light = Light::Red;
    println!("{}", light.next().seconds()); // prints: 25 (Red → Green)
}
```

The most famous enums in Rust are `Option` (a value or nothing) and `Result` (a success or an error). Page 06 is about them.

## Make your own or adapt the existing

You will model a tiny command language and handle every command with `match`.

1. **Create a project.** You open a terminal in any folder and run `cargo new commands`, then `cd commands`.
2. **Write the code.** You open `src/main.rs` (inside `commands`) and replace everything in it with:
   ```rust
   #[derive(Debug)]
   enum Command {
       Move { x: i32, y: i32 },
       Say(String),
       Quit,
   }

   fn run(command: &Command) -> String {
       match command {
           Command::Move { x, y } => format!("moving to {x},{y}"),
           Command::Say(text) => format!("saying {text}"),
           Command::Quit => String::from("bye"),
       }
   }

   fn main() {
       let script = vec![
           Command::Move { x: 3, y: 4 },
           Command::Say(String::from("hi")),
           Command::Quit,
       ];
       for command in &script {
           println!("{}", run(command));
       }
   }
   ```
   In this code, `Say` holds an owned `String` (page 03), built with `String::from`. `format!` builds a new `String` from a template, like `println!` but without printing. `vec![...]` makes a `Vec`, a list that can grow; `[...]` makes a fixed-size array.
3. **Run it.** You run `cargo run`.
4. **Check.** The program prints `moving to 3,4`, then `saying hi`, then `bye`.
5. **See the exhaustiveness check.** You add a fourth variant `Jump,` to the enum, below `Quit,`, and run `cargo run` again. The compiler refuses with ``error[E0004]: non-exhaustive patterns: `&Command::Jump` not covered``, followed by a few lines that show where to add the arm. The `&` is there because `run` matches on a `&Command`. You add the arm `Command::Jump => String::from("jumping"),` to the `match`, and it builds again. The compiler may also warn that `Jump` is never constructed (no code creates one); that warning is harmless.

**Adapt.** Each change starts from the code of step 2.
- In `run`, you add a new arm **above** the existing `Move` arm: `Command::Move { x, y } if *x < 0 || *y < 0 => String::from("can't go there"),`. In `main`, you change the first item of `script` to `Command::Move { x: -1, y: 4 }`. The first line printed becomes `can't go there`. (`||` means "or".) Inside the arm, `x` is a `&i32`, because `run` matches on a reference. A comparison like `<` wants the same kind on both sides, so the guard writes `*x` to read the number itself. The old plain `Move` arm stays, below the new one. It must exist, because the guarded arm doesn't count for exhaustiveness. It must come below, because the first arm that fits wins: above, it would catch every `Move`, negative or not.
- You add `let quits = script.iter().filter(|c| matches!(c, Command::Quit)).count(); println!("{quits}");` as the last line of `main`. It prints `1`. `iter()` walks the list, `filter` keeps the items for which the code between the bars answers `true` (`|c| ...` is a small inline function, a **closure**, explained on page 09), and `count` counts them. The `matches!` macro answers `true` or `false`: does the value fit the pattern? Here `c` is a reference (to a reference, even); `matches!` looks through references the same way `match` does.
- You replace the `Quit` arm with `_ => String::from("something else"),`. It still builds. But if you later add a variant, the compiler gives no error and no warning, and the program runs the `_` arm for it. That is why careful code often lists every variant instead of using `_`.

**Common problems.**
| Symptom | Cause | Fix |
|---|---|---|
| `non-exhaustive patterns` | Your `match` lacks an arm for some variant or value. | Add the missing arm, or a `_` arm if every other case really does the same thing. |
| `unreachable pattern` (a warning) | An arm sits below `_` or below an arm that already catches everything it would. | Move the specific arm above the general one. |
| `expected u32, found &u32` inside an arm | Your code matched on a reference, so the bound variables are references too. | Write `*name` to read the value. |
| `cannot find value Letter` | Your code wrote `Letter` without the enum's name. | Write `Parcel::Letter`, or add `use Parcel::*;` at the top of the function (`use` brings names into scope, here only inside that function; at the top of the file, it works for the whole file; page 10). |

## One-minute review

- An enum value is exactly one of its variants; each variant can carry its own data.
- `match` runs the first arm whose pattern fits, and binds the data inside.
- The compiler checks at build time that a `match` covers every variant.
- `_` matches anything; `|` means or; `a..=b` is a range; `if` after a pattern is a guard.
- `if let` handles one variant and skips the rest; `let else` binds, or its `else` block must leave (`return`, `break`, `continue`, `panic!`).
- `match` is an expression: it produces a value.
- Enums can have methods; `Option` and `Result` are enums (page 06).

## Glossary

- **Enum:** a type whose value is exactly one of several variants.
- **Variant:** one of an enum's possible shapes, with or without data.
- **`match`:** an expression that compares a value with patterns and runs the first arm that fits.
- **Arm:** one `pattern => code` line inside a `match`.
- **Pattern:** a description of a shape, like `Parcel::Package { weight }` or `3..=9`.
- **Bind:** a pattern's way of creating a variable that holds part of the matched value.
- **Exhaustive:** covering every possible value; the compiler requires it of `match`.
- **Guard:** an `if` condition after a pattern; the arm runs only if the condition is true too.
- **`if let`:** runs a block only when one pattern fits.
- **`let else`:** binds a pattern, or runs an `else` block that must not fall through (`return`, `break`, `continue` or `panic!`).
- **Expression:** code that produces a value.
