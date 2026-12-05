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

import { DEFAULT_CATEGORIES } from './core/types.ts';
import { parseReference, type ReferenceRule } from './core/reference.ts';
import { sealReference, type ReferenceEnvelope } from './core/reference-envelope.ts';
import {
  buildReferenceJson,
  defaultReferenceDates,
  parseBulkRules,
} from './core/reference-builder.ts';
import { copyToClipboard } from './core/clipboard-payload.ts';
import { REPOSITORY_PATH } from './config/legal.ts';
import { Announcer } from './ui/a11y.ts';
import { button, el, labelledField, replaceChildren } from './ui/dom.ts';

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
  return clean === '' ? 'organisation' : clean.slice(0, 40);
}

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
  for (const category of DEFAULT_CATEGORIES) {
    const option = el('option', { text: category, attrs: { value: category } });
    if (category === 'ENTREPRISE') option.selected = true;
    defaultCategorySelect.append(option);
  }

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
  const phraseFields = el(
    'div',
    { class: 'rssi-grid' },
    labelledField('rssi-pass', 'Phrase de passe', passInput),
    labelledField('rssi-pass-confirm', 'Confirmer la phrase de passe', passConfirmInput),
  );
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
    alert(`Validation refusée : ${reasons.join(' ')}`);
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
        ? 'Aucune règle ajoutée pour le moment.'
        : `${String(rules.length)} règle${rules.length > 1 ? 's' : ''} prête${rules.length > 1 ? 's' : ''} à être chiffrée${rules.length > 1 ? 's' : ''}.`;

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
          text: `${rule.casse === 'ignorer' ? 'casse ignorée' : 'casse exacte'}, ${rule.accents === 'ignorer' ? 'accents ignorés' : 'accents exacts'}`,
        }),
        el('td', { class: 'mono', text: rule.id }),
        el(
          'td',
          {},
          button('Retirer', {
            class: 'btn btn--small btn--danger',
            label: `Retirer la règle ${rule.valeur}`,
            onClick: () => {
              rules = rules.filter((item) => item.id !== rule.id);
              invalidateSealed();
              renderRules();
              announce(`Règle « ${rule.valeur} » retirée.`);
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
            el('th', { text: 'Valeur' }),
            el('th', { text: 'Catégorie' }),
            el('th', { text: 'Sensibilité' }),
            el('th', { text: 'ID technique' }),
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
      el('h3', { text: 'Référentiel chiffré prêt à distribuer' }),
      el('p', {
        text: `${sealedOrg} — ${String(rules.length)} règle${rules.length > 1 ? 's' : ''}, format occulter.reference.vault v1 (AES-GCM 256, en-tête lié en AAD).`,
      }),
    ];

    if (keyToCopy !== null) {
      nodes.push(
        el('p', {
          text: 'Clé aléatoire 256 bits à transmettre à vos utilisateurs par un canal séparé du fichier :',
        }),
        el('code', { class: 'rssi-key', text: keyToCopy, attrs: { 'data-rssi-key': 'true' } }),
      );
    } else {
      nodes.push(
        el('p', {
          class: 'muted',
          text: 'Chiffré par phrase de passe (PBKDF2-SHA-256, 600 000 itérations). La phrase n’est affichée nulle part.',
        }),
      );
    }

    const actions: HTMLElement[] = [
      button('Télécharger le référentiel chiffré (.json)', {
        class: 'btn btn--primary',
        onClick: () => {
          downloadJson(
            `occulter-referentiel-${fileSlug}.json`,
            `${JSON.stringify(envelopeToDownload, null, 2)}\n`,
          );
          announce('Fichier chiffré téléchargé localement.');
        },
      }),
    ];

    if (keyToCopy !== null) {
      actions.push(
        button('Copier la clé', {
          class: 'btn',
          onClick: () => {
            void (async () => {
              const res = await copyToClipboard(keyToCopy);
              if (res.ok) announce('Clé copiée dans le presse-papiers.');
              else alert(res.reason);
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
      showErrors(['Aucune règle saisie : ajoutez au moins une ligne.']);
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
        ? 'Toutes ces règles figuraient déjà dans la liste.'
        : `${String(added)} règle${added > 1 ? 's' : ''} ajoutée${added > 1 ? 's' : ''}.`,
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
        `Source chargée : ${parsed.reference.organisation} (${String(rules.length)} règles, identifiants conservés).`,
      );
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
        showErrors(['Saisissez une phrase de passe.']);
        return;
      }
      if (p1 !== p2) {
        showErrors(['Les deux saisies de la phrase de passe ne correspondent pas.']);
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
    announce(`Référentiel de ${sealedOrg} chiffré localement.`);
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
    announce('Source JSON en clair exportée localement (à conserver en lieu sûr pour les mises à jour).');
  };

  // -- Assemblage DOM (zero innerHTML, zero style inline) -------------------

  const card = el(
    'div',
    { class: 'rssi-card' },
    el(
      'div',
      { class: 'rssi-actions' },
      importClearInput,
      button('Charger un JSON source existant…', {
        class: 'btn btn--small',
        onClick: () => {
          importClearInput.click();
        },
      }),
      el('span', {
        class: 'muted',
        text: 'Utile pour mettre à jour un référentiel tout en conservant les identifiants de règles.',
      }),
    ),
    el(
      'div',
      { class: 'rssi-grid' },
      labelledField('rssi-org', 'Nom de l’organisation', orgInput),
      labelledField('rssi-issued', 'Date d’émission', issuedInput),
      labelledField('rssi-valid-until', 'Valide jusqu’au', validUntilInput),
    ),
    el(
      'label',
      { class: 'checkbox' },
      lockToggle,
      'Verrouiller la désactivation des règles sur les postes (verrouillerDesactivation)',
    ),
    el(
      'fieldset',
      { class: 'rssi-fieldset' },
      el('legend', { text: 'Ajouter des règles (une par ligne)' }),
      labelledField(
        'rssi-bulk',
        'Liste de valeurs (« valeur » ou « valeur;CATEGORIE »)',
        bulkArea,
        'Les lignes vides et celles commençant par # sont ignorées. Un identifiant technique aléatoire est tiré pour chaque règle.',
      ),
      el(
        'div',
        { class: 'rssi-grid' },
        labelledField('rssi-default-cat', 'Catégorie par défaut', defaultCategorySelect),
        el(
          'div',
          { class: 'rssi-actions' },
          el('label', { class: 'checkbox' }, bulkCaseBox, 'Casse ignorée'),
          el('label', { class: 'checkbox' }, bulkAccentBox, 'Accents ignorés'),
        ),
      ),
      el(
        'div',
        { class: 'rssi-actions' },
        button('Ajouter ces règles', {
          class: 'btn',
          onClick: addBulkRules,
        }),
      ),
    ),
    rulesSummary,
    rulesTableWrap,
    el(
      'fieldset',
      { class: 'rssi-fieldset' },
      el('legend', { text: 'Mode de chiffrement' }),
      el(
        'label',
        { class: 'checkbox' },
        modeRandomRadio,
        'Clé aléatoire 256 bits rendue en base 32 lisible (recommandé)',
      ),
      el(
        'label',
        { class: 'checkbox' },
        modePhraseRadio,
        'Phrase de passe (PBKDF2-SHA-256, 600 000 itérations)',
      ),
      phraseFields,
    ),
    errorBox,
    el(
      'div',
      { class: 'rssi-actions' },
      button('Valider et chiffrer le référentiel', {
        class: 'btn btn--primary',
        onClick: () => {
          void sealNow();
        },
      }),
      button('Télécharger la source en clair (.json)', {
        class: 'btn btn--small',
        onClick: exportClearSource,
      }),
    ),
    resultBox,
  );

  replaceChildren(host, card);
  renderRules();

  const copyRepoBtn = doc.getElementById('rssi-copy-repo');
  if (copyRepoBtn instanceof HTMLButtonElement) {
    copyRepoBtn.addEventListener('click', () => {
      void copyToClipboard(REPOSITORY_PATH).then((outcome) => {
        if (outcome.ok) {
          announcer?.announce(`Chemin du dépôt copié : ${REPOSITORY_PATH}`);
        } else {
          announcer?.alert(outcome.reason);
        }
      });
    });
  }
}

if (typeof document !== 'undefined') {
  mountRssiBuilder(document);
}
