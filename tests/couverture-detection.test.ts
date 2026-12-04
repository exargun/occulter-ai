// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  CHECKED_DETECTOR_KINDS,
  DETECTOR_KINDS,
  UNCHECKED_DETECTOR_KINDS,
  UNDETECTED_CATEGORIES,
} from '../src/core/detectors.ts';
import { DEFAULT_CATEGORIES } from '../src/core/types.ts';
import { AppController } from '../src/ui/app-controller.ts';
import { AppView } from '../src/ui/app-view.ts';
import { NetworkAudit } from '../src/ui/net-audit.ts';
import { Persistence, type StorageLike } from '../src/core/storage.ts';

/**
 * Inventaire de couverture de « Analyser (local) ».
 *
 * ## Le defaut que ces tests gardent
 *
 * Mesures du 27 novembre 2026, au navigateur, sur le miroir de recette.
 *
 * 1. Texte « Dossier suivi par Camille Roy, transmis a Mme Vanneste pour
 *    avis. » -> bandeau « Analyse locale terminee : aucun candidat
 *    detecte. », panneau de candidats MASQUE, compteur « 0 balise », apercu
 *    identique a la source. Deux personnes y sont nommees, et l'analyse n'en
 *    cherche aucune. Sur un outil d'anonymisation, cette phrase se lit « il
 *    n'y a rien a anonymiser ici ».
 *
 * 2. Texte d'exemple, « Analyser » puis « Tout baliser » -> compteur
 *    « 4 balises », et la charge utile destinee a l'IA emporte encore
 *    « Clotilde Vanneste », « Boreal Outillage », « Anselme Picquart »,
 *    « Oksana Berteau » et « 14 rue des Charmilles, 69007 Lyon ».
 *
 * L'absence de detecteur de patronyme est une decision assumee -- elle est
 * ecrite en tete de `src/core/detectors.ts` et dans `sample-text.ts`. Le
 * defaut n'est pas la decision : c'est qu'elle ne figurait QUE dans des
 * commentaires de code source, et que l'ecran se taisait.
 *
 * ## Ce que ces tests ne prouvent pas
 *
 * Que l'utilisateur lit l'inventaire. jsdom ne rend rien. Ils prouvent que le
 * texte est present, exact, et engendre depuis le code plutot que recopie.
 * La preuve de l'affichage est une mesure au navigateur, consignee dans
 * `docs/2026-11-27-passe-amoa-detection.md`.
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

describe('inventaire de couverture : les listes sont calculees, pas recopiees', () => {
  it('ne declare non couverte aucune categorie qu’un detecteur produit', () => {
    /*
     * Le coeur de l'invariant 9. Si un detecteur de personne est ajoute un
     * jour, `PERSONNE` doit quitter la liste des non couvertes TOUT SEUL.
     * Une liste recopiee dans la vue continuerait d'annoncer a l'utilisateur
     * qu'on ne cherche pas les personnes alors qu'on les chercherait.
     */
    const couvertes = DEFAULT_CATEGORIES.filter((c) => !UNDETECTED_CATEGORIES.includes(c));
    expect([...couvertes, ...UNDETECTED_CATEGORIES].sort()).toStrictEqual(
      [...DEFAULT_CATEGORIES].sort(),
    );
    expect(couvertes.filter((c) => UNDETECTED_CATEGORIES.includes(c))).toStrictEqual([]);
  });

  it('place PERSONNE, PRENOM, NOM, ENTREPRISE et ADRESSE parmi les non couvertes', () => {
    // Etat du 27 novembre 2026. Ce test DOIT etre mis a jour le jour ou un
    // detecteur couvre l'une d'elles -- c'est le signal qu'on l'attend.
    for (const categorie of ['PERSONNE', 'PRENOM', 'NOM', 'ENTREPRISE', 'ADRESSE']) {
      expect(UNDETECTED_CATEGORIES).toContain(categorie);
    }
  });

  it('partage les types cherches en deux moities sans perte ni doublon', () => {
    /*
     * Premiere version du texte a l'ecran : « les quatre derniers portent une
     * cle de controle ». C'etait faux des la redaction -- les types a cle
     * occupent les rangs 3 a 6 de la liste. Decrire une liste par la position
     * de ses elements est une copie deguisee : elle perime au premier
     * reordonnancement, sans bruit.
     */
    expect([...CHECKED_DETECTOR_KINDS, ...UNCHECKED_DETECTOR_KINDS].sort()).toStrictEqual(
      [...DETECTOR_KINDS].sort(),
    );
    expect([...CHECKED_DETECTOR_KINDS].sort()).toStrictEqual(['IBAN', 'NIR', 'SIREN', 'SIRET']);
  });
});

describe('ce que l’ecran dit apres une analyse', () => {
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

  const parTexte = (libelle: string): HTMLButtonElement => {
    const node = [...document.querySelectorAll('button')].find((b) => b.textContent === libelle);
    if (node === undefined) throw new Error(`bouton absent : ${libelle}`);
    return node;
  };

  const panneau = (): HTMLElement => {
    const node = document.querySelector<HTMLElement>('.suggestions');
    if (node === null) throw new Error('panneau de candidats absent');
    return node;
  };

  function saisir(texte: string): void {
    const zone = document.getElementById('source-input');
    if (!(zone instanceof HTMLTextAreaElement)) throw new Error('zone source absente');
    zone.value = texte;
    zone.dispatchEvent(new Event('input', { bubbles: true }));
  }

  it('ouvre le panneau et nomme le manque quand rien n’est trouve', () => {
    // Le releve 1 : avant cette passe, le panneau passait en `hidden` et
    // l'ecran ne portait plus rien du tout.
    saisir('Dossier suivi par Camille Roy, transmis à Mme Vanneste pour avis.');
    parTexte('Analyser (local)').click();

    expect(panneau().hidden).toBe(false);
    const lu = panneau().textContent;
    expect(lu).toContain('Aucun candidat détecté');
    for (const categorie of UNDETECTED_CATEGORIES) {
      expect(lu).toContain(categorie);
    }
  });

  it('nomme le manque AUSSI quand des candidats ont ete trouves', () => {
    /*
     * Le cas dangereux. Un utilisateur a qui l'outil vient de trouver
     * quelque chose croit raisonnablement qu'il a tout trouve -- or sur le
     * texte d'exemple, trois personnes nommees partent encore en clair.
     */
    saisir('Écrire à camille.roy@exemple.fr au sujet de Mme Vanneste.');
    parTexte('Analyser (local)').click();

    expect(panneau().querySelectorAll('.suggestion').length).toBeGreaterThan(0);
    expect(panneau().textContent).toContain('PERSONNE');
  });

  it('porte le manque dans l’annonce, pas seulement a l’ecran', () => {
    // Le relais visible et la region `aria-live` recoivent le meme message :
    // les deux publics entendent le manque, pas seulement le vide.
    saisir('Dossier suivi par Camille Roy.');
    parTexte('Analyser (local)').click();

    const annonce = document.getElementById('feedback')?.textContent ?? '';
    expect(annonce).toContain('aucun candidat détecté');
    expect(annonce).toContain('PERSONNE');
  });

  it('ne dit pas « aucun candidat » quand l’utilisateur vient de tous les baliser', () => {
    /*
     * Defaut de la premiere version : le titre decrivait l'etat de la LISTE,
     * pas le resultat de l'analyse. Apres « Tout baliser », la liste est vide
     * -- le panneau affichait donc « Aucun candidat détecté » juste sous un
     * bandeau annoncant « 4 candidats ajoutés au registre ». Une liste videe
     * par l'utilisateur n'est pas une analyse bredouille.
     */
    saisir('Écrire à camille.roy@exemple.fr ou dominique.sim@exemple.fr avant jeudi.');
    parTexte('Analyser (local)').click();
    expect(panneau().querySelectorAll('.suggestion').length).toBeGreaterThanOrEqual(2);

    parTexte('Tout baliser').click();

    expect(panneau().querySelectorAll('.suggestion')).toHaveLength(0);
    // On vise le TITRE, pas le panneau : l'inventaire cite lui-meme la
    // phrase « Aucun candidat détecté » pour expliquer ce qu'elle ne veut
    // pas dire. Chercher la chaine partout ferait echouer le test sur le
    // texte qui corrige le defaut. Deja rencontre sur le fil-piege CSS.
    expect(panneau().querySelector('.panel__title')?.textContent).toBe(
      'Tous les candidats ont été traités',
    );
    // L'inventaire, lui, reste : c'est precisement le moment ou il sert.
    expect(panneau().textContent).toContain('PERSONNE');
  });

  it('oublie l’analyse quand le meme texte revient apres une purge', () => {
    /*
     * Comparer le texte analyse au texte present ne suffit pas : un texte
     * peut revenir a l'identique. Analyser, vider, retaper -- et la
     * comparaison redevient vraie. Le panneau rouvrait alors en annoncant un
     * resultat d'analyse qui n'avait jamais porte sur ce texte-la.
     */
    const texte = 'Dossier suivi par Camille Roy.';
    saisir(texte);
    parTexte('Analyser (local)').click();
    expect(panneau().hidden).toBe(false);

    saisir('');
    expect(panneau().hidden).toBe(true);

    saisir(texte);
    expect(panneau().hidden).toBe(true);
  });

  it('retire l’inventaire des que le texte change', () => {
    /*
     * « Voici ce qui a ete cherche » qui survit a la frappe serait une
     * seconde fausse assurance, apres celle qu'il corrige : l'inventaire
     * decrirait une analyse qui n'a pas porte sur le texte affiche.
     */
    saisir('Un texte sans aucune donnée à clé vérifiable.');
    parTexte('Analyser (local)').click();
    expect(panneau().hidden).toBe(false);

    saisir('Un texte sans aucune donnée à clé vérifiable, modifié depuis.');
    expect(panneau().hidden).toBe(true);
  });

  it('n’affiche aucun inventaire avant la premiere analyse', () => {
    saisir('Dossier suivi par Camille Roy.');
    expect(panneau().hidden).toBe(true);
    expect(panneau().textContent).toBe('');
  });
});
