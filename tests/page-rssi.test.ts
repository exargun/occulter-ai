// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { beforeEach, describe, expect, it } from 'vitest';
import axe from 'axe-core';
import {
  buildReferenceJson,
  defaultReferenceDates,
  generateRuleId,
  parseBulkRules,
} from '../src/core/reference-builder.ts';
import { parseReference } from '../src/core/reference.ts';
import { isReferenceEnvelope, openReference } from '../src/core/reference-envelope.ts';
import { mountRssiBuilder } from '../src/rssi.ts';

const HTML = readFileSync('rssi.html', 'utf8');

describe('src/core/reference-builder (moteur pur)', () => {
  it('génère des identifiants aléatoires distincts', () => {
    const ids = new Set(Array.from({ length: 20 }, () => generateRuleId()));
    expect(ids.size).toBe(20);
    for (const id of ids) {
      expect(id).toMatch(/^r[0-9a-f]{12}$/u);
    }
  });

  it('calcule des dates ISO valides espacées d’un an', () => {
    const dates = defaultReferenceDates(new Date('2026-12-04T12:00:00Z'));
    expect(dates).toStrictEqual({
      emisLe: '2026-12-04',
      valideJusquau: '2027-12-04',
    });
  });

  it('analyse la saisie en masse avec séparateurs, commentaires et normalisation de catégorie', () => {
    let seq = 0;
    const res = parseBulkRules(
      [
        '# Commentaire ignoré',
        '',
        'Boréal Outillage',
        'Projet Titan;réf. interne',
        'Clotilde Vanneste,PERSONNE',
      ].join('\n'),
      { categorie: 'ENTREPRISE', casse: 'ignorer', accents: 'respecter' },
      () => `r-test-${String(++seq)}`,
    );

    expect(res.errors).toStrictEqual([]);
    expect(res.rules).toStrictEqual([
      {
        id: 'r-test-1',
        kind: 'literal',
        valeur: 'Boréal Outillage',
        categorie: 'ENTREPRISE',
        casse: 'ignorer',
        accents: 'respecter',
      },
      {
        id: 'r-test-2',
        kind: 'literal',
        valeur: 'Projet Titan',
        categorie: 'REF_INTERNE',
        casse: 'ignorer',
        accents: 'respecter',
      },
      {
        id: 'r-test-3',
        kind: 'literal',
        valeur: 'Clotilde Vanneste',
        categorie: 'PERSONNE',
        casse: 'ignorer',
        accents: 'respecter',
      },
    ]);
  });

  it('valide le JSON produit via parseReference et refuse un brouillon incomplet', () => {
    const bad = buildReferenceJson({
      organisation: '',
      emisLe: '2026-12-04',
      valideJusquau: '2027-12-04',
      verrouillerDesactivation: false,
      regles: [],
    });
    expect(bad.ok).toBe(false);

    const good = buildReferenceJson({
      organisation: 'Boréal Outillage',
      emisLe: '2026-12-04',
      valideJusquau: '2027-12-04',
      verrouillerDesactivation: true,
      regles: [
        {
          id: 'r1a2b3c4d5e6',
          kind: 'literal',
          valeur: 'Boréal Outillage',
          categorie: 'ENTREPRISE',
          casse: 'ignorer',
          accents: 'respecter',
        },
      ],
    });
    expect(good.ok).toBe(true);
    if (!good.ok) return;
    expect(good.reference.verrouillerDesactivation).toBe(true);
    expect(parseReference(good.json).ok).toBe(true);
  });
});

describe('page rssi.html : structure statique, Option C et invariants', () => {
  it('expose une hiérarchie de titres sans saut et zéro URL externe', () => {
    const niveaux = [...HTML.matchAll(/<h([1-6])[^>]*>/gu)].map((m) => Number(m[1]));
    expect(niveaux[0]).toBe(1);
    expect(niveaux.filter((n) => n === 1)).toHaveLength(1);
    for (let i = 1; i < niveaux.length; i += 1) {
      expect((niveaux[i] ?? 1) - (niveaux[i - 1] ?? 1)).toBeLessThanOrEqual(1);
    }
    expect([...HTML.matchAll(/https?:\/\/[^\s"'<>]+/gu)].map((m) => m[0])).toStrictEqual([]);
  });

  it('documente le format ouvert et la commande CLI d’intégration SI (Option C)', () => {
    expect(HTML).toContain('occulter.reference');
    expect(HTML).toContain('npm run reference:seal');
    expect(HTML).toContain('OCCULTER_REFERENCE_PASSPHRASE');
    expect(HTML).toContain('Apache 2.0');
  });

  it('ne touche ni localStorage ni sessionStorage au montage (invariant 3)', () => {
    localStorage.clear();
    sessionStorage.clear();

    const parsed = new DOMParser().parseFromString(HTML, 'text/html');
    document.replaceChild(
      document.importNode(parsed.documentElement, true),
      document.documentElement,
    );
    mountRssiBuilder(document);

    expect(localStorage.length).toBe(0);
    expect(sessionStorage.length).toBe(0);
  });
});

describe('constructeur RSSI dans le navigateur (Option B) et accessibilité', () => {
  beforeEach(() => {
    const parsed = new DOMParser().parseFromString(HTML, 'text/html');
    document.replaceChild(
      document.importNode(parsed.documentElement, true),
      document.documentElement,
    );
    mountRssiBuilder(document);
  });

  const parTexte = (libelle: string): HTMLButtonElement => {
    const found = [...document.querySelectorAll('button')].find((b) => b.textContent === libelle);
    if (found === undefined) throw new Error(`bouton absent : ${libelle}`);
    return found;
  };

  it('construit, chiffre en mode aléatoire et produit une enveloppe ouvrable par sa clé', async () => {
    const org = document.getElementById('rssi-org');
    const bulk = document.getElementById('rssi-bulk');
    if (!(org instanceof HTMLInputElement) || !(bulk instanceof HTMLTextAreaElement)) {
      throw new Error('champs constructeur absents');
    }

    org.value = 'Boréal Outillage';
    bulk.value = 'Boréal Outillage;ENTREPRISE\nProjet Titan;REF';
    parTexte('Ajouter ces règles').click();

    expect(document.querySelectorAll('#rssi-builder-root tbody tr')).toHaveLength(2);

    // Activer verrouillerDesactivation.
    const lockBox = [...document.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')].find(
      (input) => input.parentElement?.textContent.includes('verrouillerDesactivation') === true,
    );
    if (lockBox === undefined) throw new Error('case verrouillerDesactivation absente');
    lockBox.checked = true;

    // Capturer le Blob telecharge lors du clic sur « Telecharger le referentiel chiffre ».
    let capturedBlob: Blob | null = null;
    const origCreate = URL.createObjectURL.bind(URL);
    const origRevoke = URL.revokeObjectURL.bind(URL);
    URL.createObjectURL = (obj: Blob | MediaSource): string => {
      if (obj instanceof Blob) capturedBlob = obj;
      return 'blob:mock';
    };
    URL.revokeObjectURL = (): void => {
      /* no-op en test */
    };

    try {
      parTexte('Valider et chiffrer le référentiel').click();

      // Attendre le chiffrement Web Crypto asynchrone.
      await new Promise((resolve) => setTimeout(resolve, 40));

      const keyNode = document.querySelector('[data-rssi-key="true"]');
      expect(keyNode).not.toBeNull();
      const key = keyNode?.textContent.trim() ?? '';
      expect(key.length).toBeGreaterThan(20);

      parTexte('Télécharger le référentiel chiffré (.json)').click();
      expect(capturedBlob).not.toBeNull();

      const rawEnvelope: unknown = JSON.parse(await (capturedBlob as unknown as Blob).text());
      expect(isReferenceEnvelope(rawEnvelope)).toBe(true);
      if (!isReferenceEnvelope(rawEnvelope)) return;

      const decrypted = await openReference(rawEnvelope, key);
      const parsed = parseReference(decrypted);
      expect(parsed.ok).toBe(true);
      if (!parsed.ok) return;

      expect(parsed.reference.organisation).toBe('Boréal Outillage');
      expect(parsed.reference.verrouillerDesactivation).toBe(true);
      expect(parsed.reference.regles).toHaveLength(2);
    } finally {
      URL.createObjectURL = origCreate;
      URL.revokeObjectURL = origRevoke;
    }
  });

  it('refuse deux phrases de passe différentes en mode phrase', async () => {
    const org = document.getElementById('rssi-org') as HTMLInputElement;
    const bulk = document.getElementById('rssi-bulk') as HTMLTextAreaElement;
    org.value = 'ACME';
    bulk.value = 'ACME;ENTREPRISE';
    parTexte('Ajouter ces règles').click();

    const radioPhrase = document.querySelector<HTMLInputElement>(
      'input[name="rssi-mode"][value="phrase"]',
    );
    if (radioPhrase === null) throw new Error('radio phrase absent');
    radioPhrase.checked = true;
    radioPhrase.dispatchEvent(new Event('change'));

    (document.getElementById('rssi-pass') as HTMLInputElement).value = 'phrase-un';
    (document.getElementById('rssi-pass-confirm') as HTMLInputElement).value = 'phrase-deux';

    parTexte('Valider et chiffrer le référentiel').click();
    await new Promise((resolve) => setTimeout(resolve, 20));

    expect(document.querySelector('[data-rssi-key="true"]')).toBeNull();
    expect(document.getElementById('rssi-builder-root')?.textContent).toContain(
      'ne correspondent pas',
    );
  });

  it('ne présente aucune violation WCAG 2.2 AA sous axe-core', async () => {
    const resultats = await axe.run(document.body, {
      resultTypes: ['violations'],
    });
    const lisibles = resultats.violations.map((v) => `${v.id} (${String(v.nodes.length)})`);
    expect(lisibles).toStrictEqual([]);
  });
});
