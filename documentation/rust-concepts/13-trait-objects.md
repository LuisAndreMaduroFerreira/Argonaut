# 13 · Trait objects: `dyn Trait` and choosing at run time

**Goal.** After this page, you can keep values of different types in one list, as long as they share a trait, with `Box<dyn Trait>`. You can explain how the program finds the right method at run time (a vtable). You can also choose between generics (`impl Trait`) and trait objects (`dyn Trait`).

## Prerequisites

- Page 07 (traits): `trait`, `impl Trait for Type`, `&impl Trait` parameters, default methods.
- Page 08 (generics): the compiler makes one copy of generic code per type (monomorphization).
- Page 12: `Box<T>` puts a value on the heap; a smart pointer acts like a reference to its value.
- `Vec<T>` is a growable list whose items all have the same type `T`.
- Rust installed (`cargo --version` prints a version).

## The big picture

A `Vec<T>` holds items of **one** type. Suppose a drawing program has circles and squares, two different structs that both implement a `Shape` trait. A `Vec<Circle>` can't hold a `Square`. Generics don't help either: `Vec<T>` still fixes a single `T`.

A **trait object** solves this. `dyn Shape` means "some type that implements `Shape`; which one is decided at run time". Because different types have different sizes, a trait object always sits behind a pointer: `Box<dyn Shape>` or `&dyn Shape`. The pointer is "fat": it holds the address of the value *and* the address of a **vtable**, a small table the compiler builds for each type, listing where that type's trait methods are.

Think of a box of mixed toys, each with its instruction card taped on. When you want a toy to "make noise", you don't need to know what toy it is: you read its card.

```mermaid
sequenceDiagram
    autonumber
    participant C as Compiler (build time)
    participant P as Program (run time)
    participant V as shapes: Vec<Box<dyn Shape>>
    participant T as vtables (one for Circle, one for Square)
    C->>T: builds Circle's vtable and Square's vtable
    P->>V: pushes Box::new(Circle) and Box::new(Square); each Box holds the data's address + its vtable's address
    P->>P: loops over shapes: for each item, calls shape.area()
    P->>T: reads the address of area from the item's vtable (Circle's for the first item)
    P->>P: jumps to Circle::area, runs it and gets its result; for the Square item, the loop repeats steps 3 to 5 with Square's vtable
```

**What the diagram shows.** In step 1, at build time, the compiler writes a vtable for each type that your code uses as a `dyn Shape`: Circle gets one, Square gets one. Every method of the trait has an entry, default methods included. In step 2, at run time, the program puts a `Box<dyn Shape>` for each value into one `Vec` (`vec![...]` pushes them for you). Each box is a fat pointer: the value's address plus its type's vtable address. The compiler wrote the code that builds it; the program fills in the addresses when it runs. A type that implements several traits gets one vtable per trait it is used as. In step 3, the program loops over the list and calls `area()` on each item. In step 4, the program reads the item's vtable to find where that type's `area` is. In step 5, the program jumps there and gets the result. The loop then repeats steps 3 to 5 for the Square item, with Square's vtable. This lookup is called **dynamic dispatch**. The generic version (`&impl Shape`, pages 07 and 08) uses **static dispatch**: the compiler picks the method at build time and makes one copy per type.

## A list of different types

```rust
trait Shape {
    fn area(&self) -> f64;
    fn name(&self) -> String {
        String::from("shape")
    }
}

struct Circle { r: f64 }
struct Square { side: f64 }

impl Shape for Circle {
    fn area(&self) -> f64 { 3.14159 * self.r * self.r }
    fn name(&self) -> String { String::from("circle") }
}

impl Shape for Square {
    fn area(&self) -> f64 { self.side * self.side }
}

fn main() {
    let shapes: Vec<Box<dyn Shape>> = vec![
        Box::new(Circle { r: 1.0 }),
        Box::new(Square { side: 2.0 }),
    ];
    for s in &shapes {
        println!("{} {:.2}", s.name(), s.area()); // prints: circle 3.14, then shape 4.00
    }
    let total: f64 = shapes.iter().map(|s| s.area()).sum();
    println!("{total:.2}");                        // prints: 7.14
}
```

`Square` keeps the default `name`, so it prints `shape`. In the loop, `s` is a `&Box<dyn Shape>`; the compiler follows the reference and the box for you (the `Deref` trait, page 12) when you call a method. A function can take any one shape the same way: `fn describe(s: &dyn Shape)`, called as `describe(&Circle { r: 1.0 })`. The compiler turns `&Circle` into `&dyn Shape` (building the fat pointer) whenever the target type is written down, as it is in that signature.

## `impl Trait` or `dyn Trait`?

| | Generics / `impl Trait` | `dyn Trait` |
|---|---|---|
| Method chosen | at build time | at run time, through the vtable |
| Mixed types in one collection | no | yes |
| Speed | fastest; the compiler can inline (paste the method's body into the caller) | one extra lookup per call; no inlining |
| Program size | one copy of each generic function per type | one copy of each function that takes `dyn` |
| Function returning "one of several types" | no: `-> impl Trait` returns a single type | yes: `-> Box<dyn Trait>` |

Rule of thumb: use generics by default. Use `dyn` when you need mixed types together, or when you choose the type at run time (from a config file, user input, a plugin), or to keep compile times and program size down (fewer copies means less code for the compiler to build).

```rust
trait Greeter { fn greet(&self) -> String; }
struct English;
struct Portuguese;
impl Greeter for English { fn greet(&self) -> String { String::from("hello") } }
impl Greeter for Portuguese { fn greet(&self) -> String { String::from("olá") } }

fn make(language: &str) -> Box<dyn Greeter> {   // the type depends on a value known only at run time
    match language {
        "pt" => Box::new(Portuguese),
        _ => Box::new(English),
    }
}

fn main() {
    println!("{}", make("pt").greet()); // prints: olá
    println!("{}", make("en").greet()); // prints: hello
}
```

## Dyn compatibility: which traits can be objects

Not every trait can become `dyn Trait`. The vtable needs one fixed entry per method, so the compiler refuses `dyn` for a trait whose methods:

- are generic, like `fn convert<T>(&self, x: T)` (one vtable entry can't cover every `T`);
- return `Self`, like `Clone::clone` (the caller wouldn't know the size of the result);
- have no `self` at all, like `fn count() -> usize` (a vtable is found through a value, and such a method has none).

The error says ``the trait `X` is not dyn compatible`` (older compilers said "object safe"). The usual fixes: move such methods to a separate trait, or add `where Self: Sized` to that method. **`Sized`** is the built-in trait for "the compiler knows this type's size"; every concrete type has it, but a trait object like `dyn Shape` doesn't. So the compiler knows such a method can never be called on a trait object, and leaves it out of the vtable; calling it on a `Box<dyn ...>` is a compile error.

## Downcasting, and why it's rare

Once a value is a `Box<dyn Shape>`, the code no longer knows its concrete type. Getting a `Circle` back out (**downcasting**) needs the standard library's `Any` trait. The language keeps it awkward on purpose, to steer code toward traits and enums. A `Box<dyn Shape>` can't be downcast directly: the trait must offer a way out, such as a method `fn as_any(&self) -> &dyn Any;` that each impl writes as `fn as_any(&self) -> &dyn Any { self }`. Then `shape.as_any().downcast_ref::<Circle>()` gives `Some(&Circle)` or `None`. The core of it, with `dyn Any` directly, looks like this:

```rust
use std::any::Any;

fn main() {
    let items: Vec<Box<dyn Any>> = vec![Box::new(5_i32), Box::new("text")]; // "text" is a &'static str
    for item in &items {
        match item.downcast_ref::<i32>() {        // Some(&i32) only if it really is an i32
            Some(n) => println!("an i32: {n}"),   // prints: an i32: 5
            None => println!("something else"),   // prints: something else
        }
    }
}
```

If you keep wanting to downcast, an `enum` with one variant per type (page 05) usually fits better: an enum is a closed set of types that `match` can check exhaustively, while `dyn` is an open set that new types can join.

## Make your own or adapt the existing

You will build a list of plugins with different types, chosen from text at run time.

1. **Create a project.** You open a terminal in any folder and run `cargo new dyn-lab`, then `cd dyn-lab`.
2. **Write the code.** You open `src/main.rs` (inside `dyn-lab`) and replace everything in it with:
   ```rust
   trait Filter {
       fn apply(&self, text: &str) -> String;
   }

   struct Upper;
   struct Reverse;
   struct Repeat(usize);

   impl Filter for Upper {
       fn apply(&self, text: &str) -> String { text.to_uppercase() }
   }
   impl Filter for Reverse {
       fn apply(&self, text: &str) -> String { text.chars().rev().collect() }
   }
   impl Filter for Repeat {
       fn apply(&self, text: &str) -> String { text.repeat(self.0) }
   }

   fn build(spec: &str) -> Vec<Box<dyn Filter>> {
       spec.split(',')
           .filter_map(|name| -> Option<Box<dyn Filter>> {
               match name.trim() {
                   "upper" => Some(Box::new(Upper)),
                   "reverse" => Some(Box::new(Reverse)),
                   "twice" => Some(Box::new(Repeat(2))),
                   _ => None, // unknown names are skipped
               }
           })
           .collect()
   }

   fn main() {
       let pipeline = build("reverse, upper, twice");
       let mut text = String::from("abc");
       for f in &pipeline {
           text = f.apply(&text);
       }
       println!("{} filters: {text}", pipeline.len());
   }
   ```
   `filter_map` keeps the `Some` values and drops the `None`s. The closure says `-> Option<Box<dyn Filter>>` so that each branch's box becomes a `dyn Filter`. Without it, the compiler would type the closure from its first branch (`Box<Upper>`) and refuse the others; the `Vec<Box<dyn Filter>>` return type only comes into play at `collect`, too late to help.
3. **Run it.** You run `cargo run`.
4. **Check.** The program prints `3 filters: CBACBA`.

**Adapt.** Each change starts from the code of step 2.
- You change the spec to `"upper, shout, reverse"`. It prints `2 filters: CBA`; `shout` is unknown and skipped.
- You add `struct Trim; impl Filter for Trim { fn apply(&self, t: &str) -> String { t.trim().to_string() } }` next to the other structs, and the arm `"trim" => Some(Box::new(Trim)),` inside the `match` in `build`, then start from `String::from("  abc ")` with the spec `"trim, upper"`. It prints `2 filters: ABC`. The loop, `build`'s structure and the other filters didn't change: that is the open set at work.
- You add `fn clone_me(&self) -> Self where Self: Sized;` to the trait. Every impl must now provide it; each impl repeats the whole line with a body: `fn clone_me(&self) -> Self where Self: Sized { Upper }` in `Upper`, `{ Reverse }` in `Reverse`, `{ Repeat(self.0) }` in `Repeat`. `dyn Filter` still works, because the compiler leaves methods with `where Self: Sized` out of the vtable (so they can't be called on a `Box<dyn Filter>`, only on a concrete type). If you then delete `where Self: Sized` from the `clone_me` line inside `trait Filter` (keeping it in the impls), the compiler refuses `dyn Filter` with ``the trait `Filter` is not dyn compatible``.

**Common problems.**
| Symptom | Cause | Fix |
|---|---|---|
| ``the size for values of type `dyn Shape` cannot be known`` | Your code uses `dyn Trait` by value. | Put it behind a pointer: `Box<dyn Trait>` or `&dyn Trait`. |
| ``expected `Box<dyn Filter>`, found `Box<Upper>` `` in a `match` | The branches build different box types, and nothing says they should become `dyn`. | Write the target type: on the variable, the function's return type, or the closure's `-> Option<Box<dyn Filter>>`. |
| ``the trait `X` is not dyn compatible`` | A method is generic, returns `Self`, or has no `self`. | Move it to another trait, or add `where Self: Sized` to it. |
| ``no method named `x` found for struct `Box<dyn Trait>` `` | The method isn't part of the trait, only of one concrete type. | Add it to the trait, or keep the concrete type instead of `dyn`. |

## One-minute review

- `dyn Trait` is "some type implementing `Trait`, decided at run time"; it lives behind a pointer: `Box<dyn Trait>`, `&dyn Trait`.
- A trait object is a fat pointer: data address + vtable address.
- Calls go through the vtable (dynamic dispatch): one lookup, no inlining.
- `Vec<Box<dyn Trait>>` holds mixed types; `-> Box<dyn Trait>` returns a type chosen at run time.
- Generics: fast, one copy per type, single type. `dyn`: flexible, one copy, a lookup per call.
- Only dyn-compatible traits can be objects: no generic methods, no `Self` returns, no methods without `self` (or mark them `where Self: Sized`).
- Closed set of types → enum; open set → `dyn`.

## Glossary

- **Trait object (`dyn Trait`):** a value of some type that implements a trait, whose concrete type is known only at run time.
- **Fat pointer:** a pointer that carries extra data, here the vtable address next to the value's address.
- **Vtable:** a table the compiler builds per type, listing where that type's trait methods are.
- **Dynamic dispatch:** finding which method to call at run time, through a vtable.
- **Static dispatch:** the compiler choosing the method at build time (generics).
- **Inlining:** the compiler pasting a called function's body into the caller, which saves the call.
- **Dyn compatible (formerly "object safe"):** a trait whose methods can all go in a vtable.
- **Downcasting:** recovering the concrete type from a trait object, through the `Any` trait.
- **`filter_map`:** an iterator adapter that maps each item to an `Option` and keeps only the `Some` values.
