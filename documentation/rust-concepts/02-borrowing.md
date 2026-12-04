# 02 · Borrowing and references: look without taking

**Goal.** After this page, you can let a function use a value without taking ownership of it. You can choose between `&T` (look) and `&mut T` (change). You can also read the borrow checker's two most common complaints.

## Prerequisites

- Page 01 (ownership): one owner per value, moves, drop at the end of a scope, `Copy` types like `i32`, and `.clone()` (a method that makes an independent copy).
- Rust installed (`cargo --version` prints a version).
- A **pointer** is a value that holds the memory address of another value. A reference is a pointer that the compiler checks at build time.
- In `&T` and `&mut T`, the letter `T` stands for "any type". `&String` is a reference to a `String`; `&Vec<i32>` is a reference to a list of numbers.
- The `&` has two jobs. In front of a value (`&s`), it creates a reference. In a type (`text: &String`), it says "this parameter is a reference".
- `println!("{r1}")` prints the value of `r1`, and `vec![1, 2, 3]` creates a list. The `!` marks a **macro**, code that writes code (page 16).

## The big picture

The owner of a toy can lend it out. A friend can borrow it **to look at**, and many friends can look at the same time. Or one friend can borrow it **to paint it**. While that friend paints, nobody else may even look, not even the owner. When a friend stops playing with the toy, the loan is over. Nobody hands anything back: the loan simply ends.

In Rust, the **borrow checker** enforces this. It is a part of the compiler, so it works at **build time**: it reads your code and refuses to build a program that breaks the rule. At **run time**, a reference is just an address; nothing gets checked or handed back.

```mermaid
sequenceDiagram
    autonumber
    participant Code as main() as you wrote it
    participant BC as borrow checker (build time)
    Code->>BC: line let r1 = &s
    BC->>BC: notes shared borrow 1 in its own records
    Code->>BC: line let r2 = &s
    BC->>BC: notes shared borrow 2 and accepts it: readers only
    Code->>BC: line println!("{r1} {r2}")
    BC->>BC: marks it as the last use of r1 and r2 and ends both borrows
    Code->>BC: line let w = &mut s
    BC->>BC: notes one mutable borrow and accepts it: no reader in use
    Code->>BC: line w.push_str("!")
    BC->>BC: marks it as the last use of w and ends the mutable borrow
```

This is the code the borrow checker reads in the diagram:

```rust
fn main() {
    let mut s = String::from("hi");
    let r1 = &s;
    let r2 = &s;
    println!("{r1} {r2}"); // last use of r1 and r2
    let w = &mut s;
    w.push_str("!");       // last use of w
    println!("{s}");       // prints: hi!
}
```

**What the diagram shows.** The diagram is a walk through the code at build time, not a run of the program. The borrow checker sees the whole function at once, so it already knows where each reference is used for the last time. Each arrow from the code is one line that the borrow checker reads. Each arrow back to itself is a note in the checker's own records; nothing changes in your code. In steps 1 to 4, the borrow checker meets two **shared references** (`&s`): read-only pointers to the String `s`. It notes two shared borrows and accepts them, because readers can't harm each other. In steps 5 and 6, it finds the last line that uses `r1` and `r2`, and it ends both borrows there. In steps 7 and 8, it meets a **mutable reference** (`&mut s`), a pointer that allows changes. It accepts it, because no shared borrow is still in use. In steps 9 and 10, it finds the last use of `w` and ends that borrow. The final `println!("{s}")` is not in the diagram: it takes one more short shared borrow of `s`, which is fine. If any line had broken the rule, the compiler would stop with an error and build nothing. At no point did the String change owner.

A **use** of a reference is any line that reads it, prints it, or passes it to a function. `println!` borrows what it prints, so the final `println!("{s}")` takes one more short shared borrow of `s`.

A method call borrows by itself. `s.push('b')` needs `&mut s`, and `s.len()` needs `&s`, so the compiler adds the `&mut` or `&` for you. It also follows a reference for you, which is why `text.len()` works without `*` when `text` is a `&String`. You only write `*` when you change or read the value itself, as in `*x *= 2`.

## The rule

At any moment, the borrow checker allows **either**:

- any number of shared references `&T`, **or**
- exactly one mutable reference `&mut T`. While it is in use, your code may not read or change the value through any other name, not even through the owner's variable.

Never both at once. The rule stops two kinds of bug:

- A **data race**: two threads touching the same memory at the same time, with at least one of them writing. Page 14 covers threads.
- **Invalidation**, even with one thread: one piece of code holds a reference while another piece changes the value under it. The **heap** is the memory where a program keeps data that can grow, like a list's items. The "Make your own" section below shows a real case.

## References in functions

A function that only needs to look takes `&T`. The caller keeps ownership. A borrow passed to a function ends when the function returns. (If the function returns a reference made from its argument, the borrow lasts as long as that returned reference is used; page 11 covers this.)

```rust
fn length(text: &String) -> usize {
    text.len()                       // the function reads through the reference; usize is Rust's type for sizes (never negative)
}

fn main() {
    let s = String::from("hello");
    let n = length(&s);              // main lends s; s doesn't move
    println!("{s} has {n} letters"); // s still works
}
```

A function that needs to change the value takes `&mut T`. You must declare the variable with `let mut`: without `mut`, the variable can't change its value, so it can't lend the right to change it either.

```rust
fn add_world(text: &mut String) {
    text.push_str(" world"); // the function changes the caller's String
}

fn main() {
    let mut s = String::from("hello");
    add_world(&mut s);
    println!("{s}");         // prints: hello world
}
```

## How long does a borrow last?

The borrow checker ends a borrow at the reference's **last use**, not at the closing brace `}`. Rust's documentation calls this **non-lexical lifetimes**: "lexical" means "following the braces in the text", and the borrow doesn't follow them.

```rust
fn main() {
    let mut s = String::from("a");
    let r = &s;      // shared borrow starts
    println!("{r}"); // last use of r: the shared borrow ends here
    s.push('b');     // fine: no reader is in use any more
    println!("{s}"); // prints: ab
}
```

If you moved `println!("{r}")` below `s.push('b')`, the compiler would refuse. The reader would still be in use while the String changes.

## No dangling references

A **dangling reference** points at memory the program has already freed. The compiler refuses to build code where a reference could outlive its value.

```rust
fn broken() -> &String {   // the compiler refuses: error[E0106] missing lifetime specifier
    let s = String::from("x");
    &s                     // the program drops s at the end of broken(); the reference would point at nothing
}
```

The compiler says "missing lifetime specifier". A **lifetime** is the stretch of code in which a reference is valid. A **lifetime specifier** is a label, like `'a`, that tells the compiler which input a returned reference comes from. `broken()` has no input at all, so no label could help: the reference could only point at `s`, which dies when the function ends. Page 11 (lifetimes) explains lifetimes in detail. The fix is to return the owned `String`, so ownership moves to the caller:

```rust
fn fixed() -> String {
    let s = String::from("x");
    s                      // ownership moves out to the caller; nothing gets freed
}
```

## Make your own or adapt the existing

1. **Create a project.** You open a terminal in any folder and run `cargo new borrow-lab`, then `cd borrow-lab`.
2. **Write the code.** You open `src/main.rs` (inside the `borrow-lab` folder) and replace everything in it with:
   ```rust
   fn main() {
       let mut list = vec![1, 2, 3]; // vec! creates a Vec, a growable list
       let first = &list[0];         // shared borrow of list
       list.push(4);                 // tries to change list
       println!("{first}");
   }
   ```
3. **Run it.** You run `cargo run`. The compiler stops with ``error[E0502]: cannot borrow `list` as mutable because it is also borrowed as immutable``. Under the message, it underlines three lines with labels: "immutable borrow occurs here" (`&list[0]`), "mutable borrow occurs here" (`list.push(4)`), and "immutable borrow later used here" (`println!`).
4. **Understand it.** A `Vec` keeps its items in a block of heap memory. When the block is full, `push` asks for a bigger block, copies the items there and frees the old one. `first` would then point at freed memory. The borrow checker stopped a real bug, in a program with one thread.
5. **Fix it.** You move `println!("{first}");` above `list.push(4);`. You run `cargo run` again.
6. **Check.** The program prints `1`, and Cargo reports no errors.

**Adapt.**
- You go back to the broken code of step 2, then replace `let first = &list[0];` with `let first = list[0];`. That line copies the `i32` (an `i32` is `Copy`), so it borrows nothing. Now the step 2 order compiles, and it prints `1`.

The next two changes start from the fixed code of step 5, and you can keep both.
- You add this function above `fn main`, then add `println!("{} {}", total(&list), total(&list));` as the last line of `main`. Both calls only look, so both compile. The program prints `1`, then `10 10`.
  ```rust
  fn total(items: &Vec<i32>) -> i32 {
      items.iter().sum() // iter() walks the items; sum() adds them up
  }
  ```
- You add this function above `fn main`, then add `double_all(&mut list); println!("{list:?}");` as the last lines of `main`. `iter_mut()` walks the items as mutable references. In `*x *= 2`, the `*` in front of `x` **dereferences** it: it reaches the number the reference points at. Then `*= 2` multiplies that number by 2 in place. `{list:?}` prints the list in its debug form, a programmer's view that works for lists, where plain `{}` doesn't. With both changes, the program prints `1`, then `10 10`, then `[2, 4, 6, 8]`.
  ```rust
  fn double_all(items: &mut Vec<i32>) {
      for x in items.iter_mut() {
          *x *= 2;
      }
  }
  ```

**Common problems.**
| Symptom | Cause | Fix |
|---|---|---|
| `cannot borrow as mutable because it is also borrowed as immutable` | Your code still uses a shared reference after it asks for a mutable one. | Finish using the reader first, or copy or clone the value you need. |
| `cannot borrow 's' as mutable, as it is not declared as mutable` | Your variable lacks `mut`. | Write `let mut s`. |
| `missing lifetime specifier` on a returned `&` | Your function returns a reference to something it created. | Return the owned value (`String`, `Vec`) instead. |

## One-minute review

- `&T` lends a value to look at; `&mut T` lends it to change. Borrowing never moves ownership.
- Many `&T` at once, or exactly one `&mut T`, never both.
- The borrow checker checks this at build time. At run time, a reference is just an address.
- A borrow ends at the reference's last use.
- `&mut` needs a variable declared with `let mut`.
- The compiler refuses references that could outlive their value.
- `*r` reaches the value behind a reference.

## Glossary

- **Reference:** a checked pointer to a value that some other variable owns; written `&value`.
- **Shared reference (`&T`):** a read-only reference; many can exist at once.
- **Mutable reference (`&mut T`):** a reference that allows changes; only one at a time.
- **Borrow:** creating a reference; the borrow lasts until the reference's last use.
- **Borrow checker:** the part of the Rust compiler that checks every borrow against the rule.
- **Data race:** two threads touching the same memory at once, at least one writing.
- **Invalidation:** changing a value while a reference into it is still in use, as with `push` on a `Vec`.
- **Dangling reference:** a reference to memory that the program has already freed.
- **Lifetime:** the stretch of code in which a reference is valid.
- **Dereference (`*r`):** reaching the value a reference points at.
- **Non-lexical lifetimes:** the borrow checker's way of ending a borrow at its last use rather than at the closing brace.
