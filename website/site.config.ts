// Per-repo settings. Everything else in website/ is the shared docs template
// (templates/docs-fumadocs in the pipeline repo); keep repo-specific values here.
export const site = {
  name: "cpp98",
  repo: "mlrcbsousa/CPP-Module-00",
  branch: "main",
  // label shown as ~/<path> in the header, lowercase like the design system
  path: "cpp98",
  description: "Thirty-five C++98 exercises in nine modules, from classes and references to inheritance, casts, templates and the STL, each tested under AddressSanitizer, with a runner that replays the real programs.",
  // GitHub Pages project path; overridden by DOCS_BASE_PATH (empty for a custom domain)
  basePath: process.env.DOCS_BASE_PATH ?? "/CPP-Module-00",
  // the browser demo lives at <basePath>/demo/ (web/dist copied in by scripts/sync.mjs)
  demo: true,
  portfolio: "https://manuel.software/projects/cpp98",
  // public URL of the site (for absolute link-preview URLs); no trailing slash
  url: process.env.SITE_URL ?? "https://mlrcbsousa.github.io/CPP-Module-00",
  // 1200×630 link-preview card, rendered by web/scripts/og.mjs into docs/assets/
  ogImage: "assets/og.jpg",
  ogAlt: "C++ exercise runner: source code next to a terminal replaying a recorded run",
};
