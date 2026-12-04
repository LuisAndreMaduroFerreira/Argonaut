# 08 · Generics: write it once, for many types

**Goal.** After this page, you can write a function, struct or enum with a type placeholder like `T`. You can limit `T` with trait bounds (`T: PartialOrd + Copy`). You can also explain what the compiler does with generic code and what that costs.

## Prerequisites

- Page 07 (traits): a trait lists what a type can do; `impl Trait for Type`; `derive`.
- Page 06: `Option<T>` and `Result<T, E>` are generic enums you have already used.
- Page 03: `&[T]` is a borrowed slice.
- Rust installed (`cargo --version` prints a version).
- A **move** hands a value to a new owner, and the old variable can no longer be used (page 01). `Copy` types skip this: they are small, own nothing on the heap, and get copied instead. Numbers, `char`, `bool` and `&str` (a borrowed text) are `Copy`; `String` (an owned text) is not.
- In `for &item in items`, the `&item` pattern takes each item out of the reference the loop hands out, by copying it (page 03).
- Without a hint, the compiler treats `3` as an `i32` and `1.5` as an `f64`.

## The big picture

A cookie cutter has a shape but no dough. You press it into chocolate dough, then into vanilla dough, and get the same shape in two flavours. A **generic** function is a cookie cutter: you write the shape once, with a placeholder type such as `T`, and the compiler presses it into each real type your program uses.

```mermaid
flowchart LR
    W["1. You write once:<br/>fn largest&lt;T: PartialOrd + Copy&gt;(items: &[T]) -> T"] --> C1["2. Your code calls<br/>largest(&[3, 9, 2])"]
    W --> C2["2. Your code calls<br/>largest(&['x', 'b'])"]
    C1 --> M1["3. The compiler builds<br/>largest for i32"]
    C2 --> M2["3. The compiler builds<br/>largest for char"]
    M1 --> R["4. The program runs two ordinary,<br/>fully typed functions"]
    M2 --> R
```

**What the diagram shows.** In step 1, you write one function with a **type parameter** `T` between angle brackets. The part after the colon, `PartialOrd + Copy`, is a **trait bound**: it says which abilities `T` must have. In step 2, your code calls the function with a slice of `i32` numbers, and elsewhere with a slice of `char`. In step 3, at build time, the compiler works out `T` from each call. It then builds one separate, specialised copy of the function per type: two calls with `i32` share one copy. People call this **monomorphization**. In step 4, at run time, the program runs those plain functions. Nothing checks types while the program runs, so generic code is exactly as fast as code written by hand for each type. The price is paid at build time: more copies mean longer builds and a bigger program file.

## A generic function, and why it needs bounds

```rust
fn largest<T: PartialOrd + Copy>(items: &[T]) -> T {
    let mut best = items[0];
    for &item in items {
        if item > best {   // needs PartialOrd: the ability to compare with >
            best = item;
        }
    }
    best                    // Copy was needed above: items[0] and &item copy items out of the slice
}

fn main() {
    println!("{}", largest(&[3, 9, 2]));        // prints: 9
    println!("{}", largest(&['x', 'b', 'q']));  // prints: x (chars compare by their Unicode number)
    println!("{}", largest(&[1.5, -2.0]));      // prints: 1.5 (a third copy, for f64)
}
```

`items[0]` on an empty slice would make the program panic (stop with an error). A careful version returns `Option<T>`: it starts with `let mut best = *items.first()?;`, where `first()` gives `None` for an empty slice and `?` returns that `None` (page 06), and it ends with `Some(best)`. (`first()` returns a reference into the slice, and `*` copies the value out of it.) If a float slice contains `NaN`, every `>` comparison with it is false: a `NaN` later in the slice is silently skipped, and a `NaN` in first place is returned, because nothing compares as bigger than it.

Without the bounds, the compiler refuses the function. Inside `largest`, `T` could be *any* type, and not every type can be compared with `>` or copied. The bounds are a promise in both directions. The function promises to use only those abilities. The caller promises to pass only types that have them. The compiler checks both sides. Calling `largest` on a slice of `String` fails, because `String` isn't `Copy`.

`PartialOrd` is the standard library's trait for `<` and `>`. It is "partial" because some values can't be ordered: a floating-point `NaN` is neither smaller nor bigger than anything. (`Ord`, the strict version, exists for types where every pair can be ordered.) `Copy` is the trait for small types that are copied instead of moved. `+` joins bounds: `T` must have both.

## Generic structs and enums

A struct can hold a field of a placeholder type:

```rust
#[derive(Debug)]
struct Pair<T> {
    left: T,
    right: T,
}

impl<T: PartialOrd + Copy> Pair<T> {
    fn bigger(&self) -> T {
        if self.left > self.right { self.left } else { self.right }
    }
}

fn main() {
    let ints = Pair { left: 4, right: 7 };
    let words = Pair { left: "cat", right: "ant" };
    println!("{} {}", ints.bigger(), words.bigger()); // prints: 7 cat
    println!("{ints:?}");                             // prints: Pair { left: 4, right: 7 }
}
```

`impl<T: ...> Pair<T>` reads "for every type `T` with these abilities, `Pair<T>` has these methods". The first `<T: ...>` *declares* the placeholder for this block; the second, in `Pair<T>`, *uses* it to say which type gets the methods. Inside an `impl` block, `Self` is another name for the type being implemented, here `Pair<T>`. The compiler infers `T` from the values: `Pair<i32>` for `ints`, `Pair<&str>` for `words`. `"cat"` beats `"ant"` because text compares alphabetically.

You've already met generic enums from the standard library: `Option<T>` and `Result<T, E>`. `Vec<T>` is a generic struct.

## Bounds with `where`, and several type parameters

When bounds get long, a `where` clause after the signature keeps the first line readable:

```rust
use std::fmt::Display;

fn label<K, V>(key: K, value: V) -> String
where
    K: Display,
    V: Display + PartialOrd<i32>,  // V can be compared with an i32
{
    if value > 0 { format!("{key}: +{value}") } else { format!("{key}: {value}") }
}

fn main() {
    println!("{}", label("score", 5));   // prints: score: +5
    println!("{}", label('x', -3));      // prints: x: -3
}
```

`K` and `V` are two independent placeholders; each call fills both in. `Display` is the trait behind `{}`. A trait can take a type parameter of its own: `PartialOrd<i32>` means "can be compared with an `i32`", while plain `PartialOrd` means "with its own type": the trait's definition gives its parameter a default, `Self`. `label` needs the `i32` version because it writes `value > 0`, and `0` is an `i32`.

## Associated types: a placeholder chosen by the implementor

Some traits contain a type that each implementation picks once. The standard library's `Iterator` trait says "I produce items of type `Item`", and each iterator chooses `Item`:

```rust
struct Countdown(u32);                     // a tuple struct; self.0 is its one field

impl Iterator for Countdown {
    type Item = u32;                       // this iterator yields u32 numbers
    fn next(&mut self) -> Option<u32> {
        if self.0 == 0 { return None; }
        let current = self.0;
        self.0 -= 1;                       // count down for the next call
        Some(current)                      // hand out the number we had
    }
}

fn main() {
    let numbers: Vec<u32> = Countdown(3).collect();
    println!("{numbers:?}");               // prints: [3, 2, 1]
}
```

`collect` (page 09) calls `next` again and again until it gets `None`, and gathers the items into the type on the left, here a `Vec<u32>`. The difference from a type parameter: `Countdown` can implement `Iterator` only once, with one `Item`, because an iterator yields one kind of item. With a type parameter, one type can implement a trait several times: a type can implement `From<i32>` *and* `From<&str>`, to be built from either. In a bound, `Name = Type` inside the angle brackets fixes an associated type. `Sub` is the trait behind `-`, and its associated type `Output` names the result of a subtraction. So the bound `T: Sub<Output = T>`, used in the exercise below, reads "`T` can be subtracted, and the result is a `T` again".

## Make your own or adapt the existing

You will write a small generic container that remembers the smallest and largest value it has seen.

1. **Create a project.** You open a terminal in any folder and run `cargo new generics-lab`, then `cd generics-lab`.
2. **Write the code.** You open `src/main.rs` (inside `generics-lab`) and replace everything in it with:
   ```rust
   #[derive(Debug)]
   struct Range<T> {
       low: T,
       high: T,
   }

   impl<T: PartialOrd + Copy> Range<T> {
       fn new(first: T) -> Self {
           Range { low: first, high: first }
       }

       fn add(&mut self, value: T) {
           if value < self.low { self.low = value; }
           if value > self.high { self.high = value; }
       }
   }

   fn main() {
       let mut temps = Range::new(18.5);
       for t in [21.0, 15.5, 19.0] {
           temps.add(t);
       }
       println!("{temps:?}");

       let mut letters = Range::new('m');
       for c in "rust".chars() {
           letters.add(c);
       }
       println!("{letters:?}");
   }
   ```
3. **Run it.** You run `cargo run`.
4. **Check.** The program prints `Range { low: 15.5, high: 21.0 }`, then `Range { low: 'm', high: 'u' }`.
5. **See a bound at work.** You add `let mut names = Range::new(String::from("ana"));` at the end of `main` and run `cargo run`. The compiler refuses with an error that says ``the trait bound `String: Copy` is not satisfied``. You remove the line.

**Adapt.** You can make these one after another; "at the end of `main`" means before its closing `}`.
- You add this method inside the `impl` block, and `println!("{}", temps.width());` at the end of `main`:
  ```rust
  fn width(&self) -> T
  where
      T: std::ops::Sub<Output = T>,
  {
      self.high - self.low
  }
  ```
  The program now also prints `5.5`. The `where` adds a bound for this one method: `T` must support `-`. Calling `letters.width()` would fail, because `char` has no `-`.
- You switch from `Copy` to `Clone`. The finished `impl` block looks like this, and the paragraph below explains each change:
  ```rust
  impl<T: PartialOrd + Clone> Range<T> {
      fn new(first: T) -> Self {
          Range { low: first.clone(), high: first }
      }

      fn add(&mut self, value: T) {
          if value < self.low { self.low = value.clone(); }
          if value > self.high { self.high = value; }
      }

      fn width(&self) -> T
      where
          T: std::ops::Sub<Output = T>,
      {
          self.high.clone() - self.low.clone()
      }
  }
  ```
  You change the bound to `impl<T: PartialOrd + Clone> Range<T>`. In `new`, you write `Range { low: first.clone(), high: first }`. Rust evaluates the fields in the order written, so the clone happens before the second use moves `first`. In `add`, you change the first `if` to `if value < self.low { self.low = value.clone(); }` and leave the second as it is: it is the last use of `value`, so moving it there is fine. In `width`, you write `self.high.clone() - self.low.clone()`. The `-` operator takes the values it subtracts by value, and `width` only borrows `self`, so `width` may not move the fields out; `clone` makes owned copies to subtract instead. `temps` and `letters` keep working, because floats and `char` are `Clone` too. Now you can add back the line from step 5, `let mut names = Range::new(String::from("ana"));`, plus `names.add(String::from("zed")); println!("{names:?}");`. It prints `Range { low: "ana", high: "zed" }`. `names` never calls `width` (a `String` has no `-`), and the compiler only checks `width`'s extra bound where `width` is called. `describe` (next change) needs only `Debug`, because `struct Range<T>` itself has no bounds; only the `impl` block does. `Clone` works for more types than `Copy`, at the cost of an explicit copy.
- You add `fn describe<T: std::fmt::Debug>(r: &Range<T>) -> String { format!("{:?}..{:?}", r.low, r.high) }` above `main`, outside the `impl` block, and `println!("{}", describe(&letters));` at the end of `main`. It prints `'m'..'u'`.

**Common problems.**
| Symptom | Cause | Fix |
|---|---|---|
| ``binary operation `>` cannot be applied to type `T` `` | Your generic code compares `T` without saying `T` can be compared. | Add the bound `T: PartialOrd`. |
| ``cannot move out of `items[_]`, which is behind a shared reference`` | Your code copies a `T` out of a slice, but `T` might not be `Copy`. | Add `T: Copy`, or `T: Clone` and call `.clone()`, or return a reference into the slice instead of a copy: `fn largest<T: PartialOrd>(items: &[T]) -> &T`. |
| ``type annotations needed`` | The compiler can't work out `T` from the call. | Write the type on the variable (`let v: Vec<u32> = ...`), or on the call with `::<>`, nicknamed the turbofish: `"5".parse::<u32>()`. |
| ``use of moved value`` in generic code with `Clone` | Your code uses a `T` after moving it. | Call `.clone()` on the earlier use. |
| ``the trait bound `X: Trait` is not satisfied`` | Your code calls a generic function with a type that lacks a required trait. | Implement or derive the trait for `X`, or loosen the bound (ask for less, like `Clone` instead of `Copy`). |

## One-minute review

- `<T>` declares a type placeholder; the compiler fills it in from each use.
- Trait bounds (`T: PartialOrd + Copy`) say what `T` must be able to do; generic code may use only those abilities.
- `where` clauses put long bounds after the signature.
- Structs, enums and `impl` blocks can be generic: `struct Pair<T>`, `impl<T> Pair<T>`.
- The compiler makes one specialised copy per type (monomorphization): fast at run time, slower to build. In practice the cost is noticeable only for big generic libraries; page 13 shows `dyn Trait`, the one-copy alternative.
- Associated types (`type Item = u32;`) let an implementor pick one type for a trait.

## Glossary

- **Generic:** written with a type placeholder, so it works for many types.
- **Type parameter:** the placeholder itself, like `T` in `fn f<T>(x: T)`.
- **Trait bound:** a requirement on a type parameter, like `T: Display`.
- **`where` clause:** a place after the signature to list trait bounds.
- **Monomorphization:** the compiler building one copy of generic code per concrete type.
- **Associated type:** a type named inside a trait (`type Item`) that each implementation fixes once.
- **`PartialOrd`:** the standard trait for comparing with `<`, `>`, `<=`, `>=`.
- **`Copy` / `Clone`:** traits for types that can be duplicated implicitly / explicitly with `.clone()`.
- **Type inference:** the compiler working out a type from how a value is used.
