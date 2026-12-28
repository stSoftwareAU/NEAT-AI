# Recorded failure-cache files

`cases.json` holds what the TypeScript discovery failure cache did, for
`test/discovery/FailureCacheParity.ts` and `neat-ai/tests/failure_cache.rs`: the
candidates it was given, the keys and file bytes it wrote, and the entries it
evicted.

It was recorded on 28 December 2026 from `Develop` at
`2aacbb85af27e8f22912e12aa826f6216d105f27`, the last revision with that
TypeScript. It cannot be recorded again, because
[Issue #4467](https://github.com/stSoftwareAU/NEAT-AI/issues/4467) deleted the
code that made it. Change an answer here only when the Rust is meant to behave
differently, and say why in the pull request.
