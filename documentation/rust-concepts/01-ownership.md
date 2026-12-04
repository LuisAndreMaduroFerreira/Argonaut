# 01 · Ownership: every value has exactly one owner

**Goal.** After this page, you can say who owns a value in a Rust program, what a move does, and when your program frees memory. You can also fix the most common compiler error a beginner meets: "borrow of moved value".

## Prerequisites

- You can read a little code in any language: variables, functions, `if`.
- You have Rust installed. You install it by running the installer from rustup.rs; it puts the tools `cargo` and `rustc` on your PC. You check it by opening a new terminal and running `cargo --version`.
- Three bits of syntax this page uses:
  - `String::from("toy")` creates a `String` (growable text) holding `toy`.
  - `println!("{a}")` prints the value of `a`. The `!` marks a **macro**, code that writes code; page 16 explains macros.
  - A **field** is a named part of a struct, like `age` in a `Person`; page 04 explains structs.

## Two moments: build time and run time

Rust works in two moments, and this page needs both:

- **Build time.** The **compiler** (`rustc`, which `cargo` calls for you) reads your code and turns it into a program. It checks the ownership rules here and refuses code that breaks them. It also writes the clean-up calls into the program.
- **Run time.** Your **program** runs. It creates values, moves them and frees them, exactly where the compiler planned.

## The big picture

Think of a value as a toy. In Rust, exactly one child holds each toy at any moment. That child is the **owner**. When the owner goes home, the toy goes back in the box. Nobody has to remember to tidy up, because the compiler planned the tidying in advance.

```mermaid
sequenceDiagram
    autonumber
    participant C as Compiler (build time)
    participant P as Your program (run time)
    participant A as variable a
    participant B as variable b
    C->>C: checks every line and rejects any use of a after the move
    P->>A: creates the String "toy" and stores its handle in a
    P->>B: runs let b = a and copies the handle from a to b
    Note over A: from here on, the compiler allows no use of a
    P->>P: reaches the closing brace }
    P->>B: runs the drop that the compiler inserted, freeing the text
```

**What the diagram shows.** In step 1, at build time, the compiler reads the whole function. It refuses to build the program if any line uses `a` after `let b = a`. Steps 2 to 5 happen later, at run time. In step 2, the program creates a `String`. A `String` has two parts. The text itself sits on the **heap** (memory for data that can grow). A small **handle** sits in the variable, on the **stack** (each function's own fixed-size memory): a pointer to the text, the text's length, and its **capacity** (how much text fits before the String needs a bigger block). The type decides this split: a `String` always keeps its text on the heap. In step 3, the program runs `let b = a`. It copies only the handle into `b`, never the text. This is a **move**: `b` is now the owner, and `a` is not. The note under step 3 is not an action; it repeats what the compiler guaranteed in step 1: no code touches `a` again. The old bytes may still sit in `a`, but nothing ever reads them. In step 4, the program reaches the closing brace. In step 5, it runs the **drop** that the compiler wrote in: clean-up code that frees the text on the heap. The compiler wrote a drop for `b` only, because it knows `a` gave its value away. So the program frees the text once, through `b`. If `a` still counted as an owner, the program would free the same memory twice. That bug, a **double free**, can crash a C program or open a security hole. Ownership makes it impossible.

## The rules

The compiler checks these rules on every program you write:

1. Each value has an owner: a variable, or a field inside another value.
2. There is never more than one owner at a time. A move hands ownership on; it never shares it.
3. When the owner goes out of **scope** (the `{ }` block where it lives), the program drops the value. When a value drops, the program also drops every field inside it.

If a value moves in only one branch of an `if`, the compiler treats it as "maybe moved" after the `if`, and refuses any later use. The fix is the same as for any move: clone it in that branch, or borrow it instead (page 02). Giving the variable a new value (`a = String::from("new")`, with `let mut a`) makes it usable again.

**Move or copy, what's the difference?** At run time, both copy the same few bytes. The difference is a rule at build time: after a move, the compiler forbids the old variable; after a copy, it allows both.

A **scope** is the region between a `{` and its matching `}`. A variable lives from the line that creates it until the end of its scope.

```rust
fn main() {
    let a = String::from("toy"); // a owns the String
    let b = a;                   // the String moves to b
    // println!("{a}");          // the compiler refuses: a gave its value away
    println!("{b}");             // fine: b owns it now
}                                // the program drops b's String here
```

Why does the compiler's error say "**borrow** of moved value"? Because `println!` only *looks* at `a`: it borrows it, through a **reference** written `&a`. Page 02 explains borrowing. Here, the important half of the message is "moved value".

## Moves into functions and back out

A function call moves its arguments, just like `let b = a`. The function's parameter becomes the owner. If the function returns a value, ownership of that value moves out to the caller.

```rust
fn shout(text: String) -> String {
    text.to_uppercase() // builds a new String; the caller will own it
}                       // the program drops the parameter `text` here

fn main() {
    let word = String::from("hi");
    let loud = shout(word); // word moves into shout; loud owns the result
    println!("{loud}");     // prints HI
    // println!("{word}");  // the compiler refuses: word moved into shout
}
```

Inside `shout`, the parameter `text` owns the original `"hi"`. `to_uppercase` only reads `text` and builds a separate String. Then the function ends, so the program drops `text`. A parameter that the function *returns* is not dropped there: it moves out to the caller instead. The new upper-case String survives, because the function returned it and `loud` now owns it.

Moving values in and out of every function gets tiring. Page 02 (borrowing) shows how a function can look at a value without taking it.

## Copy types: the toys that get duplicated

Some types are small, have a fixed size, and own nothing on the heap. Numbers, `bool`, `char` and tuples of them are like this. These values live entirely on the stack, so a copy costs the same as a move. For these types, the program copies the value and the compiler keeps both variables usable. The standard library gives these types the **`Copy` trait**. A **trait** is a label that says what a type can do (page 07 explains traits).

```rust
let x = 5;
let y = x;           // the program copies the number
println!("{x} {y}"); // both still work: prints 5 5
```

You can give your own small types this label by writing `#[derive(Clone, Copy)]` above them. You must name `Clone` too, because the standard library defines `Copy` as a special kind of `Clone`. That works only if every part of the type is `Copy` too. A `String` can never be `Copy`, because a copy of its handle would create a second owner of the same heap text.

## Clone: when you really want a second toy

When you want two independent values, you call `.clone()`. For a `String`, `clone` makes a **deep copy**: it allocates new heap memory and copies the text into it. You write the call yourself, so the cost is visible in your code.

```rust
let a = String::from("toy");
let b = a.clone();   // the program allocates new memory and copies the text
println!("{a} {b}"); // both work: two separate Strings, each with its own owner
```

## Make your own or adapt the existing

You will make a tiny program, break it on purpose, and read the compiler's explanation.

1. **Create a project.** You open a terminal in any folder and run:
   ```
   cargo new ownership-lab
   cd ownership-lab
   ```
   Cargo creates a folder `ownership-lab` with `Cargo.toml` and `src/main.rs` inside.
2. **Write the code.** You open `ownership-lab/src/main.rs` in any text editor and replace everything in it with:
   ```rust
   fn take(text: String) {
       println!("took {text}");
   } // the program drops text here

   fn main() {
       let a = String::from("toy");
       take(a);
       println!("{a}");
   }
   ```
3. **Run it.** You run `cargo run`. The compiler stops with ``error[E0382]: borrow of moved value: `a` ``. It marks two lines: `take(a)` with "value moved here", and `println!("{a}")` with "value borrowed here after move".
4. **Fix it.** You change `take(a);` to `take(a.clone());`. You run `cargo run` again.
5. **Check.** The program prints `took toy`, then `toy`. The first line comes from the clone: `take` printed it, and the program dropped it when `take` ended. The second line comes from the original, which `a` still owns.

**Adapt.** Each change starts from the fixed code of step 4.
- You change the line to `let a = 5;`, change `take`'s parameter to `text: i32`, and remove `.clone()`. It compiles: `i32` is `Copy`, so `take` gets a copy and `a` keeps its own. It prints `took 5`, then `5`.
- You make `take` give the value back: `fn take(text: String) -> String { println!("took {text}"); text }`, and in `main` you replace the line `take(a.clone());` with `let a = take(a);`. That second `let a` is **shadowing**: it creates a new variable that reuses the name. It prints `took toy`, then `toy`, with no clone at all.
- You run `rustc --explain E0382`. The compiler prints a longer explanation of the error, with examples.

**Common problems.**
| Symptom | Cause | Fix |
|---|---|---|
| `borrow of moved value` | Your code uses a variable after its value moved away. | Pass a reference (page 02), call `.clone()`, or have the function return the value. |
| `use of moved value` inside a loop | At build time, the compiler sees that the first pass of your loop moves the value, so the second pass would have nothing. Example: `for _ in 0..3 { take(a); }`. | Borrow instead (`take(&a)` with `fn take(text: &String)`; `&` creates a reference, page 02), or clone in each pass (`take(a.clone())`). |
| `cargo: command not found` | Your terminal can't find Rust's tools. | Install from rustup.rs, then open a new terminal. |

## One-minute review

- Each value has exactly one owner at a time.
- `let b = a` and passing `a` to a function **move** the value: the program copies the handle, and the compiler forbids any further use of `a`.
- The compiler checks the rules at build time; the program frees memory at run time.
- When the owner's scope ends, the program **drops** the value and frees its memory, exactly once.
- Small types like `i32`, `bool` and `char` are `Copy`: the program copies them instead of moving them.
- `.clone()` makes a deep, explicit copy of heap data.
- Ownership lets your program free memory without a garbage collector and without you calling `free`.

## Glossary

- **Owner:** the variable or field responsible for a value; the program frees the value when the owner's scope ends.
- **Move:** handing ownership from one variable to another; the old variable becomes unusable.
- **Handle:** the small part of a `String` (or `Vec`) that lives in the variable: pointer, length and capacity.
- **Drop:** the clean-up the program runs when the owner's scope ends; for a `String`, it frees the heap text.
- **Double free:** freeing the same memory twice, a classic crash and security bug that ownership rules out.
- **Scope:** the block between `{` and `}` in which a variable exists.
- **Stack / heap:** the stack holds fixed-size values in each function's own space; the heap holds data that can grow.
- **`Copy`:** a trait for small types that Rust duplicates instead of moving.
- **Deep copy (`clone()`):** a copy that duplicates the heap data too, not just the handle.
- **Shadowing:** writing `let` again with an existing name; it creates a new variable that hides the old one.
- **Garbage collector:** a program that other languages run in the background to find and free unused memory; Rust doesn't need one.
