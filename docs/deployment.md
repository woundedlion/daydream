# Automatic deployment pairing

A push to daydream master, a manual deployment, or a `holosphere-engine-ready`
repository dispatch resolves the current master commits of daydream and
Holosphere. A schedule requests reconciliation every five minutes without a
cross-repository dispatch credential. GitHub may delay or drop scheduled runs;
engine-only pushes have no guaranteed deployment latency. A manual deployment
or configured repository dispatch requests an immediate run. Identical successful
pairs are skipped.
Old queued workflows also skip when their own source commit differs from the
selected daydream commit.

Every selected pair is recorded before its gates run. Scheduled reconciliations
skip pairs already attempted, including failed attempts and runs still in progress.
Cancelled attempts can retry on the next reconciliation. A manual deployment or
repository dispatch can retry a failed pair.

The engine gate waits up to 55 minutes for the complete Holosphere CI workflow
at that exact commit to succeed. It downloads its checksummed engine artifact,
validates the package's source pin and owned paths, and overlays it on the
selected daydream checkout. Unit tests, source parity, browser probes and Pages
all consume that same package. PR checks use the PR merge checkout and resolve
Holosphere master once in their engine gate.
Transient API failures are retried; only successful responses supply run and
artifact metadata.

Daydream source checks run while the engine gate waits. They lint the source,
typecheck the deployment scripts, verify generated site assets, and test the
workflow and deployment helpers. The simulator typecheck, full unit suite and
browser probes run against the verified pair.

Generated WASM glue, binary, provenance files, WASM declarations, engine
contract, segment geometry and engine catalog are ignored local build outputs. A fresh checkout needs an engine install before running
the simulator, pushing (the push hook typechecks against installed contracts),
or running the full test suite. Build Holosphere's `wasm-release-install`
preset from its sibling checkout, or install a verified package with
`node scripts/install-engine-bundle.mjs <bundle> .`.
Neither a push nor deployment requires committing generated outputs. The local
push hook checks source lint, types, import-map freshness, Tailwind output freshness and workflow helpers; CI is the required
runtime compatibility gate. `npm test` and the browser probe scripts remain
available for local validation after installing an engine package.

Vendor import maps are static JSON in the HTML pages. `npm run importmap`
updates their package URLs, integrity entries and exact `script-src` hashes;
commit the regenerated pages with vendor bumps. Browser probes rewrite copies
of those pages for local vendoring. `vendor-importmap.js` is an offline model
for generation and integrity tests and is excluded from publication.

Pages deployments are serialized. Immediately before publishing, the workflow
checks that both selected commits are still master. A superseded pair is skipped
and a later trigger reconciles the new pair. The deployed site includes
`deployment-pair.json`; a successful `daydream-pair` GitHub deployment record
stores the same two commits after the Pages and MIME checks pass.

Site staging keeps committed daydream files byte-for-byte and adds only engine
assets verified against the selected package. Removed engine patterns and
screenshots are omitted. New pattern documents, and new screenshots that
`README.md` references, are served without a daydream commit. Any other new engine
asset needs an entry in the install paths (`scripts/install-engine-bundle.mjs`)
and in `site_manifest.txt`. Modified frontend files and provenance mismatches fail
staging.

Manual deployments accept `force` to republish an unchanged successful pair.
The pre-push hook checks each pushed ref tip in a temporary checkout; unrelated
working-tree edits do not substitute for the source being pushed.

## Installed engine assets

The engine bundle installs runtime binaries, provenance, the segment map, and
shader modules and patterns under `generated/`. Its WASM checksum manifest uses
filenames relative to that directory. The bundle also installs the WASM
declarations, engine contract and segment geometry as ignored outputs. The two
shader declarations tracked here are `composed_effect_roster.d.mts` and
`shader_workbench.d.mts`.
The engine still mirrors `README.md` and `docs/screenshots/` at their public paths.
