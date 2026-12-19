#!/usr/bin/env bash
# Runs every exercise against its recorded cases, built with AddressSanitizer,
# LeakSanitizer and UndefinedBehaviorSanitizer.
#
#   tests/run.sh               all exercises
#   tests/run.sh ex01 ex02     some exercises
#   tests/run.sh --update ...  re-record the expected output (review the diff!)
#   CXX=clang++ tests/run.sh   another compiler
#
# A case is a folder tests/cases/<ex>/<case>/ with:
#   args      optional, one argument per line
#   stdin     optional, fed to the program
#   files/    optional, copied into the empty working directory first
#   filter    optional, sed script applied to stdout before comparing
#             (timestamps, random choices); addresses (0x + 6 or more hex
#             digits) always become 0xADDRESS
#   stdout    expected standard output (after filter); stdout.<compiler>
#             (e.g. stdout.clang++) where that compiler legitimately differs
#   status    expected exit code (default 0)
#   produces/ optional, files the program must have written (compared)
# Anything on stderr that is not in stderr.expected fails the case, so every
# sanitizer report fails the run.
set -u
cd "$(dirname "$0")/.."
root=$PWD
update=0
[ "${1:-}" = "--update" ] && { update=1; shift; }
only=" $* "

FLAGS="-Wall -Wextra -Werror -std=c++98 -g -fsanitize=address,undefined -fno-omit-frame-pointer -fno-sanitize-recover=all"
export ASAN_OPTIONS=detect_leaks=1:halt_on_error=1 UBSAN_OPTIONS=print_stacktrace=1:halt_on_error=1
# Unspecified behaviour (argument evaluation order) can differ between
# compilers: a case may hold stdout.<compiler> (e.g. stdout.clang++).
cxx=$(basename "${CXX:-c++}")
pass=0 fail=0
red() { printf '\033[31m%s\033[0m\n' "$*"; }

for exdir in ex*/; do
	ex=${exdir%/}
	[ "$only" != "  " ] && [[ "$only" != *" $ex "* ]] && continue
	name=$(sed -n 's/^NAME[[:space:]]*:\{0,1\}=[[:space:]]*//p' "$ex/Makefile" | head -1)
	make -s -C "$ex" fclean >/dev/null 2>&1
	if ! make -s -C "$ex" CC="${CXX:-c++}" CFLAGS="$FLAGS" >/tmp/build.$$ 2>&1; then
		red "FAIL  $ex: build"; sed 's/^/      /' /tmp/build.$$ | head -20; fail=$((fail + 1)); continue
	fi
	bin="$root/$ex/$name"
	for case in tests/cases/"$ex"/*/; do
		[ -d "$case" ] || continue
		c=${case%/}; label="$ex/$(basename "$c")"
		work=$(mktemp -d)
		[ -d "$c/files" ] && cp -R "$c/files/." "$work/"
		args=()
		[ -f "$c/args" ] && mapfile -t args < "$c/args"
		in=/dev/null; [ -f "$c/stdin" ] && in="$root/$c/stdin"
		(cd "$work" && timeout 10 "$bin" "${args[@]}" < "$in" > "$work/.stdout" 2> "$work/.stderr"); status=$?
		# heap and stack addresses change from run to run
		sed -i -E 's/0x[0-9a-fA-F]{6,}/0xADDRESS/g' "$work/.stdout"
		[ -f "$c/filter" ] && sed -i -f "$c/filter" "$work/.stdout"
		if [ $update = 1 ] && ! grep -qE "Sanitizer|runtime error:" "$work/.stderr"; then
			if [ "$cxx" = c++ ] || [ "$cxx" = g++ ] || [ ! -f "$c/stdout" ]; then cp "$work/.stdout" "$c/stdout"
			elif ! cmp -s "$work/.stdout" "$c/stdout"; then cp "$work/.stdout" "$c/stdout.$cxx"; fi
			if [ -s "$work/.stderr" ]; then cp "$work/.stderr" "$c/stderr.expected"; else rm -f "$c/stderr.expected"; fi
			if [ $status != 0 ]; then echo $status > "$c/status"; else rm -f "$c/status"; fi
			if [ -d "$c/produces" ]; then for f in "$c/produces"/*; do cp "$work/$(basename "$f")" "$f"; done; fi
		fi
		want_status=0; [ -f "$c/status" ] && want_status=$(cat "$c/status")
		want_err=/dev/null; [ -f "$c/stderr.expected" ] && want_err="$c/stderr.expected"
		want_out="$c/stdout"; [ -f "$c/stdout.$cxx" ] && want_out="$c/stdout.$cxx"
		ok=1 why=""
		diff -q "$want_out" "$work/.stdout" >/dev/null || { ok=0; why="stdout differs"; }
		diff -q "$want_err" "$work/.stderr" >/dev/null || { ok=0; why="$why stderr: $(head -c 300 "$work/.stderr")"; }
		[ "$status" = "$want_status" ] || { ok=0; why="$why exit $status, want $want_status"; }
		if [ -d "$c/produces" ]; then
			for f in "$c/produces"/*; do cmp -s "$f" "$work/$(basename "$f")" || { ok=0; why="$why $(basename "$f") differs"; }; done
		fi
		if [ $ok = 1 ]; then pass=$((pass + 1)); echo "ok    $label"
		else
			fail=$((fail + 1)); red "FAIL  $label:$why"
			diff "$want_out" "$work/.stdout" | head -10 | sed 's/^/      /'
		fi
		rm -rf "$work"
	done
	make -s -C "$ex" fclean >/dev/null 2>&1
done
rm -f /tmp/build.$$
echo "$pass passed, $fail failed"
[ $fail = 0 ]
