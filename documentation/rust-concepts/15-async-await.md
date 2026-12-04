# 15 · Async and await: waiting without blocking

**Goal.** After this page, you can explain what a future is, what `.await` does, and why an async function does nothing until something polls it. You can run async code with the Tokio runtime, start tasks with `spawn`, and run things concurrently with `join!`. You can also tell when async helps and when plain threads are simpler.

## Prerequisites

- Page 14 (concurrency): threads, `spawn`, `join`, `Arc`, `Mutex`, `Send`.
- Page 09: closures, `move`.
- Page 07: traits; page 12: `Box`; page 06: `Result`, `?`.
- Rust installed (`cargo --version` prints a version), and internet for the first build of the lab, which downloads the `tokio` library.

## The big picture

A thread that waits for a network reply, a timer or a file does nothing while it waits, yet it still holds a whole thread. A web server with 10 000 slow clients would need 10 000 threads.

**Async** solves this differently. Think of a chef with ten dishes on the stove. The chef doesn't stand watching one pot until it boils. They stir one, check the oven, chop for another, and come back to each pot when the timer rings. One chef, many dishes, no idle waiting. In Rust:

- an `async fn` returns a **future**: a value that represents work that will finish later (a dish in progress);
- `.await` means "if this isn't ready, pause me here and let the chef do something else";
- a **runtime** (an executor, like Tokio) is the chef: it **polls** futures (asks "can you make progress?"), and parks the ones that are waiting until the event they wait for arrives.

```mermaid
sequenceDiagram
    autonumber
    participant R as runtime (Tokio)
    participant A as task A: fetch page 1
    participant B as task B: fetch page 2
    participant OS as operating system (network, timers)
    R->>A: poll: run until the first .await
    A->>OS: sends request 1, registers interest in the reply
    A-->>R: Pending (not ready, waiting on the reply)
    R->>B: poll: run until the first .await
    B->>OS: sends request 2, registers interest in the reply
    B-->>R: Pending
    OS-->>R: reply 1 has arrived: wake task A
    R->>A: poll again: A continues after its .await and finishes
    OS-->>R: reply 2 has arrived: wake task B
    R->>B: poll again: B finishes
```

**What the diagram shows.** This happens at run time. For simplicity the diagram uses one thread; Tokio normally runs one thread per processor core, and spreads tasks across them. In step 1, the runtime polls task A, which runs normally until it reaches an `.await` on something not ready yet. In steps 2 and 3, task A asks the operating system to send its request, and through Tokio asks to be told when the reply arrives (it "registers interest"); then it returns `Pending` ("not ready") to the runtime. In steps 4 to 6, the runtime uses the same thread for task B, which does the same. Now both requests are in flight, and no thread sits blocked. In step 7, the operating system reports that reply 1 arrived. Each time the runtime polls a task, it passes along a **waker** for that task; when task A registered its interest, it handed that waker to Tokio's network code (part of the runtime, called the **reactor**). Now the reactor calls the waker, which puts A back on the runtime's list of tasks to poll: it **wakes** A. While no task can make progress, the runtime thread sleeps inside an operating system call that returns as soon as any registered event happens. In step 8, the runtime polls A again; A resumes exactly after its `.await` and finishes. In steps 9 and 10, the operating system reports reply 2, and the runtime wakes and polls B the same way. Two waits overlapped on one thread.

## Futures are lazy

An `async fn` doesn't run when you call it. Calling it builds a future: a small state machine that the compiler generates from your function, with one state per `.await` point. Nothing happens until it is polled. Either you hand it to a runtime directly, or your async code awaits it. In the second case, the runtime only ever polls the outermost future; each time, that future polls the one it is awaiting, which polls the one *it* is awaiting, and so on down the chain.

This program shows what a runtime does at its simplest. It uses only the standard library (Rust 1.85 or newer, for `Waker::noop`), so you can run it in a fresh `cargo new` project without Tokio. `block_on` polls a future in a loop until it is ready. `poll` needs a `Pin<&mut F>`; `as_mut()` makes a fresh one from the pinned future for each poll, so the loop can poll again next time.

```rust
use std::future::Future;
use std::pin::pin;
use std::task::{Context, Poll, Waker};

// A tiny runtime: keep polling one future until it says Ready.
fn block_on<F: Future>(future: F) -> F::Output {
    let mut future = pin!(future);                 // a future must not move while it's polled
    let mut cx = Context::from_waker(Waker::noop()); // a waker that does nothing: we just poll again
    loop {
        if let Poll::Ready(value) = future.as_mut().poll(&mut cx) {
            return value;
        }
    }
}

async fn add(a: i32, b: i32) -> i32 {
    println!("adding");
    a + b
}

async fn double_sum() -> i32 {
    let x = add(1, 2).await;   // waits for add's future, then continues
    let y = add(3, 4).await;
    (x + y) * 2
}

fn main() {
    let future = double_sum(); // nothing printed yet: the future is lazy
    println!("future built");
    println!("{}", block_on(future)); // prints: adding, adding, then 20
}
```

This prints `future built`, then `adding` twice, then `20`. These futures never return `Pending` (nothing in them waits), so the outer future finishes on its first poll and the loop runs once; a future waiting on a timer or the network would return `Pending`, and the loop would poll again. **Pinning** (`pin!`) promises that the future stays at the same memory address while it is polled. If an async function keeps a reference to one of its own local variables across an `.await`, the variable and the reference both live inside the same state machine: the future points into itself. A future is an ordinary value that can be moved (returned, stored in a list), and moving it would leave that reference pointing at the old address; pinning is how the compiler rules that out. A real runtime does much more: it runs many futures, sleeps until a waker fires instead of looping, and provides async timers and network sockets.

## Tokio: the runtime most Rust code uses

The standard library defines `Future`, `async` and `.await`, but not a runtime. Most projects use **Tokio**. `#[tokio::main]` turns `async fn main` into a normal `main` that starts the runtime and runs your future on it.

```rust
use std::time::Duration;

#[tokio::main]
async fn main() {
    let a = tokio::spawn(async {           // a task: like a thread, but cheap and managed by Tokio
        tokio::time::sleep(Duration::from_millis(300)).await;
        "slow"
    });
    let b = tokio::spawn(async {
        tokio::time::sleep(Duration::from_millis(100)).await;
        "fast"
    });
    let (ra, rb) = (a.await.unwrap(), b.await.unwrap()); // join handles: wait for each result
    println!("{rb} then {ra}");             // prints: fast then slow, about 300 ms after start (not 400)
}
```

- `tokio::spawn` starts a **task**: an independent future that the runtime schedules, possibly on another of its threads. A spawned task starts running right away, so both sleeps run at the same time and the example takes 300 ms. If tasks only started when awaited, `a` would run its 300 ms first and `b` its 100 ms after, 400 ms in all. The `unwrap()` is there because awaiting a task's handle gives `Err` if that task panicked. When `main` returns, the runtime shuts down and drops any tasks still running. Like `thread::spawn`, its future must own the outside variables it uses (`async move`; the example needs no `move` because it uses none), and it must be `Send`, safe to move to another thread (page 14). `#[tokio::main]` runs `main` itself as a task.
- `tokio::join!(f1, f2)` runs several futures concurrently *within the current task* and waits for all of them. Concurrently, not in parallel: they take turns on one thread, overlapping their waits. Use `join!` for a fixed handful of futures whose results you need right here; use `spawn` for work that should run independently, or in parallel on other threads. `tokio::select!` waits for whichever finishes first, and drops (cancels) the others: they simply stop at their current `.await`, and any work they had already started (a request already sent) is not undone.
- `tokio::time::sleep(...).await` pauses only this task. `std::thread::sleep` inside async code would freeze the whole runtime thread, and every task on it: never block inside async code.

## When to use async

| Use async when… | Prefer threads (page 14) when… |
|---|---|
| the program mostly *waits*: network servers, many connections, many timers | the program mostly *computes*: number crunching, image processing |
| you need thousands of concurrent waits | you need a handful of parallel workers |
| your libraries are async (web frameworks, database drivers) | the code and its libraries are synchronous and simple |

CPU-heavy work inside async code blocks the runtime thread; Tokio's `spawn_blocking` moves it to a separate thread pool: `let sum = tokio::task::spawn_blocking(|| heavy_sum()).await.unwrap();`.

## Make your own or adapt the existing

You will run three simulated downloads concurrently and measure the time.

1. **Create a project.** You open a terminal in any folder and run `cargo new async-lab`, then `cd async-lab`.
2. **Add Tokio.** You run `cargo add tokio --features full`. Cargo writes `tokio` into `Cargo.toml`; the next build downloads it from crates.io. (`cargo add` needs Cargo 1.62 or newer; `cargo --version` shows yours, and `rustup update` updates it.)
3. **Write the code.** You open `src/main.rs` (inside `async-lab`) and replace everything in it with:
   ```rust
   use std::time::{Duration, Instant};

   async fn download(name: &str, millis: u64) -> String {
       tokio::time::sleep(Duration::from_millis(millis)).await; // stands in for a network wait
       format!("{name} ({millis} ms)")
   }

   #[tokio::main]
   async fn main() {
       let start = Instant::now();
       let (a, b, c) = tokio::join!(
           download("page", 200),
           download("image", 500),
           download("style", 300),
       );
       println!("{a}, {b}, {c}");
       println!("took about {} ms", start.elapsed().as_millis() / 100 * 100);
   }
   ```
   `Instant::now()` reads the clock; `elapsed()` says how much time passed. The last line rounds down to hundreds of milliseconds.
4. **Run it.** You run `cargo run`. The first build takes a while: Cargo compiles Tokio.
5. **Check.** The program prints `page (200 ms), image (500 ms), style (300 ms)`, then `took about 500 ms`: the waits overlapped. Run one after another, they would take 1000 ms.

**Adapt.** Each change starts from the code of step 3.
- You replace the `let (a, b, c) = tokio::join!(...);` statement with three lines: `let a = download("page", 200).await;`, `let b = download("image", 500).await;`, `let c = download("style", 300).await;`. It now prints `took about 1000 ms`: each `.await` waits before the next download starts.
- You replace `tokio::time::sleep(...).await` with `std::thread::sleep(Duration::from_millis(millis));`. Even with `join!`, it prints `took about 1000 ms`: `join!` keeps all three futures in one task, on one thread, and a blocking sleep holds that thread, so the other futures can't make progress. (`download` stays `async`; the compiler accepts the change.)
- You add the statement `download("lazy", 100);` (no `let`, no `.await`) as the first line of `main`, keeping the rest. The compiler warns ``unused implementer of `Future` that must be used``, with the note ``futures do nothing unless you `.await` or poll them``, and the program runs exactly as before: the lazy download never happens.

**Common problems.**
| Symptom | Cause | Fix |
|---|---|---|
| ``unused implementer of `Future` that must be used`` | Your code calls an `async fn` but never awaits its future. | Add `.await`, or pass the future to `join!` / `spawn`. |
| ``main function is not allowed to be `async` `` | Your `main` is `async` without a runtime. | Add `#[tokio::main]` above it (and `tokio` to `Cargo.toml`). |
| ``future cannot be sent between threads safely`` from `tokio::spawn` | Your task holds something that isn't `Send` (like an `Rc`, or the guard of a `std::sync::Mutex`) across an `.await`. | Use `Arc`; end the guard before the `.await` by locking inside its own block, `{ let mut g = m.lock().unwrap(); *g += 1; }`, then await; or use `tokio::sync::Mutex`, whose `lock().await` waits without blocking the thread and whose guard may be held across an `.await`. |
| ``await is only allowed inside async functions and blocks`` | Your code uses `.await` in a normal function. | Make that function `async`, or wrap the code in `async { … }`. |
| Everything is slow or frozen | Your async code calls a blocking function (`std::thread::sleep`, heavy computing, blocking file or network calls). | Use the async version, or `tokio::task::spawn_blocking`. |

## One-minute review

- An `async fn` returns a future; nothing runs until it is polled.
- `.await` pauses the current async function until the awaited future is ready, letting the runtime run other work meanwhile.
- A runtime (Tokio) polls futures, sleeps when nothing is ready, and wakes tasks when their event arrives.
- `tokio::spawn` starts an independent task; `join!` runs several futures concurrently and waits for all.
- Never block inside async code; use async sleeps and I/O, or `spawn_blocking`.
- Async shines for many concurrent *waits*; threads for parallel *computation*.

## Glossary

- **Async function (`async fn`):** a function whose call returns a future instead of running immediately.
- **Future:** a value representing work that finishes later; it implements the `Future` trait.
- **`.await`:** waits for a future inside async code, letting other work run meanwhile.
- **Poll:** a runtime asking a future to make progress; the future answers `Ready(value)` or `Pending`.
- **Runtime / executor:** the library that polls futures and schedules tasks; Tokio is the common one.
- **Task:** an independent future scheduled by the runtime, started with `tokio::spawn`.
- **Waker:** a handle the runtime creates for each task and passes along with every poll; whoever sees the awaited event happen (usually the runtime's reactor) calls it to say "poll this task again".
- **Reactor:** the part of the runtime that waits for operating system events (network, timers) and calls the matching wakers.
- **Pinning (`pin!`, `Pin`):** a promise that a value won't move in memory, needed by futures that refer to themselves.
- **Blocking:** holding a thread while waiting, so nothing else can run on it.
- **`join!` / `select!`:** wait for all of several futures / for the first to finish.
