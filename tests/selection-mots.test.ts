import { describe, expect, it } from 'vitest';
import { snapToWords } from '../src/core/text-utils.ts';
import { anonymizeText } from '../src/core/anonymizer.ts';
import { Registry } from '../src/core/registry.ts';

/**
 * Extension de la sélection aux mots entiers.
 *
 * Demande du propriétaire : « par défaut je voyais les mots sélectionnés en
 * entier, même si on surligne partiellement le troisième mot ». Sa définition
 * du mot — suite d'alphanumériques séparée par un espace ou une apostrophe —
 * est exactement celle du moteur de remplacement, ce qui n'est pas une
 * coïncidence heureuse mais la condition pour que ça marche : une sélection
 * étendue selon une autre règle que celle du remplacement reproduirait le
 * défaut qu'elle corrige.
 */

/** Applique l'extension et rend la chaîne obtenue, plus lisible qu'un couple d'indices. */
function etendre(texte: string, fragment: string): string {
  const debut = texte.indexOf(fragment);
  if (debut < 0) throw new Error(`fragment absent du texte : ${fragment}`);
  const { start, end } = snapToWords(texte, debut, debut + fragment.length);
  return texte.slice(start, end);
}

const TEXTE = "Dossier de Camille Roy, suivi par d'Orange, réf. A-42.";

describe('extension de la sélection aux mots entiers', () => {
  it('complète un mot entamé à gauche', () => {
    expect(etendre(TEXTE, 'amille Roy')).toBe('Camille Roy');
  });

  it('complète un mot entamé à droite', () => {
    expect(etendre(TEXTE, 'Camille Ro')).toBe('Camille Roy');
  });

  it('complète les deux bords à la fois', () => {
    expect(etendre(TEXTE, 'amille Ro')).toBe('Camille Roy');
  });

  it('complète le troisième mot entamé — le cas décrit par le propriétaire', () => {
    expect(etendre(TEXTE, 'Dossier de Cam')).toBe('Dossier de Camille');
  });

  it('ne touche pas une sélection déjà exacte', () => {
    // Sinon la fonction mangerait la ponctuation ou le mot voisin.
    expect(etendre(TEXTE, 'Camille Roy')).toBe('Camille Roy');
    expect(etendre(TEXTE, 'Dossier')).toBe('Dossier');
  });

  it("traite l'apostrophe comme une frontière, droite et typographique", () => {
    // La définition du propriétaire et celle du moteur coïncident ici.
    expect(etendre(TEXTE, 'Oran')).toBe('Orange');
    expect(etendre(TEXTE, "d'Oran")).toBe("d'Orange");
    expect(etendre("vente d’Acme hier", 'Acm')).toBe('Acme');
  });

  it('ne franchit pas un trait d’union', () => {
    // `-` n'est pas un caractère de mot : `A-42` est deux mots pour le moteur.
    expect(etendre(TEXTE, 'A-4')).toBe('A-42');
    expect(etendre(TEXTE, '4')).toBe('42');
  });

  it('retire les espaces de bordure avant d’étendre', () => {
    // Sans cela, ' Camille ' s'étendrait au mot précédent.
    const debut = TEXTE.indexOf(' Camille ');
    const { start, end } = snapToWords(TEXTE, debut, debut + ' Camille '.length);
    expect(TEXTE.slice(start, end)).toBe('Camille');
  });

  it('ne remonte pas dans le mot precedent depuis une ponctuation', () => {
    /*
     * Cas qui distingue la garde utile de la garde redondante : selectionner
     * `, 42` commence sur une virgule, qui n'est pas un caractere de mot. Sans
     * la garde sur `text[a]`, la boucle remonterait dans `Roy`.
     */
    // L'extension ETEND, elle ne retrecit jamais : la virgule selectionnee
    // reste dans la valeur. Ce qui compte est qu'on ne remonte pas dans `Roy`.
    expect(etendre('Roy, 42 ans', ', 42')).toBe(', 42');
    expect(etendre('Roy, 42 ans', ', 4')).toBe(', 42');
  });

  it('tient aux bords du texte', () => {
    expect(etendre('Acme vend', 'cme')).toBe('Acme');
    expect(etendre('vend Acme', 'cm')).toBe('Acme');
    expect(snapToWords('', 0, 0)).toStrictEqual({ start: 0, end: 0 });
    expect(snapToWords('abc', -5, 99)).toStrictEqual({ start: 0, end: 3 });
  });

  it('ne coupe pas un accent décomposé en deux', () => {
    /*
     * `WORD_CHAR` ne contient pas `\p{M}` : sans traitement, l'extension
     * s'arrêterait après le `e` de la forme NFD de « Chloé » et produirait une
     * valeur amputée de son accent, donc invisible à l'œil et fausse.
     */
    const nfd = 'Chloé Martin'.normalize('NFD');
    expect(etendre(nfd, 'Chlo')).toBe('Chloé'.normalize('NFD'));
  });

  it('une sélection imprécise étendue masque réellement le texte', () => {
    /*
     * Le test qui compte : pas la forme de l'intervalle, mais le résultat vécu.
     * Sans extension, cette entrée est créée, consomme un indice, et ne masque
     * rien -- mesuré au navigateur le 27 novembre 2026.
     */
    const brut = new Registry();
    brut.add({ value: 'amille Ro', category: 'PRENOM' });
    expect(anonymizeText(TEXTE, brut.activeEntries()).text).toContain('Camille Roy');

    const etendu = new Registry();
    etendu.add({ value: etendre(TEXTE, 'amille Ro'), category: 'PRENOM' });
    const sortie = anonymizeText(TEXTE, etendu.activeEntries()).text;
    expect(sortie).not.toContain('Camille Roy');
    expect(sortie).toContain('[PRENOM_1]');
  });
});
