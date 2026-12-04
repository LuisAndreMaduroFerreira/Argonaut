# 04 · Structs and methods: your own types

**Goal.** After this page, you can define a struct, create values of it, and give it methods with `impl`. You can choose between `self`, `&self` and `&mut self`. You can also write a constructor function like `new`.

## Prerequisites

- Page 01 (ownership) and page 02 (borrowing): owner, move, `&T` to look, `&mut T` to change.
- Page 03 (strings): `String` owns text, `&str` borrows it.
- Rust installed (`cargo --version` prints a version).
- `println!("{x}")` prints a value; `println!("{}", x)` does the same with the value after the text; `{x:?}` prints its **debug form**, a programmer's view of the value.
- A variable's **scope** is the `{ }` block it lives in. When the scope ends, the program **drops** the variable's value: it runs the clean-up the compiler planned and frees the value's memory.
- `.clone()` makes an independent copy of a value. Your own types get it when you write `#[derive(Clone)]` above them.
- `"Ana".to_string()` and `String::from("Ana")` do the same thing: they build an owned `String`.
- `fn area(&self) -> u32` means "returns a `u32`": `->` gives the return type. A function returns the value of its **last line when that line has no semicolon**; `self.width * self.height` without `;` is the result. With a `;`, it would return nothing, and the compiler would complain. `&&` means "and".
- A `Copy` type, like `u32`, is small and owns no heap memory (the **heap** is memory for data that can grow, like a `String`'s text), so assigning it copies it instead of moving it.

## The big picture

A **struct** is a form with named boxes. You design the form once: "a `Player` has a `name` and a `score`". Then your program fills in as many copies of the form as it needs. A **method** is something a filled-in form can do, like "add points to my score". You write the methods in an **`impl` block** (short for "implementation"), next to the struct.

```mermaid
flowchart LR
    D["1. You define<br/>struct Player { name, score }"] --> I["2. You write methods<br/>in impl Player { ... }"]
    I --> C["3. Your program creates a value<br/>let mut ana = Player::new(&quot;Ana&quot;)"]
    C --> M["4. Your program calls a method<br/>ana.add_points(10)"]
    M --> R["5. The compiler turns the call into<br/>Player::add_points(&mut ana, 10)"]
```

**What the diagram shows.** In step 1, you define the struct: its name and the type of each **field** (named box). In step 2, you write an `impl Player` block with functions that belong to the type. In step 3, your program calls `Player::new`, a function you wrote to build a filled-in `Player`, and stores the result in the variable `ana`. The variable needs `mut`, because step 4 changes it. In step 4, your program calls a method with the dot syntax: `ana.add_points(10)`. In step 5, at build time, the compiler treats that call as a plain function call, `Player::add_points(&mut ana, 10)`. Your source file doesn't change; this is how the compiler reads the call. The value before the dot (the **receiver**) becomes the method's first parameter, called `self`. The compiler adds `&` or `&mut` to the receiver when the method asks for `&self` or `&mut self`. When the method asks for plain `self`, the receiver moves into the method at the call. The compiler never adds `&` to the other arguments: in the exercise below, `big.can_hold(&small)` has an `&` that you write yourself. The parameter is a reference (`other: &Rectangle`) so that the call only looks at `small` and doesn't move it. A method is just a function whose first parameter is the value itself.

## Defining and creating a struct

```rust
#[derive(Debug)]       // asks the compiler to write the code behind {:?} for this type
struct Player {
    name: String,      // a field: its name, then its type
    score: u32,        // u32: a whole number, never negative
}

fn main() {
    let mut ana = Player { name: String::from("Ana"), score: 0 };
    ana.score += 5;        // the program changes one field; ana must be `let mut`
    println!("{}", ana.name); // prints: Ana
    println!("{ana:?}");      // prints: Player { name: "Ana", score: 5 }
}
```

The struct owns its fields. When `ana` goes out of scope, the program drops `ana`, and with it the `String` in `name`.

## Methods and the three kinds of `self`

Inside `impl Player`, a function whose first parameter is some form of `self` is a **method**. The form of `self` says what the method does with the value, using the same rules as page 02:

| First parameter | Means | Use it when the method… |
|---|---|---|
| `&self` | borrows the value to look | only reads fields |
| `&mut self` | borrows the value to change it | changes fields |
| `self` | takes ownership of the value | uses the value up, or turns it into something else |

A function in the `impl` block **without** `self` is an **associated function**. Your code calls it with `TypeName::function_name(...)`. The usual one is `new`, a **constructor**: a function that builds a value. Inside an `impl` block, `Self` (capital S) is another name for the type itself. `Self { ... }` and `Player { ... }` mean exactly the same thing there.

Your code may change a field directly (`ana.score += 5`), or through a method (`ana.add_points(5)`). A method keeps the rules in one place: if scores should never pass 100, only `add_points` has to check. To stop other code from changing the field directly, you put the struct in its own **module** and keep the field private; page 10 shows how. A type can have several `impl` blocks; the compiler treats them as one. Programmers split them to group related methods, or to keep some methods behind a feature switch.

```rust
#[derive(Debug)]
struct Player {
    name: String,
    score: u32,
}

impl Player {
    fn new(name: &str) -> Self {          // associated function: no self
        Self { name: name.to_string(), score: 0 } // Self means Player here
    }

    fn add_points(&mut self, points: u32) { // changes the value
        self.score += points;
    }

    fn is_winning(&self) -> bool {          // only looks
        self.score >= 10
    }

    fn into_name(self) -> String {          // uses the value up
        self.name                           // moves the String out; score, a plain number, needs no clean-up
    }
}

fn main() {
    let mut ana = Player::new("Ana");
    ana.add_points(7);
    ana.add_points(5);
    println!("{}", ana.is_winning());   // prints: true
    let name = ana.into_name();          // ana moves into the method
    println!("{name}");                  // prints: Ana
    // println!("{ana:?}");              // the compiler refuses: ana moved
}
```

## Handy shortcuts

- **Field init shorthand.** When a variable has the same name **and type** as a field, you can write the name once: `Player { name, score: 0 }` works when `name` is a `String`. In `new`, `name` is a `&str`, so the code writes `name: name.to_string()` instead.
- **Struct update syntax.** `Player { score: 99, ..other }` takes every other field from `other`. `Copy` fields like `u32` are copied. Fields that own heap data, like `String`, move out of `other`. After that, your code can still read `other`'s fields that didn't move, but not `other` as a whole.
- **Tuple structs.** `struct Meters(f64);` makes a struct with unnamed fields (`f64` is a number with a decimal point). Your code reads the field with `.0`. Programmers use this to give a plain number its own type, so the compiler stops you from mixing meters with seconds. People call this the **newtype** pattern.

```rust
struct Meters(f64);
struct Seconds(f64);

fn speed(distance: Meters, time: Seconds) -> f64 {
    distance.0 / time.0
}

fn main() {
    println!("{}", speed(Meters(100.0), Seconds(9.58))); // prints: 10.438413361169102
    // speed(Seconds(9.58), Meters(100.0)) — the compiler refuses: the types are swapped
}
```

## Make your own or adapt the existing

You will build a small `Rectangle` type with a constructor and two methods.

1. **Create a project.** You open a terminal in any folder and run `cargo new shapes`, then `cd shapes`.
2. **Write the code.** You open `src/main.rs` (inside `shapes`) and replace everything in it with:
   ```rust
   #[derive(Debug)]
   struct Rectangle {
       width: u32,
       height: u32,
   }

   impl Rectangle {
       fn new(width: u32, height: u32) -> Self {
           Rectangle { width, height } // field init shorthand
       }

       fn area(&self) -> u32 {
           self.width * self.height
       }

       fn can_hold(&self, other: &Rectangle) -> bool {
           self.width > other.width && self.height > other.height
       }
   }

   fn main() {
       let big = Rectangle::new(30, 50);
       let small = Rectangle::new(10, 40);
       println!("{}", big.area());
       println!("{}", big.can_hold(&small));
       println!("{big:?}");
   }
   ```
3. **Run it.** You run `cargo run`.
4. **Check.** The program prints `1500`, then `true`, then `Rectangle { width: 30, height: 50 }`.

**Adapt.** You can make these changes one after another; each one keeps the earlier ones. "At the end of `main`" means after the last `println!`, before `main`'s closing `}`.
- You add the method `fn scale(&mut self, factor: u32) { self.width *= factor; self.height *= factor; }` to the `impl` block. In `main`, you change `let big` to `let mut big` and add `big.scale(2); println!("{}", big.area());` at the end. The last line prints `6000`.
- You add the associated function `fn square(size: u32) -> Self { Rectangle { width: size, height: size } }` to the `impl` block, and add `println!("{}", Rectangle::square(4).area());` at the end of `main`. That line prints `16`.
- You remove `#[derive(Debug)]`. The compiler refuses `println!("{big:?}")` with ``error[E0277]: `Rectangle` doesn't implement `Debug` ``. The `derive` line was what made the compiler write the printing code. You put it back. `derive` works for other abilities too: `#[derive(Debug, Clone, PartialEq)]` also gives `.clone()` and `==`. (`PartialEq` is "partial" because some types, like floating-point numbers, have values that aren't equal to themselves: `NaN`.) A struct whose fields are all `Copy` can also derive `Clone, Copy`; then passing it to a `self` method copies it instead of moving it.

**Common problems.**
| Symptom | Cause | Fix |
|---|---|---|
| ``cannot borrow `x` as mutable, as it is not declared as mutable`` | Your code calls a `&mut self` method on a variable without `mut`; the compiler then reports this error instead of adding `&mut`. | Write `let mut x`. |
| panic: `attempt to add with overflow` | A `u32` passed its maximum, 4294967295. A debug build (what `cargo run` makes by default) checks this and **panics**: it stops the program with that message. A release build (`cargo run --release`) wraps around to 0 instead. | Use a bigger type (`u64`), or `a.checked_add(b)`, which gives `Some(sum)`, or `None` on overflow (page 06 explains `Some` and `None`). |
| ``borrow of moved value`` after a method call | The method takes `self`, so your call moved the value into it. | Make the method take `&self` if it only reads, or call `.clone()` first (your type needs `#[derive(Clone)]`). |
| ``no method named `area` found`` | The method is missing from the `impl` block, or its name is spelt differently. | Check the `impl` block for the exact name. |
| ``missing field `height` in initializer`` | Your code creates the struct without giving every field a value. | Give every field a value, or use `..other`. |

## One-minute review

- `struct Name { field: Type, ... }` defines a type with named fields; the struct owns its fields.
- `impl Name { ... }` holds the type's functions.
- `&self` reads, `&mut self` changes, `self` consumes.
- A function without `self` is an associated function, called as `Name::function()`; `new` is the usual constructor.
- `value.method()` is short for `Type::method(value)`; the compiler adds `&` or `&mut` for you.
- `#[derive(Debug)]` lets `{:?}` print your type.
- Tuple structs like `struct Meters(f64)` give plain values their own type.

## Glossary

- **Struct:** a type you define, made of named fields.
- **Field:** one named part of a struct, with its own type.
- **`impl` block:** the place where you write the functions that belong to a type.
- **Method:** a function in an `impl` block whose first parameter is `self`, `&self` or `&mut self`.
- **Associated function:** a function in an `impl` block without `self`; called with `Type::name()`.
- **Constructor:** a function that builds a value of a type; by habit, Rust programmers call it `new`.
- **`Self`:** inside an `impl` block, another name for the type being implemented.
- **`#[derive(Debug)]`:** an instruction that asks the compiler to write the printing code for `{:?}`.
- **Tuple struct:** a struct with numbered, unnamed fields, read with `.0`, `.1`, …
- **Newtype:** a tuple struct with one field, used to give a plain value its own type.
- **`u32`:** an unsigned 32-bit whole number, from 0 to 4294967295.
- **`f64`:** a 64-bit number with a decimal point.
- **Receiver:** the value before the dot in a method call; it becomes `self`.
- **`derive`:** an instruction that asks the compiler to write a standard ability (`Debug`, `Clone`, `PartialEq`, …) for your type.
