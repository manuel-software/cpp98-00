# C++98 module 00: Namespaces, classes, I/O streams

First steps in C++: std::string, streams, classes with private members and static counters. Part of [cpp98](https://mlrcbsousa.github.io/cpp98-00/), a personal learning project of nine modules of small C++98 programs.

- Docs for this module: https://mlrcbsousa.github.io/cpp98-00/module-00/
- Runner (source, recorded runs, and the real programs in WebAssembly with your own input): https://mlrcbsousa.github.io/cpp98-00/demo/#00

This repository also hosts the hub for all nine modules: the [docs](https://mlrcbsousa.github.io/cpp98-00/) and the [runner](https://mlrcbsousa.github.io/cpp98-00/demo/) (`make docs`, see [development](https://mlrcbsousa.github.io/cpp98-00/development/)).

## Exercises

| Folder | Exercise | What it does |
| --- | --- | --- |
| [`ex00`](ex00/) | Megaphone | Upper-cases every argument and prints them as one line. std::toupper over std::string, and a fixed message with no arguments. |
| [`ex01`](ex01/) | Phone book | An interactive phone book of at most 8 contacts (the oldest is replaced) with ADD, SEARCH and EXIT. Columns are 10 characters wide, longer values end in a dot. |
| [`ex02`](ex02/) | Bank accounts | Rebuilds Account.cpp from a header, a test and a log file: static members count accounts, deposits and withdrawals, and every action prints a timestamped line. |

## Build and test

```bash
make            # builds every exercise in its folder (or: make -C ex00)
make test       # recorded runs, built with AddressSanitizer, LeakSanitizer and UBSan
make help       # all targets
```

Each exercise compiles with `-Wall -Wextra -Werror -std=c++98` and no external libraries. `tests/run.sh` builds each one with sanitizers and compares its output, error output, exit code and written files with the cases in `tests/cases/`; see [testing](https://mlrcbsousa.github.io/cpp98-00/testing/). CI runs it with g++ and clang++.

## AI usage

An AI assistant helped write the docs, the test harness and recorded cases, and the browser runner; the exercise code is my own.
