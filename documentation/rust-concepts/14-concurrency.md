# 14 · Concurrency: threads, `Arc`, `Mutex` and channels

**Goal.** After this page, you can run work on several threads and wait for them. You can share data between threads safely with `Arc<Mutex<T>>`, or pass messages with a channel. You can also explain what `Send` and `Sync` mean, and why Rust calls this "fearless concurrency".

## Prerequisites

- Page 09: closures, and `move` closures that own what they capture.
- Page 12: `Rc` (shared ownership, one thread only), `RefCell` (borrow rules checked at run time), guards.
- Page 06: `Result`, `unwrap`.
- Rust installed (`cargo --version` prints a version).
- A **data race** is two threads touching the same memory at the same time, at least one of them writing; the result depends on luck.

## The big picture

A **thread** is a separate line of execution inside your program. Several threads run at the same time, on different processor cores when the machine has them. Think of cooks in one kitchen. Each cook works independently. If two cooks grab the same bowl at once, the soup is ruined. Rust's rules make sure every shared bowl either can't be changed, or has a key (a **lock**) that only one cook can hold at a time. The compiler refuses programs where a cook could touch a bowl without the key.

```mermaid
sequenceDiagram
    autonumber
    participant M as main thread
    participant T1 as worker thread 1
    participant T2 as worker thread 2
    participant D as Arc<Mutex<u32>> counter
    M->>D: creates the counter, wrapped in Arc and Mutex
    M->>T1: spawns, moving in its own Arc clone
    M->>T2: spawns, moving in its own Arc clone
    T1->>D: lock(): gets the key and starts adding 1
    T2->>D: lock() at the same moment: waits, because T1 holds the key
    T1->>D: finishes, drops the guard: the key is free
    T2->>D: gets the key, adds 1, drops the guard
    M->>T1: join(): waits until worker 1 finishes
    M->>T2: join(): waits until worker 2 finishes
    M->>D: lock() and read: 2
```

**What the diagram shows.** This happens at run time. In step 1, the main thread creates a counter, starting at 0, inside a `Mutex` (the lock) inside an `Arc` (shared ownership across threads). In steps 2 and 3, the main thread starts two workers with `thread::spawn`; each worker gets its own `Arc` handle, moved into its closure. In step 4, worker 1 calls `lock()`, which hands it the key as a **guard**, and starts adding 1. In step 5, worker 2 calls `lock()` while worker 1 still holds the key, so worker 2 waits. In step 6, worker 1 finishes and drops its guard, which gives the key back. In step 7, worker 2 gets the key and adds 1. In steps 8 and 9, the main thread calls `join()` on each worker, which waits until that worker has finished (if a worker already finished, `join()` returns at once). In step 10, the main thread reads 2. Which worker gets the key first can change from run to run; the result can't, because only the key holder may change the number. On a machine with one core, the threads take turns on it, and the result is the same.

## Spawning threads

`std::thread::spawn` takes a closure, runs it on a new thread, and returns a **handle**. `handle.join()` waits for the thread and returns what the closure returned (inside a `Result`, which is `Err` if the thread panicked).

```rust
use std::thread;

fn main() {
    let words = vec!["alpha", "beta", "gamma"];
    let handle = thread::spawn(move || {   // move: the thread takes ownership of words
        words.iter().map(|w| w.len()).sum::<usize>()
    });
    let total = handle.join().unwrap();    // waits, then takes the closure's result
    println!("{total}");                   // prints: 14
}
```

The closure needs `move`. The new thread might outlive the function that started it, so it may not borrow that function's variables; it must own what it uses. (When `main` ends, the whole program ends, and threads still running are stopped mid-work; that's why you `join` them.) Without `move`, the compiler refuses with ``closure may outlive the current function, but it borrows `words` ``.

If you need threads that borrow local data, `thread::scope` guarantees that every thread ends before the scope does, so borrowing is allowed. Its closure receives `s`, a handle to the scope, and `s.spawn` starts a thread inside it. The scope itself waits for all its threads at the end; the example calls `join()` only to collect their results:

```rust
use std::thread;

fn main() {
    let numbers = vec![1, 2, 3, 4, 5, 6];
    let (left, right) = numbers.split_at(3);    // two slices of the same Vec
    let (a, b) = thread::scope(|s| {
        let h1 = s.spawn(|| left.iter().sum::<i32>());  // borrows left, no move needed; ::<i32> names the sum's type
        let h2 = s.spawn(|| right.iter().sum::<i32>());
        (h1.join().unwrap(), h2.join().unwrap())
    });                                          // both threads have ended here
    println!("{a} + {b} = {}", a + b);           // prints: 6 + 15 = 21
}
```

## Sharing data: `Arc<Mutex<T>>`

To let several threads **change** one value, you need two things:

- `Arc<T>` ("atomically reference counted"): like `Rc` (page 12), several owners, but its count is updated with **atomic** operations, which the processor guarantees no other thread can ever see half-done, so it is safe across threads. (Inside `thread::scope`, plain `&Mutex<T>` references are enough; `Arc` is for threads that may outlive the current function.)
- `Mutex<T>` ("mutual exclusion"): like `RefCell`, it allows changes through a shared handle, but instead of panicking on a conflict, `lock()` **waits** until the other thread is done. `lock()` returns a `Result`; it is `Err` only if a thread panicked while holding the lock ("poisoned": the data may be half-updated). `unwrap()` is the usual choice: it turns that rare case into a panic in this thread too, rather than working with suspect data.

```rust
use std::sync::{Arc, Mutex};
use std::thread;

fn main() {
    let counter = Arc::new(Mutex::new(0));
    let mut handles = Vec::new();
    for _ in 0..10 {
        let counter = Arc::clone(&counter);       // one handle per thread; reusing the name hides the outer one (shadowing)
        handles.push(thread::spawn(move || {
            for _ in 0..1000 {
                *counter.lock().unwrap() += 1;    // see below
            }
        }));
    }
    for h in handles {
        h.join().unwrap();
    }
    println!("{}", *counter.lock().unwrap());     // prints: 10000, every time
}
```

In `*counter.lock().unwrap() += 1`, the guard that `lock()` returns is a **temporary**: a value the code never stores in a variable. Rust drops temporaries at the end of the statement, the `;`, so the lock is released right there. The `*` follows the guard to the number inside. (Inside `thread::scope`, you could share a plain `&Mutex<u32>` instead of an `Arc`.)

For data that many threads read and few write, `RwLock<T>` allows many readers *or* one writer at a time (`read()` and `write()` instead of `lock()`; both return a guard inside a `Result`, like `lock()`). For a single number, the atomic types skip the lock entirely: with `use std::sync::atomic::{AtomicU64, Ordering};`, a shared `AtomicU64::new(0)` is increased with `counter.fetch_add(1, Ordering::Relaxed)`. (`Ordering` controls how this operation is ordered relative to other memory operations; `Relaxed`, the weakest, is enough for a plain counter.)

## Passing messages: channels

Instead of sharing a value, threads can send each other values through a **channel**: a queue with a sending end and a receiving end. Ownership of each message moves from the sender to the receiver, so nothing is shared.

```rust
use std::sync::mpsc;   // multiple producer, single consumer
use std::thread;

fn main() {
    let (tx, rx) = mpsc::channel();         // tx: transmitter (sender), rx: receiver; the channel owns the queue
    for id in 0..3 {
        let tx = tx.clone();                // each worker gets its own sender
        thread::spawn(move || {
            tx.send(id * 10).unwrap();      // the value moves into the channel
        });
    }
    drop(tx);                               // drop the original sender, so the channel can close
    let mut got: Vec<i32> = rx.iter().collect(); // waits for messages until every sender is gone
    got.sort();
    println!("{got:?}");                    // prints: [0, 10, 20]
}
```

`rx.iter()` (or `for msg in rx`, which is the same) ends when every sender has been dropped. Each worker's `tx` drops automatically when its closure finishes; `main` drops its own `tx` by hand, otherwise the loop would wait forever for a message that never comes. A channel has one receiver ("single consumer"): `rx` can't be cloned, so only one thread takes messages out (any one thread: `rx` can be moved into a worker). `tx.send` returns `Err` only if the receiver is gone. The channel example doesn't `join` its workers: the receiving loop already waits until every sender, and so every worker, is done.

## `Send` and `Sync`: how the compiler knows

Two marker traits (traits with no methods; they only label types) carry the whole safety story:

- **`Send`**: a value of this type may be *moved* to another thread. Almost everything is `Send`; the exceptions are mostly `Rc`, raw pointers, and types that contain them. `Rc` is not `Send`: cloning and dropping an `Rc` update its shared count, so if one clone moved to another thread while another stayed behind, two threads could update the count at once.
- **`Sync`**: a reference `&T` to a value of type `T` may be *shared* between threads. `Mutex<T>` is `Sync` whenever `T` is `Send`: the lock lets only one thread at a time reach the `T`, so the `T` itself never has to be shared. `RefCell<T>` and `Cell<T>` are `Send` but not `Sync`: moving one to another thread is fine, sharing one isn't, because their checks aren't thread-safe. `Arc<T>` is `Send` and `Sync` when `T` is both; its count drops when each handle drops, and the value is freed when it reaches 0.

The standard library attaches these labels to its own types, and the compiler works them out automatically for yours: a struct is `Send` when all its fields are, and a closure is `Send` when everything it captures is. `thread::spawn` requires its closure to be `Send`. So passing an `Rc` into a thread fails at build time with ``Rc<…> cannot be sent between threads safely``. That is "fearless concurrency": the compiler rejects data races before the program ever runs. It can't prevent every concurrency bug, though: a **deadlock** still compiles. Thread 1 locks `a` then waits for `b`, while thread 2 locks `b` then waits for `a`: each waits for the other forever. Taking locks in the same order everywhere (always `a` before `b`) prevents it.

## Make your own or adapt the existing

You will count words in several texts on several threads, and combine the results.

1. **Create a project.** You open a terminal in any folder and run `cargo new threads-lab`, then `cd threads-lab`.
2. **Write the code.** You open `src/main.rs` (inside `threads-lab`) and replace everything in it with:
   ```rust
   use std::collections::HashMap;
   use std::sync::{Arc, Mutex};
   use std::thread;

   fn main() {
       let texts = vec![
           String::from("the cat and the dog"),
           String::from("the bird"),
           String::from("a cat"),
       ];
       let counts: Arc<Mutex<HashMap<String, u32>>> = Arc::new(Mutex::new(HashMap::new()));

       let mut handles = Vec::new();
       for text in texts {                          // each String moves into one thread
           let counts = Arc::clone(&counts);
           handles.push(thread::spawn(move || {
               for word in text.split_whitespace() {
                   let mut map = counts.lock().unwrap();
                   *map.entry(word.to_string()).or_insert(0) += 1;
               }                                    // the guard `map` drops here: unlocked
           }));
       }
       for h in handles {
           h.join().unwrap();
       }

       let map = counts.lock().unwrap();
       let mut pairs: Vec<_> = map.iter().collect();
       pairs.sort();
       println!("{pairs:?}");
   }
   ```
   `entry(...).or_insert(0)` finds a word's counter or creates it at 0 (page 09).
3. **Run it.** You run `cargo run`.
4. **Check.** The program prints `[("a", 1), ("and", 1), ("bird", 1), ("cat", 2), ("dog", 1), ("the", 3)]`. You run it several times: the threads may finish in a different order each time (invisible here, because the result is sorted), but the printed line is always the same.
5. **See the compiler stop a race.** You change the `use` line to `use std::sync::Mutex;` (keeping `Mutex`), add a line `use std::rc::Rc;`, and replace all the remaining `Arc`s with `Rc` (`Arc<...>` → `Rc<...>`, `Arc::new` → `Rc::new`, `Arc::clone` → `Rc::clone`). You run `cargo run`. The compiler refuses with a long error whose first line contains ``cannot be sent between threads safely`` and names `Rc<Mutex<HashMap<String, u32>>>`. You undo the change.

**Adapt.** Each change starts from the code of step 2.
- You make each thread count into its own local `HashMap`, return it from the closure, and merge the maps in `main` after `join()`. No `Arc` or `Mutex` is needed at all: the threads share nothing. This is often the fastest design. The whole file becomes the code below, and it prints the same line.
   ```rust
   use std::collections::HashMap;
   use std::thread;

   fn main() {
       let texts = vec![
           String::from("the cat and the dog"),
           String::from("the bird"),
           String::from("a cat"),
       ];

       let mut handles = Vec::new();
       for text in texts {
           handles.push(thread::spawn(move || {
               let mut local: HashMap<String, u32> = HashMap::new(); // this thread's own map
               for word in text.split_whitespace() {
                   *local.entry(word.to_string()).or_insert(0) += 1;
               }
               local                                                // returned through join()
           }));
       }

       let mut total: HashMap<String, u32> = HashMap::new();
       for h in handles {
           let local = h.join().unwrap();
           for (w, n) in local {
               *total.entry(w).or_insert(0) += n;
           }
       }

       let mut pairs: Vec<_> = total.iter().collect();
       pairs.sort();
       println!("{pairs:?}");
   }
   ```
- You rewrite it with a channel: each thread sends `(word, 1)` pairs, and `main` adds them up. The whole file becomes the code below, and it prints the same line. Each word is sent as an owned `String`, because the `text` it is borrowed from dies with its thread.
   ```rust
   use std::collections::HashMap;
   use std::sync::mpsc;
   use std::thread;

   fn main() {
       let texts = vec![
           String::from("the cat and the dog"),
           String::from("the bird"),
           String::from("a cat"),
       ];

       let (tx, rx) = mpsc::channel::<(String, u32)>();
       for text in texts {
           let tx = tx.clone();
           thread::spawn(move || {
               for word in text.split_whitespace() {
                   tx.send((word.to_string(), 1)).unwrap(); // an owned String: text dies with this thread
               }
           });                                              // this thread's tx is dropped when it ends
       }
       drop(tx);                                            // main's own sender

       let mut total: HashMap<String, u32> = HashMap::new();
       for (w, n) in rx {                                   // same as rx.iter(): stops when all senders are gone
           *total.entry(w).or_insert(0) += n;
       }

       let mut pairs: Vec<_> = total.iter().collect();
       pairs.sort();
       println!("{pairs:?}");
   }
   ```
- You add `std::thread::sleep(std::time::Duration::from_millis(10));` as the first line inside `for word in text.split_whitespace() {`, before `lock()`. The threads now take turns word by word, in an order that can change between runs (add `println!("{word}");` after the lock to watch it), and the result still stays the same: the lock keeps every update whole.

**Common problems.**
| Symptom | Cause | Fix |
|---|---|---|
| ``closure may outlive the current function, but it borrows `x` `` | Your `thread::spawn` closure borrows a local variable. | Write `move`, cloning an `Arc` first if other threads need it too; or use `thread::scope`. |
| ``cannot be sent between threads safely`` / ``cannot be shared between threads safely`` | Your thread uses an `Rc` (not `Send`), or shares a `RefCell` or `Cell` (not `Sync`). | Use `Arc`, `Mutex`/`RwLock`, or atomics. |
| ``use of moved value`` for an `Arc` inside a loop | Your loop moves the same `Arc` into every thread. | Make a new `let x = Arc::clone(&x);` inside the loop, before `spawn`. |
| The program hangs forever | Two threads wait for each other's lock (deadlock), or a receiver waits for a sender that never drops. | Take locks in the same order everywhere; keep guards short; drop unused senders. |
| Results missing at the end, or a worker's output never printed | `main` read the results, or ended, before the threads finished. | `join()` every handle before reading results. |

## One-minute review

- `thread::spawn(move || ...)` starts a thread; `join()` waits for it and returns its result.
- `thread::scope` lets threads borrow local data, because they all end inside the scope.
- `Arc<T>` shares ownership across threads; `Mutex<T>` lets one thread at a time change the value (`lock()` waits).
- Channels (`mpsc::channel`) move values between threads instead of sharing them.
- `Send` = may move to another thread; `Sync` = may be shared by reference. The compiler checks both.
- Data races don't compile; deadlocks still can happen.
- Sharing nothing (local results, merged after `join`) is often the simplest and fastest design.

## Glossary

- **Thread:** a separate line of execution inside a program, running at the same time as others.
- **Data race:** two threads touching the same memory at once, at least one writing.
- **`spawn` / `join`:** start a thread / wait for it to finish.
- **`Arc<T>`:** an atomically reference-counted pointer; shared ownership that works across threads.
- **Atomic operation:** an operation the processor guarantees no other thread can ever see half-done.
- **`Mutex<T>`:** a lock that lets one thread at a time access the value inside.
- **Guard:** the value `lock()` returns; the lock is held until the guard drops.
- **Poisoned lock:** a `Mutex` whose holder panicked; `lock()` then returns `Err`.
- **Channel:** a queue between threads, with a sender (`tx`) and a receiver (`rx`).
- **`Send` / `Sync`:** marker traits for "may be moved to another thread" / "may be shared between threads by reference".
- **Deadlock:** two or more threads waiting for each other forever.
