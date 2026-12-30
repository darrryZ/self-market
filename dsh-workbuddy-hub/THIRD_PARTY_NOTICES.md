# Third-party notices

`dsh-workbuddy-hub` is MIT-licensed. It bundles and builds on the following
MIT-licensed work:

## workbuddy2api-hub (bundled under `python/`)

- Source: https://github.com/BigManUree/workbuddy2api-hub (local checkout used
  for the bundle is `workbuddy2api-hub` in this workspace)
- License: MIT (see `LICENSE`, copied verbatim from that project)
- Copyright (c) 2026 BigManUree and fork contributors
- What is bundled: the Python gateway modules listed in
  `python/BUNDLED.json`, plus `pricing/pricing.json`. The plugin starts this
  gateway on loopback and talks to its OpenAI-compatible `/v1` endpoint.
- No accounts, usage logs, credentials, or the project's dashboard HTML are
  bundled.

## dsh-connect-workbuddy (architecture reference, not bundled)

- Source: https://github.com/dingminhua/dsh-connect-workbuddy
- License: MIT, Copyright (c) 2026 LaoDing
- What is borrowed: the DSH bundle-plugin skeleton (`dsh.bundle.patch`,
  `dsh.client` module format, `settings.section` slot registration, and the
  `PiAiAdapter` + `@earendil-works/pi-ai` construction pattern). No source files
  from that repository are copied into this package.

## DeepSeek Harness

- The plugin runs inside DeepSeek Harness and imports host-provided peer
  packages (`@deepseek-ai/*`, `@earendil-works/pi-ai`). Those packages keep their
  own licenses and are not redistributed here.
