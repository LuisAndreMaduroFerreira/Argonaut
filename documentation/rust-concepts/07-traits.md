# 07 · Traits: what a type can do

**Goal.** After this page, you can define a trait, implement it for your own types, and give it default methods. You can implement the standard library's `Display` so `{}` prints your type. You can also write a function that accepts "anything that can do X".

## Prerequisites

- Page 04 (structs): `struct`, `impl` blocks, methods with `&self`, `#[derive(Debug)]`.
- Page 05 (enums): `match`.
- Rust installed (`cargo --version` prints a version).
- `fn f(x: &T) -> String` means "`f` borrows an `x` and returns a `String`". A function returns its last line when that line has no semicolon.
- `format!("…")` builds a `String` from a template, like `println!` without printing. Inside the braces, a variable name prints that variable: `println!("{p}")` is `println!("{}", p)`.
- `&mut T` is a reference that may change the value it points to (page 02).
- `()` is the **unit type**, Rust's "nothing", and `Ok(())` means "it worked, and there is nothing to hand back". `vec![a, b]` makes a growable list, `String::from("x")` makes an owned text, and `{:.2}` prints a number with two decimal places.

## The big picture

A **trait** is a job description. It lists what someone in that job must be able to do, without saying how. "A *Speaker* must be able to `speak()`." Then each type applies for the job: a `Dog` implements `speak` by barking, a `Robot` by beeping. A function can then say "give me any Speaker". It doesn't care which type arrives, only that the type took the job.

```mermaid
sequenceDiagram
    autonumber
    actor You
    participant C as Compiler (build time)
    participant P as Program (run time)
    You->>C: define trait Speaker { fn speak(&self) -> String; }
    You->>C: write impl Speaker for Dog and impl Speaker for Robot
    C->>C: checks that each impl provides every method the trait requires
    You->>C: write fn introduce(who: &impl Speaker), and calls to it in main
    C->>C: builds one copy of introduce for Dog and one for Robot
    You->>P: cargo run starts the program
    P->>P: introduce(&Dog) runs the Dog copy, which calls Dog's speak
```

**What the diagram shows.** In step 1, you define the trait: a name and the **signatures** (name, parameters, return type) of its methods, with no bodies. In step 2, you write one `impl Speaker for Type` block per type, with the bodies. In step 3, the compiler checks every such block: a missing method is a build error. In step 4, you write a function whose parameter type is `&impl Speaker`, meaning "a reference to any type that implements `Speaker`", and the calls to it in `main`. In step 5, the compiler reads every call to `introduce` in your source code and notes the type of each argument. It builds one separate copy of the function per type it found; a type that no call uses gets no copy. People call this **monomorphization** ("making one shape per type"). In step 6, you start the program with `cargo run`. In step 7, the program runs: the compiled `introduce(&Dog)` call jumps straight to the Dog copy, because the compiler wired it that way at build time. The `Robot` call works the same way. So the call to `speak` goes straight to `Dog`'s version. Page 13 shows the other way, `dyn Trait`, where the program looks the method up at run time instead.

## Defining and implementing a trait

```rust
trait Speaker {
    fn speak(&self) -> String;               // required: no body

    fn speak_twice(&self) -> String {        // default method: has a body
        format!("{} {}", self.speak(), self.speak())
    }
}

struct Dog;                                  // a unit struct: no fields, so writing Dog creates its only possible value
struct Robot { id: u32 }

impl Speaker for Dog {
    fn speak(&self) -> String {
        String::from("woof")
    }
}

impl Speaker for Robot {
    fn speak(&self) -> String {
        format!("beep {}", self.id)
    }
    fn speak_twice(&self) -> String {        // overrides the default
        String::from("beep beep (robots don't repeat themselves)")
    }
}

fn introduce(who: &impl Speaker) {
    println!("{}", who.speak_twice());
}

fn main() {
    introduce(&Dog);              // prints: woof woof
    introduce(&Robot { id: 7 });  // prints: beep beep (robots don't repeat themselves)
}
```

A **default method** has a body in the trait. Every type that implements the trait gets it for free, and can replace it with its own version. Here `Dog` keeps the default `speak_twice`, and `Robot` replaces it. Inside a default method, `self.speak()` calls the `speak` of whichever type is running it: for a `Dog`, Dog's `speak`.

## Traits from the standard library

The standard library defines traits that the rest of Rust relies on. Implementing them plugs your type into the language:

| Trait | Gives your type | How you usually get it |
|---|---|---|
| `Debug` | printing with `{:?}` | `#[derive(Debug)]` |
| `Display` | printing with `{}` and `.to_string()` | you write `impl fmt::Display` |
| `Clone` | `.clone()` | `#[derive(Clone)]` |
| `PartialEq` | `==` and `!=` | `#[derive(PartialEq)]` |
| `Default` | `Type::default()`, a starting value | `#[derive(Default)]` |
| `From<T>` | `Type::from(t)` and `t.into()`: a conversion from a `T` | you write `impl From<T> for Type` |

`derive` asks the compiler to write the implementation for you. It works when every field already has that trait (a struct with no fields always qualifies). Otherwise the build fails, and the compiler's error names the field whose type lacks the trait. `Default` gives each field its own default: `0` for numbers, `""` for `String`, `false` for `bool`. `Display` has no derive, because only you know how your type should look to a human:

```rust
use std::fmt;

struct Point { x: i32, y: i32 }

impl fmt::Display for Point {
    fn fmt(&self, f: &mut fmt::Formatter) -> fmt::Result {
        write!(f, "({}, {})", self.x, self.y) // like print! (no newline), but aimed at f instead of the screen
    }
}

fn main() {
    let p = Point { x: 3, y: -1 };
    println!("{p}");                 // prints: (3, -1)
    let text: String = p.to_string(); // Display gives to_string for free
    println!("{}", text.len());       // prints: 7
}
```

`use std::fmt;` lets the file write `fmt::Display` instead of the full path `std::fmt::Display`. The `fmt` method receives a **formatter** `f`, the place the text goes. `write!` returns a `fmt::Result`: `Ok(())`, or an error if the destination couldn't take the text (for example a full disk, when the destination is a file). Because that line has no semicolon, `fmt` returns it. `println!` calls your `fmt` and creates the formatter; if `fmt` reports an error, `println!` panics (stops the program with a message). Where does `to_string` come from? The standard library implements its `ToString` trait for *every* type that implements `Display`, with one generic block: `impl<T: Display> ToString for T`. People call this a **blanket implementation** (page 08 explains the `<T: …>` syntax). The standard library is allowed to write it because it owns `ToString` (the orphan rule, below, explains why that matters). The same trick gives `t.into()` to every type that has `From`, and makes `Display` work through a reference: `&T` is `Display` whenever `T` is. Your type gets `to_string` as soon as you write `Display`.

## Traits as parameters: three spellings

These three functions mean the same thing:

```rust
use std::fmt::Display;

fn show_a(item: &impl Display) { println!("[{item}]"); }
fn show_b<T: Display>(item: &T) { println!("[{item}]"); }
fn show_c<T>(item: &T) where T: Display { println!("[{item}]"); }

fn main() {
    show_a(&5);
    show_b(&"hi");
    show_c(&2.5);   // prints: [5], then [hi], then [2.5]
}
```

`impl Display` is the short form. `<T: Display>` names the type `T` and adds a **trait bound**: "`T` must implement `Display`". The `where` form moves the bound after the signature, which reads better when a function has several bounds. Page 08 (generics) goes deeper. A function can also *return* `impl Trait`: "some type that implements this trait; the caller doesn't need to know which". For example, `fn make_speaker() -> impl Speaker { Dog }` returns a `Dog`, but callers only know they got a `Speaker`. Such a function must return one single type every time; returning a `Dog` sometimes and a `Robot` other times needs `Box<dyn Speaker>` (page 13). In `show_b(&"hi")`, the text `"hi"` is already a `&str`, so `T` is `&str` and the argument is a `&&str`; that's fine, because `Display` works through references.

## The orphan rule

You may write `impl SomeTrait for SomeType` only if your crate (your project) defined the trait, the type, or both. You can't implement the standard library's `Display` for the standard library's `Vec`, for example. People call this the **orphan rule**. Without it, two libraries could each give `Vec` a different `Display`, and a program using both couldn't build: the compiler wouldn't know which one to call, and neither library's authors would have done anything wrong. Wrapping your own type in someone else's type doesn't help: `Vec<MyType>` is still a `Vec`, so `impl Display for Vec<MyType>` is refused too. The usual workaround is a **newtype**: wrap the outside type in your own one-field struct, and implement the trait for the wrapper. The `.0` reaches the wrapped value; the wrapper doesn't get the `Vec`'s methods automatically, so your code writes `team.0.len()`:

```rust
use std::fmt;

struct Names(Vec<String>);               // a tuple struct: one unnamed field

impl fmt::Display for Names {
    fn fmt(&self, f: &mut fmt::Formatter) -> fmt::Result {
        write!(f, "{}", self.0.join(" & ")) // self.0 is the Vec inside
    }
}

fn main() {
    let team = Names(vec![String::from("Ana"), String::from("Rui")]);
    println!("{team}");                  // prints: Ana & Rui
}
```

## Make your own or adapt the existing

You will define a `Shape` trait with a default method, implement it for two types, and print a total.

1. **Create a project.** You open a terminal in any folder and run `cargo new traits-lab`, then `cd traits-lab`.
2. **Write the code.** You open `src/main.rs` (inside `traits-lab`) and replace everything in it with:
   ```rust
   trait Shape {
       fn area(&self) -> f64;
       fn describe(&self) -> String {
           format!("a shape of area {:.1}", self.area()) // {:.1}: one decimal place
       }
   }

   struct Circle { radius: f64 }
   struct Square { side: f64 }

   impl Shape for Circle {
       fn area(&self) -> f64 { 3.14159 * self.radius * self.radius }
   }

   impl Shape for Square {
       fn area(&self) -> f64 { self.side * self.side }
       fn describe(&self) -> String { format!("a square of side {}", self.side) }
   }

   fn total_area(a: &impl Shape, b: &impl Shape) -> f64 {
       a.area() + b.area()
   }

   fn main() {
       let c = Circle { radius: 1.0 };
       let s = Square { side: 2.0 };
       println!("{}", c.describe());
       println!("{}", s.describe());
       println!("{:.2}", total_area(&c, &s));
   }
   ```
   `f64` is a number with a decimal point. `{}` prints an `f64` in its shortest exact form, so `2.0` prints as `2`; `{:.1}` forces one decimal place.
3. **Run it.** You run `cargo run`.
4. **Check.** The program prints `a shape of area 3.1`, then `a square of side 2`, then `7.14`.
5. **See the compiler's check.** You delete the `fn area...` line inside `impl Shape for Square` and run `cargo run`. The compiler refuses with ``error[E0046]: not all trait items implemented, missing: `area` ``. You put the line back.

**Adapt.** You can make these one after another; "at the end of `main`" means before its closing `}`.
- You add `struct Triangle { base: f64, height: f64 }` and `impl Shape for Triangle { fn area(&self) -> f64 { self.base * self.height / 2.0 } }` above `main`. At the end of `main`, you add `println!("{}", Triangle { base: 3.0, height: 4.0 }.describe());`. It prints `a shape of area 6.0`, from the default method.
- You add `use std::fmt;` as the very first line of the file, and this block at the top level of the file (not inside another block), anywhere above `main`. Rust doesn't care whether it comes before or after `struct Circle`. At the end of `main`, you add `println!("{c}");`. It prints `circle r=1`.
  ```rust
  impl fmt::Display for Circle {
      fn fmt(&self, f: &mut fmt::Formatter) -> fmt::Result {
          write!(f, "circle r={}", self.radius)
      }
  }
  ```
- You add `#[derive(Debug, Clone, PartialEq)]` on the line above `struct Square`. At the end of `main`, you add `println!("{}", s == s.clone());`. It prints `true`.

**Common problems.**
| Symptom | Cause | Fix |
|---|---|---|
| ``not all trait items implemented, missing: `x` `` | Your `impl Trait for Type` lacks a required method. | Add the method with the exact signature from the trait. |
| ``the trait bound `Foo: Shape` is not satisfied`` | Your code passes a type that doesn't implement the trait. | Write `impl Shape for Foo`, or pass another type. |
| ``doesn't implement `std::fmt::Display` `` | Your code prints a type with `{}` that only has `Debug` (or nothing). | Use `{:?}` with `#[derive(Debug)]`, or implement `Display`. |
| ``only traits defined in the current crate can be implemented for types defined outside of the crate`` | The orphan rule: both the trait and the type come from elsewhere. | Wrap the type in a newtype struct of your own. |
| ``no method named `area` found`` though the impl exists | The trait is defined in another module or crate, and isn't in scope in this file. | Add a `use` line with the trait's path, like `use shapes::Shape;` (page 10 explains paths). The compiler's error usually suggests the exact line. |

## One-minute review

- A trait lists method signatures; `impl Trait for Type` supplies the bodies.
- Default methods have bodies in the trait; implementors may override them.
- The compiler checks at build time that every required method exists.
- `&impl Trait` (or `<T: Trait>`) accepts any type with that trait; the compiler builds one copy per type.
- `derive` writes `Debug`, `Clone`, `PartialEq`, `Default` for you; `Display` you write yourself.
- The orphan rule: implement a trait only if your crate owns the trait or the type.
- To call a trait's method, the trait must be in scope (`use`).

## Glossary

- **Trait:** a named set of method signatures (and optional default bodies) that types can implement.
- **Implement (`impl Trait for Type`):** provide a trait's methods for a type.
- **Signature:** a method's name, parameters and return type, without its body.
- **Default method:** a trait method with a body; implementors get it unless they override it.
- **Trait bound:** a requirement like `T: Display` on a generic type.
- **`impl Trait` (in a parameter):** "any type that implements this trait".
- **Monomorphization:** the compiler making one copy of a generic function per concrete type.
- **`Display`:** the standard trait behind `{}` and `.to_string()`.
- **Formatter:** the destination a `Display` implementation writes into.
- **Orphan rule:** you may implement a trait for a type only if your crate defines one of them.
- **Crate:** a Rust project or library, the unit the compiler builds.
- **Newtype:** a one-field struct that wraps another type to give it new traits.
