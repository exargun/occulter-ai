// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { AppController } from '../src/ui/app-controller.ts';
import { AppView } from '../src/ui/app-view.ts';
import { listResources, NetworkAudit } from '../src/ui/net-audit.ts';
import { Persistence, STORAGE_KEYS, type StorageLike } from '../src/core/storage.ts';
import { importFavorites } from '../src/core/portability.ts';
import { installReference } from '../src/core/reference-install.ts';
import { openVault, VaultUnlockError, type VaultEnvelope } from '../src/core/crypto-vault.ts';
import {
  openReference,
  ReferenceUnlockError,
  sealReference,
  type ReferenceEnvelope,
} from '../src/core/reference-envelope.ts';
import { UNDETECTED_CATEGORIES } from '../src/core/detectors.ts';
import { storageLifetime } from '../src/config/legal.ts';
import { sealReferenceContent } from '../scripts/seal-reference.ts';

class FakeStorage implements StorageLike {
  readonly map = new Map<string, string>();
  getItem(key: string): string | null {
    return this.map.get(key) ?? null;
  }
  setItem(key: string, value: string): void {
    this.map.set(key, value);
  }
  removeItem(key: string): void {
    this.map.delete(key);
  }
  get length(): number {
    return this.map.size;
  }
  key(index: number): string | null {
    return [...this.map.keys()][index] ?? null;
  }
}

function monterUi(local: FakeStorage = new FakeStorage()): {
  app: AppController;
  view: AppView;
  persistence: Persistence;
  local: FakeStorage;
  session: FakeStorage;
} {
  const html = readFileSync('index.html', 'utf8');
  const parsed = new DOMParser().parseFromString(html, 'text/html');
  document.replaceChild(
    document.importNode(parsed.documentElement, true),
    document.documentElement,
  );
  const session = new FakeStorage();
  const persistence = new Persistence({ session, local });
  const app = new AppController({ persistence, pbkdf2Iterations: 1_000 });
  const view = new AppView({ app, persistence, network: new NetworkAudit(), root: document });
  app.hydrate();
  return { app, view, persistence, local, session };
}

describe('correctifs d’audit : invariants et intégration RSSI', () => {
  it('hydrate() charge le plancher de compteurs du référentiel (invariant 7)', () => {
    const local = new FakeStorage();
    const persistence1 = new Persistence({ session: new FakeStorage(), local });
    persistence1.raiseReferenceCounters({ SOCIETE: 3 });

    const persistence2 = new Persistence({ session: new FakeStorage(), local });
    const app = new AppController({ persistence: persistence2, pbkdf2Iterations: 1_000 });
    app.hydrate();

    const created = app.addEntry({ value: 'Nouvelle Société', category: 'SOCIETE' });
    expect(created?.index).toBe(4);
  });

  it('importFavorites ne convertit jamais une règle RSSI en favori personnel', () => {
    const { app, persistence } = monterUi();
    installReference(app.registry, persistence, {
      organisation: 'ACME',
      emisLe: '2026-11-27',
      valideJusquau: '2027-11-27',
      verrouillerDesactivation: false,
      regles: [
        {
          id: 'r-1',
          kind: 'literal',
          valeur: 'Boréal Outillage',
          categorie: 'ENTREPRISE',
          casse: 'ignorer',
          accents: 'respecter',
        },
      ],
    });
    app.markReferenceUnlocked(false);

    const report = importFavorites(app.registry, [
      {
        id: 'fav-import-1',
        value: 'Boréal Outillage',
        category: 'ENTREPRISE',
        index: 1,
        scope: 'favorite',
        active: true,
        caseInsensitive: true,
        accentInsensitive: false,
        createdAt: 100,
      },
    ]);

    expect(report.reindexed).toBe(1);
    const refRule = app.registry.get('ref-r-1');
    expect(refRule?.scope).toBe('reference');
    expect(refRule?.index).toBe(1);
    const favorites = app.registry.byScope('favorite');
    expect(favorites).toHaveLength(1);
    expect(favorites[0]?.index).toBe(2);
  });

  it('verrouillerDesactivation bloque toggleEntryActive et masque le bouton dans la vue', () => {
    const { app, persistence } = monterUi();
    installReference(app.registry, persistence, {
      organisation: 'ACME',
      emisLe: '2026-11-27',
      valideJusquau: '2027-11-27',
      verrouillerDesactivation: true,
      regles: [
        {
          id: 'r-lock',
          kind: 'literal',
          valeur: 'Projet Titan',
          categorie: 'REF',
          casse: 'ignorer',
          accents: 'respecter',
        },
      ],
    });
    app.markReferenceUnlocked(true);

    app.toggleEntryActive('ref-r-lock');
    expect(app.registry.get('ref-r-lock')?.active).toBe(true);

    const actions = [...document.querySelectorAll('.entry .entry__actions button')].map((b) =>
      b.textContent.trim(),
    );
    expect(actions).not.toContain('Désactiver');
    expect(document.querySelector('.entry .entry__actions')?.textContent).toContain(
      'Verrouillé par le référentiel',
    );
  });

  it('basculer une règle RSSI n’écrit pas dans les favoris en localStorage', () => {
    const { app, persistence, local } = monterUi();
    installReference(app.registry, persistence, {
      organisation: 'ACME',
      emisLe: '2026-11-27',
      valideJusquau: '2027-11-27',
      verrouillerDesactivation: false,
      regles: [
        {
          id: 'r-toggle',
          kind: 'literal',
          valeur: 'Boréal',
          categorie: 'ENTREPRISE',
          casse: 'ignorer',
          accents: 'respecter',
        },
      ],
    });
    app.markReferenceUnlocked(false);

    app.toggleEntryActive('ref-r-toggle');
    expect(app.registry.get('ref-r-toggle')?.active).toBe(false);
    expect(local.getItem(STORAGE_KEYS.favorites)).toBeNull();
    expect(local.getItem(STORAGE_KEYS.favoriteCounters)).toBeNull();
  });

  it('purgeSession() verrouille aussi le référentiel RSSI et aligne la durée de vie légale', () => {
    const { app, persistence } = monterUi();
    installReference(app.registry, persistence, {
      organisation: 'ACME',
      emisLe: '2026-11-27',
      valideJusquau: '2027-11-27',
      verrouillerDesactivation: true,
      regles: [
        {
          id: 'r-purge',
          kind: 'literal',
          valeur: 'Confidentiel SA',
          categorie: 'ENTREPRISE',
          casse: 'ignorer',
          accents: 'respecter',
        },
      ],
    });
    app.markReferenceUnlocked(true);

    app.purgeSession();

    expect(app.snapshot().reference).toBe('locked');
    expect(app.snapshot().referenceLockDeactivation).toBe(false);
    expect(app.registry.byScope('reference')).toHaveLength(0);
    expect(persistence.readReferenceTokens()['r-purge']).toStrictEqual({
      categorie: 'ENTREPRISE',
      index: 1,
    });
    expect(storageLifetime(STORAGE_KEYS.referenceTokens)).not.toContain('purge de session');
  });

  it('diagnosticDesOrphelines nomme le référentiel RSSI verrouillé au lieu de déclarer les valeurs perdues', () => {
    const local = new FakeStorage();
    local.setItem(
      STORAGE_KEYS.referenceVault,
      JSON.stringify({
        format: 'occulter.reference.vault',
        version: 1,
        mode: 'aleatoire',
        cipher: { name: 'AES-GCM', iv: 'AAAAAAAAAAAAAAAA' },
        ciphertext: 'AAAA',
      }),
    );
    monterUi(local);

    const zone = document.getElementById('llm-input');
    if (!(zone instanceof HTMLTextAreaElement)) throw new Error('zone 2 absente');
    zone.value = 'Analyse pour [ENTREPRISE_1].';
    zone.dispatchEvent(new Event('input', { bubbles: true }));

    const note = document.querySelector('.note--warning')?.textContent ?? '';
    expect(note).toContain('référentiel RSSI est verrouillé');
    expect(note).not.toContain('plus récupérables');
  });

  it('la tranche du volet replié distingue les règles du référentiel des temporaires', () => {
    const { app, persistence } = monterUi();
    installReference(app.registry, persistence, {
      organisation: 'ACME',
      emisLe: '2026-11-27',
      valideJusquau: '2027-11-27',
      verrouillerDesactivation: false,
      regles: [
        {
          id: 'r-rail',
          kind: 'literal',
          valeur: 'ACME',
          categorie: 'ENTREPRISE',
          casse: 'ignorer',
          accents: 'respecter',
        },
      ],
    });
    app.markReferenceUnlocked(false);

    const railLabel =
      document.querySelector('.aside__rail [aria-label]')?.getAttribute('aria-label') ?? '';
    expect(railLabel).toContain('1 règles du référentiel');
    expect(railLabel).toContain('0 temporaires');
  });
});

describe('durcissement réseau, crypto et catégories sémantiques', () => {
  it('net-audit refuse un domaine malveillant qui commence par l’origine', () => {
    const original = performance.getEntriesByType.bind(performance);
    performance.getEntriesByType = (type: string): PerformanceEntryList => {
      if (type !== 'resource') return [];
      return [
        {
          name: 'https://occulter-ai.com/build/index.js',
          initiatorType: 'script',
          transferSize: 100,
        },
        {
          name: 'https://occulter-ai.com.evil.example/exfil.js',
          initiatorType: 'script',
          transferSize: 512,
        },
      ] as unknown as PerformanceEntryList;
    };

    try {
      const resources = listResources('https://occulter-ai.com');
      expect(resources[0]?.sameOrigin).toBe(true);
      expect(resources[1]?.sameOrigin).toBe(false);
    } finally {
      performance.getEntriesByType = original;
    }
  });

  it('openVault et openReference lèvent leur erreur métier sur base64 corrompu', async () => {
    const badVault: VaultEnvelope = {
      format: 'occulter.vault',
      version: 1,
      kdf: { name: 'PBKDF2', hash: 'SHA-256', iterations: 1_000, salt: '@@@non-base64@@@' },
      cipher: { name: 'AES-GCM', iv: '@@@' },
      ciphertext: '@@@',
    };
    await expect(openVault(badVault, 'secret')).rejects.toBeInstanceOf(VaultUnlockError);

    const badRef: ReferenceEnvelope = {
      format: 'occulter.reference.vault',
      version: 1,
      mode: 'aleatoire',
      cipher: { name: 'AES-GCM', iv: '@@@' },
      ciphertext: '@@@',
    };
    await expect(openReference(badRef, '0000-0000')).rejects.toBeInstanceOf(ReferenceUnlockError);
  });

  it('les catégories détectées SIRET, SIREN, NIR, IPV4 et URL quittent UNDETECTED_CATEGORIES', () => {
    for (const cat of ['SIRET', 'SIREN', 'NIR', 'IPV4', 'URL']) {
      expect(UNDETECTED_CATEGORIES).not.toContain(cat);
    }
    expect(UNDETECTED_CATEGORIES).toContain('REF');
    expect(UNDETECTED_CATEGORIES).toContain('PERSONNE');
  });

  it('scripts/seal-reference valide, refuse les fichiers invalides et produit une enveloppe ouvrable', async () => {
    const invalid = await sealReferenceContent('{"format":"autre"}', { mode: 'aleatoire' });
    expect(invalid.ok).toBe(false);

    const validJson = JSON.stringify({
      format: 'occulter.reference',
      version: 1,
      organisation: 'Boréal Outillage',
      emisLe: '2026-12-04',
      valideJusquau: '2027-12-04',
      verrouillerDesactivation: true,
      regles: [
        {
          id: 'r9k2m',
          kind: 'literal',
          valeur: 'Boréal Outillage',
          categorie: 'ENTREPRISE',
          casse: 'ignorer',
          accents: 'respecter',
        },
      ],
    });

    const sealed = await sealReferenceContent(validJson, { mode: 'aleatoire' });
    expect(sealed.ok).toBe(true);
    if (!sealed.ok) return;
    expect(sealed.key).not.toBeNull();
    const reopened = await openReference(sealed.envelope, sealed.key ?? '');
    expect(reopened).toBe(validJson);

    // Vérifier aussi que sealReference direct reste compatible avec la sortie.
    const direct = await sealReference(validJson, { mode: 'aleatoire' });
    expect(await openReference(direct.envelope, direct.key ?? '')).toBe(validJson);
  });
});

describe('conformité juridique (LCEN, RGPD art. 13, limitation de responsabilité)', () => {
  it('la modale Mentions légales porte la clause « en l’état », la CNIL et le transfert Cloudflare', () => {
    const { view, local, session } = monterUi();
    view.openLegalModal();

    const modal = document.getElementById('modal');
    const texte = modal?.textContent ?? '';
    expect(texte).toContain('en l’état');
    expect(texte).toContain('seule responsabilité');
    expect(texte).toContain('CNIL');
    expect(texte).toContain('Data Privacy Framework');
    // Ouvrir les mentions légales ne doit jamais écrire en stockage (invariant 3).
    expect(local.length).toBe(0);
    expect(session.length).toBe(0);
  });

  it('tutoriel.html et rssi.html exposent un lien direct vers les Mentions légales (LCEN)', () => {
    for (const page of ['tutoriel.html', 'rssi.html']) {
      const contenu = readFileSync(page, 'utf8');
      expect(contenu, page).toContain('href="./index.html#mentions"');
    }
  });

  it('main.ts ouvre la modale Mentions légales sur #mentions et consomme le fragment', () => {
    const mainSource = readFileSync('src/main.ts', 'utf8');
    expect(mainSource).toContain("window.location.hash === '#mentions'");
    expect(mainSource).toContain('view.openLegalModal()');
  });
});
