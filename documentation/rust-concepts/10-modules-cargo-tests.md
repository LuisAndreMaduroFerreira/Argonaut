# 10 · Modules, crates, Cargo and tests: organising real code

**Goal.** After this page, you can split a program into modules and files, and choose what is public with `pub`. You can bring names into scope with `use`, and add a library from crates.io. You can also write unit tests and run them with `cargo test`, and keep code tidy with `cargo fmt` and `cargo clippy`.

## Prerequisites

- Page 04 (structs and methods) and page 06 (`Result`).
- Rust installed (`cargo --version` prints a version). `rustup component add clippy rustfmt`, run from any folder, installs the two helper tools if they are missing; `rustfmt` is the formatter that `cargo fmt` runs.
- A **function signature** like `pub fn add(a: i32, b: i32) -> i32` is the line that names a function, its inputs and its output.

## The big picture

Think of a big school. The **crate** is the whole school: one thing the compiler builds, either a program you can run (a **binary crate**) or a library other code uses (a **library crate**). **Modules** are the classrooms. Each classroom has a door marked `pub` (anyone may come in) or no mark (only people inside this part of the school may enter). **Cargo** is the school's office: it creates the school, orders books from outside (other crates), calls the compiler, and runs the exams (tests).

```mermaid
sequenceDiagram
    autonumber
    actor You
    participant Cargo
    participant Reg as crates.io (internet)
    participant C as rustc (compiler)
    You->>Cargo: cargo build (or run, or test)
    Cargo->>Cargo: reads Cargo.toml: name, edition, dependencies
    Cargo->>Reg: downloads dependencies it hasn't downloaded before, and records versions in Cargo.lock
    Cargo->>C: compiles the dependencies that changed, then your crate
    C->>C: follows mod lines from src/main.rs or src/lib.rs to every file
    C-->>Cargo: writes the result (program, library or test program) to target/debug/
    Cargo-->>You: stops (build), runs the program (run), or runs every #[test] function (test)
```

**What the diagram shows.** In step 1, you type a Cargo command in a terminal inside the project folder. In step 2, Cargo reads `Cargo.toml`, the project's settings file: its name, its Rust **edition** (the language version, such as 2024), and its **dependencies** (other crates it uses). In step 3, Cargo downloads any dependency it doesn't have yet from **crates.io**, the public registry of Rust libraries; it keeps a copy, so later builds work offline. It also writes the exact versions into `Cargo.lock`, so every later build uses the same ones. In step 4, Cargo calls `rustc`, the compiler, for each crate that changed since the last build; unchanged dependencies aren't compiled again. In step 5, the compiler starts at the **crate root** (`src/main.rs` for a program, `src/lib.rs` for a library) and follows each `mod` line to find the other files. In step 6, the compiler writes the result to the `target/debug/` folder (`debug` is the default, quick-to-build, unoptimised build; `cargo build --release` writes an optimised one to `target/release/`): a program file for a binary crate, a compiled library file for a library crate, and for `cargo test` a separate test program. In step 7, Cargo finishes: `cargo build` stops there; `cargo run` also starts the program, and `cargo test` starts the test programs (one for your crate, plus one per file in `tests/`). Cargo keeps downloaded crates in a cache in your home folder (`~/.cargo/registry`; on Windows, `C:\Users\<you>\.cargo\registry`), so adding a *new* dependency needs internet, but rebuilding doesn't.

## Modules: rooms inside the crate

A module groups related code under a name. Everything inside it is **private** by default: only code in the same module, and in modules nested inside it, can use it. `pub` makes an item public. Visibility only flows downward: nested modules see their parent's private items, but a parent can't see its children's private items. Because of that, a `mod tests` written inside a module can test that module's private functions too.

```rust
mod bank {
    pub struct Account {
        pub owner: String, // public field: anyone may read and change it
        balance: u64,      // private field: only code inside `bank` may touch it
    }

    impl Account {
        pub fn open(owner: &str) -> Account {
            Account { owner: owner.to_string(), balance: 0 }
        }
        pub fn deposit(&mut self, amount: u64) {
            self.balance += amount;
        }
        pub fn balance(&self) -> u64 {
            self.balance
        }
    }
}

fn main() {
    let mut acc = bank::Account::open("Ana");
    acc.deposit(50);
    println!("{} has {}", acc.owner, acc.balance()); // prints: Ana has 50
    // acc.balance = 1_000_000;  // the compiler refuses: field `balance` is private
}
```

Because `balance` is private, the only way to change it is through `deposit`. So a rule written in `deposit` (say, "no deposits above a limit") can't be skipped. Code outside `bank` also can't build an `Account` with `Account { ... }`, because it can't name the private field; it must call `open`. This is how Rust code keeps a type's rules, its **invariants**, true.

## Paths and `use`

A **path** names an item through its modules, with `::` between the parts: `bank::Account::open`. Paths can start from:

- `crate::` — the root of your own crate. Code at the root (like `main` above) can name `bank::...` directly; code deep inside nested modules writes `crate::bank::...`, which works from anywhere, instead of counting `super::super::`;
- `super::` — the module one level up;
- `self::` — the current module;
- a crate's name — another crate, like `std::collections::HashMap`.

`use` creates a shortcut, so the rest of the file can write the last part only:

```rust
use std::collections::HashMap;   // now HashMap means std::collections::HashMap
use std::fmt::{self, Display};   // two names at once; `self` inside braces means "fmt itself"

struct Celsius(f64);             // a tuple struct (page 04); Display is the {} trait (page 07)

impl Display for Celsius {       // Display, thanks to the use line
    fn fmt(&self, f: &mut fmt::Formatter) -> fmt::Result { // fmt::, thanks to `self` in the braces
        write!(f, "{} °C", self.0)
    }
}

fn main() {
    let mut ages: HashMap<&str, u32> = HashMap::new();
    ages.insert("ana", 31);
    println!("{:?}", ages.get("ana")); // prints: Some(31)
    println!("{}", Celsius(21.5));     // prints: 21.5 °C
}
```

## Modules in files

A module can live in its own file. In `src/main.rs` (or `src/lib.rs`), the line `mod bank;` with a semicolon tells the compiler: "the module `bank` is in `src/bank.rs`". A module inside `bank`, declared in `bank.rs` with `mod money;`, lives in `src/bank/money.rs`.

```
my-app/
├── Cargo.toml
└── src/
    ├── main.rs        // crate root: contains `mod bank;`
    ├── bank.rs        // the module `bank`: contains `mod money;`
    └── bank/
        └── money.rs   // the module `bank::money`
```

A file is never compiled just because it exists: only a `mod` line brings it in. Older projects put a module's file at `src/bank/mod.rs` instead of `src/bank.rs` (then `money.rs` goes in the same `src/bank/` folder); both layouts work. A plain `mod bank;` makes the module visible only inside the module that contains the `mod` line (its parent), including everything nested in that parent. `pub mod bank;` makes it visible wherever the parent is visible; at the root of a library, that means to other crates too. A library needs `pub mod` for every module it offers to others.

The files in a `tests/` folder are the one exception to "only a `mod` line brings a file in": Cargo compiles each of them as a small crate of its own when you run `cargo test`.

## Dependencies: using other crates

You add a library with Cargo:

```
cargo add rand
```

Cargo looks up the newest version and writes it under `[dependencies]` in `Cargo.toml`, for example `rand = "0.9"`. The next build downloads it. Then your code can write `use rand::Rng;`. A version like `"0.9"` means "0.9 or any compatible newer release", following **semantic versioning**: the first non-zero number changes only when the library breaks compatibility. The library's author picks each new version number. So `0.9.1` and `0.9.4` are compatible, while `0.10.0` is a breaking change; after `1.0`, `1.2` → `1.3` is compatible and `2.0.0` is breaking. `Cargo.lock` keeps the exact version until you run `cargo update`, which moves to the newest compatible release.

## Tests

A **unit test** is a function marked `#[test]`. `cargo test` builds a special version of your crate that runs every such function and reports which ones passed. A test fails if it **panics** (stops with an error message), for example when an `assert` macro finds a false condition. By habit, tests live at the bottom of the file they test, in a module marked `#[cfg(test)]`, which the compiler includes only when testing:

```rust
pub fn add(a: i32, b: i32) -> i32 {
    a + b
}

#[cfg(test)]
mod tests {
    use super::*; // * means "everything": brings add, and every other item of the module above, into this one

    #[test]
    fn adds_two_numbers() {
        assert_eq!(add(2, 3), 5);         // fails with both values printed if they differ
    }

    #[test]
    fn handles_negatives() {
        assert!(add(-2, -3) < 0, "the sum of negatives should be negative");
    }
}
```

- `assert_eq!(left, right)` fails when the two differ, and prints both.
- `assert!(condition, "message")` fails when the condition is false.
- `#[should_panic]` above a test means "this test passes only if the code panics".
- A test may return `Result<(), E>` (with any error type `E` that has the `Debug` trait) and use `?` inside; it fails if it returns `Err`.

```rust
#[cfg(test)]
mod more_tests {
    #[test]
    #[should_panic]
    fn indexing_past_the_end_panics() {
        let v = vec![1, 2, 3];
        let _ = v[10];                  // panics, so this test passes
    }

    #[test]
    fn parses() -> Result<(), std::num::ParseIntError> {
        let n: i32 = "42".parse()?;     // an Err here would fail the test
        assert_eq!(n, 42);
        Ok(())
    }
}
```

Tests in a separate `tests/` folder (next to `src/`) are **integration tests**: they use your library from outside, through its `pub` items only.

## Make your own or adapt the existing

You will build a small library with a private field, a module in its own file, and tests.

1. **Create a library.** You open a terminal in any folder and run `cargo new --lib counter`, then `cd counter`. Cargo creates `src/lib.rs` instead of `src/main.rs`.
2. **Write the module file.** You create the file `src/limited.rs` with:
   ```rust
   pub struct Counter {
       count: u32,
       limit: u32,
   }

   impl Counter {
       pub fn new(limit: u32) -> Counter {
           Counter { count: 0, limit }
       }

       // Adds one, unless the limit is reached. Returns whether it counted.
       pub fn tick(&mut self) -> bool {
           if self.count >= self.limit {
               return false;
           }
           self.count += 1;
           true
       }

       pub fn count(&self) -> u32 {
           self.count
       }
   }

   #[cfg(test)]
   mod tests {
       use super::*;

       #[test]
       fn stops_at_the_limit() {
           let mut c = Counter::new(2);
           assert!(c.tick());
           assert!(c.tick());
           assert!(!c.tick()); // the third tick is refused
           assert_eq!(c.count(), 2);
       }
   }
   ```
3. **Connect it.** You replace everything in `src/lib.rs` (Cargo put a sample function and test there, which you don't need) with `pub mod limited;`. The `pub` lets code outside the crate, like the integration test below, reach `limited`.
4. **Run the tests.** You run `cargo test`.
5. **Check.** Among Cargo's output, you see `test limited::tests::stops_at_the_limit ... ok` and `test result: ok. 1 passed; 0 failed`. Cargo prints one `test result` line per test program, plus one for "doc-tests" (examples in documentation comments, here none), so a final `test result: ok. 0 passed` line for the doc-tests is normal.
6. **Watch a test fail.** You change `assert_eq!(c.count(), 2);` to `assert_eq!(c.count(), 3);` and run `cargo test`. The output says `FAILED`, then ``assertion `left == right` failed``, with `left: 2` and `right: 3`. You change it back.

**Adapt.**
- You add a second test inside the braces of `mod tests`, after the first one. `cargo test` now reports `2 passed`.
  ```rust
  #[test]
  fn starts_at_zero() {
      assert_eq!(Counter::new(5).count(), 0);
  }
  ```
- You create the folder `tests` next to `src`, and in it the file `tests/outside.rs`. `counter` in the first line is your crate's name, from `name = "counter"` in `Cargo.toml`. `cargo test` runs it as an integration test, in its own section headed `Running tests/outside.rs`, with its own `1 passed` line. If you add `c.count = 9;` inside the test, after the `let mut c` line, the compiler refuses (and no test runs until the code compiles again) with ``field `count` of struct `Counter` is private``; you then remove the line.
  ```rust
  use counter::limited::Counter;

  #[test]
  fn works_from_outside() {
      let mut c = Counter::new(1);
      c.tick();
      assert_eq!(c.count(), 1);
  }
  ```
- You run `cargo fmt`; it rewrites the files in the standard layout (try it after squashing a function onto one line). You run `cargo clippy`; it prints hints about common mistakes, or only its `Finished` line if it finds none.

**Common problems.**
| Symptom | Cause | Fix |
|---|---|---|
| ``file not found for module `x` `` | Your `mod x;` line has no `src/x.rs` (or `src/x/mod.rs`) to go with it. | Create the file, or check the name and folder. |
| ``function `f` is private`` / ``field `x` of struct `S` is private`` | Your code outside a module uses an item without `pub`. | Add `pub` to the item, or go through a public method. |
| ``unresolved import `rand` `` | The crate isn't in `Cargo.toml`. | Run `cargo add rand`. |
| ``cannot find function `add` in this scope`` inside tests | The test module lacks the items from above. | Add `use super::*;` inside `mod tests`. |
| A new file's code never runs and gives no error | No `mod` line includes the file. | Add `mod name;` in the parent file. |

## One-minute review

- A crate is one compiled unit: a binary (`src/main.rs`) or a library (`src/lib.rs`).
- Modules group code; items are private unless marked `pub`. Private fields protect a type's rules.
- Paths use `::`; `use` makes shortcuts; `crate::`, `super::`, `self::` start paths.
- `mod name;` loads `src/name.rs`; files without a `mod` line are ignored.
- `cargo add` adds a dependency; Cargo downloads it and pins versions in `Cargo.lock`.
- `#[test]` functions run with `cargo test`; `assert_eq!` and `assert!` check results.
- `cargo fmt` formats, `cargo clippy` lints.

## Glossary

- **Crate:** the unit the compiler builds: a program (binary crate) or a library (library crate).
- **Crate root:** the file the compiler starts from: `src/main.rs` or `src/lib.rs`.
- **Edition:** a named version of the Rust language (2015, 2018, 2021, 2024); `cargo new` writes the newest one into `Cargo.toml`. Each edition may change a few rules, and crates of different editions work together.
- **Panic:** a program stopping with an error message; in a test, a panic means the test failed.
- **Module:** a named group of items inside a crate, with its own privacy boundary.
- **`pub`:** a keyword that makes an item visible outside its module.
- **Path:** an item's name through its modules, joined with `::`.
- **`use`:** a declaration that creates a shortcut to a path.
- **Cargo:** Rust's build tool and package manager.
- **`Cargo.toml` / `Cargo.lock`:** the project's settings / the exact dependency versions used.
- **crates.io:** the public registry where Rust libraries are published.
- **Dependency:** another crate your crate uses.
- **Invariant:** a rule about a type's data that must always hold, like "count never exceeds limit".
- **Unit test / integration test:** a test inside the crate's files / a test in `tests/` that uses the crate from outside.
- **`#[cfg(test)]`:** an attribute that includes code only when building tests.
- **Linter (`clippy`):** a tool that points out likely mistakes and unidiomatic code.
