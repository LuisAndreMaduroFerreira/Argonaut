# 12 · Smart pointers: `Box`, `Rc` and `RefCell`

**Goal.** After this page, you can put a value on the heap with `Box`, and share one value between several owners with `Rc`. You can change a value through a shared handle with `RefCell`. You can also explain what each one costs, and which mistakes the compiler can no longer catch for you.

## Prerequisites

- Page 01 (ownership): one owner, moves, drop; the **stack** holds fixed-size values, the **heap** holds data that can grow.
- Page 02 (borrowing): many `&T` or one `&mut T`, checked at build time.
- Page 05 (enums), page 07 (traits): `enum`, `match`, implementing a trait.
- Rust installed (`cargo --version` prints a version).
- A **panic** stops the program with an error message; `{x:?}` prints `x` in its debug form (`#[derive(Debug)]` lets your own types do that).
- **`Copy`** types (numbers, `bool`, `char`) are small values that Rust duplicates instead of moving.
- A **thread** is a separate line of execution inside a program (page 14). `&'static str` is a text that lives for the whole run, like a literal.

## The big picture

A plain reference (`&T`) is a sticky note pointing at a value that someone else owns. A **smart pointer** is a pointer that also *owns* what it points to, and does some bookkeeping on the way. Each one in this page solves one problem that plain ownership can't:

| You need… | Use | Like… |
|---|---|---|
| a value on the heap, with one owner | `Box<T>` | a box in the cellar: one key, one owner |
| one value with several owners | `Rc<T>` | a shared toy with a sign-out sheet: the last child to leave puts it away |
| to change a value that several owners share | `RefCell<T>` | a "do not disturb" sign that the program checks at the door every time, instead of the compiler checking the plans once |

```mermaid
sequenceDiagram
    autonumber
    participant M as main()
    participant A as Rc a
    participant B as Rc b
    participant H as heap block: count + "toy"
    M->>H: Rc::new("toy") puts the value and a count of 1 on the heap
    M->>A: stores the handle in a
    M->>B: Rc::clone(&a) copies the handle and raises the count to 2
    M->>H: b's scope ends: the program runs Rc's drop code for b, lowering the count to 1
    M->>H: a's scope ends: the program runs Rc's drop code for a, lowering the count to 0
    M->>H: that same drop code (for a) sees 0, drops "toy" and frees the block
```

**What the diagram shows.** This happens at run time. In step 1, `Rc::new` asks for one heap block and puts two things in it: the value and a **reference count**, the number of owners, starting at 1. In step 2, the handle (a pointer to that block) goes into `a`. In step 3, `Rc::clone(&a)` copies only the handle into `b`, and adds 1 to the count. It doesn't copy the value. In step 4, `b`'s scope ends first (Rust drops variables in reverse order of creation), so the program runs `Rc`'s `drop` code for `b`, and that code subtracts 1 from the count. (The handles `a` and `b` live on the stack; only the block is on the heap.) In step 5, `a`'s scope ends too, and the count reaches 0. In step 6, the `drop` code running for `a` sees the count reach 0, so it drops the value and frees the block. The diagram shows two handles; the code below has three, and works the same way. Ownership still frees memory exactly once; `Rc` just moves the "who is last?" question from build time to run time.

## `Box<T>`: one owner, on the heap

`Box::new(value)` moves the value to the heap and gives you a small handle on the stack. When the box drops, it frees the heap memory. Its only costs are one heap allocation when you create it and one pointer to follow when you use it. Moving a big value copies all its bytes; moving a box copies one pointer. You use a box when:

- a type would otherwise have no fixed size, like a recursive type (a type that contains itself);
- a value is large and you want to move only a pointer around;
- you need a trait object, like `Box<dyn Trait>`: a value whose exact type is chosen at run time (page 13).

```rust
#[derive(Debug)]
enum List {
    Item(i32, Box<List>), // a number, then the rest of the list
    End,
}

use List::{End, Item};

fn sum(list: &List) -> i32 {
    match list {
        Item(n, rest) => n + sum(rest), // matching on a &List makes rest a &Box<List>; it works like a &List
        End => 0,
    }
}

fn main() {
    let list = Item(1, Box::new(Item(2, Box::new(Item(3, Box::new(End))))));
    println!("{}", sum(&list)); // prints: 6
}
```

Without the `Box`, `List` would contain a `List`, which contains a `List`, and so on: the compiler couldn't compute its size and would refuse with ``recursive type `List` has infinite size``. A `Box` always has the size of one pointer, so the compiler can.

A `Box<T>` acts like the `T` inside: you can call `T`'s methods on it, and for a box `bx`, `*bx` reaches the value. The standard library implements its **`Deref`** trait for `Box` (and for `Rc`), and the compiler uses it automatically wherever a `&Box<List>` is given but a `&List` is needed, as in `sum(rest)` above.

## `Rc<T>`: several owners

`Rc` stands for "reference counted". Use it when several parts of a program need to own the same value, and no single one of them is clearly the last to use it, for example two lists sharing a tail, or several nodes pointing at the same configuration.

```rust
use std::rc::Rc;

fn main() {
    let shared = Rc::new(String::from("settings"));
    let a = Rc::clone(&shared);        // a second owner; the text isn't copied
    {
        let b = Rc::clone(&shared);    // a third owner
        println!("{}", Rc::strong_count(&shared)); // prints: 3
        println!("{b}");                           // prints: settings
    }                                  // b drops here
    println!("{}", Rc::strong_count(&shared));     // prints: 2
    println!("{a}");                               // prints: settings
}
```

Two rules:

- An `Rc` gives **shared** access only: `&T`, never `&mut T`. Each owner can read through its handle at any time, so letting one of them write would mean a writer and readers at once, which the borrowing rule forbids.
- `Rc` works in one thread only. Its count isn't safe to update from two threads at once; the thread-safe version is `Arc` (page 14). The standard library marks `Rc` as not `Send` (a trait meaning "safe to move to another thread"), so the compiler refuses to move one into a thread.

People write `Rc::clone(&x)` rather than `x.clone()` so a reader sees that only a handle is copied, cheaply.

## `RefCell<T>`: borrow checking at run time

Sometimes you need to change a value that you can only reach through a shared reference, such as a value inside an `Rc`. `RefCell<T>` allows this. It keeps the borrowing rule (many readers, or one writer), but it checks the rule **at run time**, each time you borrow, instead of at build time. To do that, it keeps a small counter of the guards that are alive: how many readers, or whether there is a writer. People call this **interior mutability**: the outside looks unchangeable, the inside can change.

- `.borrow()` gives a read guard (works like `&T`).
- `.borrow_mut()` gives a write guard (works like `&mut T`).
- The borrow ends when the **guard** (the value these calls return) is dropped. A guard that you don't store in a variable is a temporary, and Rust drops temporaries at the end of the statement (the `;`); a guard stored in a variable lives until the variable's scope ends.
- Breaking the rule makes the program **panic** instead of failing to build. The message says `RefCell already borrowed` when you ask to write while someone reads, and `RefCell already mutably borrowed` when you ask to read while someone writes.

```rust
use std::cell::RefCell;
use std::rc::Rc;

fn main() {
    let log = Rc::new(RefCell::new(Vec::new())); // shared and changeable, though `log` isn't `mut`: that's interior mutability
    let writer = Rc::clone(&log);

    writer.borrow_mut().push("started");  // a write guard, dropped at the end of the line
    log.borrow_mut().push("working");
    println!("{:?}", log.borrow());       // prints: ["started", "working"]

    let reading = log.borrow();           // a read guard kept in a variable
    // log.borrow_mut().push("oops");     // would panic: already borrowed
    println!("{}", reading.len());        // prints: 2
}
```

`Rc<RefCell<T>>` is the common pair: `Rc` for several owners, `RefCell` for changing. Use it sparingly; often a single owner that lends `&mut` to the code that needs it does the job with checks at build time instead. Every `borrow_mut` is a check that can fail while the program runs, which the compiler can no longer rule out for you.

## Cycles and `Weak`

If two `Rc` values point at each other, each keeps the other's count above 0, so neither is ever freed: a **memory leak**. (Building such a cycle needs a `RefCell` inside, to set the second link after both values exist.) The fix is `Weak<T>`, a handle that doesn't count as an owner. The heap block keeps a second, **weak count**: when the strong count (the owners, `Rc::strong_count`) reaches 0, the value is dropped, but the block itself stays until the weak count reaches 0 too, so `upgrade()` can still read the strong count and answer `None`. A child holds a `Weak` to its parent; `weak.upgrade()` gives `Some(Rc)` while the parent is alive, and `None` after. Trees with parent links use this pattern.

```rust
use std::rc::{Rc, Weak};

fn main() {
    let parent = Rc::new(String::from("root"));
    let link: Weak<String> = Rc::downgrade(&parent); // a Weak from an Rc: strong count stays 1, weak count becomes 1
    println!("{:?}", link.upgrade());                // prints: Some("root")
    drop(parent);                                    // the last owner goes: the value is dropped
    println!("{:?}", link.upgrade());                // prints: None
}
```

## `Drop`: clean-up you write yourself

(The function `drop(x)` used above is different: it takes `x` by value and ends its scope right away, which makes Rust run `x`'s `Drop` code. Rust forbids calling the `Drop` trait's method `x.drop()` yourself, because it would then run twice.)

Every smart pointer frees memory through the **`Drop`** trait: its `drop` method runs automatically when the value goes out of scope. You can implement it for your own types to close files, release locks or print a message:

```rust
struct Noisy(&'static str);

impl Drop for Noisy {
    fn drop(&mut self) {
        println!("dropping {}", self.0);
    }
}

fn main() {
    let _a = Noisy("a"); // the _ prefix tells the compiler the variable is deliberately unused
    let _b = Noisy("b");
    println!("end of main");
} // prints: end of main, dropping b, dropping a (reverse order of creation)
```

## Make your own or adapt the existing

You will build a tiny shared counter that several "clients" can change.

1. **Create a project.** You open a terminal in any folder and run `cargo new pointers-lab`, then `cd pointers-lab`.
2. **Write the code.** You open `src/main.rs` (inside `pointers-lab`) and replace everything in it with:
   ```rust
   use std::cell::RefCell;
   use std::rc::Rc;

   struct Client {
       name: String,
       hits: Rc<RefCell<u32>>,
   }

   impl Client {
       fn hit(&self) {
           *self.hits.borrow_mut() += 1; // &self is enough: RefCell allows the change
           println!("{} hit, total {}", self.name, self.hits.borrow());
       }
   }

   fn main() {
       let hits = Rc::new(RefCell::new(0));
       let ana = Client { name: String::from("ana"), hits: Rc::clone(&hits) };
       let rui = Client { name: String::from("rui"), hits: Rc::clone(&hits) };
       ana.hit();
       rui.hit();
       ana.hit();
       println!("owners: {}, total: {}", Rc::strong_count(&hits), hits.borrow());
   }
   ```
   `*self.hits.borrow_mut() += 1` takes a write guard, reaches the number behind it with `*`, adds 1, and drops the guard at the end of the line.
3. **Run it.** You run `cargo run`.
4. **Check.** The program prints `ana hit, total 1`, `rui hit, total 2`, `ana hit, total 3`, then `owners: 3, total: 3`.
5. **Cause a run-time borrow error.** You replace the two lines inside `fn hit` with these three. It compiles. You run `cargo run`. The program panics: among the lines it prints (which also name the thread and the source line) is `RefCell already mutably borrowed`. The write guard is still alive in `guard` when `borrow()` asks to read. You undo the change.
   ```rust
   let mut guard = self.hits.borrow_mut();
   *guard += 1;
   println!("{}", self.hits.borrow());
   ```

**Adapt.** Each change starts from the code of step 2.
- You add `drop(ana);` before the last `println!`. The output's last line becomes `owners: 2, total: 3`: dropping `ana` dropped one `Rc` handle.
- You switch to `Cell`. The `Rc` stays; only the inner container changes. The file becomes the code below, and it prints the same. `Cell` suits small `Copy` values: `get` copies the whole value out and `set` puts a whole new value in, so no reference into the cell ever exists, and there's no borrow to conflict with: it can never panic.
  ```rust
  use std::cell::Cell;
  use std::rc::Rc;

  struct Client {
      name: String,
      hits: Rc<Cell<u32>>,
  }

  impl Client {
      fn hit(&self) {
          self.hits.set(self.hits.get() + 1);
          println!("{} hit, total {}", self.name, self.hits.get());
      }
  }

  fn main() {
      let hits = Rc::new(Cell::new(0));
      let ana = Client { name: String::from("ana"), hits: Rc::clone(&hits) };
      let rui = Client { name: String::from("rui"), hits: Rc::clone(&hits) };
      ana.hit();
      rui.hit();
      ana.hit();
      println!("owners: {}, total: {}", Rc::strong_count(&hits), hits.get());
  }
  ```
- You temporarily replace everything in `src/main.rs` with `use std::rc::Rc; struct C { hits: Rc<u32> } impl C { fn hit(&self) { *self.hits += 1; } } fn main() {}` and run `cargo run`. The compiler refuses with ``cannot assign to data in an `Rc` ``: an `Rc` alone gives shared access only.

**Common problems.**
| Symptom | Cause | Fix |
|---|---|---|
| ``recursive type `X` has infinite size`` | Your type contains itself directly. | Put the inner one in a `Box<X>`. |
| ``cannot assign to data in an `Rc` `` / ``cannot borrow data in an `Rc` as mutable`` | Your code tries to change a value through an `Rc` (the first wording for `=` or `+=`, the second for a `&mut` method call like `push`). | Wrap the value: `Rc<RefCell<T>>` (or `Rc<Cell<T>>` for small `Copy` values). |
| panic: `RefCell already borrowed` / `RefCell already mutably borrowed` | Your code holds a `RefCell` guard while asking for a conflicting one. | End the first guard sooner: don't keep it in a variable, or wrap it in its own `{ }` block. |
| ``Rc<…> cannot be sent between threads safely`` | Your code moves an `Rc` into another thread. | Use `Arc` (and `Mutex`, a lock, instead of `RefCell`), page 14. |
| Memory never freed | Two `Rc` values point at each other. | Make one direction a `Weak`. |

## One-minute review

- `Box<T>`: one owner, value on the heap; fixes recursive types; enables `Box<dyn Trait>`.
- `Rc<T>`: several owners in one thread; `Rc::clone` copies a handle and raises the count; the value drops when the count hits 0.
- `RefCell<T>`: change through a shared handle; the borrowing rule is checked at run time, and breaking it panics.
- `Rc<RefCell<T>>` = shared and changeable, at the cost of run-time checks.
- `Weak<T>` breaks reference cycles.
- `Deref` makes smart pointers act like references; `Drop` runs clean-up at end of scope.

## Glossary

- **Smart pointer:** a pointer that owns the value it points to and does extra bookkeeping.
- **`Box<T>`:** a smart pointer to a heap value with exactly one owner.
- **`Rc<T>`:** a reference-counted smart pointer that lets several owners share one value in one thread.
- **Reference count:** the number of owners an `Rc` value currently has.
- **`RefCell<T>`:** a container (not a pointer: it holds the value inline) that checks the borrowing rule at run time, allowing changes through a shared handle.
- **Interior mutability:** changing a value through a shared reference, with the safety check moved to run time.
- **Guard:** the value `borrow()` or `borrow_mut()` returns; the borrow lasts until the guard drops.
- **`Cell<T>`:** a simpler interior-mutability container for `Copy` values: `get` and `set`, never panics.
- **`Weak<T>`:** a non-owning handle to an `Rc` value, used to break cycles.
- **Memory leak:** memory a program never frees, though it no longer needs it.
- **`Deref` / `Drop`:** the traits that let a type act like a reference / run code when it goes out of scope.
