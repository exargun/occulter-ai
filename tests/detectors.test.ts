import { describe, it, expect } from 'vitest';
import { detectAll, luhnCheck, ibanCheck, nirCheck } from '../src/core/detectors.ts';
import type { DetectorKind, Suggestion } from '../src/core/detectors.ts';

/**
 * Aucune URL litterale vers un domaine reel dans ce fichier : seuls
 * `example.com` et `acme.test` sont utilises.
 *
 * Les espaces exotiques sont declares par point de code, comme
 * `EXOTIC_SPACE_CODE_POINTS` dans `text-utils.ts` : le depot interdit le
 * caractere invisible litteral dans le source. La precaution n'est pas
 * theorique, elle est mecanique : l'outil d'ecriture decode lui-meme les
 * sequences du type backslash-u avant d'ecrire le fichier, qui se retrouve
 * donc avec de vrais insecables -- y compris dans un commentaire, ou ESLint
 * les refuse via `no-irregular-whitespace`.
 */
/** Espace insecable, U+00A0. */
const NBSP = String.fromCodePoint(0x00a0);
/** Espace fine insecable, U+202F. */
const NNBSP = String.fromCodePoint(0x202f);

/** Schema assemble a l'execution : jamais de litteral resoluble dans le source. */
const HTTPS = ['https:', '/', '/'].join('');

function kinds(text: string): DetectorKind[] {
  return detectAll(text).map((s) => s.kind);
}

function only(text: string, kind: DetectorKind): Suggestion[] {
  return detectAll(text).filter((s) => s.kind === kind);
}

// Valeurs de reference, toutes verifiees par calcul avant d'etre figees ici.
const SIREN_VALID = '404833048'; // Luhn : somme 40.
const SIRET_VALID = '40483304800006'; // Luhn : etablissement du SIREN ci-dessus.
const SIRET_LUHN_KO = '40483304800016'; // Luhn faux, mais commence par un SIREN valide.
const SIRET_LA_POSTE = '35600000009075'; // Luhn faux, somme des chiffres 35.
const SIRET_LA_POSTE_LUHN = '35600000000048'; // Luhn vrai, somme 26 (non multiple de 5).
const IBAN_FR = 'FR7630006000011234567890189';
const IBAN_FR_KO = 'FR7630006000011234567890188'; // Dernier chiffre modifie : cle fausse.
const IBAN_DE = 'DE89370400440532013000';
const NIR_VALID = '185127511600174'; // 1851275116001 + cle 74.
const NIR_KO = '185127511600175'; // Meme corps, cle fausse.
const NIR_CORSE_2A = '185122A11600134'; // Departement 2A -> 19, cle 34.
const NIR_CORSE_2B = '185122B11600161'; // Departement 2B -> 18, cle 61.

describe('luhnCheck', () => {
  it('accepte un SIREN et un SIRET valides', () => {
    expect(luhnCheck(SIREN_VALID)).toBe(true);
    expect(luhnCheck(SIRET_VALID)).toBe(true);
  });

  it('refuse une suite de chiffres a cle fausse', () => {
    expect(luhnCheck(SIRET_LUHN_KO)).toBe(false);
    expect(luhnCheck('12345678901234')).toBe(false);
    expect(luhnCheck('404833049')).toBe(false);
  });

  it('refuse une entree vide ou non numerique', () => {
    expect(luhnCheck('')).toBe(false);
    expect(luhnCheck('40483304a')).toBe(false);
    expect(luhnCheck('404 833 048')).toBe(false);
  });

  it('refuse un SIRET de La Poste : sa validite ne vient pas de Luhn', () => {
    expect(luhnCheck(SIRET_LA_POSTE)).toBe(false);
  });
});

describe('ibanCheck', () => {
  it('accepte un IBAN francais et un IBAN allemand valides', () => {
    expect(ibanCheck(IBAN_FR)).toBe(true);
    expect(ibanCheck(IBAN_DE)).toBe(true);
  });

  it('accepte les formes espacees, insecables comprises', () => {
    expect(ibanCheck('FR76 3000 6000 0112 3456 7890 189')).toBe(true);
    expect(
      ibanCheck(`FR76${NBSP}3000${NBSP}6000${NBSP}0112${NNBSP}3456${NBSP}7890${NBSP}189`),
    ).toBe(true);
  });

  it('refuse une cle fausse', () => {
    expect(ibanCheck(IBAN_FR_KO)).toBe(false);
    expect(ibanCheck('DE89370400440532013001')).toBe(false);
  });

  it('refuse ce qui n a pas le gabarit ISO', () => {
    expect(ibanCheck('')).toBe(false);
    expect(ibanCheck('FR76')).toBe(false);
    expect(ibanCheck('7630006000011234567890189')).toBe(false);
  });
});

describe('SIRET : le SIREN de tete doit passer Luhn lui aussi', () => {
  /*
   * Mesure du 29 novembre 2026, avant correctif : les deux controles de Luhn
   * sont INDEPENDANTS, et c'est arithmetique. Dans un SIRET de 14 chiffres,
   * le doublement un sur deux depuis la droite tombe sur les rangs impairs du
   * SIREN ; dans le SIREN isole de 9 chiffres, il tombe sur les rangs pairs.
   * Les deux sommes ne portent donc pas sur les memes chiffres.
   *
   * Sur 200 000 tirages de 14 chiffres, 20 171 passaient Luhn, et seulement
   * 2 090 d'entre eux -- 10,4 % -- avaient aussi un SIREN Luhn-valide.
   * Exiger les deux divise donc les faux positifs par pres de dix.
   *
   * La regle La Poste survit : son SIREN 356000000 passe Luhn, verifie.
   */
  it('refuse un SIRET dont le SIREN echoue a Luhn', () => {
    // `12345678900007` : 14 chiffres Luhn-valides, mais `123456789` ne l'est
    // pas. C'etait le SIRET du texte d'exemple du depot, et il n'etait donc
    // pas un SIRET plausible.
    expect(luhnCheck('12345678900007')).toBe(true);
    expect(luhnCheck('123456789')).toBe(false);
    expect(detectAll('Etablissement 12345678900007 au dossier.')).toStrictEqual([]);
  });

  it('accepte un SIRET valide sur les deux controles', () => {
    expect(luhnCheck('12345678200010')).toBe(true);
    expect(luhnCheck('123456782')).toBe(true);
    const trouves = detectAll('Etablissement 12345678200010 au dossier.');
    expect(trouves).toHaveLength(1);
    expect(trouves[0]?.kind).toBe('SIRET');
    expect(trouves[0]?.confidence).toBe('high');
  });

  it('laisse passer La Poste, dont le SIREN est Luhn-valide', () => {
    // La regle « somme des 14 chiffres multiple de 5 » s'ajoute a Luhn pour
    // ses etablissements ; elle ne doit pas etre annulee par le nouveau
    // controle, et ne l'est pas puisque 356000000 passe Luhn.
    expect(luhnCheck('356000000')).toBe(true);
    for (const siret of ['35600000000048', '35600000009075']) {
      const trouves = detectAll(`Etablissement ${siret} au dossier.`);
      expect(trouves.filter((t) => t.kind === 'SIRET'), siret).toHaveLength(1);
    }
  });
});

describe('IBAN avec tirets de groupement', () => {
  /*
   * Certains systemes presentent l'IBAN groupe par quatre avec des tirets
   * plutot que des espaces. La norme ISO 13616 ne retient que la forme
   * compacte pour le calcul : le groupement, quel que soit son separateur,
   * est une commodite d'affichage retiree avant le modulo 97.
   *
   * Avant correctif : `ibanCheck` echouait sur la forme a tirets -- les
   * tirets entraient dans la chaine normalisee et cassaient le gabarit --
   * et le motif ne la capturait pas non plus.
   */
  const IBAN_ESPACES = 'FR76 3000 6000 0112 3456 7890 189';
  const IBAN_TIRETS = 'FR76-3000-6000-0112-3456-7890-189';

  it('valide la cle quel que soit le separateur', () => {
    expect(ibanCheck(IBAN_FR)).toBe(true);
    expect(ibanCheck(IBAN_ESPACES)).toBe(true);
    expect(ibanCheck(IBAN_TIRETS)).toBe(true);
  });

  it('le detecte dans un texte', () => {
    const trouves = detectAll(`Virement vers ${IBAN_TIRETS} avant jeudi.`).filter(
      (s) => s.kind === 'IBAN',
    );
    expect(trouves).toHaveLength(1);
    expect(trouves[0]?.value).toBe(IBAN_TIRETS);
    expect(trouves[0]?.confidence).toBe('high');
  });

  it('refuse toujours une cle fausse, tirets ou non', () => {
    // Le separateur devient tolere ; le modulo 97 reste le juge.
    expect(ibanCheck('FR76-3000-6000-0112-3456-7890-188')).toBe(false);
    expect(detectAll('Compte FR76-3000-6000-0112-3456-7890-188 ferme.')).toStrictEqual([]);
  });

  it('ne melange pas les separateurs au point d’avaler du texte', () => {
    // Un IBAN valide suivi d'un mot attache par un tiret ne doit pas voir le
    // motif deborder : la longueur est epinglee au code pays.
    const trouves = detectAll(`Compte ${IBAN_ESPACES}-bis du dossier.`).filter(
      (s) => s.kind === 'IBAN',
    );
    expect(trouves).toHaveLength(1);
    expect(trouves[0]?.value).toBe(IBAN_ESPACES);
  });
});

describe('telephone : prefixes nationaux et formats etrangers', () => {
  const tel = (texte: string): string[] =>
    detectAll(texte)
      .filter((s) => s.kind === 'TELEPHONE')
      .map((s) => s.value);

  it('refuse 00, qui n’est pas un prefixe d’abonne', () => {
    /*
     * Le plan de numerotation de l'Arcep organise les numeros francais a dix
     * chiffres par prefixe : 01 a 05 geographiques, 06 et 07 mobiles, 08
     * services a valeur ajoutee, 09 polyvalents. `00` n'y figure pas -- c'est
     * le prefixe d'acces international.
     *
     * Avant correctif, « 00 12 34 56 78 » sortait comme un telephone.
     */
    expect(tel('Appeler le 00 12 34 56 78 demain.')).toStrictEqual([]);
    expect(tel('Code 0000000000 du lot.')).toStrictEqual([]);
  });

  it('accepte les neuf prefixes nationaux reels', () => {
    for (const prefixe of ['01', '02', '03', '04', '05', '06', '07', '08', '09']) {
      expect(tel(`Appeler le ${prefixe} 23 45 67 89 demain.`), prefixe).toHaveLength(1);
    }
  });

  it('accepte la forme nord-americaine a indicatif entre parentheses', () => {
    // `+1 (415) 555-0192` : le 555-01xx est la plage reservee a la fiction
    // par l'administration nord-americaine, elle n'est attribuee a personne.
    expect(tel('Joindre le +1 (415) 555-0192 demain.')).toStrictEqual(['+1 (415) 555-0192']);
  });

  it('garde la notation +33 (0)', () => {
    // Le `(0)` francais etait le seul cas parenthese gere : il doit survivre
    // a la generalisation.
    expect(tel('Joindre le +33 (0)1 23 45 67 89 demain.')).toStrictEqual([
      '+33 (0)1 23 45 67 89',
    ]);
  });

  it('continue d’accepter les dix chiffres colles', () => {
    /*
     * Le commentaire du detecteur affirmait que le groupement national est
     * strict, « sinon toute suite de 10 chiffres passerait ». C'etait FAUX :
     * les separateurs sont facultatifs, et `0123456789` sortait deja.
     *
     * On ne le resserre pas pour autant -- en France un numero s'ecrit
     * couramment colle, et le refuser creerait un faux negatif massif. Le
     * garde-fou reste la confiance `medium` affichee « a verifier ».
     */
    expect(tel('Appeler le 0612345678 demain.')).toStrictEqual(['0612345678']);
    const suggestion = detectAll('Appeler le 0612345678 demain.')[0];
    expect(suggestion?.confidence).toBe('medium');
  });

  it('ne prend pas un telephone dans le ventre d’un identifiant plus long', () => {
    expect(tel('Reference 012345678901234 du lot.')).toStrictEqual([]);
    expect(tel('Credit de 1234567890 euros constate.')).toStrictEqual([]);
  });
});

describe('nirCheck', () => {
  it('accepte un NIR valide, espace ou non', () => {
    expect(nirCheck(NIR_VALID)).toBe(true);
    expect(nirCheck('1 85 12 75 116 001 74')).toBe(true);
    expect(nirCheck(`1${NBSP}85${NNBSP}12 75 116 001 74`)).toBe(true);
  });

  it('gere la Corse : 2A vaut 19 et 2B vaut 18', () => {
    expect(nirCheck(NIR_CORSE_2A)).toBe(true);
    expect(nirCheck(NIR_CORSE_2B)).toBe(true);
    // La cle d un NIR corse n est pas celle qu on obtiendrait en ignorant la
    // substitution : echanger 2A et 2B doit casser le controle.
    expect(nirCheck('185122B11600134')).toBe(false);
  });

  it('refuse une cle fausse', () => {
    expect(nirCheck(NIR_KO)).toBe(false);
    expect(nirCheck('285127511600174')).toBe(false);
  });

  it('refuse ce qui n a pas le gabarit', () => {
    expect(nirCheck('')).toBe(false);
    expect(nirCheck('18512751160017')).toBe(false);
    expect(nirCheck('185127511600174X')).toBe(false);
  });
});

describe('telephones', () => {
  it('detecte les formes francaises et internationales usuelles', () => {
    for (const phone of [
      '06 12 34 56 78',
      '+33 6 12 34 56 78',
      '01.23.45.67.89',
      '01-23-45-67-89',
      '+33 (0)1 23 45 67 89',
      '0612345678',
    ]) {
      const found = only(`Appeler ${phone} demain.`, 'TELEPHONE');
      expect(found.map((s) => s.value)).toStrictEqual([phone]);
    }
  });

  it('tolere les espaces insecables et fines insecables du copier-coller Word', () => {
    const phone = `06${NBSP}12${NNBSP}34${NBSP}56${NBSP}78`;
    const text = `Mon numero : ${phone} (perso).`;
    const found = only(text, 'TELEPHONE');

    expect(found).toHaveLength(1);
    const first = found[0]!;
    expect(first.value).toBe(phone);
    // L offset retombe sur la source, et la valeur conserve les caracteres
    // exotiques d origine : la normalisation ne change pas la longueur.
    expect(first.start).toBe(text.indexOf(phone));
    expect(text.slice(first.start, first.end)).toBe(phone);
    expect(first.value).toContain(NBSP);
    expect(first.value).toContain(NNBSP);
    expect(first.category).toBe('TELEPHONE');
    expect(first.confidence).toBe('medium');
  });

  it('ne prend pas un SIRET ni une suite de chiffres pour un telephone', () => {
    // 14 chiffres a cle fausse : aucun detecteur ne doit rien proposer, ni
    // SIRET (Luhn echoue), ni SIREN (les 9 premiers sont suivis d un chiffre),
    // ni telephone pris au milieu de la suite.
    expect(detectAll(`Dossier ${SIRET_LUHN_KO} en attente.`)).toStrictEqual([]);
    expect(detectAll('Reference 12345678901234 du lot.')).toStrictEqual([]);
    expect(kinds(`SIRET ${SIRET_VALID} valide.`)).toStrictEqual(['SIRET']);
  });
});

describe('IBAN', () => {
  it('propose un IBAN a espaces insecables dont la cle passe', () => {
    const iban = `FR76${NBSP}3000${NBSP}6000${NBSP}0112${NNBSP}3456${NBSP}7890${NBSP}189`;
    const text = `Virement sur ${iban} merci.`;
    const found = only(text, 'IBAN');

    expect(found).toHaveLength(1);
    const first = found[0]!;
    expect(first.value).toBe(iban);
    expect(first.start).toBe(text.indexOf(iban));
    expect(first.confidence).toBe('high');
    expect(first.category).toBe('IBAN');
  });

  it('ne propose rien du tout quand la cle est fausse', () => {
    expect(detectAll(`Virement sur ${IBAN_FR_KO} merci.`)).toStrictEqual([]);
    const spaced = `FR76${NBSP}3000${NBSP}6000${NBSP}0112${NNBSP}3456${NBSP}7890${NBSP}188`;
    expect(detectAll(`Virement sur ${spaced} merci.`)).toStrictEqual([]);
  });

  it('ne deborde pas sur le texte qui suit', () => {
    // Un motif glouton avalerait le BIC, le modulo 97 echouerait, et un IBAN
    // valide serait perdu.
    const text = `${IBAN_FR} BIC AGRIFRPP`;
    expect(only(text, 'IBAN').map((s) => s.value)).toStrictEqual([IBAN_FR]);
  });

  it('accepte un autre pays de l UE', () => {
    expect(only(`Compte ${IBAN_DE}.`, 'IBAN').map((s) => s.value)).toStrictEqual([IBAN_DE]);
  });
});

describe('SIRET et SIREN', () => {
  it('propose un SIRET Luhn-valide et refuse une suite de 14 chiffres Luhn-invalide', () => {
    const found = only(`SIRET ${SIRET_VALID}.`, 'SIRET');
    expect(found.map((s) => s.value)).toStrictEqual([SIRET_VALID]);
    expect(found[0]!.confidence).toBe('high');
    expect(found[0]!.category).toBe('SIRET');

    expect(detectAll(`SIRET ${SIRET_LUHN_KO}.`)).toStrictEqual([]);
  });

  it('propose un SIREN Luhn-valide', () => {
    expect(only(`SIREN ${SIREN_VALID}.`, 'SIREN').map((s) => s.value)).toStrictEqual([SIREN_VALID]);
    expect(detectAll('SIREN 404833049.')).toStrictEqual([]);
  });

  it('accepte le groupement par trois', () => {
    expect(only('SIREN 404 833 048.', 'SIREN').map((s) => s.value)).toStrictEqual(['404 833 048']);
  });

  it('applique la regle La Poste : somme des chiffres multiple de 5', () => {
    // 35600000009075 echoue a Luhn mais sa somme de chiffres vaut 35.
    const found = only(`La Poste ${SIRET_LA_POSTE}.`, 'SIRET');
    expect(found.map((s) => s.value)).toStrictEqual([SIRET_LA_POSTE]);
    expect(found[0]!.confidence).toBe('high');

    // La regle s ajoute a Luhn, elle ne le remplace pas : un SIRET La Poste
    // Luhn-valide dont la somme n est pas multiple de 5 reste accepte.
    expect(only(`La Poste ${SIRET_LA_POSTE_LUHN}.`, 'SIRET').map((s) => s.value)).toStrictEqual([
      SIRET_LA_POSTE_LUHN,
    ]);

    // En revanche, un faux numero La Poste echoue aux deux regles.
    expect(detectAll('La Poste 35600000009071.')).toStrictEqual([]);
  });
});

describe('NIR', () => {
  it('propose un NIR valide, y compris corse', () => {
    const found = only(`Assure ${NIR_VALID}.`, 'NIR');
    expect(found.map((s) => s.value)).toStrictEqual([NIR_VALID]);
    expect(found[0]!.confidence).toBe('high');
    expect(found[0]!.category).toBe('NIR');

    expect(only(`Assure ${NIR_CORSE_2A}.`, 'NIR').map((s) => s.value)).toStrictEqual([
      NIR_CORSE_2A,
    ]);
  });

  it('ne propose rien quand la cle est fausse', () => {
    expect(detectAll(`Assure ${NIR_KO}.`)).toStrictEqual([]);
  });
});

describe('IPv4', () => {
  it('detecte une adresse dont chaque octet tient dans 0-255', () => {
    expect(only('Hote 192.168.1.1 joignable.', 'IPV4').map((s) => s.value)).toStrictEqual([
      '192.168.1.1',
    ]);
    expect(only('Hote 255.255.255.0.', 'IPV4').map((s) => s.value)).toStrictEqual([
      '255.255.255.0',
    ]);
  });

  it('refuse un octet hors bornes', () => {
    expect(only('Hote 256.1.1.1 injoignable.', 'IPV4')).toStrictEqual([]);
  });

  it('ne produit pas d IPv4 sur 1.2.3.4.5', () => {
    // Ni `1.2.3.4` ni `2.3.4.5` : cinq groupes ne sont pas une adresse.
    expect(only('Suite 1.2.3.4.5 ici.', 'IPV4')).toStrictEqual([]);
  });

  it('ne produit pas d IPv4 sur un numero de version 10.15.2', () => {
    expect(only('Version 10.15.2 installee.', 'IPV4')).toStrictEqual([]);
  });

  it('ne confond pas un telephone pointe avec une adresse', () => {
    expect(kinds('Appeler 01.23.45.67.89 svp.')).toStrictEqual(['TELEPHONE']);
  });
});

describe('e-mails', () => {
  it('detecte une adresse usuelle', () => {
    expect(only('ecrire a c.herbelin@acme.test svp', 'EMAIL').map((s) => s.value)).toStrictEqual([
      'c.herbelin@acme.test',
    ]);
  });

  it('ne capture pas le point final de phrase', () => {
    const text = 'Ecrire a contact@acme.test.';
    const found = only(text, 'EMAIL');
    expect(found.map((s) => s.value)).toStrictEqual(['contact@acme.test']);
    expect(found[0]!.end).toBe(text.length - 1);
  });

  it('capture bien un vrai sous-domaine', () => {
    expect(only('ecrire a x@mail.acme.test.', 'EMAIL').map((s) => s.value)).toStrictEqual([
      'x@mail.acme.test',
    ]);
  });

  it('ne produit pas de faux positif sur a@b', () => {
    expect(detectAll('un arobase seul a@b ne suffit pas')).toStrictEqual([]);
    expect(detectAll('ni a@b.c non plus')).toStrictEqual([]);
  });
});

describe('URL', () => {
  it('detecte les schemas http(s) et la forme www', () => {
    const text = `voir ${HTTPS}acme.test/page et www.example.com aussi`;
    expect(only(text, 'URL').map((s) => s.value)).toStrictEqual([
      `${HTTPS}acme.test/page`,
      'www.example.com',
    ]);
  });

  it('ne garde pas la ponctuation finale', () => {
    const text = `voir ${HTTPS}acme.test/page/.`;
    const found = only(text, 'URL');
    expect(found.map((s) => s.value)).toStrictEqual([`${HTTPS}acme.test/page/`]);
    expect(text.slice(found[0]!.start, found[0]!.end)).toBe(found[0]!.value);
  });
});

describe('arbitrage des chevauchements', () => {
  it('garde le SIRET et non le SIREN qui le prefixe', () => {
    // Deux correspondances brutes se recouvrent reellement ici : `404 833 048`
    // est un SIREN Luhn-valide suivi d'un espace, donc rien ne l'ecarte au
    // niveau du motif. C'est l'arbitrage qui doit trancher en faveur du plus
    // long intervalle.
    const found = detectAll('SIRET 404 833 048 00006.');
    expect(found.map((s) => s.kind)).toStrictEqual(['SIRET']);
    expect(found[0]!.value).toBe('404 833 048 00006');
  });

  it('garde l URL et non l IPv4 qu elle contient', () => {
    // L adresse est un IPv4 parfaitement valide, borne par `/` des deux
    // cotes : le motif IPv4 la trouve, et seul l arbitrage par longueur la
    // fait ceder a l URL. Ce cas prouve aussi que la longueur passe avant
    // l ordre de priorite, qui placerait IPV4 devant URL.
    const url = `${HTTPS}192.168.1.1/admin`;
    const found = detectAll(`Portail ${url} interne.`);
    expect(found.map((s) => s.kind)).toStrictEqual(['URL']);
    expect(found[0]!.value).toBe(url);
  });
});

describe('offsets et chevauchements sur un texte composite', () => {
  const composite = [
    'Bonjour, je suis joignable au ',
    `06${NBSP}12${NNBSP}34${NBSP}56${NBSP}78`,
    ' ou sur contact@acme.test.',
    `\nIBAN FR76${NBSP}3000${NBSP}6000${NBSP}0112${NNBSP}3456${NBSP}7890${NBSP}189, `,
    `SIRET ${SIRET_VALID}, SIREN ${SIREN_VALID}, NIR ${NIR_VALID}.`,
    `\nServeur 192.168.1.1, portail ${HTTPS}acme.test/espace-client.`,
    '\nVersion 10.15.2, serie 1.2.3.4.5, dossier 12345678901234.',
  ].join('');

  it('rend des offsets qui retombent exactement sur la sous-chaine', () => {
    const found = detectAll(composite);
    expect(found.length).toBeGreaterThan(0);
    for (const suggestion of found) {
      expect(composite.slice(suggestion.start, suggestion.end)).toBe(suggestion.value);
    }
  });

  it('rend des suggestions triees par start et sans chevauchement', () => {
    const found = detectAll(composite);
    for (let i = 1; i < found.length; i += 1) {
      const previous = found[i - 1]!;
      const current = found[i]!;
      expect(previous.start).toBeLessThan(current.start);
      expect(previous.end).toBeLessThanOrEqual(current.start);
    }
  });

  it('trouve chaque type attendu une fois et une seule', () => {
    const found = kinds(composite);
    expect([...found].sort((a, b) => a.localeCompare(b))).toStrictEqual([
      'EMAIL',
      'IBAN',
      'IPV4',
      'NIR',
      'SIREN',
      'SIRET',
      'TELEPHONE',
      'URL',
    ]);
  });

  it('attribue la bonne categorie et la bonne confiance a chaque type', () => {
    const byKind = new Map(detectAll(composite).map((s) => [s.kind, s]));
    for (const kind of ['EMAIL', 'TELEPHONE', 'IBAN', 'SIRET', 'SIREN', 'NIR', 'IPV4', 'URL'] as const) {
      expect(byKind.get(kind)?.category).toBe(kind);
    }
    for (const kind of ['IBAN', 'NIR', 'SIRET', 'SIREN'] as const) {
      expect(byKind.get(kind)?.confidence).toBe('high');
    }
    for (const kind of ['EMAIL', 'TELEPHONE', 'IPV4', 'URL'] as const) {
      expect(byKind.get(kind)?.confidence).toBe('medium');
    }
  });

  it('un texte sans donnee ne produit rien', () => {
    expect(detectAll('')).toStrictEqual([]);
    expect(detectAll('Rien a signaler dans ce paragraphe.')).toStrictEqual([]);
  });
});
