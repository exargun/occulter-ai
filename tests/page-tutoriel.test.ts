// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { beforeEach, describe, expect, it } from 'vitest';
import axe from 'axe-core';

/**
 * Page tutoriel : ce qu'elle apporte, et ce qu'elle ne doit pas coûter.
 *
 * ## Pourquoi cette page existe
 *
 * Deux raisons mesurées, pas une.
 *
 *  1. Le propriétaire voulait sortir « Charger un exemple » de l'écran
 *     principal, vers « une seconde page genre tutoriel de jeux vidéo ».
 *  2. Mesure du 29 novembre 2026 sur `dist/index.html` : **24 mots et zéro
 *     titre** lisibles sans JavaScript, toute l'interface étant construite au
 *     chargement. Google rend le JavaScript ; Bing, DuckDuckGo et les robots
 *     d'aperçu de lien, non.
 *
 * ## La contrainte qui a dicté la forme
 *
 * Un tutoriel où l'on baliserait pour de vrai consommerait de vrais compteurs
 * de jetons — strictement monotones, invariant 7 — et écrirait dans le vrai
 * stockage, interdit au chargement par l'invariant 3. D'où une page
 * **entièrement statique** : aucun contrôleur, aucune persistance, rien à
 * hydrater. L'invariant y est vrai par construction.
 */
const HTML = readFileSync('tutoriel.html', 'utf8');
const INDEX = readFileSync('index.html', 'utf8');

/** Texte visible, scripts et commentaires retirés. */
function proseVisible(source: string): string {
  const corps = /<body.*?>([\s\S]*)<\/body>/u.exec(source)?.[1] ?? '';
  return corps
    .replace(/<(script|style)[\s\S]*?<\/\1>/gu, ' ')
    .replace(/<!--[\s\S]*?-->/gu, ' ')
    .replace(/<[^>]+>/gu, ' ');
}

function compterMots(source: string): number {
  return proseVisible(source)
    .trim()
    .split(/\s+/u)
    .filter((m) => m !== '').length;
}

describe('la page tutoriel est lisible sans JavaScript', () => {
  it('porte une vraie prose, la ou l’ecran principal n’en a pas', () => {
    // Les deux chiffres ensemble : c'est l'ecart qui justifie la page.
    expect(compterMots(INDEX)).toBeLessThan(60);
    expect(compterMots(HTML)).toBeGreaterThan(400);
  });

  it('expose une hierarchie de titres sans saut', () => {
    const niveaux = [...HTML.matchAll(/<h([1-6])[^>]*>/gu)].map((m) => Number(m[1]));
    expect(niveaux[0], 'le premier titre doit etre un h1').toBe(1);
    expect(niveaux.filter((n) => n === 1), 'un seul h1').toHaveLength(1);
    for (let i = 1; i < niveaux.length; i += 1) {
      const precedent = niveaux[i - 1] ?? 1;
      const actuel = niveaux[i] ?? 1;
      expect(actuel - precedent, `saut de niveau en position ${String(i)}`).toBeLessThanOrEqual(1);
    }
  });

  it('declare la langue, un titre et une description propres', () => {
    expect(HTML).toContain('<html lang="fr">');
    expect(/<title>[^<]{10,70}<\/title>/u.test(HTML)).toBe(true);
    expect(/name="description"[^>]*content="[^"]{80,}"/u.test(HTML)).toBe(true);
  });

  it('n’ecrit aucune URL absolue, comme l’ecran principal', () => {
    // Meme garantie « 0 URL externe » : elle vaut pour tout le livrable.
    expect([...HTML.matchAll(/https?:\/\/[^\s"'<>]+/gu)].map((m) => m[0])).toStrictEqual([]);
  });
});

describe('elle ne monte aucune machinerie', () => {
  it('n’a qu’un seul script, et il n’importe que la feuille de style', () => {
    const scripts = [...HTML.matchAll(/<script[^>]*src="([^"]+)"/gu)].map((m) => m[1]);
    expect(scripts).toStrictEqual(['/src/tutoriel.ts']);

    const entree = readFileSync('src/tutoriel.ts', 'utf8');
    const imports = [...entree.matchAll(/^import\s+(.+)$/gmu)].map((m) => m[1]);
    expect(imports).toStrictEqual(["'./styles/index.css';"]);
  });

  it('ne reference ni controleur, ni persistance, ni stockage', () => {
    /*
     * Le vrai risque de cette page n'est pas son contenu : c'est qu'elle
     * importe un jour l'application « pour montrer un exemple vivant », et
     * qu'elle se mette a consommer des compteurs de jetons ou a ecrire au
     * chargement. Ce test est le fil-piege.
     */
    const entree = readFileSync('src/tutoriel.ts', 'utf8');
    const codeSeul = entree.replace(/\/\*[\s\S]*?\*\//gu, '').replace(/\/\/.*$/gmu, '');
    for (const interdit of ['AppController', 'AppView', 'Persistence', 'storage', 'hydrate']) {
      expect(codeSeul, interdit).not.toContain(interdit);
    }
  });
});

describe('les deux pages se repondent', () => {
  it('le tutoriel ramene vers l’outil, avec et sans exemple', () => {
    expect(HTML).toContain('href="./index.html#exemple"');
    expect(HTML).toContain('href="./index.html"');
  });

  it('l’outil mene au tutoriel par un LIEN, pas par un bouton', () => {
    /*
     * Un `<button>` qui changerait `location` ne s'ouvrirait pas dans un
     * onglet, ne se copierait pas, et aucun robot ne suivrait la page -- ce
     * qui annulerait la raison d'etre SEO de ce travail.
     */
    const vue = readFileSync('src/ui/app-view.ts', 'utf8');
    expect(vue).toContain("attrs: { href: './tutoriel.html' }");
  });

  it('charge l’exemple sur le fragment, sans toucher au stockage', () => {
    // `setSourceText` ne persiste pas : elle pose la valeur et emet. Le
    // comptage d'ecritures apres hydratation vit dans app-controller.test.ts ;
    // ici on verifie que le fragment est bien consomme, pour qu'un
    // rechargement ne rejette pas l'exemple sur le travail en cours.
    const entree = readFileSync('src/main.ts', 'utf8');
    expect(entree).toContain("window.location.hash === '#exemple'");
    expect(entree).toContain('setSourceText(SAMPLE_TEXT)');
    expect(entree).toContain('replaceState');
  });
});

describe('accessibilite de la page tutoriel', () => {
  beforeEach(() => {
    const parsed = new DOMParser().parseFromString(HTML, 'text/html');
    document.replaceChild(
      document.importNode(parsed.documentElement, true),
      document.documentElement,
    );
  });

  it('ne presente aucune violation axe-core', async () => {
    const resultats = await axe.run(document.body, {
      resultTypes: ['violations'],
    });
    const lisibles = resultats.violations.map((v) => `${v.id} (${String(v.nodes.length)})`);
    expect(lisibles).toStrictEqual([]);
  });
});
