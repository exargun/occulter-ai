// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { beforeEach, describe, expect, it } from 'vitest';
import { STORAGE_PURPOSES, storageLifetime } from '../src/config/legal.ts';
import { Persistence, STORAGE_KEYS, type StorageLike } from '../src/core/storage.ts';
import { AppController } from '../src/ui/app-controller.ts';
import { AppView } from '../src/ui/app-view.ts';
import { NetworkAudit } from '../src/ui/net-audit.ts';

/**
 * Durée de vie du registre temporaire : une seule phrase, deux écrans.
 *
 * ## Le défaut
 *
 * Le panneau Registre écrivait « Purgés à la fermeture du **navigateur**. »
 * Le tableau des finalités de stockage dit « Effacé par le navigateur à la
 * fermeture de l'**onglet**. » Deux copies à la main d'un seul fait, qui ne
 * disent pas la même chose.
 *
 * Mesure du 28 novembre 2026, au navigateur, **jamais fermé** : une clé
 * écrite dans le `sessionStorage` d'un onglet, l'onglet refermé, un onglet
 * neuf ouvert sur la même origine -- la clé est absente. C'est donc l'onglet
 * qui compte.
 *
 * La phrase du panneau était donc fausse **dans le sens permissif** : elle
 * laissait croire qu'on peut fermer l'onglet et retrouver son registre. Or le
 * registre temporaire est précisément ce qui permet de ré-identifier la
 * réponse de l'IA, après un aller-retour pendant lequel l'utilisateur quitte
 * l'application. Le perdre rend la réponse inexploitable, et les valeurs
 * d'origine ne sont alors plus nulle part.
 *
 * ## Ce que ces tests ne prouvent pas
 *
 * Que `sessionStorage` meurt avec l'onglet : c'est une propriété du
 * navigateur, mesurée en vrai et consignée dans
 * `docs/2026-11-28-passe-amoa-parcours.md`. jsdom n'a qu'un seul « onglet ».
 * Ils prouvent qu'une seule chaîne alimente les deux écrans.
 */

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

describe('la durée de vie vient d’une seule source', () => {
  it('rend la phrase du tableau des finalités, pour chaque clé', () => {
    for (const purpose of STORAGE_PURPOSES) {
      expect(storageLifetime(purpose.key)).toBe(purpose.lifetime);
    }
  });

  it('refuse une clé inconnue plutôt que de rendre une phrase vide', () => {
    // Une chaîne vide se serait affichée comme un libellé manquant, sans
    // bruit, exactement le genre de panne qu'on ne voit qu'en recette.
    expect(() => storageLifetime('occulter.inexistant.v1')).toThrow(/inconnue/u);
  });

  it('dit l’ONGLET, pas le navigateur, pour le registre temporaire', () => {
    /*
     * Ce test fixe le fait mesuré, pas seulement la mécanique. Si quelqu'un
     * réécrit la phrase en « fermeture du navigateur », il rassure à tort.
     */
    const phrase = storageLifetime(STORAGE_KEYS.session);
    expect(phrase).toContain('onglet');
    expect(phrase).not.toContain('du navigateur à la fermeture du navigateur');
    expect(phrase.toLowerCase()).not.toContain('fermeture du navigateur');
  });
});

describe('le panneau Registre affiche cette phrase, il n’en invente pas une', () => {
  beforeEach(() => {
    const html = readFileSync('index.html', 'utf8');
    const parsed = new DOMParser().parseFromString(html, 'text/html');
    document.replaceChild(
      document.importNode(parsed.documentElement, true),
      document.documentElement,
    );
    const persistence = new Persistence({ session: new FakeStorage(), local: new FakeStorage() });
    const app = new AppController({ persistence, pbkdf2Iterations: 1_000 });
    new AppView({ app, persistence, network: new NetworkAudit(), root: document });
    app.hydrate();
  });

  it('montre la durée de vie des temporaires, mot pour mot', () => {
    const volet = document.getElementById('aside');
    expect(volet?.textContent).toContain(storageLifetime(STORAGE_KEYS.session));
  });

  it('ne laisse subsister aucune formulation concurrente', () => {
    // Le défaut mesuré : « Purgés à la fermeture du navigateur. »
    expect(document.getElementById('aside')?.textContent).not.toContain(
      'fermeture du navigateur',
    );
  });
});

describe('le diagnostic des balises non reconnues nomme la bonne cause', () => {
  let controleur: AppController;

  beforeEach(() => {
    const html = readFileSync('index.html', 'utf8');
    const parsed = new DOMParser().parseFromString(html, 'text/html');
    document.replaceChild(
      document.importNode(parsed.documentElement, true),
      document.documentElement,
    );
    const persistence = new Persistence({ session: new FakeStorage(), local: new FakeStorage() });
    const app = new AppController({ persistence, pbkdf2Iterations: 1_000 });
    controleur = app;
    new AppView({ app, persistence, network: new NetworkAudit(), root: document });
    app.hydrate();
  });

  const collerReponse = (texte: string): void => {
    const zone = document.getElementById('llm-input');
    if (!(zone instanceof HTMLTextAreaElement)) throw new Error('zone 2 absente');
    zone.value = texte;
    zone.dispatchEvent(new Event('input', { bubbles: true }));
  };

  const avertissement = (): string => {
    const note = document.querySelector('.note--warning');
    if (note === null) throw new Error('avertissement absent');
    return note.textContent;
  };

  it('dit de DEVERROUILLER quand le coffre est verrouille, pas que tout est perdu', async () => {
    /*
     * Le cas que la deuxieme version du message ratait, et c'est le pire.
     *
     * `lockVault()` appelle `removeScope('favorite')`, et un onglet neuf qui
     * trouve un coffre chiffre demarre verrouille : `entries` est donc VIDE
     * alors que les valeurs sont a une phrase de passe. Le message annoncait
     * « plus recuperables » -- et il conseillait « Tout mettre en favori »,
     * donc il envoyait l'utilisateur droit dans le cas ou il lui mentirait.
     */
    const zone = document.getElementById('source-input');
    if (!(zone instanceof HTMLTextAreaElement)) throw new Error('zone 1 absente');
    zone.value = 'Le dossier de Camille Roy.';
    zone.dispatchEvent(new Event('input', { bubbles: true }));
    zone.setSelectionRange(14, 25);
    zone.dispatchEvent(new Event('select', { bubbles: true }));
    [...document.querySelectorAll('button')]
      .find((b) => b.textContent === 'Ajouter au registre')
      ?.click();

    /*
     * Le favori est indispensable au scenario, et c'est la que ma premiere
     * version du test se trompait : `lockVault()` ne retire QUE la portee
     * `favorite`. Une entree temporaire survit au verrouillage, donc
     * `[PERSONNE_1]` se resolvait et il n'y avait aucune orpheline a
     * diagnostiquer. Mesure : entries = 1, unknownTokens = [].
     */
    [...document.querySelectorAll('button')]
      .find((b) => b.textContent === 'Mettre en favori')
      ?.click();
    await controleur.enableEncryption('phrase de passe de recette');
    controleur.lockVault();

    // Favori chiffre + coffre verrouille : le registre est vide alors que la
    // valeur existe toujours, a une phrase de passe. C'est l'etat exact d'un
    // onglet neuf ouvert sur un coffre chiffre.
    expect(controleur.snapshot().entries).toHaveLength(0);

    // Le coffre verrouille a bien vide le registre : c'est la condition qui
    // rendait le message precedent faux.
    expect(controleur.snapshot().vault).toBe('locked');

    collerReponse('Courrier pour [PERSONNE_1].');

    const lu = avertissement();
    expect(lu).toContain('verrouillé');
    expect(lu).toContain('Déverrouillez');
    expect(lu).not.toContain('plus récupérables');
    expect(lu).not.toContain('registre est vide');
  });

  it('dit que la session est perdue quand le registre est vide', () => {
    /*
     * Mesure du 28 novembre 2026 : onglet neuf, registre vide, reponse de
     * l'IA collee -- « 0 balise restaurée · 2 balises non reconnues », et le
     * diagnostic proposait « absentes du registre, ou issues d'une entrée
     * désactivée ». Les deux causes envoyaient l'utilisateur chercher une
     * entree desactivee qui n'existe pas, et « associer a une entree
     * existante » n'avait rien a proposer. La vraie cause -- l'onglet a ete
     * ferme -- n'etait pas nommee.
     */
    collerReponse('Courrier pour [PERSONNE_1], a envoyer avant vendredi.');

    const lu = avertissement();
    expect(lu).toContain('registre est vide');
    expect(lu).toContain('onglet');
    // Et le conseil qui evite la prochaine perte, pas seulement le constat.
    expect(lu).toContain('favori');
    // L'ancienne formulation renvoyait a une entree desactivee inexistante.
    expect(lu).not.toContain('entrée désactivée');
  });

  it('garde l’ancien diagnostic quand le registre, lui, n’est pas vide', () => {
    // Registre peuple : une entree desactivee EST une explication plausible,
    // et « associer a une entree existante » a de quoi proposer.
    const zone = document.getElementById('source-input');
    if (!(zone instanceof HTMLTextAreaElement)) throw new Error('zone 1 absente');
    zone.value = 'Le dossier de Camille Roy.';
    zone.dispatchEvent(new Event('input', { bubbles: true }));
    zone.setSelectionRange(14, 25);
    zone.dispatchEvent(new Event('select', { bubbles: true }));
    const ajouter = [...document.querySelectorAll('button')].find(
      (b) => b.textContent === 'Ajouter au registre',
    );
    ajouter?.click();

    collerReponse('Courrier pour [ENTREPRISE_7], a envoyer.');

    const lu = avertissement();
    expect(lu).toContain('entrée désactivée');
    expect(lu).not.toContain('registre est vide');
  });
});

describe('le conseil donne par le message tient-il vraiment ?', () => {
  /*
   * Le message d'erreur conseille « Tout mettre en favori » pour qu'un
   * prochain aller-retour survive. Un conseil affiche a l'utilisateur et
   * jamais execute est une promesse en l'air : on la joue ici de bout en
   * bout, avec un stockage local PARTAGE et un stockage de session NEUF --
   * c'est exactement ce qu'est un onglet neuf.
   */
  const monter = (session: FakeStorage, local: FakeStorage): AppController => {
    const html = readFileSync('index.html', 'utf8');
    const parsed = new DOMParser().parseFromString(html, 'text/html');
    document.replaceChild(
      document.importNode(parsed.documentElement, true),
      document.documentElement,
    );
    const persistence = new Persistence({ session, local });
    const app = new AppController({ persistence, pbkdf2Iterations: 1_000 });
    new AppView({ app, persistence, network: new NetworkAudit(), root: document });
    app.hydrate();
    return app;
  };

  const baliser = (): void => {
    const zone = document.getElementById('source-input');
    if (!(zone instanceof HTMLTextAreaElement)) throw new Error('zone 1 absente');
    zone.value = 'Le dossier de Camille Roy.';
    zone.dispatchEvent(new Event('input', { bubbles: true }));
    zone.setSelectionRange(14, 25);
    zone.dispatchEvent(new Event('select', { bubbles: true }));
    [...document.querySelectorAll('button')]
      .find((b) => b.textContent === 'Ajouter au registre')
      ?.click();
  };

  const collerEtCompter = (app: AppController): { restaurees: number; inconnues: number } => {
    const zone = document.getElementById('llm-input');
    if (!(zone instanceof HTMLTextAreaElement)) throw new Error('zone 2 absente');
    zone.value = 'Courrier pour [PERSONNE_1], a envoyer.';
    zone.dispatchEvent(new Event('input', { bubbles: true }));
    const r = app.snapshot().reidentified;
    return { restaurees: r.restoredCount, inconnues: r.unknownCount };
  };

  it('SANS favori : l’onglet neuf ne restaure rien — le defaut que le message decrit', () => {
    const local = new FakeStorage();
    monter(new FakeStorage(), local);
    baliser();

    // Onglet neuf : meme localStorage, sessionStorage vierge.
    const app2 = monter(new FakeStorage(), local);
    expect(app2.snapshot().entries).toHaveLength(0);
    expect(collerEtCompter(app2)).toStrictEqual({ restaurees: 0, inconnues: 1 });
  });

  it('AVEC favori en clair : l’onglet neuf restaure — le conseil tient', () => {
    const local = new FakeStorage();
    monter(new FakeStorage(), local);
    baliser();
    [...document.querySelectorAll('button')]
      .find((b) => b.textContent === 'Mettre en favori')
      ?.click();

    const app2 = monter(new FakeStorage(), local);
    expect(app2.snapshot().entries).toHaveLength(1);
    expect(collerEtCompter(app2)).toStrictEqual({ restaurees: 1, inconnues: 0 });
  });

  it('AVEC favori chiffre : l’onglet neuf restaure une fois deverrouille', async () => {
    const local = new FakeStorage();
    const app1 = monter(new FakeStorage(), local);
    baliser();
    [...document.querySelectorAll('button')]
      .find((b) => b.textContent === 'Mettre en favori')
      ?.click();
    await app1.enableEncryption('phrase de passe de recette');

    const app2 = monter(new FakeStorage(), local);
    // Verrouille a l'ouverture : rien ne se restaure, et c'est voulu.
    expect(app2.snapshot().vault).toBe('locked');
    expect(collerEtCompter(app2)).toStrictEqual({ restaurees: 0, inconnues: 1 });

    await app2.unlockVault('phrase de passe de recette');

    expect(app2.snapshot().entries).toHaveLength(1);
    expect(collerEtCompter(app2)).toStrictEqual({ restaurees: 1, inconnues: 0 });
  });
});
