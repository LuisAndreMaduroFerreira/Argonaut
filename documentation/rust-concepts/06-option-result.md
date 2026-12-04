# 06 · `Option`, `Result` and `?`: no null, no exceptions

**Goal.** After this page, you can return "maybe a value" with `Option` and "a value or an error" with `Result`. You can pass errors up with the `?` operator. You can also say when `unwrap` is acceptable and when it is a bug waiting to happen.

## Prerequisites

- Page 05 (enums): variants with data, `match`, `if let`.
- Page 03 (strings): `String` owns text, `&str` borrows it.
- Rust installed (`cargo --version` prints a version).
- In `Option<T>`, the letter `T` stands for "any type": `Option<i32>` is "maybe an `i32`". Page 08 explains these **generic** types.
- `fn f() -> i32` means "`f` returns an `i32`". A function returns the value of its last line when that line has no semicolon.
- `&[i32]` is a borrowed slice of numbers (page 03), and `for &n in numbers` takes each number out of its reference.
- `{x}` prints a value for humans (the `Display` trait); `{x:?}` prints its debug form for programmers, with quotes around text. `#[derive(Debug)]` above your own type asks the compiler to write the debug printing (pages 04 and 07).
- `.to_string()` turns a borrowed `&str` into an owned `String`.

## The big picture

Many languages have `null`: a value that secretly means "nothing here". If your code forgets to check, the program crashes. Many languages also have **exceptions**: an error that jumps out of a function, invisible in its signature. Rust has neither. Instead, the standard library defines two ordinary enums:

```rust
enum Option<T> { Some(T), None }       // a value, or nothing
enum Result<T, E> { Ok(T), Err(E) }    // a success with a T, or a failure with an E
```

Think of a delivery box. An `Option` box either holds a toy or is empty, and you must open it to find out. A `Result` box holds either the toy or a note saying what went wrong. The compiler won't let you play with the toy until you have opened the box. That is what makes forgetting impossible.

```mermaid
sequenceDiagram
    autonumber
    participant M as main()
    participant R as read_age(text)
    participant P as parse::<u8>()
    M->>R: calls read_age("abc")
    R->>P: asks it to turn the text into a number
    P-->>R: returns Err(ParseIntError)
    R-->>M: the ? operator returns that Err from read_age right away
    M->>M: its match sees Err and prints the error
```

**What the diagram shows.** This happens at run time. In step 1, `main` calls the function `read_age` with the text `"abc"`. In step 2, `read_age` calls `parse`, a standard library method that turns text into a number. In step 3, `parse` can't read `"abc"` as a number, so it returns `Err(...)` holding a `ParseIntError`, the library's error type for that case. In step 4, the `?` written after the call inside `read_age` (the code is in the `?` section below) looks at the `Result`. On `Ok`, it hands the value inside to the variable on the left, `age`, and `read_age` continues. On `Err`, it **returns** that error from `read_age` immediately; the lines after it don't run. In step 5, `main` receives the `Err`, and its `match` prints it. Every error travels back through ordinary function returns. Nothing jumps invisibly, and each signature says that it can fail.

## `Option<T>`: a value or nothing

Functions that may find nothing return `Option`:

```rust
fn first_even(numbers: &[i32]) -> Option<i32> {
    for &n in numbers {
        if n % 2 == 0 {
            return Some(n); // found one: wrap it in Some
        }
    }
    None                    // found nothing
}

fn main() {
    match first_even(&[3, 7, 8, 10]) {
        Some(n) => println!("found {n}"), // prints: found 8
        None => println!("no even number"),
    }
    let missing = first_even(&[1, 3]);
    println!("{}", missing.unwrap_or(0));  // prints: 0 (the fallback)
}
```

`n % 2` is the remainder after dividing by 2, so `n % 2 == 0` means "`n` is even". An `Option<i32>` is not an `i32`. The compiler refuses `first_even(..) + 1`, so your code must handle the `None` case first.

## `Result<T, E>`: a value or an error

Functions that can fail for a reason return `Result`. The `E` type says what kind of error comes back.

```rust
fn main() {
    let good = "42".parse::<u8>();
    let bad = "300".parse::<u8>();   // a u8 holds 0 to 255, so 300 doesn't fit
    println!("{good:?}");            // prints: Ok(42)
    match bad {
        Ok(n) => println!("got {n}"),
        Err(e) => println!("error: {e}"), // prints: error: number too large to fit in target type
    }
}
```

`parse::<u8>()` tells `parse` which type to produce. Another way is to annotate the variable, as `check_age` does below with `let age: u8 = text.parse()...`. The compiler follows the types back through `map_err` and `?`, and works out that `parse` must produce a `u8`.

## The `?` operator: pass the error up

Writing a `match` after every call gets long. Inside a function that itself returns `Result`, `?` does the common case for you: give me the value, or return the error.

```rust
use std::num::ParseIntError;           // brings the error type's name into this file

fn read_age(text: &str) -> Result<u8, ParseIntError> {
    let age = text.trim().parse::<u8>()?; // on Err: return it now; on Ok: age is the u8
    Ok(age + 1)                           // the age next birthday, wrapped in Ok (for "255", + 1 overflows: a debug build panics, a release build wraps to 0)
}

fn main() {
    println!("{:?}", read_age(" 41 "));  // prints: Ok(42)
    match read_age("abc") {              // the diagram's run
        Ok(age) => println!("next year: {age}"),
        Err(e) => println!("error: {e}"), // prints: error: invalid digit found in string
    }
}
```

`trim()` removes spaces at both ends. How do you know that `parse` fails with a `ParseIntError`? The standard library's documentation lists each function's error type: run `rustup doc --std` for a local copy, or read the compiler's error message, which names the type it expected.

`?` works on `Option` too, inside a function that returns `Option`: on `None`, it returns `None`. But `?` on an `Option` inside a function that returns `Result` doesn't compile, because `None` carries no error to return. Turn the `Option` into a `Result` first with `ok_or` (shown below).

`?` can also convert the error on its way out. The error "fits" the function when it is the function's own error type, or when the function's error type implements `From<TheLibraryError>` (a trait, page 07). Then `?` calls the conversion by itself:

```rust
use std::num::ParseIntError;

#[derive(Debug)]
enum AppError { BadNumber(ParseIntError) }

impl From<ParseIntError> for AppError {       // how to turn a ParseIntError into an AppError
    fn from(e: ParseIntError) -> Self { AppError::BadNumber(e) }
}

fn double(text: &str) -> Result<i32, AppError> {
    let n: i32 = text.parse()?;               // ? calls AppError::from on a ParseIntError
    Ok(n * 2)
}

fn main() {
    println!("{:?}", double("21"));  // prints: Ok(42)
    println!("{:?}", double("x"));   // prints: Err(BadNumber(ParseIntError { kind: InvalidDigit }))
}
```

Without a `From` implementation, you convert by hand with `map_err`, as the next section does. `From` suits a conversion you need in many places; `map_err` suits a one-off, or a conversion that throws the library's details away.

The compiler refuses `?` in a function whose return type isn't a `Result` (or `Option`) that the error fits into. `main` itself may return a `Result`, if you declare it: `fn main() -> Result<(), ParseIntError>`. The `()` is the **unit type**, Rust's "nothing": `main` returns `Ok(())` when everything went well. When `main` returns an `Err`, the small piece of start-up code that the compiler places around `main` prints `Error: ` followed by the error's debug form, and the program ends with a failure exit code. So the error type of `main` must implement `Debug` (`#[derive(Debug)]`). That is a normal, orderly exit, not a panic: there is no "panicked at file:line" report, and you decide what the error says. `cargo run` then adds a line of its own saying the process didn't exit successfully; that line is expected. To print the friendlier `{}` form instead, handle the error yourself in `main` with `match`.

## Your own error type

A real program has several kinds of failure. The usual answer is an enum with one variant per kind. `map_err` converts a library error into yours, so `?` can pass it up:

```rust
#[derive(Debug)]
enum AgeError {
    NotANumber,
    TooYoung(u8),
}

fn check_age(text: &str) -> Result<u8, AgeError> {
    let age: u8 = text.parse().map_err(|_| AgeError::NotANumber)?;
    if age < 18 {
        return Err(AgeError::TooYoung(age));
    }
    Ok(age)
}

fn main() {
    println!("{:?}", check_age("30"));  // prints: Ok(30)
    println!("{:?}", check_age("12"));  // prints: Err(TooYoung(12))
    println!("{:?}", check_age("x"));   // prints: Err(NotANumber)
}
```

`|_| AgeError::NotANumber` is a **closure**: a small function written in place (page 09). The `_` there is a parameter that ignores the library's error, and the closure returns your variant instead.

## `unwrap`, `expect` and friends

| Method | On `Some(v)` / `Ok(v)` | On `None` / `Err(e)` |
|---|---|---|
| `unwrap()` | gives `v` | **panics**: the program stops with a message |
| `expect("why")` | gives `v` | panics with your message |
| `unwrap_or(x)` | gives `v` | gives `x` |
| `unwrap_or_default()` | gives `v` | gives the type's default (`0`, `""`, …), from its `Default` trait (page 07); your own types need `#[derive(Default)]` |
| `ok_or(e)` (Option only) | gives `Ok(v)` | gives `Err(e)` |
| `ok()` (Result only) | gives `Some(v)` | gives `None` |

`unwrap` opens the box without checking. By writing it, you, the programmer, state that the box can't be empty here, and that an empty box would be a bug. `unwrap` and `expect` are fine in tests, in quick experiments, and where a failure would mean a bug in your own code. In code that handles user input or files, they turn a normal problem into a crash. There, prefer `match`, `?` or `unwrap_or`.

## Make your own or adapt the existing

You will write a function that reads a "name=age" line, with an error enum.

1. **Create a project.** You open a terminal in any folder and run `cargo new results-lab`, then `cd results-lab`.
2. **Write the code.** You open `src/main.rs` (inside `results-lab`) and replace everything in it with:
   ```rust
   #[derive(Debug)]
   enum LineError {
       NoEquals,
       BadAge,
   }

   fn parse_line(line: &str) -> Result<(String, u8), LineError> {
       let (name, age_text) = line.split_once('=').ok_or(LineError::NoEquals)?;
       let age = age_text.trim().parse::<u8>().map_err(|_| LineError::BadAge)?;
       Ok((name.trim().to_string(), age))
   }

   fn main() {
       for line in ["ana = 31", "rui", "eva=old"] {
           match parse_line(line) {
               Ok((name, age)) => println!("{name} is {age}"),
               Err(e) => println!("{line:?}: {e:?}"),
           }
       }
   }
   ```
   `split_once('=')` splits at the first `=`: it returns `Some((before, after))` when the text has one, else `None`. `(String, u8)` is a **tuple**: two values travelling together.
3. **Run it.** You run `cargo run`.
4. **Check.** The program prints `ana is 31`, then `"rui": NoEquals`, then `"eva=old": BadAge`.

**Adapt.** You can make these one after another; each keeps the earlier changes.
- You add `"zoe=300"` to the list in `main`. It prints `"zoe=300": BadAge`, because 300 doesn't fit in a `u8`.
- You change `fn main()` to `fn main() -> Result<(), LineError>`. You add two lines at the start of `main`, before the `for`: `let (name, age) = parse_line("leo=7")?;` and `println!("{name} {age}");`. You add `Ok(())` as the last line inside `main`, after the `for` loop's closing `}`. It prints `leo 7` first. If you change `"leo=7"` to `"leo"`, `?` returns the error from `main`, and the program prints `Error: NoEquals` and ends. You change it back to `"leo=7"` before the next step.
- You replace the whole `match` block inside the loop with `println!("{:?}", parse_line(line).ok());`. The program now prints `leo 7`, `Some(("ana", 31))`, then `None` for each other line: `ok()` threw the error details away. (The debug form puts quotes around the `String`.) This suits code that only cares whether a line worked.

**Common problems.**
| Symptom | Cause | Fix |
|---|---|---|
| ``the `?` operator can only be used in a function that returns `Result` or `Option` `` | Your code uses `?` inside a function that returns something else, often `main`. | Make the function return `Result`/`Option`, or handle the value with `match`. |
| ``expected `i32`, found `Option<i32>` `` | Your code uses an `Option` as if it were the value inside. | `match` on it, or use `unwrap_or`, `?` or `if let`. |
| ``mismatched types: expected `AgeError`, found `ParseIntError` `` after `?` | The library's error type differs from your function's. | Convert it with `.map_err(...)` before the `?`. |
| panic: ``called `Option::unwrap()` on a `None` value`` | Your code called `unwrap` on `None` at run time. | Handle `None` with `match`, `unwrap_or` or `?`. |

## One-minute review

- `Option<T>` is `Some(value)` or `None`; Rust has no `null`.
- `Result<T, E>` is `Ok(value)` or `Err(error)`; Rust has no exceptions.
- The compiler won't let your code use the value inside until it handles the other case.
- `?` gives the value on success and returns the error (or `None`) from the current function on failure.
- `map_err` and `ok_or` convert one failure into another, so `?` can pass it on.
- `unwrap`/`expect` panic on failure: use them where failure is a bug, not where it is normal.
- `main` may return `Result<(), E>` to use `?` directly.

## Glossary

- **`Option<T>`:** an enum: `Some(T)` holds a value, `None` holds nothing.
- **`Result<T, E>`:** an enum: `Ok(T)` holds a success value, `Err(E)` holds an error.
- **`?` operator:** unwraps `Ok`/`Some`, or returns the `Err`/`None` from the current function.
- **Panic:** the program stops the current thread (a line of execution) with a message, for a bug it can't recover from. A panic in the main thread ends the whole program; page 14 covers programs with several threads.
- **`unwrap` / `expect`:** methods that take the value out, or panic.
- **`map_err`:** a method that turns one error value into another, leaving `Ok` alone.
- **`ok_or`:** a method that turns an `Option` into a `Result` with the error you give.
- **Unit type `()`:** a type with a single value, also written `()`, meaning "nothing to return".
- **Tuple:** a fixed group of values of possibly different types, like `(String, u8)`.
- **Generic type:** a type with a placeholder, like `Option<T>`, filled in when used.
- **Exception:** in other languages, an error that jumps out of functions without appearing in their signatures; Rust has none.
