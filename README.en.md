# Occulter

[Version française (README.md)](README.md) · Live instance: **[occulter-ai.com/?lang=en](https://occulter-ai.com/?lang=en)**

Local prompt anonymization and re-identification for AI assistants — **100%
in your browser**, zero backend, verifiable in Developer Tools (`F12`).

Occulter replaces sensitive values you select with short, stable placeholders —
`Clara` becomes `[PERSON_1]` — before you paste text into the AI tool of your
choice. When the AI replies, it restores your original values even if the model
altered token casing, spacing, or Markdown escaping.

> **Positioning**: Occulter is a **prompt-hygiene tool** designed to reduce
> residual risk before copying text into an AI tool. It is neither an infallible
> solution nor a substitute for a DLP or corporate security policy: final human
> review remains essential.

---

## Verify the guarantee instead of trusting it

1. Open Developer Tools (`F12`) → **Network** tab.
2. Enable **Disable cache** and switch throttling to **Offline**.
3. Run a full round-trip: paste text, tag values, copy for AI, paste a reply,
   restore values, encrypt favorites.

Zero requests appear. The served Content Security Policy declares
`connect-src 'none'`: outbound calls are blocked by the browser itself, not
merely by code convention. The **Audit F12** drawer displays live runtime
measurements.

For security teams / CISOs, see the 5-minute audit checklist directly in the
**CISO Space** (`rssi.html?lang=en`) and [SECURITY.md](SECURITY.md).

---

## What Occulter does

| Feature | Details |
| --- | --- |
| **Anonymize** | Mouse or keyboard selection (`Alt+Shift+B`), universal English categories (`[PERSON_1]`, `[COMPANY_1]`, `[PHONE_1]`, etc.) or custom categories on the fly, per-entry case/accent options. |
| **Local scan** | Deterministic heuristics: e-mail, phone, IBAN (ISO 13616 mod-97), IPv4, URLs — plus SIRET/SIREN/NIR in French mode (disabled in English mode). Every suggestion requires explicit human approval; person names and addresses are never guessed. |
| **Rich paste** | Converts Word, Outlook, Excel, and web clipboard HTML into structured Markdown via an inert `DOMParser` (never injected into the DOM). |
| **Restore** | Tolerates typical LLM drift (casing, inner spaces, Markdown escapes `\[PERSON\_1\]`, bold wrapping). Unrecognized tokens are flagged and fixable, never silently replaced. |
| **Three-layer registry** | **Organization CISO reference** (encrypted AES-GCM 256 at rest, RAM-only key), **personal favorites** (persistent, optional PBKDF2 600,000-iteration encrypted vault), and **temporary** entries (cleared when the tab closes). |
| **CISO governance** | Dedicated offline browser builder (`rssi.html?lang=en`) and Apache 2.0 CLI (`npm run reference:seal`) using the open `occulter.reference` v1 schema, supporting expiry dates (`valideJusquau`) and rule lock (`verrouillerDesactivation`). |
| **Emergency purge** | One button wipes both text fields, clears session tokens, locks vaults/references, and overwrites the clipboard. |

---

## Run locally or self-host on an air-gapped intranet

Prerequisites: **Node.js 22+**.

```bash
npm ci
npm run verify
npm run verify:release
```

`npm run build` outputs a self-contained static `dist/` folder (~360 KB, zero
backend, zero external URLs) deployable on any internal static web server or
intranet subpath (`base: './'`).

```bash
npm run dev      # local dev server
npm run preview  # serve dist/ under exact production CSP headers
```

### Seal an organization reference via CLI

```bash
# Random 256-bit key printed to stdout (recommended)
npm run reference:seal -- source-clear.json reference-encrypted.json

# Passphrase mode via environment variable (PBKDF2-SHA-256, 600,000 iterations)
OCCULTER_REFERENCE_PASSPHRASE="your-strong-passphrase" \
  npm run reference:seal -- source-clear.json reference-encrypted.json --phrase
```

---

## Guarantees enforced by CI

Every commit passes `npm run verify && npm run verify:release`
([.github/workflows/verify.yml](.github/workflows/verify.yml)):

- Zero npm dependencies in `src/core/` (pure TypeScript + Web Crypto API).
- Zero external URLs in `dist/`, zero `WebSocket` / `EventSource` / `RTCPeerConnection` / `window.open` (`scripts/verify-dist.ts`).
- Zero storage writes on page load (`localStorage` / `sessionStorage` untouched until explicit user action).
- WCAG 2.2 Level AA checked via `axe-core` across French and English interfaces.

---

## Documentation

- [SECURITY.md](SECURITY.md) — threat model, verifiable guarantees, coordinated disclosure.
- [CONTRIBUTING.md](CONTRIBUTING.md) — setup, non-negotiable invariants, workflow.
- [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) — architecture & invariants (FR).
- [docs/SPEC-REFERENTIEL-RSSI.md](docs/SPEC-REFERENTIEL-RSSI.md) — CISO reference format specification (FR).
- [docs/MISE-EN-PRODUCTION.md](docs/MISE-EN-PRODUCTION.md) — static deployment & security headers (FR).

---

## License

Code: **Apache License 2.0** ([LICENSE](LICENSE), [NOTICE](NOTICE)).
Bundled fonts (`Inter`, `Newsreader`, `IBM Plex Mono`): **SIL Open Font License 1.1** ([public/LICENSES.txt](public/LICENSES.txt)).
