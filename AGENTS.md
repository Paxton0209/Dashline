# Dashline

If available locally, read `~/work/agent-handbook/Dashline/AGENTS.md` first. The site is static. Serve the root with `python3 -m http.server 20864 --bind 127.0.0.1`. In another terminal at the root, run `npm ci --prefix tests`, install the three Playwright browsers as described in `tests/README.md`, then run `DASHLINE_URL=http://127.0.0.1:20864 npm test --prefix tests`.

Count finished icons separately from reusable parts using `tests/inspector-relations.cjs`. GitHub Pages serves the root of `main` after approved changes land. There is no separate deploy command.
