# 03 · Strings and slices: `String` owns, `&str` looks

**Goal.** After this page, you can choose between `String` and `&str` in a function signature. You can take a slice of a string, an array or a `Vec`. You can also explain why Rust won't let you write `text[0]`.

## Prerequisites

- Page 01 (ownership): owner, move, drop at the end of a scope. The **stack** is each function's own fixed-size memory; the **heap** is memory for data that can grow.
- Page 02 (borrowing): `&T` is a read-only reference, `&mut T` is a reference that can change the value, and the compiler never allows both at once.
- Rust installed (`cargo --version` prints a version).
- `vec![1, 2, 3]` creates a `Vec`, a growable list. `{x:?}` inside `println!` prints `x` in its **debug form**, a programmer's view that works for lists too; `{}` prints the next value in plain form.
- `Some(x)` means "there is a value, `x`", and `None` means "there is no value". Page 06 explains them.
- A **lifetime** is the stretch of code during which a reference is valid. Page 11 explains lifetimes in depth.
- A **struct** is a type you define with named fields (page 04).

## The big picture

A `String` is a notebook you own: you can write more pages into it, and when its variable's scope ends, the program throws the notebook away. A `&str` (say "string slice") is a sticky note that says "look at pages 3 to 5 of that notebook". The sticky note owns nothing. It only points at some text and says how long that text is.

```mermaid
flowchart LR
    S["String s (on the stack)<br/>pointer · length 11 · capacity 11"] -->|points to| H["heap bytes:<br/>hello world"]
    W["&str world = &s[6..11]<br/>pointer · length 5"] -->|points into the middle of| H
    L["&str literal = &quot;hi&quot;<br/>pointer · length 2"] -->|points to| B["bytes stored inside<br/>the program file"]
```

**What the diagram shows.** The diagram is the memory layout that the program creates at run time for three lines: `let s = String::from("hello world");`, `let world = &s[6..11];` and `let literal = "hi";`. The box `String s` is the **handle** that the variable holds on the stack: a pointer, a length (11 bytes), and a **capacity** (how many bytes the heap block holds before the String must ask for a bigger one). `String::from` asks the **allocator** (the part of the program that hands out heap memory) for exactly 11 bytes. If `push_str` later needs more room, the String asks for a bigger block, copies its bytes there, and frees the old block. The compiler can't know at build time whether a given `push_str` will need a bigger block. So it forbids every change to the String while a slice of it is still in use: the slice could end up pointing at freed memory. A slice stays "in use" until its last use, the last line that reads it (page 02). The String owns the heap bytes. When `s` goes out of scope, the program drops `s` and frees those bytes. The box `&str world` comes from `&s[6..11]`. It is a **slice**: a pointer into the same heap bytes, starting at the `w`, plus a length of 5. It copies no text. The compiler won't build code in which `world` could outlive `s`, because `world` borrows from `s`. The bottom row shows a **string literal**, text you write in quotes like `"hi"`. The compiler stores its bytes inside the program file. When the program starts, the operating system loads the file into memory, so the literal exists for the whole run. Its type is `&'static str`: `'static` means "valid until the program ends".

## `String` vs `&str`

| | `String` | `&str` |
|---|---|---|
| Owns its text? | Yes; the program frees the text when the String drops | No; it borrows text that someone else owns |
| Can grow? | Yes: `push_str`, `push` | No |
| Typical source | `String::from("..")`, `format!(..)`, `.to_string()` | a literal `"..."`, or `&my_string[..]` |

**Rule of thumb for function parameters:** take `&str` when you only read text. The caller can then pass a literal or a borrowed `String`. When your code passes `&String` where a `&str` is expected, the compiler inserts the conversion for you. The conversion keeps the pointer and the length and leaves out the capacity, so it costs almost nothing. People call this a **deref coercion**: "deref" means following a reference to the value behind it. The compiler does the same for `&Vec<T>` and for an array reference like `&[3, 9, 2]` where a `&[T]` is expected.

```rust
fn greet(name: &str) {
    println!("hello, {name}");
}

fn main() {
    let owned = String::from("Ana");
    greet(&owned); // the compiler turns &String into &str
    greet("Rui");  // a literal is already a &str
}
```

This prints `hello, Ana`, then `hello, Rui`. Take `String` only when the function needs to keep the text, for example to store it in a struct.

## Slices: a view into part of something

A **slice** is a reference to a run of items in a row, plus a length. You write it with a **range**: `a..b` means "from index `a` up to, but not including, `b`". `..b` starts at 0, and `a..` runs to the end.

```rust
fn main() {
    let numbers = [10, 20, 30, 40, 50]; // an array: a fixed number of items
    let middle: &[i32] = &numbers[1..4];
    println!("{middle:?}");             // prints: [20, 30, 40]

    let list = vec![1, 2, 3, 4];        // a Vec
    let tail: &[i32] = &list[2..];
    println!("{tail:?}");               // prints: [3, 4]

    let s = String::from("hello world");
    let hello: &str = &s[..5];
    println!("{hello}");                // prints: hello
}
```

`&[i32]` is a slice of `i32` numbers. It works the same for arrays and `Vec`. Every `i32` takes exactly 4 bytes, so `middle[0]` is a cheap lookup, and the compiler allows indexing on a number slice. Text is different, as the next section shows.

## Why `text[0]` doesn't compile

Rust stores text as **UTF-8**, an encoding where one character takes 1 to 4 bytes. The letter `é` takes 2 bytes, and the emoji `🦀` takes 4. So "the character at position 0" isn't a cheap lookup, and a byte index might land in the middle of a character. The compiler therefore refuses `text[0]` on a `String` or `&str`. You ask for what you mean instead:

```rust
fn main() {
    let word = "olá";
    println!("{}", word.len());            // prints: 4 (bytes: o, l, and 2 for á)
    println!("{}", word.chars().count());  // prints: 3 (characters)
    println!("{:?}", word.chars().next()); // prints: Some('o'), the first character
    for c in word.chars() {
        print!("{c} ");                    // prints: o l á
    }
    println!();
    for (index, c) in word.char_indices() {
        println!("{c} starts at byte {index}"); // o at 0, l at 1, á at 2
    }
}
```

`chars()` walks the characters one by one. `chars().next()` and `chars().nth(0)` both give `Some('o')`, the first character, or `None` for empty text; `nth(2)` would give the third. `char_indices()` also gives the byte where each character starts, which is a safe place to slice. `as_bytes()` gives the raw bytes as a `&[u8]` slice of numbers, so `word.as_bytes()[0]` is `111`, the number that UTF-8 uses for `o`. `find` is always safe to slice at, because it returns the byte where the match begins, and a match always begins at the start of a character.

A byte range like `&word[0..2]` compiles, because it slices by bytes. The compiler doesn't check where characters start. At run time, the standard library's slicing code checks the range before it builds the slice. `&word[0..3]` would cut `á` (bytes 2 and 3) in half, so the program **panics**: it stops with the message `byte index 3 is not a char boundary`. A panic stops the current **thread** (one line of execution inside the program; a simple program has just one, so the whole program stops).

## Building strings

```rust
fn main() {
    let mut s = String::new(); // an empty String
    s.push_str("abc");         // add text
    s.push('!');               // add one character (single quotes mean one char)
    let name = "Ana";
    let line = format!("{s} from {name}"); // format! builds a new String
    println!("{line}");                    // prints: abc! from Ana
}
```

## Make your own or adapt the existing

You will write a function that returns the first word of a sentence, as a slice.

1. **Create a project.** You open a terminal in any folder and run `cargo new slices-lab`, then `cd slices-lab`.
2. **Write the code.** You open `src/main.rs` (inside `slices-lab`) and replace everything in it with:
   ```rust
   fn first_word(text: &str) -> &str {
       match text.find(' ') {         // find gives Some(byte index) of the first space, or None
           Some(end) => &text[..end], // a space: everything before it
           None => text,              // no space: the whole text is one word
       }
   }

   fn main() {
       let sentence = String::from("hello brave world");
       let word = first_word(&sentence);
       println!("{word}");
       println!("{}", first_word("solo"));
   }
   ```
   `match` compares a value with each pattern in turn and runs the first branch that fits; page 05 explains it.

   How does the compiler know that `word` borrows from `sentence`? `first_word` takes one reference and returns one reference. For such a function, the compiler assumes the result borrows from the input. People call this rule **lifetime elision**; page 11 shows when you must spell it out.
3. **Run it.** You run `cargo run`.
4. **Check.** The program prints `hello`, then `solo`.
5. **Break it on purpose.** In `main`, you first change `let sentence` to `let mut sentence`, because `clear` changes the String. Then you add `sentence.clear();` (which empties the String) on the line after `let word = ...`. You run `cargo run` from inside `slices-lab`. The compiler refuses with `error[E0502]`: `clear` needs a mutable borrow of `sentence`, while `word` still borrows it, because the next line prints `word`. The compiler protected you from printing a slice of text that `clear` had erased. You remove the `clear` line and the `mut` again.

**Adapt.** Each change starts from the code of step 2.
- You change `find(' ')` to `find(',')`, and `"hello brave world"` to `"one,two"`. The program prints `one`, then `solo`.
- You add the following function to the file, above `main`. Then you add `println!("{}", largest(&[3, 9, 2]));` and `println!("{}", largest(&vec![4, 1]));` as the last lines of `main`. The program prints `hello`, `solo`, `9`, then `4`. A `for` loop over a slice borrows each item, so it hands out `&i32` references. The pattern `&x` takes the number out of each reference, so `x` is a plain `i32`. The function panics on an empty slice, because `items[0]` doesn't exist.
  ```rust
  fn largest(items: &[i32]) -> i32 {
      let mut best = items[0];
      for &x in items {
          if x > best {
              best = x;
          }
      }
      best
  }
  ```
- You add `println!("{}", "olá".chars().rev().collect::<String>());` as the last line of `main`. The program prints `hello`, `solo`, then `álo`: `rev` walks the characters backwards, and `collect` gathers them into a new value. The `::<String>` part tells `collect` which type to build.

**Common problems.**
| Symptom | Cause | Fix |
|---|---|---|
| `expected &str, found String` | Your code passes a `String` where the function wants `&str`. | Pass `&my_string`. |
| `expected String, found &str` | Your code passes a literal where the function wants an owned `String`. | Write `"text".to_string()` or `String::from("text")`. |
| `the type str cannot be indexed by {integer}` | Your code writes `text[0]`. | Use `text.chars().nth(0)`, or `text.as_bytes()[0]` for the raw byte. |
| panic: `byte index 3 is not a char boundary` | Your range cuts a multi-byte character in half. | Slice at indexes that `find` or `char_indices` gave you. |

## One-minute review

- `String` owns growable text on the heap. `&str` borrows text it doesn't own.
- Parameters that only read text should take `&str`; the compiler turns `&String` into `&str`.
- A slice (`&s[a..b]`, `&v[a..b]`) is a pointer plus a length, with no copy.
- `&[T]` is the slice type for arrays and `Vec`.
- Text is UTF-8: `len()` counts bytes, `chars().count()` counts characters, and `text[0]` doesn't compile.
- A byte range that cuts a character in half makes the program panic.
- String literals live inside the program file, for the whole run (`&'static str`).

## Glossary

- **`String`:** an owned, growable UTF-8 text stored on the heap.
- **`&str` (string slice):** a borrowed view of UTF-8 text: a pointer plus a length.
- **Slice (`&[T]`):** a borrowed view of a run of items in a row.
- **Range (`a..b`):** the indexes from `a` up to, but not including, `b`.
- **String literal:** text in quotes in your code; the compiler stores it inside the program file.
- **`'static`:** a lifetime meaning "valid until the program ends".
- **Lifetime elision:** the compiler's rule that a function with one reference in and one reference out returns a borrow of its input.
- **Allocator:** the part of a program that hands out and takes back heap memory.
- **Capacity:** how many bytes a String's heap block holds before the String must ask for a bigger block.
- **UTF-8:** the text encoding Rust uses; each character takes 1 to 4 bytes.
- **Deref coercion:** the compiler's automatic turn of `&String` into `&str` (and `&Vec<T>` into `&[T]`) at build time.
- **Panic:** the running program stops the current thread with an error message, for a bug it can't recover from.
- **Thread:** one line of execution inside a program; page 14 covers programs with several.
