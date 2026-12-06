// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it, beforeEach } from 'vitest';
import axe from 'axe-core';

import {
  applyCsvReferenceImport,
  applyCsvRegistryImport,
  isLikelyCsvFile,
  parseCsvRules,
  planCsvReferenceImport,
  planCsvRegistryImport,
} from '../src/core/csv-import.ts';
import { Registry } from '../src/core/registry.ts';
import { formatToken } from '../src/core/tokens.ts';
import type { ReferenceRule } from '../src/core/reference.ts';
import { Persistence } from '../src/core/storage.ts';
import { AppController } from '../src/ui/app-controller.ts';
import { AppView } from '../src/ui/app-view.ts';
import { NetworkAudit } from '../src/ui/net-audit.ts';
import { mountRssiBuilder } from '../src/rssi.ts';

const INDEX_HTML = readFileSync(resolve(process.cwd(), 'index.html'), 'utf8');
const RSSI_HTML = readFileSync(resolve(process.cwd(), 'rssi.html'), 'utf8');

function loadDom(html: string): void {
  const parsed = new DOMParser().parseFromString(html, 'text/html');
  document.replaceChild(
    document.importNode(parsed.documentElement, true),
    document.documentElement,
  );
}

function makeFile(name: string, content: string, type = 'text/csv'): File {
  const file = new File([content], name, { type });
  Object.defineProperty(file, 'text', {
    value: () => Promise.resolve(content),
  });
  return file;
}

describe('csv-import — analyse RFC 4180 et tolérances tableur', () => {
  it('détecte correctement un fichier CSV vs JSON', () => {
    expect(isLikelyCsvFile('clients.csv', 'valeur;categorie\nAcme;ENTREPRISE')).toBe(true);
    expect(isLikelyCsvFile('export.tsv', 'Acme\tCOMPANY')).toBe(true);
    expect(isLikelyCsvFile('favoris.json', '{"format":"occulter.favorites.export"}')).toBe(false);
    expect(isLikelyCsvFile('liste.txt', 'Acme;ENTREPRISE')).toBe(true);
  });

  it('lit un CSV Excel UTF-8 avec BOM, en-têtes FR, colonnes supplémentaires et guillemets', () => {
    const csv =
      '\uFEFFNotes;Catégorie;Valeur;Casse;Accents\r\n' +
      '# commentaire ignoré\r\n' +
      'Client historique;entreprise;"Boréal; ""Outillage""";insensible;oui\r\n' +
      'Interne;REF;Projet Orion;sensible;non\r\n';

    const parsed = parseCsvRules(csv);
    expect(parsed.delimiter).toBe(';');
    expect(parsed.hasHeader).toBe(true);
    expect(parsed.issues).toStrictEqual([]);
    expect(parsed.rows).toHaveLength(2);
    expect(parsed.rows[0]).toMatchObject({
      value: 'Boréal; "Outillage"',
      category: 'ENTREPRISE',
      caseInsensitive: true,
      accentInsensitive: true,
    });
    expect(parsed.rows[1]).toMatchObject({
      value: 'Projet Orion',
      category: 'REF',
      caseInsensitive: false,
      accentInsensitive: false,
    });
  });

  it('lit un CSV sans en-tête séparé par virgules avec guillemets et catégorie par défaut', () => {
    const csv = '"Acme, Inc.",COMPANY\nClara Vance\n';
    const parsed = parseCsvRules(csv, { defaultCategory: 'OTHER', locale: 'en' });
    expect(parsed.delimiter).toBe(',');
    expect(parsed.hasHeader).toBe(false);
    expect(parsed.rows).toHaveLength(2);
    expect(parsed.rows[0]?.value).toBe('Acme, Inc.');
    expect(parsed.rows[0]?.category).toBe('COMPANY');
    expect(parsed.rows[1]?.value).toBe('Clara Vance');
    expect(parsed.rows[1]?.category).toBe('OTHER');
  });

  it('fusionne les doublons internes identiques et signale les conflits internes', () => {
    const csv = [
      'valeur;categorie',
      'Boréal;ENTREPRISE',
      'boréal;ENTREPRISE',
      'Boréal;PROJET',
    ].join('\n');

    const parsed = parseCsvRules(csv);
    expect(parsed.rows).toHaveLength(1);
    expect(parsed.rows[0]?.category).toBe('ENTREPRISE');
    expect(parsed.internalDuplicates).toBe(1);
    expect(parsed.internalConflicts).toHaveLength(1);
    expect(parsed.internalConflicts[0]).toMatchObject({
      value: 'Boréal',
      firstCategory: 'ENTREPRISE',
      conflictingCategory: 'PROJET',
    });
  });

  it('signale les erreurs de format sans interrompre les lignes valides', () => {
    const csv = [
      'valeur;categorie;casse',
      ';ENTREPRISE;oui',
      'Valide;!!!;oui',
      'OptionMauvaise;ENTREPRISE;peut-etre',
      'BonneLigne;ENTREPRISE;non',
    ].join('\n');

    const parsed = parseCsvRules(csv);
    expect(parsed.rows).toHaveLength(1);
    expect(parsed.rows[0]?.value).toBe('BonneLigne');
    expect(parsed.issues).toHaveLength(3);
  });
});

describe('csv-import — planification et résolution des conflits sur le Registre', () => {
  it('classe nouvelles entrées, promotions, doublons, conflits et collisions RSSI', () => {
    const reg = new Registry();
    const fav = reg.add({ value: 'Dupont', category: 'NOM', scope: 'favorite' });
    const temp = reg.add({ value: 'Projet Alpha', category: 'REF', scope: 'temporary' });
    reg.add({ value: 'Boréal', category: 'ENTREPRISE', scope: 'favorite' });
    reg.add({ value: 'SecretCorp', category: 'ENTREPRISE', scope: 'reference' });

    const parsed = parseCsvRules(
      [
        'valeur;categorie',
        'NouveauClient;ENTREPRISE',
        'Boréal;ENTREPRISE',
        'Projet Alpha;REF',
        'Dupont;ENTREPRISE',
        'SecretCorp;AUTRE',
      ].join('\n'),
    );

    const plan = planCsvRegistryImport(reg, parsed.rows);
    expect(plan.fresh.map((r) => r.value)).toStrictEqual(['NouveauClient']);
    expect(plan.exactDuplicates.map((r) => r.value)).toStrictEqual(['Boréal']);
    expect(plan.promotions.map((p) => p.existingId)).toStrictEqual([temp.id]);
    expect(plan.conflicts).toHaveLength(1);
    expect(plan.conflicts[0]).toMatchObject({
      existingId: fav.id,
      existingCategory: 'NOM',
      kind: 'category',
    });
    expect(plan.referenceConflicts).toHaveLength(1);
    expect(plan.referenceConflicts[0]?.existingValue).toBe('SecretCorp');

    // Mode keep-existing : Dupont reste NOM_1, SecretCorp intouché.
    const reportKeep = applyCsvRegistryImport(reg, plan, 'keep-existing');
    expect(reportKeep).toStrictEqual({
      added: 1,
      promoted: 1,
      updated: 0,
      skippedDuplicates: 1,
      skippedConflicts: 1,
      skippedReferenceConflicts: 1,
    });
    expect(reg.get(fav.id)?.category).toBe('NOM');
    expect(reg.get(temp.id)?.scope).toBe('favorite');
    expect(reg.findByValue('SecretCorp', 'reference')?.category).toBe('ENTREPRISE');
    expect(reg.findByValue('SecretCorp', 'favorite')).toBeUndefined();
  });

  it('met à jour les conflits en mode overwrite-conflicts en préservant la monotonie des jetons et sans toucher au RSSI', () => {
    const reg = new Registry();
    const fav = reg.add({ value: 'Dupont', category: 'NOM', scope: 'favorite' });
    const oldToken = formatToken(fav.category, fav.index);
    reg.add({ value: 'Boréal', category: 'ENTREPRISE', scope: 'favorite' });
    const rssiRule = reg.add({ value: 'SecretCorp', category: 'ENTREPRISE', scope: 'reference' });

    const parsed = parseCsvRules('valeur;categorie\nDupont;ENTREPRISE\nSecretCorp;NOM\n');
    const plan = planCsvRegistryImport(reg, parsed.rows);
    const report = applyCsvRegistryImport(reg, plan, 'overwrite-conflicts');

    expect(report.updated).toBe(1);
    expect(report.skippedReferenceConflicts).toBe(1);

    const updated = reg.get(fav.id);
    expect(updated?.category).toBe('ENTREPRISE');
    expect(updated?.index).toBe(3); // Boréal=1, SecretCorp=2, donc Dupont=3 (monotone)
    expect(formatToken(updated?.category ?? '', updated?.index ?? 0)).not.toBe(oldToken);
    // Le référentiel RSSI reste strictement intouché.
    expect(reg.get(rssiRule.id)?.category).toBe('ENTREPRISE');
  });
});

describe('csv-import — constructeur RSSI (conservation des identifiants)', () => {
  it('conserve rule.id lors de la mise à jour d’une règle en conflit', () => {
    const existing: ReferenceRule[] = [
      {
        id: 'r001122334455',
        kind: 'literal',
        valeur: 'Dupont',
        categorie: 'NOM',
        casse: 'ignorer',
        accents: 'respecter',
      },
    ];
    const parsed = parseCsvRules('valeur;categorie\nDupont;ENTREPRISE\nNouveau;REF\n');
    const plan = planCsvReferenceImport(existing, parsed.rows);
    expect(plan.conflicts).toHaveLength(1);
    expect(plan.fresh).toHaveLength(1);

    const applied = applyCsvReferenceImport(existing, plan, 'overwrite-conflicts', () => 'r999999999999');
    expect(applied.updated).toBe(1);
    expect(applied.added).toBe(1);
    expect(applied.rules[0]).toMatchObject({
      id: 'r001122334455',
      valeur: 'Dupont',
      categorie: 'ENTREPRISE',
    });
    expect(applied.rules[1]).toMatchObject({
      id: 'r999999999999',
      valeur: 'Nouveau',
      categorie: 'REF',
    });
  });
});

describe('csv-import — flux UI (Favoris + Constructeur RSSI + axe-core)', () => {
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
  });

  it('ouvre la modale d’aperçu/conflit CSV dans le registre, résout les conflits et passe axe-core', async () => {
    loadDom(INDEX_HTML);
    const persistence = new Persistence({ session: sessionStorage, local: localStorage });
    const app = new AppController({ persistence, pbkdf2Iterations: 1000 });
    new AppView({ app, persistence, network: new NetworkAudit(), root: document });
    app.hydrate();

    app.addEntry({ value: 'Dupont', category: 'NOM', scope: 'favorite' });

    const fileInput = document.querySelector<HTMLInputElement>(
      'input[aria-label="Importer des favoris"]',
    );
    expect(fileInput).not.toBeNull();
    const csvFile = makeFile(
      'clients.csv',
      'valeur;categorie\nDupont;ENTREPRISE\nBoréal;ENTREPRISE\n',
    );
    Object.defineProperty(fileInput, 'files', { value: [csvFile], configurable: true });
    fileInput?.dispatchEvent(new Event('change'));

    await new Promise((r) => setTimeout(r, 20));

    // La modale d'aperçu est ouverte et signale le conflit sur Dupont.
    const dialog = document.querySelector<HTMLElement>('[role="dialog"]');
    expect(dialog?.textContent).toContain('conflit');
    expect(dialog?.textContent).toContain('Dupont');

    // Conformité WCAG 2.2 AA sur la modale d'import CSV.
    const axeResult = await axe.run(document.body, { resultTypes: ['violations'] });
    expect(axeResult.violations).toStrictEqual([]);

    // Choisir « Mettre à jour les entrées en conflit » puis appliquer.
    const overwriteRadio = document.querySelector<HTMLInputElement>(
      'input[name="csv-conflict-resolution"][value="overwrite-conflicts"]',
    );
    expect(overwriteRadio).not.toBeNull();
    if (overwriteRadio !== null) {
      overwriteRadio.checked = true;
      overwriteRadio.dispatchEvent(new Event('change'));
    }

    const applyBtn = document.querySelector<HTMLButtonElement>('[data-csv-confirm="apply"]');
    applyBtn?.click();
    await new Promise((r) => setTimeout(r, 20));

    expect(app.registry.findByValue('Boréal', 'favorite')?.category).toBe('ENTREPRISE');
    expect(app.registry.findByValue('Dupont', 'favorite')?.category).toBe('ENTREPRISE');
  });

  it('détecte et résout les conflits CSV dans le constructeur RSSI', async () => {
    loadDom(RSSI_HTML);
    mountRssiBuilder(document);

    // Ajouter d'abord une règle via saisie en masse.
    const bulk = document.querySelector<HTMLTextAreaElement>('#rssi-bulk');
    expect(bulk).not.toBeNull();
    if (bulk !== null) bulk.value = 'Dupont;NOM';
    const addBtn = [...document.querySelectorAll('button')].find(
      (b) => b.textContent === 'Ajouter ces règles',
    );
    addBtn?.click();

    // Importer un CSV en conflit sur Dupont + une nouvelle règle.
    const csvInput = document.querySelector<HTMLInputElement>(
      'input[aria-label="Importer des règles depuis un fichier CSV"]',
    );
    expect(csvInput).not.toBeNull();
    const file = makeFile('rules.csv', 'valeur;categorie\nDupont;ENTREPRISE\nProjet Titan;REF\n');
    Object.defineProperty(csvInput, 'files', { value: [file], configurable: true });
    csvInput?.dispatchEvent(new Event('change'));

    await new Promise((r) => setTimeout(r, 20));

    const overwriteBtn = document.querySelector<HTMLButtonElement>(
      '[data-rssi-csv-action="overwrite"]',
    );
    expect(overwriteBtn).not.toBeNull();
    overwriteBtn?.click();

    const tableText = document.querySelector('.rssi-table-wrap')?.textContent ?? '';
    expect(tableText).toContain('Dupont');
    expect(tableText).toContain('ENTREPRISE');
    expect(tableText).toContain('Projet Titan');
    expect(tableText).toContain('REF');
  });
});
