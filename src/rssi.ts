/**
 * Point d'entree du constructeur local de referentiel RSSI (`rssi.html`).
 *
 * Invariants tenus par construction :
 *  - zero reseau (aucun `fetch`, telechargement local par Blob) ;
 *  - zero ecriture de stockage (`localStorage` et `sessionStorage` jamais
 *    touches, ni au chargement ni a l'usage) ;
 *  - zero `innerHTML` et zero style inline ;
 *  - validation par `parseReference` et chiffrement par `sealReference`, les
 *    memes fonctions que le moteur principal.
 */

import './styles/index.css';

import { defaultCategoriesForLocale, type Locale } from './core/types.ts';
import { parseReference, type ReferenceRule } from './core/reference.ts';
import { sealReference, type ReferenceEnvelope } from './core/reference-envelope.ts';
import {
  buildReferenceJson,
  defaultReferenceDates,
  parseBulkRules,
} from './core/reference-builder.ts';
import {
  applyCsvReferenceImport,
  parseCsvRules,
  planCsvReferenceImport,
  type CsvConflictResolution,
  type CsvParseResult,
  type CsvReferenceImportPlan,
} from './core/csv-import.ts';
import { copyToClipboard } from './core/clipboard-payload.ts';
import { REPOSITORY_PATH } from './config/legal.ts';
import { Announcer } from './ui/a11y.ts';
import { button, el, labelledField, replaceChildren } from './ui/dom.ts';
import {
  localizedHref,
  parseLocaleParam,
  readStoredLocaleReadOnly,
  tr,
} from './ui/i18n.ts';

function downloadJson(filename: string, content: string): void {
  const blob = new Blob([content], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const anchor = el('a', { attrs: { href: url, download: filename } });
  anchor.click();
  URL.revokeObjectURL(url);
}

function slugifyOrg(name: string): string {
  const clean = name
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/gu, '-')
    .replace(/^-+|-+$/gu, '');
  return clean === '' ? 'organization' : clean.slice(0, 40);
}

/** Traductions anglaises des blocs statiques de `rssi.html` (zéro `innerHTML`). */
const RSSI_EN_STATIC: Readonly<Record<string, string>> = {
  skip: 'Skip to main content',
  tagline: 'CISO Space — encrypted organization reference',
  navAudit: '5-min audit',
  navTutorial: 'How it works',
  navTool: 'Open tool',
  h1: 'Prepare an encrypted CISO reference',
  lede:
    'A reference file distributes a list of sensitive organization assets (key clients, code names, executives, subsidiaries) that every workstation masks automatically before copying a prompt to an AI tool. Just like the main app, everything runs inside your browser: nothing leaves over the network (connect-src \'none\'), nothing is written to local storage, and this page works offline.',
  warning:
    'Occulter is a prompt-hygiene tool designed to reduce residual risk: it is neither an infallible solution nor a substitute for a DLP or security policy. Encryption protects the reference at rest and in transit (file sharing, browser storage, device theft). It cannot protect against an authorized user holding the key who inspects live memory via DevTools — that is inherent to client-side anonymization. A browser reference is a compliance aid, not an enforceable security boundary.',
  h2Builder: '1. Local browser builder',
  builderIntro:
    'Ideal for a first rollout or quick update with nothing to install. Technical rule IDs are generated randomly (never derived from values), and the envelope is encrypted with AES-GCM 256 with its header bound as AAD.',
  h2Si: '2. IT / SI integration (open format & CLI)',
  siIntro:
    'For IT teams feeding the reference directly from an HR directory, CRM, or CMDB without manual entry, the occulter.reference v1 schema is open and the sealing CLI is licensed under Apache 2.0 (github.com/exargun/occulter-ai). The entire pipeline runs offline inside your own infrastructure.',
  h3Schema: 'Plaintext source schema (occulter.reference v1)',
  schemaLi1:
    'Random, stable id: draw a random identifier (never hash the value) and keep it across versions so [COMPANY_1] keeps referring to the same entity on deployed workstations.',
  schemaLi2:
    'Per-rule matching: casse and accents take "ignorer" or "respecter". Short acronyms (ACME) usually benefit from exact case matching.',
  schemaLi3:
    'Import bounds enforced: 2 MiB plaintext, 20,000 rules, 512 chars per value, kind: "literal" only in v1 (any unknown rule kind rejects the file cleanly rather than partially applying it).',
  schemaLi4:
    'verrouillerDesactivation option: when true, users cannot temporarily disable individual reference rules in their UI.',
  h3Cli: 'Automated CLI sealing',
  cliIntro:
    'The scripts/seal-reference.ts script validates the source JSON with the exact same engine as the browser, then emits the encrypted occulter.reference.vault v1 envelope (Node.js 22+, zero runtime dependencies):',
  cliCode:
    '# Recommended mode: random 256-bit key printed to stdout\n' +
    'npm run reference:seal -- source-clear.json reference-encrypted.json\n\n' +
    '# Passphrase mode: read from environment variable (PBKDF2 600,000 iterations)\n' +
    'OCCULTER_REFERENCE_PASSPHRASE="your-strong-passphrase" \\\n' +
    '  npm run reference:seal -- source-clear.json reference-encrypted.json --phrase',
  keyNote:
    'Key distribution: never pass the key inside a URL (neither query string nor hash). Distribute the encrypted file on one channel (intranet, share, email) and the key on a separate channel (team password manager).',
  h3OcrModels: 'IT-supplied local OCR models (ONNX)',
  ocrModelsBody:
    'The OCR profiles listed in the UI (SumoOCR tiny and PP-OCRv5 Mobile Latin) are ready-to-use Apache 2.0 recommendations, but any DBNet + CTC compatible ONNX model (other languages or an internally fine-tuned domain model) can be distributed to workstations as a local folder (det.onnx, rec.onnx, dict.txt or rec.classes.json, plus an optional config.json specifying name, H, time_stride, and preferred_backend). OCR accuracy depends directly on the chosen model and scan quality: human review remains required before sending text to an AI.',
  h2Lifecycle: '3. Reference lifecycle',
  lifeLi1:
    'Issuance and expiry (emisLe / valideJusquau): every file carries an issuance date and an expiration date. Past valideJusquau, the app explicitly warns that the reference is expired and prompts the user to import the new version.',
  lifeLi2:
    'Non-breaking updates: keep existing rule IDs for retained entities and only generate new IDs for newly added rules, preserving token numbers across updates.',
  lifeLi3:
    'Key rotation and revocation: if a team member leaves or key distribution is compromised, re-seal the envelope with a new random 256-bit key, distribute the new file and key via your team password manager, and have workstations re-import the file.',
  h2Audit: '4. Audit Occulter in 5 minutes (CISO checklist)',
  auditIntro:
    'No promise needs to be taken on trust: four reproducible checks are enough to approve Occulter in a security review.',
  auditStep1Title: 'Inspect HTTP headers and CSP',
  auditStep1Body:
    "Verify connect-src 'none', Referrer-Policy: no-referrer, X-Frame-Options: DENY, and confirm zero injected third-party scripts or trackers in the served HTML.",
  auditStep2Title: 'Confirm zero network requests in DevTools (F12)',
  auditStep2Body:
    'Open the Network tab, enable “Disable cache”, paste text, run a local scan, import a reference, and copy the result: zero requests should appear after initial page load.',
  auditStep3Title: 'Test in offline mode',
  auditStep3Body:
    'Disconnect the network (airplane mode or DevTools → Offline): anonymization, re-identification, encrypted vault, and this builder keep working completely.',
  auditStep4Title: 'Rebuild from source or self-host on an intranet',
  auditStep4Body:
    'The open Apache 2.0 repository (github.com/exargun/occulter-ai) verifies locally in a single command and outputs a self-contained static dist/ folder (~360 KB, zero backend, zero external URLs) ready for air-gapped intranet hosting:',
  ctaTool: 'Test import in Occulter',
  ctaTutorial: 'Read full guide',
  footerLead: '100% local processing — prompt-hygiene tool (not infallible). Open-source Apache 2.0:',
  copyRepo: 'Copy repo path',
  navLegal: 'Legal & Privacy',
  navBack: 'Back to tool',
};

/** Monte le constructeur RSSI dans le document fourni. Testable en jsdom. */
export function mountRssiBuilder(doc: Document = document): void {
  const host = doc.getElementById('rssi-builder-root');
  if (host === null) return;

  const polite = doc.getElementById('rssi-live-polite');
  const assertive = doc.getElementById('rssi-live-assertive');
  const feedback = doc.getElementById('rssi-feedback');
  const announcer =
    polite !== null && assertive !== null && feedback !== null
      ? new Announcer(polite, assertive, feedback)
      : null;

  const announce = (msg: string): void => {
    announcer?.announce(msg);
  };
  const alert = (msg: string): void => {
    announcer?.alert(msg);
  };

  let locale: Locale =
    parseLocaleParam(typeof location !== 'undefined' ? location.search : '') ??
    readStoredLocaleReadOnly() ??
    'fr';

  // Sauvegarder les fragments FR originaux (avec <strong> / <code>) pour restaurer fidellement.
  const frOriginals = new Map<HTMLElement, Node[]>();
  for (const node of doc.querySelectorAll<HTMLElement>('[data-i18n]')) {
    frOriginals.set(node, [...node.childNodes].map((child) => child.cloneNode(true)));
  }

  const dates = defaultReferenceDates();
  let rules: ReferenceRule[] = [];
  let sealedEnvelope: ReferenceEnvelope | null = null;
  let sealedKey: string | null = null;
  let sealedOrg = '';

  // -- Champs metadonnees ---------------------------------------------------

  const orgInput = el('input', {
    class: 'input',
    attrs: {
      type: 'text',
      autocomplete: 'organization',
      placeholder: 'Ex. Boréal Outillage',
    },
  });
  const issuedInput = el('input', {
    class: 'input',
    attrs: { type: 'date', value: dates.emisLe },
  });
  const validUntilInput = el('input', {
    class: 'input',
    attrs: { type: 'date', value: dates.valideJusquau },
  });
  const lockToggle = el('input', { attrs: { type: 'checkbox' } });

  const importClearInput = el('input', {
    class: 'sr-only',
    attrs: {
      type: 'file',
      accept: '.json,application/json',
      'aria-label': 'Charger un référentiel JSON en clair existant',
    },
  });

  const importCsvInput = el('input', {
    class: 'sr-only',
    attrs: {
      type: 'file',
      accept: '.csv,.tsv,text/csv,text/tab-separated-values',
      'aria-label': 'Importer des règles depuis un fichier CSV',
    },
  });
  const csvConflictBox = el('div', { class: 'note note--warning' });
  csvConflictBox.hidden = true;

  // -- Saisie en masse des regles ------------------------------------------

  const bulkArea = el('textarea', {
    class: 'textarea',
    attrs: {
      rows: 6,
      spellcheck: 'false',
      placeholder: 'Boréal Outillage;ENTREPRISE\nProjet Titan;REF\nClotilde Vanneste;PERSONNE',
    },
  });

  const defaultCategorySelect = el('select', { class: 'select' });
  const populateCategorySelect = (loc: Locale): void => {
    const categories = defaultCategoriesForLocale(loc);
    const preferred = loc === 'en' ? 'COMPANY' : 'ENTREPRISE';
    const current = defaultCategorySelect.value;
    replaceChildren(
      defaultCategorySelect,
      ...categories.map((category) => {
        const option = el('option', { text: category, attrs: { value: category } });
        if (category === (categories.includes(current) ? current : preferred)) {
          option.selected = true;
        }
        return option;
      }),
    );
  };
  populateCategorySelect(locale);

  const bulkCaseBox = el('input', { attrs: { type: 'checkbox', checked: true } });
  const bulkAccentBox = el('input', { attrs: { type: 'checkbox' } });

  // -- Liste des regles -----------------------------------------------------

  const rulesSummary = el('p', { class: 'muted' });
  const rulesTableWrap = el('div', { class: 'rssi-table-wrap' });

  // -- Mode de chiffrement --------------------------------------------------

  const modeRandomRadio = el('input', {
    attrs: { type: 'radio', name: 'rssi-mode', value: 'aleatoire', checked: true },
  });
  const modePhraseRadio = el('input', {
    attrs: { type: 'radio', name: 'rssi-mode', value: 'phrase' },
  });
  const passInput = el('input', {
    class: 'input',
    attrs: { type: 'password', autocomplete: 'new-password' },
  });
  const passConfirmInput = el('input', {
    class: 'input',
    attrs: { type: 'password', autocomplete: 'new-password' },
  });
  const passField = labelledField('rssi-pass', 'Phrase de passe', passInput);
  const passConfirmField = labelledField(
    'rssi-pass-confirm',
    'Confirmer la phrase de passe',
    passConfirmInput,
  );
  const phraseFields = el('div', { class: 'rssi-grid' }, passField, passConfirmField);
  phraseFields.hidden = true;

  const syncMode = (): void => {
    phraseFields.hidden = !modePhraseRadio.checked;
  };
  modeRandomRadio.addEventListener('change', syncMode);
  modePhraseRadio.addEventListener('change', syncMode);

  // -- Zone resultat scelle -------------------------------------------------

  const errorBox = el('p', { class: 'note note--warning' });
  errorBox.hidden = true;

  const resultBox = el('div', { class: 'rssi-card' });
  resultBox.hidden = true;

  const showErrors = (reasons: readonly string[]): void => {
    errorBox.textContent = reasons.join(' ');
    errorBox.hidden = false;
    alert(
      tr(locale, `Validation refusée : ${reasons.join(' ')}`, `Validation failed: ${reasons.join(' ')}`),
    );
  };

  const clearErrors = (): void => {
    errorBox.textContent = '';
    errorBox.hidden = true;
  };

  const invalidateSealed = (): void => {
    sealedEnvelope = null;
    sealedKey = null;
    resultBox.hidden = true;
  };

  const renderRules = (): void => {
    rulesSummary.textContent =
      rules.length === 0
        ? tr(locale, 'Aucune règle ajoutée pour le moment.', 'No rules added yet.')
        : tr(
            locale,
            `${String(rules.length)} règle${rules.length > 1 ? 's' : ''} prête${rules.length > 1 ? 's' : ''} à être chiffrée${rules.length > 1 ? 's' : ''}.`,
            `${String(rules.length)} rule${rules.length === 1 ? '' : 's'} ready to encrypt.`,
          );

    if (rules.length === 0) {
      replaceChildren(rulesTableWrap);
      return;
    }

    const rows = rules.map((rule) =>
      el(
        'tr',
        {},
        el('td', { text: rule.valeur }),
        el('td', { class: 'mono', text: rule.categorie }),
        el('td', {
          text: `${
            rule.casse === 'ignorer'
              ? tr(locale, 'casse ignorée', 'ignore case')
              : tr(locale, 'casse exacte', 'exact case')
          }, ${
            rule.accents === 'ignorer'
              ? tr(locale, 'accents ignorés', 'ignore accents')
              : tr(locale, 'accents exacts', 'exact accents')
          }`,
        }),
        el('td', { class: 'mono', text: rule.id }),
        el(
          'td',
          {},
          button(tr(locale, 'Retirer', 'Remove'), {
            class: 'btn btn--small btn--danger',
            label: tr(locale, `Retirer la règle ${rule.valeur}`, `Remove rule ${rule.valeur}`),
            onClick: () => {
              rules = rules.filter((item) => item.id !== rule.id);
              invalidateSealed();
              renderRules();
              announce(
                tr(locale, `Règle « ${rule.valeur} » retirée.`, `Rule “${rule.valeur}” removed.`),
              );
            },
          }),
        ),
      ),
    );

    replaceChildren(
      rulesTableWrap,
      el(
        'table',
        { class: 'table' },
        el(
          'thead',
          {},
          el(
            'tr',
            {},
            el('th', { text: tr(locale, 'Valeur', 'Value') }),
            el('th', { text: tr(locale, 'Catégorie', 'Category') }),
            el('th', { text: tr(locale, 'Sensibilité', 'Matching') }),
            el('th', { text: tr(locale, 'ID technique', 'Technical ID') }),
            el('th', { text: 'Action' }),
          ),
        ),
        el('tbody', {}, ...rows),
      ),
    );
  };

  const renderResult = (): void => {
    if (sealedEnvelope === null) {
      resultBox.hidden = true;
      return;
    }

    const envelopeToDownload = sealedEnvelope;
    const keyToCopy = sealedKey;
    const fileSlug = slugifyOrg(sealedOrg);
    const nodes: Node[] = [
      el('h3', {
        text: tr(
          locale,
          'Référentiel chiffré prêt à distribuer',
          'Encrypted reference ready for distribution',
        ),
      }),
      el('p', {
        text: tr(
          locale,
          `${sealedOrg} — ${String(rules.length)} règle${rules.length > 1 ? 's' : ''}, format occulter.reference.vault v1 (AES-GCM 256, en-tête lié en AAD).`,
          `${sealedOrg} — ${String(rules.length)} rule${rules.length === 1 ? '' : 's'}, occulter.reference.vault v1 format (AES-GCM 256, header bound as AAD).`,
        ),
      }),
    ];

    if (keyToCopy !== null) {
      nodes.push(
        el('p', {
          text: tr(
            locale,
            'Clé aléatoire 256 bits à transmettre à vos utilisateurs par un canal séparé du fichier :',
            'Random 256-bit key to share with users on a separate channel from the file:',
          ),
        }),
        el('code', { class: 'rssi-key', text: keyToCopy, attrs: { 'data-rssi-key': 'true' } }),
      );
    } else {
      nodes.push(
        el('p', {
          class: 'muted',
          text: tr(
            locale,
            'Chiffré par phrase de passe (PBKDF2-SHA-256, 600 000 itérations). La phrase n’est affichée nulle part.',
            'Encrypted with passphrase (PBKDF2-SHA-256, 600,000 iterations). The passphrase is never displayed.',
          ),
        }),
      );
    }

    const actions: HTMLElement[] = [
      button(
        tr(
          locale,
          'Télécharger le référentiel chiffré (.json)',
          'Download encrypted reference (.json)',
        ),
        {
          class: 'btn btn--primary',
          onClick: () => {
            downloadJson(
              `occulter-referentiel-${fileSlug}.json`,
              `${JSON.stringify(envelopeToDownload, null, 2)}\n`,
            );
            announce(
              tr(
                locale,
                'Fichier chiffré téléchargé localement.',
                'Encrypted file downloaded locally.',
              ),
            );
          },
        },
      ),
    ];

    if (keyToCopy !== null) {
      actions.push(
        button(tr(locale, 'Copier la clé', 'Copy key'), {
          class: 'btn',
          onClick: () => {
            void (async () => {
              const res = await copyToClipboard(keyToCopy, locale);
              if (res.ok) {
                announce(
                  tr(locale, 'Clé copiée dans le presse-papiers.', 'Key copied to clipboard.'),
                );
              } else {
                alert(res.reason);
              }
            })();
          },
        }),
      );
    }

    nodes.push(el('div', { class: 'rssi-actions' }, ...actions));
    replaceChildren(resultBox, ...nodes);
    resultBox.hidden = false;
  };

  // -- Actions --------------------------------------------------------------

  const addBulkRules = (): void => {
    clearErrors();
    const parsed = parseBulkRules(bulkArea.value, {
      categorie: defaultCategorySelect.value,
      casse: bulkCaseBox.checked ? 'ignorer' : 'respecter',
      accents: bulkAccentBox.checked ? 'ignorer' : 'respecter',
    });

    if (parsed.errors.length > 0) {
      showErrors(parsed.errors);
      return;
    }
    if (parsed.rules.length === 0) {
      showErrors([
        tr(
          locale,
          'Aucune règle saisie : ajoutez au moins une ligne.',
          'No rules entered: add at least one line.',
        ),
      ]);
      return;
    }

    const existingKeys = new Set(
      rules.map((r) => `${r.valeur.toLocaleLowerCase()}|${r.categorie}`),
    );
    let added = 0;
    for (const rule of parsed.rules) {
      const key = `${rule.valeur.toLocaleLowerCase()}|${rule.categorie}`;
      if (existingKeys.has(key)) continue;
      existingKeys.add(key);
      rules = [...rules, rule];
      added += 1;
    }

    bulkArea.value = '';
    invalidateSealed();
    renderRules();
    announce(
      added === 0
        ? tr(
            locale,
            'Toutes ces règles figuraient déjà dans la liste.',
            'All entered rules were already in the list.',
          )
        : tr(
            locale,
            `${String(added)} règle${added > 1 ? 's' : ''} ajoutée${added > 1 ? 's' : ''}.`,
            `${String(added)} rule${added === 1 ? '' : 's'} added.`,
          ),
    );
  };

  importClearInput.addEventListener('change', () => {
    void (async () => {
      clearErrors();
      const file = importClearInput.files?.[0];
      if (file === undefined) return;
      importClearInput.value = '';

      const raw = await file.text();
      const parsed = parseReference(raw, new TextEncoder().encode(raw).byteLength);
      if (!parsed.ok) {
        showErrors(parsed.reasons);
        return;
      }

      orgInput.value = parsed.reference.organisation;
      issuedInput.value = parsed.reference.emisLe;
      validUntilInput.value = parsed.reference.valideJusquau;
      lockToggle.checked = parsed.reference.verrouillerDesactivation;
      rules = [...parsed.reference.regles];
      invalidateSealed();
      renderRules();
      announce(
        tr(
          locale,
          `Source chargée : ${parsed.reference.organisation} (${String(rules.length)} règles, identifiants conservés).`,
          `Source loaded: ${parsed.reference.organisation} (${String(rules.length)} rules, IDs preserved).`,
        ),
      );
    })();
  });

  let pendingCsv: {
    readonly parsed: CsvParseResult;
    readonly plan: CsvReferenceImportPlan;
  } | null = null;

  const clearPendingCsv = (): void => {
    pendingCsv = null;
    csvConflictBox.hidden = true;
    replaceChildren(csvConflictBox);
  };

  const finalizeCsvImport = (
    parsed: CsvParseResult,
    plan: CsvReferenceImportPlan,
    resolution: CsvConflictResolution,
  ): void => {
    const applied = applyCsvReferenceImport(rules, plan, resolution);
    rules = [...applied.rules];
    clearPendingCsv();
    invalidateSealed();
    renderRules();

    if (parsed.issues.length > 0) {
      showErrors(
        parsed.issues.map((issue) =>
          tr(
            locale,
            `CSV ligne ${String(issue.line)} : ${issue.reason}`,
            `CSV line ${String(issue.line)}: ${issue.reason}`,
          ),
        ),
      );
    }

    const parts: string[] = [
      tr(locale, `${String(applied.added)} ajoutée(s)`, `${String(applied.added)} added`),
    ];
    if (applied.updated > 0) {
      parts.push(
        tr(
          locale,
          `${String(applied.updated)} mise(s) à jour (identifiants conservés)`,
          `${String(applied.updated)} updated (IDs preserved)`,
        ),
      );
    }
    if (applied.skippedDuplicates > 0) {
      parts.push(
        tr(
          locale,
          `${String(applied.skippedDuplicates)} doublon(s) ignoré(s)`,
          `${String(applied.skippedDuplicates)} duplicate(s) skipped`,
        ),
      );
    }
    if (applied.skippedConflicts > 0) {
      parts.push(
        tr(
          locale,
          `${String(applied.skippedConflicts)} conflit(s) conservé(s)`,
          `${String(applied.skippedConflicts)} conflict(s) kept as-is`,
        ),
      );
    }

    announce(
      tr(
        locale,
        `Import CSV appliqué : ${parts.join(', ')}.`,
        `CSV import applied: ${parts.join(', ')}.`,
      ),
    );
  };

  const renderCsvConflicts = (): void => {
    if (pendingCsv === null) {
      csvConflictBox.hidden = true;
      replaceChildren(csvConflictBox);
      return;
    }

    const { parsed, plan } = pendingCsv;
    const MAX_PREVIEW = 8;
    const nodes: Node[] = [
      el('strong', {
        text: tr(
          locale,
          `Conflits détectés lors de l’import CSV (${String(plan.conflicts.length)} conflit(s) avec le brouillon, ${String(plan.fresh.length)} nouvelle(s) règle(s))`,
          `Conflicts detected during CSV import (${String(plan.conflicts.length)} conflict(s) with draft, ${String(plan.fresh.length)} new rule(s))`,
        ),
      }),
    ];

    if (plan.conflicts.length > 0) {
      const items = plan.conflicts.slice(0, MAX_PREVIEW).map((c) =>
        el('li', {
          text:
            c.kind === 'category'
              ? tr(
                  locale,
                  `« ${c.incoming.value} » : existant ${c.existing.categorie} → CSV ${c.incoming.category}`,
                  `“${c.incoming.value}”: existing ${c.existing.categorie} → CSV ${c.incoming.category}`,
                )
              : tr(
                  locale,
                  `« ${c.incoming.value} » (${c.existing.categorie}) : options casse/accents différentes dans le CSV`,
                  `“${c.incoming.value}” (${c.existing.categorie}): different case/accent options in CSV`,
                ),
        }),
      );
      if (plan.conflicts.length > MAX_PREVIEW) {
        items.push(
          el('li', {
            class: 'muted',
            text: tr(
              locale,
              `… et ${String(plan.conflicts.length - MAX_PREVIEW)} autre(s) conflit(s).`,
              `… and ${String(plan.conflicts.length - MAX_PREVIEW)} more conflict(s).`,
            ),
          }),
        );
      }
      nodes.push(el('ul', { class: 'csv-list' }, ...items));
    }

    if (parsed.internalConflicts.length > 0) {
      nodes.push(
        el('p', {
          class: 'muted',
          text: tr(
            locale,
            `${String(parsed.internalConflicts.length)} conflit(s) interne(s) au CSV : la première occurrence a été retenue.`,
            `${String(parsed.internalConflicts.length)} internal CSV conflict(s): first occurrence kept.`,
          ),
        }),
      );
    }

    nodes.push(
      el(
        'div',
        { class: 'rssi-actions' },
        button(
          tr(locale, 'Conserver les règles existantes', 'Keep existing rules'),
          {
            class: 'btn btn--primary btn--small',
            dataset: { rssiCsvAction: 'keep' },
            onClick: () => {
              finalizeCsvImport(parsed, plan, 'keep-existing');
            },
          },
        ),
        button(
          tr(
            locale,
            'Mettre à jour les conflits (identifiants conservés)',
            'Update conflicts (keep rule IDs)',
          ),
          {
            class: 'btn btn--small',
            dataset: { rssiCsvAction: 'overwrite' },
            onClick: () => {
              finalizeCsvImport(parsed, plan, 'overwrite-conflicts');
            },
          },
        ),
        button(tr(locale, 'Annuler', 'Cancel'), {
          class: 'btn btn--small',
          dataset: { rssiCsvAction: 'cancel' },
          onClick: () => {
            clearPendingCsv();
            announce(tr(locale, 'Import CSV annulé.', 'CSV import canceled.'));
          },
        }),
      ),
    );

    csvConflictBox.hidden = false;
    replaceChildren(csvConflictBox, ...nodes);
  };

  importCsvInput.addEventListener('change', () => {
    void (async () => {
      clearErrors();
      clearPendingCsv();
      const file = importCsvInput.files?.[0];
      if (file === undefined) return;
      importCsvInput.value = '';

      const raw = await file.text();
      const parsed = parseCsvRules(raw, {
        defaultCategory: defaultCategorySelect.value,
        defaultCaseInsensitive: bulkCaseBox.checked,
        defaultAccentInsensitive: bulkAccentBox.checked,
        locale,
      });

      if (parsed.rows.length === 0) {
        const reasons =
          parsed.issues.length > 0
            ? parsed.issues.map((i) =>
                tr(
                  locale,
                  `CSV ligne ${String(i.line)} : ${i.reason}`,
                  `CSV line ${String(i.line)}: ${i.reason}`,
                ),
              )
            : [
                tr(
                  locale,
                  'Aucune règle exploitable dans ce fichier CSV.',
                  'No valid rules found in this CSV file.',
                ),
              ];
        showErrors(reasons);
        return;
      }

      const plan = planCsvReferenceImport(rules, parsed.rows);
      if (plan.conflicts.length > 0 || parsed.internalConflicts.length > 0) {
        pendingCsv = { parsed, plan };
        renderCsvConflicts();
        announce(
          tr(
            locale,
            `${String(plan.conflicts.length)} conflit(s) détecté(s) dans le CSV : choisissez une action.`,
            `${String(plan.conflicts.length)} conflict(s) detected in CSV: choose an action.`,
          ),
        );
        return;
      }

      finalizeCsvImport(parsed, plan, 'keep-existing');
    })();
  });

  const buildCurrentDraft = () =>
    buildReferenceJson({
      organisation: orgInput.value,
      emisLe: issuedInput.value,
      valideJusquau: validUntilInput.value,
      verrouillerDesactivation: lockToggle.checked,
      regles: rules,
    });

  const sealNow = async (): Promise<void> => {
    clearErrors();
    const built = buildCurrentDraft();
    if (!built.ok) {
      showErrors(built.reasons);
      return;
    }

    if (modePhraseRadio.checked) {
      const p1 = passInput.value;
      const p2 = passConfirmInput.value;
      if (p1 === '') {
        showErrors([tr(locale, 'Saisissez une phrase de passe.', 'Enter a passphrase.')]);
        return;
      }
      if (p1 !== p2) {
        showErrors([
          tr(
            locale,
            'Les deux saisies de la phrase de passe ne correspondent pas.',
            'The two passphrase entries do not match.',
          ),
        ]);
        return;
      }
      const sealed = await sealReference(built.json, { mode: 'phrase', passphrase: p1 });
      sealedEnvelope = sealed.envelope;
      sealedKey = null;
      sealedOrg = built.reference.organisation;
      passInput.value = '';
      passConfirmInput.value = '';
    } else {
      const sealed = await sealReference(built.json, { mode: 'aleatoire' });
      sealedEnvelope = sealed.envelope;
      sealedKey = sealed.key;
      sealedOrg = built.reference.organisation;
    }

    renderResult();
    announce(
      tr(
        locale,
        `Référentiel de ${sealedOrg} chiffré localement.`,
        `${sealedOrg} reference encrypted locally.`,
      ),
    );
  };

  const exportClearSource = (): void => {
    clearErrors();
    const built = buildCurrentDraft();
    if (!built.ok) {
      showErrors(built.reasons);
      return;
    }
    const fileSlug = slugifyOrg(built.reference.organisation);
    downloadJson(`occulter-referentiel-${fileSlug}-source-clair.json`, built.json);
    announce(
      tr(
        locale,
        'Source JSON en clair exportée localement (à conserver en lieu sûr pour les mises à jour).',
        'Plaintext JSON source exported locally (store securely for future updates).',
      ),
    );
  };

  // -- References de libelles pour la bascule FR / EN -----------------------

  const loadExistingBtn = button('Charger un JSON source existant…', {
    class: 'btn btn--small',
    onClick: () => {
      importClearInput.click();
    },
  });
  const loadExistingHint = el('span', {
    class: 'muted',
    text: 'Utile pour mettre à jour un référentiel tout en conservant les identifiants de règles.',
  });
  const orgField = labelledField('rssi-org', 'Nom de l’organisation', orgInput);
  const issuedField = labelledField('rssi-issued', 'Date d’émission', issuedInput);
  const validUntilField = labelledField('rssi-valid-until', 'Valide jusqu’au', validUntilInput);
  const lockText = doc.createTextNode(
    'Verrouiller la désactivation des règles sur les postes (verrouillerDesactivation)',
  );
  const rulesLegend = el('legend', { text: 'Ajouter des règles (une par ligne)' });
  const bulkField = labelledField(
    'rssi-bulk',
    'Liste de valeurs (« valeur » ou « valeur;CATEGORIE »)',
    bulkArea,
    'Les lignes vides et celles commençant par # sont ignorées. Un identifiant technique aléatoire est tiré pour chaque règle.',
  );
  const defaultCatField = labelledField(
    'rssi-default-cat',
    'Catégorie par défaut',
    defaultCategorySelect,
  );
  const bulkCaseText = doc.createTextNode('Casse ignorée');
  const bulkAccentText = doc.createTextNode('Accents ignorés');
  const addRulesBtn = button('Ajouter ces règles', {
    class: 'btn',
    onClick: addBulkRules,
  });
  const importCsvBtn = button('Importer un fichier CSV…', {
    class: 'btn btn--small',
    dataset: { rssiCsvImport: 'open' },
    onClick: () => {
      importCsvInput.click();
    },
  });
  const modeLegend = el('legend', { text: 'Mode de chiffrement' });
  const modeRandomText = doc.createTextNode(
    'Clé aléatoire 256 bits rendue en base 32 lisible (recommandé)',
  );
  const modePhraseText = doc.createTextNode('Phrase de passe (PBKDF2-SHA-256, 600 000 itérations)');
  const sealBtn = button('Valider et chiffrer le référentiel', {
    class: 'btn btn--primary',
    onClick: () => {
      void sealNow();
    },
  });
  const exportClearBtn = button('Télécharger la source en clair (.json)', {
    class: 'btn btn--small',
    onClick: exportClearSource,
  });

  // -- Assemblage DOM (zero innerHTML, zero style inline) -------------------

  const card = el(
    'div',
    { class: 'rssi-card' },
    el('div', { class: 'rssi-actions' }, importClearInput, loadExistingBtn, loadExistingHint),
    el('div', { class: 'rssi-grid' }, orgField, issuedField, validUntilField),
    el('label', { class: 'checkbox' }, lockToggle, lockText),
    el(
      'fieldset',
      { class: 'rssi-fieldset' },
      rulesLegend,
      bulkField,
      el(
        'div',
        { class: 'rssi-grid' },
        defaultCatField,
        el(
          'div',
          { class: 'rssi-actions' },
          el('label', { class: 'checkbox' }, bulkCaseBox, bulkCaseText),
          el('label', { class: 'checkbox' }, bulkAccentBox, bulkAccentText),
        ),
      ),
      el('div', { class: 'rssi-actions' }, addRulesBtn, importCsvInput, importCsvBtn),
      csvConflictBox,
    ),
    rulesSummary,
    rulesTableWrap,
    el(
      'fieldset',
      { class: 'rssi-fieldset' },
      modeLegend,
      el('label', { class: 'checkbox' }, modeRandomRadio, modeRandomText),
      el('label', { class: 'checkbox' }, modePhraseRadio, modePhraseText),
      phraseFields,
    ),
    errorBox,
    el('div', { class: 'rssi-actions' }, sealBtn, exportClearBtn),
    resultBox,
  );

  replaceChildren(host, card);

  // -- Bascule FR / EN (zéro écriture en stockage) --------------------------

  const setFieldLabel = (field: HTMLElement, text: string): void => {
    const lbl = field.querySelector('label');
    if (lbl !== null) lbl.textContent = text;
  };
  const setFieldHint = (field: HTMLElement, text: string): void => {
    const hint = field.querySelector('.field__hint');
    if (hint !== null) hint.textContent = text;
  };

  let langFrBtn: HTMLButtonElement | null = null;
  let langEnBtn: HTMLButtonElement | null = null;

  const applyLocale = (next: Locale): void => {
    locale = next;
    doc.documentElement.lang = next;
    doc.title = tr(
      next,
      'Espace RSSI — préparer un référentiel — Occulter',
      'CISO Space — prepare an encrypted reference — Occulter',
    );

    for (const [node, frChildren] of frOriginals.entries()) {
      const key = node.dataset['i18n'];
      if (key === undefined) continue;
      if (next === 'en') {
        const translated = RSSI_EN_STATIC[key];
        if (translated !== undefined) node.textContent = translated;
      } else {
        replaceChildren(node, ...frChildren.map((child) => child.cloneNode(true)));
      }
    }

    for (const anchor of doc.querySelectorAll<HTMLAnchorElement>('[data-localize-href]')) {
      const base = anchor.dataset['localizeHref'];
      if (base !== undefined) anchor.setAttribute('href', localizedHref(base, next));
    }
    for (const anchor of doc.querySelectorAll<HTMLAnchorElement>('[data-tutorial-href]')) {
      anchor.setAttribute('href', next === 'en' ? './how-it-works.html' : './tutoriel.html');
    }

    orgInput.setAttribute(
      'placeholder',
      tr(next, 'Ex. Boréal Outillage', 'e.g. Northwind Instruments'),
    );
    importClearInput.setAttribute(
      'aria-label',
      tr(
        next,
        'Charger un référentiel JSON en clair existant',
        'Load an existing plaintext JSON reference',
      ),
    );
    importCsvInput.setAttribute(
      'aria-label',
      tr(
        next,
        'Importer des règles depuis un fichier CSV',
        'Import rules from a CSV file',
      ),
    );
    bulkArea.setAttribute(
      'placeholder',
      tr(
        next,
        'Boréal Outillage;ENTREPRISE\nProjet Titan;REF\nClotilde Vanneste;PERSONNE',
        'Northwind Instruments;COMPANY\nProject Titan;REF\nClara Vance;PERSON',
      ),
    );

    loadExistingBtn.textContent = tr(
      next,
      'Charger un JSON source existant…',
      'Load existing JSON source…',
    );
    loadExistingHint.textContent = tr(
      next,
      'Utile pour mettre à jour un référentiel tout en conservant les identifiants de règles.',
      'Useful to update a reference while keeping existing rule IDs stable.',
    );
    setFieldLabel(orgField, tr(next, 'Nom de l’organisation', 'Organization name'));
    setFieldLabel(issuedField, tr(next, 'Date d’émission', 'Issue date'));
    setFieldLabel(validUntilField, tr(next, 'Valide jusqu’au', 'Valid until'));
    lockText.textContent = tr(
      next,
      'Verrouiller la désactivation des règles sur les postes (verrouillerDesactivation)',
      'Lock rule deactivation on workstations (verrouillerDesactivation)',
    );
    rulesLegend.textContent = tr(
      next,
      'Ajouter des règles (une par ligne)',
      'Add rules (one per line)',
    );
    setFieldLabel(
      bulkField,
      tr(
        next,
        'Liste de valeurs (« valeur » ou « valeur;CATEGORIE »)',
        'Value list (“value” or “value;CATEGORY”)',
      ),
    );
    setFieldHint(
      bulkField,
      tr(
        next,
        'Les lignes vides et celles commençant par # sont ignorées. Un identifiant technique aléatoire est tiré pour chaque règle.',
        'Blank lines and lines starting with # are ignored. A random technical ID is drawn for each rule.',
      ),
    );
    setFieldLabel(defaultCatField, tr(next, 'Catégorie par défaut', 'Default category'));
    bulkCaseText.textContent = tr(next, 'Casse ignorée', 'Ignore case');
    bulkAccentText.textContent = tr(next, 'Accents ignorés', 'Ignore accents');
    addRulesBtn.textContent = tr(next, 'Ajouter ces règles', 'Add rules');
    importCsvBtn.textContent = tr(next, 'Importer un fichier CSV…', 'Import CSV file…');
    modeLegend.textContent = tr(next, 'Mode de chiffrement', 'Encryption mode');
    modeRandomText.textContent = tr(
      next,
      'Clé aléatoire 256 bits rendue en base 32 lisible (recommandé)',
      'Random 256-bit key in readable base-32 (recommended)',
    );
    modePhraseText.textContent = tr(
      next,
      'Phrase de passe (PBKDF2-SHA-256, 600 000 itérations)',
      'Passphrase (PBKDF2-SHA-256, 600,000 iterations)',
    );
    setFieldLabel(passField, tr(next, 'Phrase de passe', 'Passphrase'));
    setFieldLabel(passConfirmField, tr(next, 'Confirmer la phrase de passe', 'Confirm passphrase'));
    sealBtn.textContent = tr(
      next,
      'Valider et chiffrer le référentiel',
      'Validate and encrypt reference',
    );
    exportClearBtn.textContent = tr(
      next,
      'Télécharger la source en clair (.json)',
      'Download plaintext source (.json)',
    );

    populateCategorySelect(next);
    renderCsvConflicts();
    renderRules();
    renderResult();

    langFrBtn?.setAttribute('aria-pressed', String(next === 'fr'));
    langEnBtn?.setAttribute('aria-pressed', String(next === 'en'));
  };

  const navTools = doc.querySelector('.masthead__tools');
  if (navTools !== null) {
    langFrBtn = button('FR', {
      class: 'btn btn--small',
      pressed: locale === 'fr',
      label: 'FR — Passer la page en français',
      onClick: () => {
        applyLocale('fr');
        announce('Page passée en français.');
      },
    });
    langEnBtn = button('EN', {
      class: 'btn btn--small',
      pressed: locale === 'en',
      label: 'EN — Switch page to English',
      onClick: () => {
        applyLocale('en');
        announce('Page switched to English.');
      },
    });
    const langGroup = el(
      'div',
      { class: 'masthead__tools', attrs: { role: 'group', 'aria-label': 'Langue / Language' } },
      langFrBtn,
      langEnBtn,
    );
    navTools.prepend(langGroup);
  }

  applyLocale(locale);

  const copyRepoBtn = doc.getElementById('rssi-copy-repo');
  if (copyRepoBtn instanceof HTMLButtonElement) {
    copyRepoBtn.addEventListener('click', () => {
      void copyToClipboard(REPOSITORY_PATH, locale).then((outcome) => {
        if (outcome.ok) {
          announce(
            tr(
              locale,
              `Chemin du dépôt copié : ${REPOSITORY_PATH}`,
              `Repository path copied: ${REPOSITORY_PATH}`,
            ),
          );
        } else {
          alert(outcome.reason);
        }
      });
    });
  }
}

if (typeof document !== 'undefined') {
  mountRssiBuilder(document);
}
