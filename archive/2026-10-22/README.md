# October 2026 implementation archive

These 32 source, package and configuration files were copied byte for byte from
commit `ef235c267da51867b042a43e0cc8323781c19991`. Their sizes and SHA-256 hashes
match the original entries in `docs/evidence-manifest.json`.

The original manifest and historical evidence documents retain their original
paths and contents. From the repository root, `node scripts/verify-evidence.mjs`
verifies those documents and resolves the manifest's implementation paths into
this directory. This works offline, including in a downloaded checkout without
Git history.

The active implementation remains in the repository's root source directories.
New experiments record their own source and deployment provenance. The archive
verifier establishes the integrity and internal consistency of the October
snapshot, with the historical provider-verification qualifications in
`docs/evidence-guide.md`.
