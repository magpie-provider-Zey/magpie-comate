# Provenance

This repository is maintained under the GitHub organization [magpie-provider-Zey](https://github.com/magpie-provider-Zey)
as a private magpie / OpenCode provider plugin. It is the source of truth for `magpie-comate`.

- Created: 2026-12-18
- Baseline: new repository, no upstream import (no fork, no baseline commit from another repository)
- Current package: `magpie-comate` 0.1.0, repo `github:magpie-provider-Zey/magpie-comate`
- License: MIT, see [LICENSE](LICENSE)
- Third-party protocol and code references: see [NOTICE.md](NOTICE.md)
- Official vendor files carried for compatibility (not MIT): `vendor/device_info.node`, `vendor/banti/*.js`;
  checksums in `vendor/SHA256SUMS.txt` (same files as `magpie-dumate-plus` vendor).
- Protocol notes: [docs/protocol.md](docs/protocol.md); parity against community implementations and the
  redo standard: [docs/parity.md](docs/parity.md)
- Maintainer: Zey0829 (org member)

## Status at 0.1.0

Documentation was written on 2026-12-18 from the source tree, the plugin scaffold rules and the
community protocol references. At the time of writing:

- `tests/` and `scripts/check.mjs`, `scripts/doctor.mjs`, `scripts/probe-live.mjs` were present on
  disk, but `node --test`, `npm run check`, `doctor` and `probe dry-run` had not been run yet.
- `scripts/check-error-codes.mjs`, `scripts/check-ua.mjs` and `scripts/privacy-scan.mjs` were
  present (carried from `magpie-dumate-plus`, MIT).
- No live acceptance through the 3426 shim had been performed; real device authorization and real
  daily check-in had not been exercised.

See [CHANGELOG.md](CHANGELOG.md) `0.1.0` for the full 未验证 list.
