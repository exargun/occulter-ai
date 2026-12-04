import { describe, it, expect, vi } from 'vitest';
import { AppController } from '../src/ui/app-controller.ts';
import { Persistence, STORAGE_KEYS, type StorageLike } from '../src/core/storage.ts';
import type { Suggestion } from '../src/core/detectors.ts';

class FakeStorage implements StorageLike {
  readonly map = new Map<string, string>();
  writes = 0;
  removals = 0;

  getItem(key: string): string | null {
    return this.map.get(key) ?? null;
  }
  setItem(key: string, value: string): void {
    this.writes += 1;
    this.map.set(key, value);
  }
  removeItem(key: string): void {
    this.removals += 1;
    this.map.delete(key);
  }
  get length(): number {
    return this.map.size;
  }
  key(index: number): string | null {
    return [...this.map.keys()][index] ?? null;
  }
}

interface Harness {
  readonly app: AppController;
  readonly session: FakeStorage;
  readonly local: FakeStorage;
}

function harness(
  options: { detect?: (text: string) => Suggestion[]; session?: FakeStorage; local?: FakeStorage } = {},
): Harness {
  const session = options.session ?? new FakeStorage();
  const local = options.local ?? new FakeStorage();
  let n = 0;
  let t = 0;
  const app = new AppController({
    persistence: new Persistence({ session, local }),
    newId: () => `id${String(++n)}`,
    now: () => ++t,
    pbkdf2Iterations: 1_000,
    ...(options.detect === undefined ? {} : { detect: options.detect }),
  });
  return { app, session, local };
}

describe('demarrage : aucune ecriture de stockage (CNIL art. 82)', () => {
  it('monter et hydrater l’application n’ecrit rien', () => {
    const { app, session, local } = harness();
    app.hydrate();
    app.subscribe(() => undefined);
    app.snapshot();

    expect(session.writes).toBe(0);
    expect(local.writes).toBe(0);
    expect(session.removals).toBe(0);
    expect(local.removals).toBe(0);
  });

  it('taper du texte dans les zones n’ecrit toujours rien', () => {
    const { app, session, local } = harness();
    app.hydrate();
    app.setSourceText('Charles travaille chez Acme.');
    app.setLlmText('[PRENOM_1] a repondu.');

    expect(session.writes).toBe(0);
    expect(local.writes).toBe(0);
  });

  it('la premiere ecriture survient au premier balisage, pas avant', () => {
    const { app, session } = harness();
    app.hydrate();
    app.setSourceText('Charles');
    expect(session.writes).toBe(0);

    app.addEntry({ value: 'Charles', category: 'PRENOM' });
    expect(session.writes).toBe(1);
  });
});

describe('balisage', () => {
  it('rogne la selection : un espace final n’est jamais absorbe par le jeton', () => {
    const { app } = harness();
    app.hydrate();
    app.setSourceText('Charles Dupont');
    // Un double-clic sous Windows selectionne l'espace qui suit le mot.
    app.addEntry({ value: 'Charles ', category: 'PRENOM' });

    expect(app.snapshot().anonymized.text).toBe('[PRENOM_1] Dupont');
  });

  it('refuse une valeur vide ou faite d’espaces', () => {
    const { app, session } = harness();
    app.hydrate();
    expect(app.addEntry({ value: '   ', category: 'PRENOM' })).toBeNull();
    expect(session.writes).toBe(0);
  });

  it('recalcule l’anonymisation et le payload a chaque changement', () => {
    const { app } = harness();
    app.hydrate();
    app.setSourceText('Charles chez Acme');
    app.addEntry({ value: 'Charles', category: 'PRENOM' });

    expect(app.snapshot().payload).toBe('[PRENOM_1] chez Acme');
    app.setPreferences({ aiInstruction: true });
    expect(app.snapshot().payload).toContain('Conserve strictement les balises');
    expect(app.snapshot().payload.endsWith('[PRENOM_1] chez Acme')).toBe(true);
  });

  it('restitue le texte du LLM en direct', () => {
    const { app } = harness();
    app.hydrate();
    app.setSourceText('Charles');
    app.addEntry({ value: 'Charles', category: 'PRENOM' });
    app.setLlmText('Bonjour **[prenom_1]**, et [NOM_3] ?');

    const snapshot = app.snapshot();
    expect(snapshot.reidentified.text).toBe('Bonjour **Charles**, et [NOM_3] ?');
    expect(snapshot.reidentified.restoredCount).toBe(1);
    expect(snapshot.reidentified.unknownTokens).toStrictEqual(['[NOM_3]']);
  });
});

describe('purge de session', () => {
  it('ne remet pas les compteurs a zero', () => {
    const { app } = harness();
    app.hydrate();
    app.addEntry({ value: 'Charles', category: 'PRENOM' });
    app.purgeSession();

    const created = app.addEntry({ value: 'Alice', category: 'PRENOM' });
    expect(created?.index).toBe(2);
  });

  it('ne reattribue jamais un jeton deja porte par un favori verrouille', async () => {
    const session = new FakeStorage();
    const local = new FakeStorage();

    // Session 1 : un favori chiffre.
    const first = harness({ session, local });
    first.app.hydrate();
    first.app.addEntry({ value: 'Charles', category: 'PRENOM', scope: 'favorite' });
    await first.app.enableEncryption('phrase');
    await first.app.flush();

    // Session 2 : coffre verrouille, puis purge, puis nouvelle balise.
    const second = harness({ session, local });
    second.app.hydrate();
    expect(second.app.snapshot().vault).toBe('locked');

    second.app.purgeSession();
    const created = second.app.addEntry({ value: 'Alice', category: 'PRENOM' });
    expect(created?.index).toBe(2);

    // Le favori revient avec son jeton d'origine : aucune collision.
    const outcome = await second.app.unlockVault('phrase');
    expect(outcome.ok).toBe(true);

    const tokens = second.app
      .snapshot()
      .entries.map((entry) => `${entry.category}_${String(entry.index)}`);
    expect(new Set(tokens).size).toBe(tokens.length);
    expect(tokens).toContain('PRENOM_1');
    expect(tokens).toContain('PRENOM_2');
  });

  it('vide les deux zones et verrouille le coffre, sans detruire les favoris', async () => {
    const { app, local } = harness();
    app.hydrate();
    app.addEntry({ value: 'Charles', category: 'PRENOM', scope: 'favorite' });
    await app.enableEncryption('phrase');
    await app.flush();

    app.setSourceText('texte');
    app.setLlmText('reponse');
    app.purgeSession();

    const snapshot = app.snapshot();
    expect(snapshot.sourceText).toBe('');
    expect(snapshot.llmText).toBe('');
    expect(snapshot.vault).toBe('locked');
    expect(local.getItem(STORAGE_KEYS.favorites)).not.toBeNull();
  });
});

describe('ce que la revue a signalé, et qui n’était pas testé', () => {
  it('les compteurs survivent à un RECHARGEMENT, pas seulement à la session', async () => {
    // Ajouter puis supprimer, recharger, rajouter : le jeton libéré ne doit
    // pas revenir. Persister le maximum des entrées vivantes au lieu de la
    // plus haute eau globale suffisait à casser ça, sans qu’aucun test
    // n’échoue, parce qu’ils travaillaient tous dans une seule session.
    const session = new FakeStorage();
    const local = new FakeStorage();

    const first = harness({ session, local });
    first.app.hydrate();
    const created = first.app.addEntry({ value: 'Charles', category: 'PRENOM' });
    first.app.removeEntry(created!.id);

    const second = harness({ session, local });
    second.app.hydrate();
    const next = second.app.addEntry({ value: 'Alice', category: 'PRENOM' });

    expect(next?.index).toBe(2);
    await second.app.flush();
  });

  it('refuse de promouvoir en favori quand le coffre est verrouillé', async () => {
    const session = new FakeStorage();
    const local = new FakeStorage();

    const first = harness({ session, local });
    first.app.hydrate();
    first.app.addEntry({ value: 'Acme', category: 'ENTREPRISE', scope: 'favorite' });
    await first.app.enableEncryption('phrase');
    await first.app.flush();

    const second = harness({ session, local });
    second.app.hydrate();
    expect(second.app.snapshot().vault).toBe('locked');
    expect(second.app.canWriteFavorites()).toBe(false);

    const temp = second.app.addEntry({ value: 'Globex', category: 'ENTREPRISE' });
    // Sans refus, l’entrée serait promue, non chiffrée, donc perdue au
    // rechargement suivant : une disparition silencieuse.
    expect(second.app.setEntryScope(temp!.id, 'favorite')).toBe(false);
    expect(second.app.snapshot().entries.find((e) => e.value === 'Globex')?.scope).toBe('temporary');

    expect(second.app.addEntry({ value: 'Initech', category: 'ENTREPRISE', scope: 'favorite' })).toBeNull();
  });

  it('une sauvegarde chiffrée en vol ne ressuscite pas un coffre détruit', async () => {
    const { app, local } = harness();
    app.hydrate();
    const entry = app.addEntry({ value: 'Acme', category: 'ENTREPRISE', scope: 'favorite' });
    await app.enableEncryption('phrase');
    await app.flush();

    // Modification -> chiffrement lancé, puis destruction AVANT qu’il finisse.
    app.updateEntry(entry!.id, { value: 'Acme SA' });
    app.resetVault();
    await app.flush();

    expect(app.snapshot().vault).toBe('clear');
    expect(local.getItem(STORAGE_KEYS.favorites)).toBeNull();
  });
});

describe('coffre', () => {
  it('chiffre, verrouille, deverrouille et retrouve les favoris', async () => {
    const session = new FakeStorage();
    const local = new FakeStorage();

    const first = harness({ session, local });
    first.app.hydrate();
    first.app.addEntry({ value: 'Acme SA', category: 'ENTREPRISE', scope: 'favorite' });
    const enabled = await first.app.enableEncryption('bonne phrase');
    expect(enabled.ok).toBe(true);
    await first.app.flush();

    // Le stockage ne contient plus la valeur en clair.
    expect(local.getItem(STORAGE_KEYS.favorites)).not.toContain('Acme');

    const second = harness({ session, local });
    second.app.hydrate();
    expect(second.app.snapshot().entries).toHaveLength(0);

    expect((await second.app.unlockVault('mauvaise phrase')).ok).toBe(false);
    expect((await second.app.unlockVault('bonne phrase')).ok).toBe(true);
    expect(second.app.snapshot().entries[0]?.value).toBe('Acme SA');
  });

  it('verrouiller puis deverrouiller fonctionne SANS recharger la page', async () => {
    // Regression : l'enveloppe n'etait memorisee qu'a l'hydratation, si bien
    // qu'un verrouillage en cours de session rendait le coffre definitivement
    // inouvrable jusqu'au rechargement. Constate en recette, hors connexion.
    const { app } = harness();
    app.hydrate();
    app.addEntry({ value: 'Acme SA', category: 'ENTREPRISE', scope: 'favorite' });
    await app.enableEncryption('phrase');
    await app.flush();

    app.lockVault();
    expect(app.snapshot().vault).toBe('locked');
    expect(app.snapshot().entries).toHaveLength(0);

    const outcome = await app.unlockVault('phrase');
    expect(outcome.ok, outcome.message).toBe(true);
    expect(app.snapshot().entries[0]?.value).toBe('Acme SA');
  });

  it('une modification chiffree reste deverrouillable apres verrouillage', async () => {
    const { app } = harness();
    app.hydrate();
    const entry = app.addEntry({ value: 'v0', category: 'REF', scope: 'favorite' });
    await app.enableEncryption('phrase');
    app.updateEntry(entry!.id, { value: 'v1' });
    await app.flush();

    app.lockVault();
    expect((await app.unlockVault('phrase')).ok).toBe(true);
    expect(app.snapshot().entries[0]?.value).toBe('v1');
  });

  it('serialise les sauvegardes chiffrees : la derniere modification gagne', async () => {
    const { app, local } = harness();
    app.hydrate();
    const entry = app.addEntry({ value: 'v0', category: 'REF', scope: 'favorite' });
    await app.enableEncryption('phrase');

    /*
     * On FORCE la course, sinon le test ne prouve rien.
     *
     * Sans ce ralentissement, les trois chiffrements ont le meme cout et se
     * terminent dans l'ordre ou ils ont commence, meme sans serialisation :
     * retirer la chaine de `#persistFavorites` ne faisait echouer aucun test
     * (verifie, cinq executions vertes). Le premier chiffrement est donc rendu
     * le plus LENT : sans serialisation, son ecriture arrive en dernier et
     * ecrase `v3` par `v1`. Avec la chaine, l'ordre tient quel que soit le
     * cout de chacun.
     */
    const vraiEncrypt = crypto.subtle.encrypt.bind(crypto.subtle);
    const retards = [120, 60, 0];
    let appel = 0;
    const espion = vi
      .spyOn(crypto.subtle, 'encrypt')
      .mockImplementation(async (...args: Parameters<typeof vraiEncrypt>) => {
        const retard = retards[appel] ?? 0;
        appel += 1;
        await new Promise((resolve) => setTimeout(resolve, retard));
        return vraiEncrypt(...args);
      });

    // Trois modifications rapprochees, sans attendre entre elles.
    app.updateEntry(entry!.id, { value: 'v1' });
    app.updateEntry(entry!.id, { value: 'v2' });
    app.updateEntry(entry!.id, { value: 'v3' });
    await app.flush();
    // Les trois chiffrements ont bien eu lieu.
    expect(appel).toBe(3);

    /*
     * Attendre la QUIESCENCE, et non `flush()` seul.
     *
     * `flush()` attend `#saveChain`. Or cette chaine est precisement ce qu'on
     * teste : sans elle, `#saveChain` ne porte que le DERNIER chiffrement
     * lance, qui est aussi le plus rapide ici. `flush()` rend donc la main
     * avant que les deux retardataires n'aient ecrit, la relecture voit encore
     * `v3`, et la corruption arrive apres les assertions -- verifie, cinq
     * executions vertes sous mutation.
     *
     * La borne n'est pas un nombre magique : c'est le plus long retard injecte,
     * plus une marge. On affirme qu'il ne se passe plus rien, ce qui ne se
     * verifie qu'en laissant passer le temps.
     */
    await new Promise((resolve) => setTimeout(resolve, Math.max(...retards) + 200));
    espion.mockRestore();

    const reread = harness({ session: new FakeStorage(), local });
    reread.app.hydrate();
    await reread.app.unlockVault('phrase');

    // Ce qui prouve que la sauvegarde perimee n'a pas gagne : le contenu
    // DECHIFFRE. Une seule entree, a sa derniere valeur.
    expect(reread.app.snapshot().entries).toHaveLength(1);
    expect(reread.app.snapshot().entries[0]?.value).toBe('v3');

    /*
     * Cette assertion etait ecrite `not.toContain('v2')` sur la chaine
     * STOCKEE. Elle ne prouvait rien : ce qui est stocke est un chiffre, donc
     * du base64 aleatoire, et la sous-chaine « v2 » y apparait par hasard.
     * Mesure du 27 novembre 2026, 200 tirages sur une enveloppe de 403
     * caracteres : 13 fois, soit 6,5 %. Le test tombait donc environ une fois
     * sur quinze, et passait par chance le reste du temps.
     *
     * On verifie maintenant la seule chose deterministe qui ait un sens ici :
     * le stockage contient bien une ENVELOPPE, et aucune entree en clair.
     */
    const stocke = JSON.parse(local.getItem(STORAGE_KEYS.favorites) ?? 'null') as {
      readonly encrypted?: unknown;
      readonly entries?: unknown;
      readonly vault?: { readonly ciphertext?: unknown };
    };
    expect(stocke.encrypted).toBe(true);
    expect(stocke.entries).toBeUndefined();
    expect(typeof stocke.vault?.ciphertext).toBe('string');
  });

  it('reinitialiser le coffre detruit les favoris et rien d’autre', async () => {
    const { app, local } = harness();
    app.hydrate();
    app.setPreferences({ previewOn: false });
    app.addEntry({ value: 'Acme', category: 'ENTREPRISE', scope: 'favorite' });
    await app.enableEncryption('phrase');
    await app.flush();

    app.resetVault();

    expect(app.snapshot().vault).toBe('clear');
    expect(app.snapshot().entries).toHaveLength(0);
    expect(local.getItem(STORAGE_KEYS.favorites)).toBeNull();
    expect(local.getItem(STORAGE_KEYS.prefs)).not.toBeNull();
  });

  it('repasser en clair reecrit les favoris lisibles', async () => {
    const { app, local } = harness();
    app.hydrate();
    app.addEntry({ value: 'Acme', category: 'ENTREPRISE', scope: 'favorite' });
    await app.enableEncryption('phrase');
    await app.flush();

    app.disableEncryption();

    expect(app.snapshot().vault).toBe('clear');
    expect(local.getItem(STORAGE_KEYS.favorites)).toContain('Acme');
  });
});

describe('collision entre deux onglets', () => {
  it('le favori garde son jeton, le temporaire est reindexe', () => {
    const session = new FakeStorage();
    const local = new FakeStorage();

    // L'onglet A a promu « Acme » en favori [ENTREPRISE_1].
    local.map.set(
      STORAGE_KEYS.favorites,
      JSON.stringify({
        format: 'fastainonym.favorites',
        version: 1,
        encrypted: false,
        entries: [
          {
            id: 'fav',
            value: 'Acme',
            category: 'ENTREPRISE',
            index: 1,
            active: true,
            caseInsensitive: true,
            accentInsensitive: false,
            createdAt: 1,
          },
        ],
      }),
    );
    // L'onglet B avait attribue [ENTREPRISE_1] a « Globex », en temporaire.
    session.map.set(
      STORAGE_KEYS.session,
      JSON.stringify({
        format: 'fastainonym.session',
        version: 1,
        counters: { ENTREPRISE: 1 },
        entries: [
          {
            id: 'tmp',
            value: 'Globex',
            category: 'ENTREPRISE',
            index: 1,
            active: true,
            caseInsensitive: true,
            accentInsensitive: false,
            createdAt: 2,
          },
        ],
      }),
    );

    const { app } = harness({ session, local });
    app.hydrate();

    const entries = app.snapshot().entries;
    const acme = entries.find((e) => e.value === 'Acme');
    const globex = entries.find((e) => e.value === 'Globex');

    expect(acme?.index).toBe(1);
    expect(globex?.index).toBe(2);
    const tokens = entries.map((e) => `${e.category}_${String(e.index)}`);
    expect(new Set(tokens).size).toBe(tokens.length);
  });
});

describe('suggestions locales', () => {
  const fakeSuggestion = (value: string, start: number): Suggestion => ({
    kind: 'EMAIL',
    start,
    end: start + value.length,
    value,
    category: 'EMAIL',
    confidence: 'high',
  });

  it('propose sans jamais remplacer', () => {
    const { app } = harness({ detect: () => [fakeSuggestion('a@acme.test', 0)] });
    app.hydrate();
    app.setSourceText('a@acme.test ecrit');

    expect(app.analyze()).toHaveLength(1);
    // Le texte anonymise n'a pas bouge : aucune validation n'a eu lieu.
    expect(app.snapshot().anonymized.text).toBe('a@acme.test ecrit');
  });

  it('ecarte ce qui est deja balise', () => {
    const { app } = harness({ detect: () => [fakeSuggestion('a@acme.test', 0)] });
    app.hydrate();
    app.setSourceText('a@acme.test');
    app.addEntry({ value: 'a@acme.test', category: 'EMAIL' });

    expect(app.analyze()).toHaveLength(0);
  });

  it('« Tout baliser » cree les entrees et vide la liste', () => {
    const { app } = harness({
      detect: () => [fakeSuggestion('a@acme.test', 0), fakeSuggestion('b@acme.test', 20)],
    });
    app.hydrate();
    app.setSourceText('a@acme.test et plus tard b@acme.test');
    app.analyze();

    expect(app.acceptAllSuggestions()).toBe(2);
    expect(app.snapshot().suggestions).toHaveLength(0);
    expect(app.snapshot().entries).toHaveLength(2);
  });
});
