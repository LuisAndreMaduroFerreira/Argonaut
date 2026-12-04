# 11 · Lifetimes: how long a borrow may live

**Goal.** After this page, you can read and write lifetime annotations like `'a`. You can explain the three elision rules that let you skip them most of the time. You can also store a reference inside a struct, and fix "missing lifetime specifier" and "borrowed value does not live long enough".

## Prerequisites

- Page 02 (borrowing): `&T` and `&mut T`, a borrow lasts until the reference's last use, no dangling references.
- Page 03: `&str` borrows text; a string literal is `&'static str`.
- Page 04 (structs) and page 08 (generics): `struct`, `impl`, type parameters in `<>`.
- Rust installed (`cargo --version` prints a version).

## The big picture

Every reference is a library card for a book that someone else owns. The card is valid only while the book is still in the library. A **lifetime** is the stretch of the program during which a card is valid. The compiler's borrow checker makes sure nobody uses a card after the book is gone.

Inside one function, the compiler works the lifetimes out by itself. The trouble starts at a function boundary. Suppose a function takes two cards and returns one. From the signature alone, the compiler, checking the code that calls the function, can't tell which book the returned card belongs to, so it can't tell how long the result is valid. A **lifetime annotation** like `'a` is how you write that link into the signature: "the result is valid as long as the inputs are". It is a label, not a timer: it changes no behaviour, it only tells the compiler which borrows belong together.

```mermaid
sequenceDiagram
    autonumber
    participant M as main() as you wrote it
    participant S as longest<'a>(x: &'a str, y: &'a str) -> &'a str
    participant BC as borrow checker (build time)
    M->>BC: the call passes &one (lives all of main) and &two (lives inside an inner block)
    S-->>BC: the signature says both inputs and the result share 'a
    BC->>BC: picks 'a = the stretch both inputs cover, which is the shorter one: the inner block
    BC->>BC: checks every use of result in main
    BC-->>M: reports an error for a use after the inner block ends, because two is gone by then
```

**What the diagram shows.** The diagram is the borrow checker's reasoning at build time; nothing runs, and each arrow is a fact the checker reads from the code. In step 1, the checker reads the call in `main`, which passes `longest` two references: `one` lives for all of `main`, and `two` lives only inside an inner `{ }` block. In step 2, the checker reads the signature: both inputs and the result carry `'a`. In step 3, it sets `'a` to the stretch of code that *both* inputs cover; since one input dies sooner, that is the shorter one, the inner block. The result inherits that stretch. In step 4, the borrow checker looks at every place `main` uses the result. In step 5, a use inside the block is fine, but a use after the block ends makes the compiler stop with an error for you: the result might point into `two`, which is gone. This is the code the diagram reasons about:

```rust
fn longest<'a>(x: &'a str, y: &'a str) -> &'a str {
    if x.len() >= y.len() { x } else { y }
}

fn main() {
    let one = String::from("a long sentence");
    let result;
    {
        let two = String::from("short");
        result = longest(&one, &two);
        println!("{result}");   // fine: inside the block, both one and two are alive
    }
    // println!("{result}");    // uncommented, this line makes the compiler refuse: `two` does not live long enough
}
```

This prints `a long sentence`. The answer happens to come from `one`, but the compiler doesn't run the code to find out. It goes by the signature, which says the result may come from either input.

## Reading the syntax

- `'a` (an apostrophe and a name; short names are the habit, but `'text` works too) is a **lifetime parameter**. You declare it in angle brackets, like a type parameter: `fn longest<'a>(...)`.
- `&'a str` reads "a reference to a `str` that is valid for at least `'a`". The data itself may live longer; `'a` is the part of the code where the compiler guarantees it is still there. Picture a lifetime as a region of *code* (from one line to another), which the compiler checks at build time; when the program runs, the reference is valid while those lines run.
- Using the same `'a` on several references links them: the compiler picks one stretch they all cover.
- `'static` is a special, built-in lifetime: "valid for the whole run". String literals have it, and you can write it on your own references when they really point at such data.
- `let result;` declares a variable without a value yet; the compiler requires that it gets one before its first use.

## Lifetime elision: why you rarely write them

Most functions with references need no annotations, because the compiler applies three **elision rules** (elision means "leaving out"):

1. Each reference parameter gets its own lifetime.
2. If there is exactly one reference parameter, the result borrows from it.
3. If one of the parameters is `&self` or `&mut self` (a method), the result borrows from `self`.

```rust
fn first_word(s: &str) -> &str {          // rule 2: one input, so the result borrows from s
    s.split(' ').next().unwrap_or("")
}

struct Book { title: String }

impl Book {
    fn title_start(&self, n: usize) -> &str { // rule 3: the result borrows from self
        &self.title[..n]
    }
}

fn main() {
    println!("{}", first_word("hello world"));        // prints: hello
    let b = Book { title: String::from("Dune") };
    println!("{}", b.title_start(2));                  // prints: Du
}
```

If the rules don't settle where the result comes from, as in `longest` with its two inputs, the compiler stops with ``missing lifetime specifier`` and asks you to write the link. Rule 3 can also link the wrong things. Take a method with `&self` and another reference that returns part of that *other* reference: rule 3 links the result to `self`, so the compiler refuses the body with ``lifetime may not live long enough``. You fix it by writing an explicit `'a` on that parameter and on the result.

## References inside structs

A struct that holds a reference needs a lifetime parameter. It says: "a value of this struct may not outlive the data it borrows".

```rust
struct Highlight<'a> {
    text: &'a str, // borrows from somewhere else; the struct doesn't own it
    start: usize,
}

impl<'a> Highlight<'a> {
    fn word(&self) -> &'a str {
        let rest = &self.text[self.start..];
        rest.split(' ').next().unwrap_or("")
    }
}

fn main() {
    let article = String::from("rust is fast and safe");
    let h = Highlight { text: &article, start: 8 };
    println!("{}", h.word());                  // prints: fast
    // drop(article); println!("{}", h.word()); // the compiler refuses: h still borrows article
}
```

`impl<'a> Highlight<'a>` declares the lifetime for the block (the first `'a`) and then uses it to name the type (the second), just like `impl<T> Pair<T>`. `word` returns `&'a str`, linked to the original text rather than to `self`. Without that `'a`, rule 3 would link the result to `self`, and the word would die with `h`. With it, the word stays usable after `h` is gone, as long as `article` lives:

```rust
struct Highlight<'a> { text: &'a str, start: usize }

impl<'a> Highlight<'a> {
    fn word(&self) -> &'a str {
        self.text[self.start..].split(' ').next().unwrap_or("")
    }
}

fn main() {
    let article = String::from("rust is fast and safe");
    let kept;
    {
        let h = Highlight { text: &article, start: 8 };
        kept = h.word();
    }                       // h is gone here
    println!("{kept}");     // prints: fast (article is still alive)
}
```

In the first example, the commented line `drop(article)` would free `article` on the spot (`drop` gives a value's memory back now). Calling `drop(article)` *moves* `article` into `drop` (page 01), which then frees it; that's why the compiler's refusal, while `h` still borrows `article`, reads ``cannot move out of `article` because it is borrowed``.

Structs with references are useful for short-lived views, such as a parser walking over text it doesn't own. For data you want to keep, prefer owned fields (`String`, `Vec`); they need no lifetimes.

## Make your own or adapt the existing

You will write a function that needs an explicit lifetime, break it on purpose, and fix it.

1. **Create a project.** You open a terminal in any folder and run `cargo new lifetimes-lab`, then `cd lifetimes-lab`.
2. **Write the code without annotations.** You open `src/main.rs` (inside `lifetimes-lab`) and replace everything in it with:
   ```rust
   fn pick(first: &str, second: &str, use_first: bool) -> &str {
       if use_first { first } else { second }
   }

   fn main() {
       let a = String::from("apple");
       let b = String::from("banana");
       println!("{}", pick(&a, &b, false));
   }
   ```
3. **Run it.** You run `cargo run`. The compiler stops with ``error[E0106]: missing lifetime specifier``. It explains that the return type contains a borrowed value, but the signature doesn't say whether it is borrowed from `first` or `second`, and it suggests adding `'a`.
4. **Fix it.** You change the first line to `fn pick<'a>(first: &'a str, second: &'a str, use_first: bool) -> &'a str {` and run `cargo run` again.
5. **Check.** The program prints `banana`.
6. **See the check work.** You keep the fixed `pick` from step 4, and replace only `main`, so that `b` lives in an inner block and the result is used outside it:
   ```rust
   fn main() {
       let a = String::from("apple");
       let chosen;
       {
           let b = String::from("banana");
           chosen = pick(&a, &b, true);
       }
       println!("{chosen}");
   }
   ```
   You run `cargo run`. The compiler refuses with ``error[E0597]: `b` does not live long enough`` (the table below calls this error "borrowed value does not live long enough"), even though `use_first` is `true` and the answer is `a`. The signature promised only "from one of the two", so the compiler must assume the worst.

**Adapt.** The first two changes build on each other, starting from the code of step 6. The third starts again from the code of step 6.
- You replace the whole `pick` function with the version below. Now the result is linked to `first` only, and step 6's `main` compiles and prints `apple`. (`"none"` is a `'static` literal, which lives long enough for any `'a`. The compiler warns that `second` is unused; that is harmless here.) Use one lifetime name per group of references that the result may come from; inputs the result never comes from can get their own names, or none at all: rule 1 gives an unnamed `&str` its own lifetime anyway, so `second: &str` works as well as `second: &'b str`. A longer lifetime can always stand in for a shorter one, which is why the `'static` literal is accepted.
  ```rust
  fn pick<'a, 'b>(first: &'a str, second: &'b str, use_first: bool) -> &'a str {
      if use_first { first } else { "none" }
  }
  ```
- You keep that change and replace only the line inside the braces of `pick` with `if use_first { first } else { second }`. The compiler refuses with ``lifetime may not live long enough``: `second` has lifetime `'b`, which the signature never linked to the result.
- You make the function return an owned value instead: `fn pick(first: &str, second: &str, use_first: bool) -> String { if use_first { first.to_string() } else { second.to_string() } }`. No lifetimes are needed, at the cost of copying the text. Step 6's `main` now compiles and prints `apple`.

**Common problems.**
| Symptom | Cause | Fix |
|---|---|---|
| ``missing lifetime specifier`` | Your function returns a reference, and the elision rules can't tell which input it comes from. | Add `<'a>` and put `'a` on the input(s) the result may come from and on the result. |
| ``borrowed value does not live long enough`` | Your code uses a reference after the value it points to was dropped. | Move the `let` of the value named in the error (`b` in step 6) to an outer block, or use the result earlier, or return an owned value. |
| ``missing lifetime specifier`` on a struct field `&str` | Your struct holds a reference without a lifetime parameter. | Write `struct Name<'a> { field: &'a str }`, or store a `String` instead. |
| ``lifetime may not live long enough`` | Your function returns a reference whose lifetime the signature didn't link to the result. | Use the same lifetime name on that input and on the result. |
| ``cannot return reference to local variable`` | Your function returns a reference to something it created inside, like `fn f() -> &'static str { let s = String::from("x"); &s }`. | Return the owned value (`String`, `Vec`) instead; no lifetime can fix this. |

## One-minute review

- A lifetime is the stretch of code in which a reference is valid; the borrow checker tracks them all.
- Annotations (`'a`) don't change how long anything lives; they tell the compiler which borrows are linked.
- Same name = linked: `fn f<'a>(x: &'a str) -> &'a str` returns something valid as long as `x` is.
- Elision covers the common cases: one reference input, or `&self`.
- A struct holding a reference needs `<'a>` and can't outlive the data it borrows.
- `'static` means "for the whole run"; string literals have it.
- When lifetimes get hard, returning or storing owned data is a valid way out.

## Glossary

- **Lifetime:** the stretch of a program during which a reference is valid.
- **Lifetime parameter (`'a`):** a named lifetime declared in angle brackets, used to link references in a signature.
- **Lifetime annotation:** writing a lifetime name on a reference, as in `&'a str`.
- **Elision rules:** the three rules that let the compiler fill in lifetimes for you.
- **`'static`:** the lifetime of data that lives for the whole run, like string literals.
- **Borrow checker:** the part of the compiler that checks every reference against the lifetime of its value.
- **Owned data:** data a variable owns (`String`, `Vec`), which needs no lifetime annotations.
