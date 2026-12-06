# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

@AGENTS.md

The coding, testing, PR, and writing rules live in `AGENTS.md` (imported above) and in the nested `AGENTS.md` of each directory you touch. Read a directory's `AGENTS.md` before editing files in it. This file only adds commands and the big-picture architecture.

## Commands

Set up a fresh clone or worktree (Python env with proxy extras, Prisma client, dashboard `node_modules`):

```bash
make bootstrap
```

Tests run from the repo root. `--no-sync` skips the environment sync `uv run` would otherwise do first:

```bash
uv run --no-sync pytest tests/unit/path/to/test_file.py -q
uv run --no-sync pytest tests/unit/path/to/test_file.py::test_name -q
make test-unit-llms            # one of the CI shards, see `make help` for the rest
uv run --no-sync pytest tests/unit/test_assert_ci_coverage.py   # after adding a new tests/unit directory
```

Don't run all of `tests/unit` locally, CI shards it. `tests/unit/conftest.py` forces `LITELLM_LOCAL_MODEL_COST_MAP=True`, so unit tests read the bundled cost map.

Lint and format:

```bash
make format        # ruff format (line length 120)
make lint          # full CI-parity lint, including the merge-base delta gates
make check         # gates scoped to staged files or the diff vs the default branch, logs to .git
```

Rust (`litellm/rust`, a cargo workspace that builds the `litellm.rust_bridge._rust` extension through maturin):

```bash
make install-dev               # uv sync, crate files are in uv's cache-keys so it rebuilds _rust when they change
make lint-rust-clippy
cd litellm/rust && cargo fmt --all --check
cd litellm/rust && PYTHONPATH="$(echo ../../.venv/lib/python*/site-packages)" cargo nextest run --workspace --locked
make test-rust-extension       # release wheel + stubtest of _rust.pyi + tests/test_litellm_rust
```

The nextest line mirrors `test-rust.yml`, which puts the venv's site-packages on `PYTHONPATH` for the bridge tests. `litellm/rust/.cargo/config.toml` sets `SQLX_OFFLINE`, and `rust-toolchain.toml` pins the toolchain. On pull requests the Rust test job only runs with the `rust-tests` label.

Proxy and dashboard. The Makefile runs dashboard npm commands through `litellm/scripts/with_dashboard_node.sh`, which switches to the Node version in `.nvmrc` when the current one is below the `engines` floor.

```bash
uv run python litellm/proxy/proxy_cli.py --config litellm/proxy/dev_config.yaml
cd litellm/ui/litellm-dashboard && LENS_DEV_PROXY_URL=http://127.0.0.1:4000 NEXT_PUBLIC_USE_REWRITES=true \
  npm run dev -- --hostname 127.0.0.1 --port 3000      # then open http://127.0.0.1:3000/ui/login
cd litellm/ui/litellm-dashboard && npx vitest run src/path/to/File.test.tsx   # never the whole suite
cd litellm/ui/litellm-dashboard && npm run gen:api    # after changing any proxy route or model
```

A bare `npm run dev` leaves the dashboard stuck. The `/ui/*` rewrite and the API proxying in `next.config.mjs` only exist when `LENS_DEV_PROXY_URL` is set, so `/ui/login` is a 404 and the login call goes cross-origin to the proxy. Next.js dev also blocks its own scripts for any origin other than the host it binds, so open the dashboard on exactly that host. `--detailed_debug` makes the dashboard show a "Detailed debug logging is on" warning, so leave it off unless you are debugging. For local Postgres, the `db` service in `litellm/deploy/compose/docker-compose.yml` publishes no host port, so a proxy running on the host needs a compose override that maps `127.0.0.1:5432:5432`.

`AGENTS.md` gives the full QA proxy command (two workers, shared Redis) required for PR proof.

## Repository layout

Almost everything lives under `litellm/`, including things that are not the Python package proper: `litellm/rust` (Rust workspace), `litellm/ui/litellm-dashboard` (Next.js admin UI), `litellm/enterprise`, `litellm/proxy-extras` (Prisma migrations), and `litellm/packaging/litellm-proxy` (the last three are uv workspace members), `litellm/deploy` (Helm, compose, Terraform), and `litellm/scripts` (lint gates and CI helpers). Pytest's `norecursedirs` skips most of those directories.

Files that must stay in sync:

- `litellm/schema.prisma` is canonical. `litellm/proxy/schema.prisma` and `litellm/proxy-extras/litellm_proxy_extras/schema.prisma` must be byte-identical copies (`check-schema-sync.yml`). Migrations go in `litellm/proxy-extras/litellm_proxy_extras/migrations/`.
- `model_prices_and_context_window.json` at the root and `litellm/model_prices_and_context_window_backup.json` hold the same cost map, which is also where model capability flags live.

## Architecture

**SDK call path (Python side).** Public entry points like `litellm.completion` live in `litellm/main.py`, and newer endpoints have their own package (`responses/main.py`, `messages/dispatch.py`, `embeddings/dispatch.py`, and others). The provider is resolved by `litellm_core_utils/get_llm_provider_logic.py:get_llm_provider`, `utils.py:ProviderConfigManager` returns that provider's config, and providers built on the shared HTTP path go through `llms/custom_httpx/llm_http_handler.py:BaseLLMHTTPHandler`. Each provider under `litellm/llms/<provider>/<endpoint>/transformation.py` subclasses a base config in `llms/base_llm/<endpoint>/transformation.py` (for chat, `BaseConfig`) that maps requests, responses, streaming chunks, and errors to and from OpenAI or Anthropic shapes. Logging, cost, and callbacks flow through `litellm_core_utils/litellm_logging.py:Logging`. Callback and proxy hook integrations subclass `integrations/custom_logger.py:CustomLogger`.

**Rust core and the bridge.** Much execution has moved to Rust. `litellm/rust_bridge` decides per call whether Rust or Python serves it. `catalog.py` holds the routing rules, the detectors describe the request, and `dispatch.py` applies the decision, falling back to Python only before execution starts. Some routes have no Python path at all (for example Messages for `anthropic` and `azure_ai`), so the Python transformation there is a parity reference, not the live code. `rust_bridge/host/` is the only way Rust reaches Python-owned state. The `LITELLM_RUST` env var selects Rust paths inside the SDK, while `LITELLM_RUST_FIRST` is a separate startup switch that runs the Rust gateway in front of the Python proxy (`litellm/proxy/rust_forward/`). The `_rust.pyi` stub is hand-written and checked by stubtest.

**Router.** `litellm/router.py:Router` holds no routing logic. It builds a `RouterConfig` (`router_config.py`) and delegates every method to `RouterCore`, which is the Rust router (`router_rust/` over the `router-core` crate). Legacy members live in `router_deprecated.py`.

**Cost map.** `litellm_core_utils/model_cost_table.py` owns the live `litellm.model_cost` table and its version, and `get_model_cost_map.py` decides when to fetch while Rust does the fetching and validation. See `litellm/litellm_core_utils/AGENTS.md` before touching either.

**Proxy.** A FastAPI app in `litellm/proxy/proxy_server.py`, started by `proxy_cli.py`. Endpoints are split into `*_endpoints/` packages, auth is in `proxy/auth/`, and persistence uses Prisma against Postgres. Proxy code must never branch on whether Rust forwarding is in front of it.

## Test tiers

Pick the tier by what is on the other side of the call (`tests/AGENTS.md`):

- `tests/unit` is in-process with no network or subprocess, and mirrors `litellm/` path for path.
- `tests/integration` starts a proxy against a scripted upstream.
- `tests/e2e` calls real services with real credentials through its own harness (`tests/e2e/AGENTS.md`), and `tests/e2e_harness` tests that harness.
- `tests/test_litellm_rust` tests the Rust path end to end through the public Python API, and `tests/unit/rust_bridge` tests the bridge's Python half. Rust behavior is tested in the crate.
