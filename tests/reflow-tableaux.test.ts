import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

/**
 * Reflow des tableaux de modale a 320 px — WCAG 2.2, 1.4.10.
 *
 * ## Ce que ce test prouve, et ce qu'il ne prouve pas
 *
 * Il LIT le CSS. Il ne mesure rien : jsdom n'a pas de moteur de rendu, donc
 * `getBoundingClientRect()` y renvoie des zeros et un debordement horizontal
 * y est invisible. La preuve de l'EFFET est une mesure au navigateur, sous les
 * en-tetes de production, consignee dans
 * `docs/2026-11-27-production-ready.md` : debordement du corps de la modale
 * « Mentions legales » 307 px -> 0, « Audit F12 » 257 px -> 0.
 *
 * Ce test sert donc a une seule chose, mais une chose reelle : qu'un nettoyage
 * de CSS ne deplace pas ces declarations sans que personne ne s'en apercoive.
 * C'est le meme parti que `tests/contrast.test.ts`, qui parse `tokens.css`
 * plutot que de recopier les couleurs.
 *
 * Le troisieme test est le plus important : il garde la trace d'une regression
 * que la premiere version du correctif avait introduite.
 */
const CSS = readFileSync('src/styles/components.css', 'utf8');
const LAYOUT = readFileSync('src/styles/layout.css', 'utf8');
const BASE = readFileSync('src/styles/base.css', 'utf8');

/**
 * Retire les commentaires CSS avant toute recherche.
 *
 * Sans cela un test lit sa propre documentation : le commentaire qui EXPLIQUE
 * la regle `[hidden] { display: none }` du navigateur a ete trouve a la place
 * de la regle, et l'assertion est passee a cote. Verifie : c'est arrive.
 */
function sansCommentaires(css: string): string {
  return css.replace(/\/\*[\s\S]*?\*\//gu, '');
}

/** Corps d'une regle, par son selecteur exact, hors blocs imbriques. */
function declarations(selector: string, scope: string = CSS): string {
  const index = scope.indexOf(selector);
  if (index < 0) return '';
  const open = scope.indexOf('{', index);
  const close = scope.indexOf('}', open);
  if (open < 0 || close < 0) return '';
  return scope.slice(open + 1, close);
}

/** Bloc de la requete etroite, isole : une declaration ailleurs ne vaut pas preuve. */
function narrowQuery(): string {
  const start = CSS.indexOf('@media (max-width: 45rem)');
  if (start < 0) throw new Error('requete 45rem absente');
  return CSS.slice(start, CSS.indexOf('\n}\n', start));
}

describe('`hidden` cache vraiment', () => {
  /*
   * Bug signale par le proprietaire sur une capture : volet DEPLIE, la tranche
   * verticale « REGISTRE 4 » restait affichee par-dessus le panneau.
   *
   * Cause : la feuille du navigateur pose `[hidden] { display: none }` avec la
   * meme specificite qu'un selecteur de classe. `.aside__rail { display: flex }`
   * ecrit apres elle la neutralisait.
   *
   * Et le test qui aurait du l'attraper ne l'a pas fait : il verifiait la
   * PROPRIETE `hidden` de l'element, qui etait bien `true`. jsdom n'applique
   * pas les feuilles de style, donc aucun test monte ne peut voir la
   * difference. D'ou ce fil-piege, plus une mesure au navigateur.
   *
   * Le depot s'etait deja fait prendre deux fois, avec un correctif ponctuel a
   * chaque fois. La regle est desormais globale et les deux ponctuels retires.
   */
  it('pose une regle globale qui bat les selecteurs de classe', () => {
    const base = sansCommentaires(BASE);
    const debut = base.indexOf('[hidden] {');
    expect(debut).toBeGreaterThan(-1);
    expect(base.slice(debut, base.indexOf('}', debut))).toContain('display: none !important');
  });

  it('ne laisse pas de correctif ponctuel qui ferait croire a une protection', () => {
    const css = sansCommentaires(CSS);
    expect(css).not.toContain('.overlay[hidden]');
    expect(css).not.toContain('.feedback[hidden]');
  });
});

describe('volet lateral : la bascule de colonnes vit dans le CSS', () => {
  /*
   * jsdom n'a pas de moteur de rendu : aucun test monte ne peut voir qu'une
   * colonne de grille a change de largeur. Verifie par mutation -- retirer la
   * regle ne faisait echouer aucun des 370 tests.
   *
   * La preuve de l'EFFET est une mesure au navigateur, consignee dans
   * `docs/ETAT-AVANCEMENT.md`. Ce test-ci n'est qu'un fil-piege : qu'un
   * nettoyage de CSS ne supprime pas la regle sans que personne ne le voie.
   */
  it('bascule les colonnes quand le volet est range', () => {
    const query = LAYOUT.indexOf('@media (min-width: 64rem)');
    expect(query).toBeGreaterThan(-1);
    const bloc = LAYOUT.slice(query);
    expect(bloc).toContain("[data-aside='range']");
    expect(bloc).toContain('grid-template-columns: minmax(0, 1fr) auto');
  });

  it('ne pose aucun style en ligne pour cela', () => {
    // Invariant 5 : `style-src 'self'` sans `'unsafe-inline'`. La bascule
    // passe par un attribut de donnees, jamais par `element.style`.
    const vue = readFileSync('src/ui/app-view.ts', 'utf8');
    const extrait = vue.slice(vue.indexOf('#setAsideCollapsed'), vue.indexOf('#updateAsideRail'));
    expect(extrait).toContain("dataset['aside']");
    expect(extrait).not.toContain('.style.');
  });
});

describe('tableaux de modale a 320 px (WCAG 1.4.10)', () => {
  it('passe en largeurs de colonnes egales sous 45rem', () => {
    const block = narrowQuery();
    expect(declarations('.table {', block)).toContain('table-layout: fixed');
    expect(declarations('.table td:last-child {', block)).toContain('text-align: start');
  });

  it('coupe les cles de stockage, mais SEULEMENT sous 45rem', () => {
    // Sous disposition fixe la largeur est imposee : sans coupure autorisee,
    // `fastainonym.favorites.counters.v1` sortirait de sa cellule.
    expect(narrowQuery()).toContain('overflow-wrap: anywhere');
  });

  it('n’impose ni disposition fixe ni coupure en grand ecran', () => {
    /*
     * Regression mesuree le 27 novembre 2026, puis retiree le meme jour.
     * `overflow-wrap: anywhere` pose sur la regle GENERALE abaisse la largeur
     * min-content des cellules, et la disposition automatique redistribue :
     * a 1440 px la colonne des cles tombait de 254 px (releve de reference
     * pris sur le miroir, CSS d'avant) a 98 px, et la cle se coupait en plein
     * milieu. Les deux declarations doivent donc vivre DANS la requete.
     */
    const beforeQuery = CSS.slice(0, CSS.indexOf('@media (max-width: 45rem)'));
    expect(beforeQuery).not.toContain('table-layout');
    // On vise la REGLE, pas la feuille : `.entry__value` porte legitimement
    // `overflow-wrap: anywhere` (une valeur de registre peut etre une URL),
    // et interdire la chaine partout ferait echouer le test sur une regle
    // sans rapport. C'est arrive : premiere version de ce test.
    expect(declarations('.table th,\n.table td {', beforeQuery)).not.toContain('overflow-wrap');
  });
});
