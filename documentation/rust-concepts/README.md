# Rust concepts, explained simply

Sixteen short guides, one concept each, from your first `String` to async and macros. They are the basic and intermediate ground under a principal Rust engineer's work. Each guide has the same parts:

- a goal and prerequisites;
- a diagram with a step-by-step explanation;
- the concept, with complete examples you can paste into `src/main.rs` and run;
- **Make your own or adapt the existing**: a small lab with exact commands, the expected output, changes to try, and the common errors with their fixes;
- a one-minute review and a glossary.

Every example program and every lab was compiled and run with rustc 1.99 (edition 2024), except the two Tokio programs in guide 15. Those need the `tokio` crate, which the lab itself downloads with `cargo add`.

| # | Guide | You'll be able to… |
|---|---|---|
| 01 | [Ownership](01-ownership.md) | say who owns a value, what a move does, and when memory is freed |
| 02 | [Borrowing and references](02-borrowing.md) | lend values with `&` and `&mut`, and read the borrow checker's errors |
| 03 | [Strings and slices](03-strings-and-slices.md) | choose `String` or `&str`, and slice text, arrays and `Vec` |
| 04 | [Structs and methods](04-structs-and-methods.md) | define types with `impl`, `self`, `&self`, `&mut self` |
| 05 | [Enums and pattern matching](05-enums-and-matching.md) | model "one of several shapes" and handle each with `match` |
| 06 | [`Option`, `Result` and `?`](06-option-result.md) | handle missing values and errors without null or exceptions |
| 07 | [Traits](07-traits.md) | define shared behaviour, implement `Display`, `From` and friends |
| 08 | [Generics](08-generics.md) | write code once for many types, with trait bounds |
| 09 | [Closures and iterators](09-closures-and-iterators.md) | write lazy pipelines with `map`, `filter`, `collect` |
| 10 | [Modules, Cargo and tests](10-modules-cargo-tests.md) | organise a crate, add dependencies, write and run tests |
| 11 | [Lifetimes](11-lifetimes.md) | read and write `'a`, and fix "does not live long enough" |
| 12 | [Smart pointers](12-smart-pointers.md) | use `Box`, `Rc`, `RefCell`, `Weak`, and write `Drop` |
| 13 | [Trait objects](13-trait-objects.md) | mix types with `dyn Trait`, and choose between `dyn` and generics |
| 14 | [Concurrency](14-concurrency.md) | use threads, `Arc<Mutex<T>>`, channels, `Send` and `Sync` |
| 15 | [Async and await](15-async-await.md) | explain futures and polling, and run tasks on Tokio |
| 16 | [Macros](16-macros.md) | write `macro_rules!` macros with repetition |

Read them in order: each guide lists the earlier ones it builds on.

## Practise in Argonaut

`documentation/rust-concepts-tests.json` holds one test per guide: 96 questions, 61 of which you answer by writing code. To use it, open the **Tests** tab, choose **Import JSON file**, and pick that file. Argonaut then:

- creates a "Rust concepts — write the code" folder with the 16 tests;
- adds a weekly mission with one subtask per test.

The tests work the same in the Windows app and in the browser version, because grading happens in the page, not on the server.

In a code question:

- you write in a code editor: Tab indents, Enter keeps the indent, and Ctrl+Enter checks;
- if your code matches a model solution, Argonaut marks it right. It ignores comments and spacing when comparing;
- otherwise, you see the model solution beside your code, plus a ✓/✗ list of the pieces a right answer contains;
- you decide: if yours does the same, press **Mine does the same — count it**.

Every model solution in the file was compiled and run against assertions before it was written.
