# AGENTS.md

Profile: general
Zero-dependency standalone Hermes Desktop plugin that intercepts `⌘1`–`⌘9` / `Ctrl+1`–`Ctrl+9` in capture phase to switch bots directly (host provides `@hermes/plugin-sdk`, `react`, `react/jsx-runtime`; Node 22+ for local verification).

## Repository Map

- `plugin.yaml`: Plugin manifest (`name`, `version`, `kind: standalone`)
- `plugin.js`: Capture-phase keydown handler, roster slot activation, safety guards, and Command Palette toggle
- `scripts/verify.mjs`: Zero-dependency Boot & Verify (syntax, manifest, mocked shortcut activation, safety guards, cleanup)

## Verification Commands

```bash
node --check plugin.js    # Lightweight JS syntax check
node scripts/verify.mjs   # Full Boot & Verify (syntax, manifest, guards, toggle & listener cleanup)
```

## Guardrails

- Keep `plugin.js` zero-dependency and zero DOM clutter (no badges, no persistent DOM mutations or extra observers).
- Preserve all stand-down guards: dialogs/sheets/`[cmdk-root]`, IME composition (`isComposing`), HUD window (`data-hud-window`), and extra modifiers (`alt`/`shift`/`repeat`).
- Never run `git push`, tag, or publish without explicit user approval.

## Workflow Loop

- Before non-trivial edits, align in 3 lines (goal, scope, verify command); keep edits narrow and run `node scripts/verify.mjs`.
- On any bug fix, extract the implicit invariant into a Property/Guard Test in `scripts/verify.mjs`; avoid filler comments that restate code.
- Before committing or opening a PR, run `ship-gate` (fresh-context blind review + deterministic checks + local commit; push only after explicit approval).
