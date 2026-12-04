# 09 · Closures and iterators: small functions, lazy pipelines

**Goal.** After this page, you can write a closure, and say what it captures and how (`Fn`, `FnMut`, `FnOnce`, `move`). You can build an iterator pipeline with `map`, `filter` and `collect`, and explain why it does nothing until something asks for items. You can also choose between `iter()`, `iter_mut()` and `into_iter()`.

## Prerequisites

- Page 02 (borrowing): `&T`, `&mut T`, moves.
- Page 06: `Option` (`Some` / `None`).
- Page 07 (traits) and page 08 (generics): traits, `impl Trait` parameters, bounds like `T: Display`.
- `Vec<T>` is a growable list; `vec![1, 2, 3]` makes one. `{v:?}` prints it in debug form.
- Rust installed (`cargo --version` prints a version).

## The big picture

An **iterator** is a ticket machine: each time someone presses the button (calls `next()`), it hands out one item, wrapped in `Some`, until it runs out and answers `None`. An **adapter** like `map` or `filter` is a person standing in front of the machine who changes or rejects tickets on the way. Nobody presses the button until a **consumer** at the end of the line, like `collect` or `sum`, starts asking. So building the line costs nothing; the work happens only when the consumer pulls.

```mermaid
sequenceDiagram
    autonumber
    participant C as collect()
    participant F as filter(is even)
    participant M as map(plus 1)
    participant I as iter() over [1, 2, 3]
    C->>F: next?
    F->>M: next?
    M->>I: next?
    I-->>M: Some(&1)
    M-->>F: Some(2)
    F->>F: 2 is even: keep it
    F-->>C: Some(2), which collect stores
    C->>F: next?
    F->>M: next?
    M->>I: next?
    I-->>M: Some(&2)
    M-->>F: Some(3)
    F->>F: 3 is odd: drop it and ask map again
    Note over C,I: … the chain goes on until iter() answers None
```

This is the code the diagram runs:

```rust
fn main() {
    let numbers = vec![1, 2, 3];
    let result: Vec<i32> = numbers
        .iter()                 // hands out &1, &2, &3
        .map(|n| n + 1)         // turns each into 2, 3, 4 (plain numbers: arithmetic on &i32 gives i32)
        .filter(|n| n % 2 == 0) // keeps the even ones
        .collect();             // gathers them into a Vec
    println!("{result:?}");     // prints: [2, 4]
}
```

**What the diagram shows.** This happens at run time, one item at a time. In step 1, `collect` asks `filter` for the next item. In steps 2 and 3, `filter` asks `map`, and `map` asks the iterator over the vector. In step 4, `iter()` hands out a reference to the first item, `&1`. In step 5, `map` adds 1 and passes `2` on. In step 6, `filter` checks the condition and keeps it. In step 7, `filter` hands `2` to `collect`, which stores it. Steps 8 to 13 show a rejection: the next number becomes `3`, which is odd, so `filter` drops it and, without answering `collect` yet, asks `map` again. The chain goes on like this: `4` is kept. Then `iter()` answers `None`; `map` and `filter` pass that `None` along, and `collect` takes it as the signal to stop and return the finished `Vec`, `[2, 4]`. No step builds an in-between list: each item travels the whole chain before the next one starts. The diagram shows the logic the program follows. In an optimised build (`cargo run --release`), the compiler merges these calls into one plain loop, as fast as a hand-written one, with the same result.

## Closures: functions written in place

A **closure** is an unnamed function you write where you need it, between bars: `|parameters| body`. Unlike a normal `fn`, a closure can use variables from the code around it: the closure **captures** them when your code creates it. If a closure is never called, the compiler can't work out a parameter type left unannotated, and asks you to write it; one closure can't be called with two different types.

```rust
fn main() {
    let bonus = 5;
    let add_bonus = |x: i32| x + bonus;  // captures bonus from the surrounding code
    println!("{}", add_bonus(10));        // prints: 15

    let square = |x| x * x;               // the compiler infers x's type from the call below
    println!("{}", square(4));            // prints: 16
}
```

The compiler decides how to capture each variable. It picks the least demanding way that lets the closure's body compile: borrow to read if the body only reads, borrow to change if it changes, move if it gives the value away. What the body does with the captured values decides which of three traits the closure gets:

| Trait | The closure… | Example | Can be called |
|---|---|---|---|
| `Fn` | only reads what it captured (`&`) | `\|x\| x + bonus` | many times |
| `FnMut` | changes what it captured (`&mut`) | `\|\| count += 1` | many times; `count` needs `let mut`, and so does a variable holding the closure |
| `FnOnce` | moves a captured value out | `\|\| drop(text)` (where `text` is a `String`) | once |

`drop(text)` frees `text` right away: the program gives its memory back. After the first call, `text` is gone, so a second call would have nothing to free; the compiler therefore refuses a second call of an `FnOnce` closure at build time.

The traits nest. A closure that only reads (`Fn`) can safely be used where changing is allowed (`FnMut`), and any closure can be called once (`FnOnce`). So a function that asks for `FnOnce` (the function promises to call the closure at most once) accepts any closure, while a function that asks for `Fn` accepts only read-only closures. `move` changes only *how* values are captured (owned instead of borrowed), not what the body does with them: a `move` closure that only *reads* what it owns is still `Fn`.

```rust
fn call_twice(mut f: impl FnMut()) {   // mut: f stores a &mut count inside itself; using a &mut stored in f counts as changing f
    f();
    f();
}

fn main() {
    let mut count = 0;
    call_twice(|| count += 1);  // the closure borrows count mutably until call_twice returns
    println!("{count}");         // prints: 2 (the borrow has ended, so main can read count again)
}
```

`move` before the bars forces the closure to take ownership of everything it captures. You need it when the closure must outlive the current function, for example when you hand it to another thread (page 14):

```rust
fn make_greeter(name: String) -> impl Fn() -> String { // returns "some closure that takes nothing and returns a String"
    move || format!("hello, {name}")  // the closure owns name; it survives make_greeter
}

fn main() {
    let greet = make_greeter(String::from("Ana"));
    println!("{}", greet());          // prints: hello, Ana
}
```

Without `move`, the closure would borrow `name`, which dies when `make_greeter` returns, and the compiler would refuse. With `move`, `name` now belongs to the closure, so the rest of `make_greeter` can't use it any more; the closure is still `Fn`, because its body only reads `name`.

## Three ways to iterate a collection

| Call | Hands out | The collection afterwards |
|---|---|---|
| `v.iter()` | `&T`, shared references | unchanged, still usable |
| `v.iter_mut()` | `&mut T`, so the loop can change items | changed in place, still usable |
| `v.into_iter()` | `T`, the items themselves | gone: the loop took ownership |

A `for` loop calls these for you: `for x in &v` means `v.iter()`, `for x in &mut v` means `v.iter_mut()`, and `for x in v` means `v.into_iter()`.

## Common adapters and consumers

Adapters return a new iterator; consumers pull items and return a result (`find` stops at the first match). `zip` accepts a `Vec` directly, because it takes anything that can become an iterator. **`Copy`** types (numbers, `char`, `&str`) are duplicated implicitly; **`Clone`** types (like `String`) are duplicated only by calling `.clone()`. The difference matters for `.copied()` and `.cloned()` in the problems table below.

```rust
fn main() {
    let words = vec!["apple", "kiwi", "banana", "fig"];

    let lengths: Vec<usize> = words.iter().map(|w| w.len()).collect();
    println!("{lengths:?}");                                   // prints: [5, 4, 6, 3]

    let total: usize = words.iter().map(|w| w.len()).sum();
    println!("{total}");                                       // prints: 18

    let long = words.iter().filter(|w| w.len() > 4).count();
    println!("{long}");                                        // prints: 2

    for (i, w) in words.iter().enumerate() {                  // enumerate adds a position
        if i < 2 { println!("{i}: {w}"); }                    // prints: 0: apple, then 1: kiwi
    }

    let first_short = words.iter().find(|w| w.len() < 4);
    println!("{first_short:?}");                               // prints: Some("fig")

    let pairs: Vec<(char, i32)> = vec!['a', 'b'].into_iter().zip(vec![1, 2]).collect();
    println!("{pairs:?}");                                     // prints: [('a', 1), ('b', 2)]
}
```

In `filter(|w| ...)` and `find(|w| ...)`, `w` is a reference to the iterator's item; with `iter()` over a `Vec<&str>`, that makes it `&&str` (the items are `&str` already, and `iter()` lends each one). `map` gets the item itself, a `&str`. Method calls look through any number of references, so `w.len()` works either way. Arithmetic like `n % 2` looks through one reference, which is why `filter(|n| n % 2 == 0)` above works on `&i32`; with deeper references, write one `*` per extra level (`**n` for a `&&i32`). Patterns look through references too: in the exercise below, `for (word, n) in sorted.iter()` binds `word` and `n` to the parts of each borrowed tuple. `collect` can build many types (a `Vec`, a `String`, a `HashMap`); the type on the left, like `Vec<usize>`, tells it which. `.0` and `.1` read the first and second parts of a **tuple** like `('a', 1)`.

## Make your own or adapt the existing

You will count words in a sentence with an iterator chain and a `HashMap`, a collection that maps keys to values.

1. **Create a project.** You open a terminal in any folder and run `cargo new iter-lab`, then `cd iter-lab`.
2. **Write the code.** You open `src/main.rs` (inside `iter-lab`) and replace everything in it with:
   ```rust
   use std::collections::HashMap;

   fn main() {
       let text = "the cat and the dog and the bird";
       let mut counts: HashMap<&str, u32> = HashMap::new();
       for word in text.split_whitespace() {
           *counts.entry(word).or_insert(0) += 1;
       }

       let mut sorted: Vec<(&str, u32)> = counts.into_iter().collect();
       sorted.sort_by(|a, b| b.1.cmp(&a.1).then(a.0.cmp(b.0)));

       for (word, n) in sorted.iter().take(3) {
           println!("{word}: {n}");
       }
   }
   ```
   `split_whitespace()` is an iterator over the words; each word is a `&str` borrowed from `text`, which is why the map can hold `&str` keys without copying. `entry(word)` looks up the word's slot in the map. `.or_insert(0)` fills an empty slot with 0 and returns a `&mut u32` pointing at the counter. The `*` in front reaches the number behind that reference, and `+= 1` adds 1 to it. `sort_by` sorts with a closure that compares two items `a` and `b`, each a `(word, count)` tuple. `b.1.cmp(&a.1)` compares the counts with `b` and `a` swapped, which reverses the usual small-to-big order: biggest first. `cmp` returns an `Ordering` (`Less`, `Equal` or `Greater`) and wants a reference to the other value, hence `&a.1`; `b.0` is already a `&str`, so `a.0.cmp(b.0)` needs no `&`. `.then(...)` uses its second comparison only when the first says `Equal`, so ties come out alphabetically. `take(3)` stops after three items.
3. **Run it.** You run `cargo run`.
4. **Check.** The program prints `the: 3`, then `and: 2`, then `bird: 1`.

**Adapt.** You can make these one after another. "At the end of `main`" means after the `for` loop, before `main`'s closing `}`.
- You change `take(3)` to `take(10)`. The program prints all five different words: `the: 3`, `and: 2`, `bird: 1`, `cat: 1`, `dog: 1`.
- You add `let shout: String = text.split_whitespace().map(|w| w.to_uppercase()).collect::<Vec<_>>().join("-");` and `println!("{shout}");` at the end of `main`. It prints `THE-CAT-AND-THE-DOG-AND-THE-BIRD`. The chain collects into a `Vec` first because `join` (which glues the parts with a separator) is a method of lists; `collect::<String>()` would glue them with no separator. `Vec<_>` lets the compiler fill in the item type.
- You add `let lazy = text.split_whitespace().map(|w| { println!("looking at {w}"); w });` at the end of `main`, run it, and see no "looking at" lines: nothing pulled the iterator. (The compiler also warns that `lazy` is unused; that is expected.) Then you add `let n = lazy.count(); println!("{n}");`. Now eight "looking at" lines appear, then `8`.

**Common problems.**
| Symptom | Cause | Fix |
|---|---|---|
| warning: ``unused `Map` that must be used`` / ``iterators are lazy and do nothing unless consumed`` | Your chain has no consumer, so nothing runs. | End it with `collect`, `sum`, `count`, `for`, … |
| ``a value of type `Vec<i32>` cannot be built from an iterator over elements of type `&i32` `` | Your code collects references (from `iter()`, with no `map` that makes new values) into a `Vec` of values. | Add `.copied()` before `collect` (it copies each item out of its reference; `.cloned()` does the same for types that are `Clone` but not `Copy`), or collect into `Vec<&i32>`. |
| ``borrow of moved value`` after a `for` loop | `for x in v` moved `v` into the loop. | Loop over `&v` instead. |
| ``closure may outlive the current function, but it borrows `x` `` | Your closure must live longer than a variable it borrows. | Write `move` before the bars. |
| ``cannot borrow `count` as mutable, as it is not declared as mutable`` | Your closure changes a variable declared without `mut`. | Write `let mut count`. |
| ``cannot borrow `f` as mutable`` | You stored an `FnMut` closure in a variable without `mut`, then called it. | Write `let mut f = \|\| ...`. |

## One-minute review

- A closure `|args| body` is an unnamed function that can capture surrounding variables.
- The compiler gives each closure `Fn` (reads), `FnMut` (changes) or `FnOnce` (consumes); `move` makes it own what it captures.
- An iterator hands out items with `next()`, then `None`.
- Adapters (`map`, `filter`, `enumerate`, `zip`, `take`) build a lazy chain; consumers (`collect`, `sum`, `count`, `find`, `for`) pull it.
- Nothing runs until a consumer pulls; the compiler turns chains into tight loops.
- `iter()` lends, `iter_mut()` lends to change, `into_iter()` gives away.
- `collect` needs a target type, written on the variable or as `collect::<Type>()`.

## Glossary

- **Closure:** an unnamed function written in place, which can capture surrounding variables.
- **Capture:** a closure's use of a variable from the code around it, by reference, by mutable reference, or by move.
- **`Fn` / `FnMut` / `FnOnce`:** the traits for closures that read, change, or consume what they captured.
- **`move` closure:** a closure that takes ownership of everything it captures.
- **Iterator:** a value with a `next()` method that hands out items one at a time.
- **Adapter:** an iterator method that returns a new, transformed iterator (`map`, `filter`, …).
- **Consumer:** an iterator method that pulls items to produce a result (`collect`, `sum`, …); a `for` loop pulls items the same way.
- **Lazy:** doing no work until a result is requested.
- **`HashMap<K, V>`:** a standard collection that maps keys of type `K` to values of type `V`.
