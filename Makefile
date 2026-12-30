# Each exercise has its own Makefile in exNN/. This one builds and tests them
# all, and (in this repository only) builds the hub site for the nine modules.

EXERCISES	:= $(sort $(wildcard ex*))

all:		## build every exercise
			@for e in $(EXERCISES); do $(MAKE) -s -C $$e || exit 1; done

test:		## recorded runs under AddressSanitizer, LeakSanitizer and UBSan
			python3 tests/golden_run.py

clean:		## remove objects
			@for e in $(EXERCISES); do $(MAKE) -s -C $$e clean; done

fclean:		## remove objects and programs
			@for e in $(EXERCISES); do $(MAKE) -s -C $$e fclean; done
			rm -rf site

re:			fclean all

hub:		## collect the nine modules into the runner and docs pages
			node hub/collect.mjs

wasm:		## every exercise to WebAssembly for the runner's Run button (needs emsdk)
			node hub/wasm.mjs

web:		hub  ## the runner (web/dist)
			cd web && npm ci && npm run build

docs:		web  ## docs site in site/ (runner at /demo/)
			cd website && npm ci && npm run build
			rm -rf site && cp -r website/out site

docs-serve:	web  ## live-reload docs at http://localhost:3000
			cd website && npm ci && npm run dev

e2e:		docs  ## Playwright on the built site (SITE_URL=... for the live one)
			cd web && npx playwright test

help:		## list targets
			@grep -E '^[a-z0-9-]+:.*##' Makefile | sed 's/:.*##/\t/' | expand -t 14

.PHONY:		all test clean fclean re hub wasm web docs docs-serve e2e help
