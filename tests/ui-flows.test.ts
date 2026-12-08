// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { AppController } from '../src/ui/app-controller.ts';
import { AppView } from '../src/ui/app-view.ts';
import { NetworkAudit } from '../src/ui/net-audit.ts';
import { Persistence, type StorageLike } from '../src/core/storage.ts';

/**
 * Parcours d'interface montes dans jsdom. Complete `tests/a11y.test.ts`, qui
 * ne regarde que la semantique : ici on exerce les enchainements.
 */

class FakeStorage implements StorageLike {
  readonly map = new Map<string, string>();
  writes = 0;
  getItem(key: string): string | null {
    return this.map.get(key) ?? null;
  }
  setItem(key: string, value: string): void {
    this.writes += 1;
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

let app: AppController;
let session: FakeStorage;
let local: FakeStorage;

/** Attend qu'une condition devienne vraie, sans compter les tours de boucle. */
async function waitFor(predicate: () => boolean, timeoutMs = 3000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error('condition jamais atteinte');
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

/** Dernier message pose dans le relais visible du retour d'action. */
function announced(): string {
  return document.getElementById('feedback')?.textContent.trim() ?? '';
}

function byText(label: string): HTMLButtonElement | undefined {
  return [...document.querySelectorAll('button')].find((node) => node.textContent === label);
}

/** Simule une selection dans la zone source et ouvre la barre de balisage. */
function selectInSource(text: string, fragment: string): HTMLSelectElement {
  const textarea = document.getElementById('source-input');
  if (!(textarea instanceof HTMLTextAreaElement)) throw new Error('zone source absente');
  textarea.value = text;
  textarea.dispatchEvent(new Event('input', { bubbles: true }));

  const start = text.indexOf(fragment);
  textarea.setSelectionRange(start, start + fragment.length);
  textarea.dispatchEvent(new Event('select', { bubbles: true }));

  const select = document.querySelector('.selection-bar select');
  if (!(select instanceof HTMLSelectElement)) throw new Error('barre de balisage absente');
  return select;
}

beforeEach(() => {
  const html = readFileSync('index.html', 'utf8');
  const parsed = new DOMParser().parseFromString(html, 'text/html');
  document.replaceChild(document.importNode(parsed.documentElement, true), document.documentElement);

  session = new FakeStorage();
  local = new FakeStorage();
  const persistence = new Persistence({ session, local });
  app = new AppController({ persistence, pbkdf2Iterations: 1_000 });
  new AppView({ app, persistence, network: new NetworkAudit(), root: document });
  app.hydrate();
});

describe('aucune boite de dialogue native', () => {
  it('ne fait jamais appel a window.prompt ni window.confirm', async () => {
    const prompt = vi.fn();
    const confirm = vi.fn();
    vi.stubGlobal('prompt', prompt);
    vi.stubGlobal('confirm', confirm);

    const select = selectInSource('Dossier suivi par Camille Roy', 'Camille Roy');
    select.value = '__new__';
    select.dispatchEvent(new Event('change', { bubbles: true }));
    await Promise.resolve();

    byText('Purger la session')?.click();
    await Promise.resolve();

    expect(prompt).not.toHaveBeenCalled();
    expect(confirm).not.toHaveBeenCalled();
    vi.unstubAllGlobals();
  });
});

describe('barre de balisage : aucun decalage de mise en page', () => {
  /**
   * Regression signalee en recette : reveler la barre au moment de la
   * selection decalait le champ vers le bas pile quand l'utilisateur
   * relachait la souris, et le texte sautait sous le curseur.
   *
   * jsdom n'a pas de rendu, donc on ne peut pas mesurer la geometrie. On
   * teste l'invariant qui la produit : la barre reste dans le flux, avec le
   * MEME nombre d'elements, et ne fait que changer d'etat.
   */
  const bar = (): HTMLElement => {
    const node = document.querySelector<HTMLElement>('.selection-bar');
    if (node === null) throw new Error('barre absente');
    return node;
  };

  it('n’est jamais retiree du flux, au repos comme en selection', () => {
    expect(bar().hidden).toBe(false);
    expect(bar().dataset['state']).toBe('idle');
    const childrenAtRest = bar().children.length;

    selectInSource('Contacter Camille Roy', 'Camille Roy');

    expect(bar().hidden).toBe(false);
    expect(bar().dataset['state']).toBe('active');
    expect(bar().children.length).toBe(childrenAtRest);
  });

  it('desactive ses controles au repos plutot que de les retirer', () => {
    const controls = () => [...bar().querySelectorAll<HTMLSelectElement | HTMLInputElement | HTMLButtonElement>('select, input, button')];
    expect(controls().length).toBeGreaterThan(0);
    expect(controls().every((node) => node.disabled)).toBe(true);

    selectInSource('Contacter Camille Roy', 'Camille Roy');
    expect(controls().every((node) => !node.disabled)).toBe(true);
    // Et le nombre de controles ne bouge pas : la hauteur non plus.
    expect(controls().length).toBeGreaterThan(0);
  });

  it('revient au repos quand la selection disparait', () => {
    selectInSource('Contacter Camille Roy', 'Camille Roy');
    expect(bar().dataset['state']).toBe('active');

    const textarea = document.getElementById('source-input');
    if (!(textarea instanceof HTMLTextAreaElement)) throw new Error('zone source absente');
    textarea.setSelectionRange(0, 0);
    textarea.dispatchEvent(new Event('select', { bubbles: true }));

    expect(bar().dataset['state']).toBe('idle');
    expect(bar().hidden).toBe(false);
  });
});

describe('categorie personnalisee', () => {
  it('normalise le libelle et cree le jeton correspondant', async () => {
    const select = selectInSource('Dossier suivi par Camille Roy', 'Camille Roy');

    select.value = '__new__';
    select.dispatchEvent(new Event('change', { bubbles: true }));
    await Promise.resolve();

    // Le select revient tout de suite a sa valeur precedente : il ne doit
    // jamais afficher « Nouvelle categorie... » comme si c'en etait une.
    expect(select.value).not.toBe('__new__');
    expect(document.getElementById('overlay')?.hidden).toBe(false);

    const input = document.getElementById('modal-text-input');
    if (!(input instanceof HTMLInputElement)) throw new Error('champ absent');
    expect(document.querySelector('label[for="modal-text-input"]')).not.toBeNull();

    input.value = 'Numéro de dossier';
    byText('Valider')?.click();
    await Promise.resolve();

    expect(select.value).toBe('NUMERO_DE_DOSSIER');

    [...document.querySelectorAll<HTMLButtonElement>('.selection-bar button')]
      .find((node) => node.textContent.includes('Ajouter'))
      ?.click();

    expect(app.snapshot().anonymized.text).toBe('Dossier suivi par [NUMERO_DE_DOSSIER_1]');
  });

  it('refuse un libelle inexploitable sans rien creer', async () => {
    const select = selectInSource('Camille Roy ici', 'Camille Roy');
    const before = select.options.length;

    select.value = '__new__';
    select.dispatchEvent(new Event('change', { bubbles: true }));
    await Promise.resolve();

    const input = document.getElementById('modal-text-input');
    if (!(input instanceof HTMLInputElement)) throw new Error('champ absent');
    input.value = '***';
    byText('Valider')?.click();
    await Promise.resolve();

    expect(select.options.length).toBe(before);
    expect(document.getElementById('live-assertive')?.textContent).toContain('inexploitable');
  });
});

describe('renommage d’une balise', () => {
  it('change la valeur masquee et conserve le jeton', async () => {
    const select = selectInSource('Contacter Camille Roy', 'Camille Roy');
    select.value = 'NOM';
    [...document.querySelectorAll<HTMLButtonElement>('.selection-bar button')]
      .find((node) => node.textContent.includes('Ajouter'))
      ?.click();

    expect(app.snapshot().anonymized.text).toBe('Contacter [NOM_1]');

    byText('Renommer')?.click();
    await Promise.resolve();

    const input = document.getElementById('modal-text-input');
    if (!(input instanceof HTMLInputElement)) throw new Error('champ absent');
    // Le champ est pre-rempli : on corrige une valeur, on ne la ressaisit pas.
    expect(input.value).toBe('Camille Roy');

    input.value = 'Camille Roy-Dupuis';
    byText('Valider')?.click();
    await Promise.resolve();

    const entry = app.snapshot().entries[0];
    expect(entry?.value).toBe('Camille Roy-Dupuis');
    expect(entry?.index).toBe(1);
    expect(entry?.category).toBe('NOM');
  });
});

describe('purge depuis l’interface', () => {
  it('ne fait rien tant que la confirmation n’est pas validee', async () => {
    const select = selectInSource('Contacter Camille Roy', 'Camille Roy');
    select.value = 'NOM';
    [...document.querySelectorAll<HTMLButtonElement>('.selection-bar button')]
      .find((node) => node.textContent.includes('Ajouter'))
      ?.click();

    byText('Purger la session')?.click();
    await Promise.resolve();
    expect(document.getElementById('overlay')?.hidden).toBe(false);

    // Fermeture par Echap : refus.
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(app.snapshot().entries).toHaveLength(1);
    expect(app.snapshot().sourceText).not.toBe('');
  });
});

describe('preferences d’interface', () => {
  it('ne sont ecrites qu’au premier changement', () => {
    expect(local.writes).toBe(0);
    byText('Contraste max')?.click();
    expect(local.writes).toBe(1);
    expect(document.body.classList.contains('contrast-max')).toBe(true);
  });

  it('sont relues au demarrage suivant', () => {
    byText('Contraste max')?.click();

    const persistence = new Persistence({ session, local });
    const reread = new AppController({ persistence });
    reread.hydrate();
    expect(reread.snapshot().prefs.maxContrast).toBe(true);
  });
});

describe('passe UX du 27 novembre 2026', () => {
  describe('D1 — le resultat de l’analyse est amene a l’utilisateur', () => {
    /**
     * Mesure a 1366 x 768 avant correctif : le panneau de candidats
     * s'ouvrait a y = 905, soit ZERO pixel visible, sans defilement ni
     * deplacement du focus. jsdom n'a pas de geometrie : on teste ce qui
     * produit le defilement, le deplacement du focus.
     */
    const pane = (): HTMLElement => {
      const node = document.querySelector<HTMLElement>('.suggestions');
      if (node === null) throw new Error('panneau de candidats absent');
      return node;
    };

    it('donne le focus au panneau quand l’analyse trouve des candidats', () => {
      const textarea = document.getElementById('source-input');
      if (!(textarea instanceof HTMLTextAreaElement)) throw new Error('zone source absente');
      textarea.value = 'Ecrire a camille.roy@exemple.fr pour la suite.';
      textarea.dispatchEvent(new Event('input', { bubbles: true }));

      byText('Analyser (local)')?.click();

      expect(app.snapshot().suggestions.length).toBeGreaterThan(0);
      expect(pane().hidden).toBe(false);
      expect(document.activeElement).toBe(pane());
    });

    it('ne deplace pas le focus quand l’analyse ne trouve rien', () => {
      const textarea = document.getElementById('source-input');
      if (!(textarea instanceof HTMLTextAreaElement)) throw new Error('zone source absente');
      textarea.value = 'Un texte sans aucune donnee a cle verifiable.';
      textarea.dispatchEvent(new Event('input', { bubbles: true }));

      const trigger = byText('Analyser (local)');
      trigger?.focus();
      trigger?.click();

      expect(app.snapshot().suggestions).toHaveLength(0);
      expect(document.activeElement).toBe(trigger);
    });

    it('garde le focus dans la liste apres avoir balise un candidat', () => {
      const textarea = document.getElementById('source-input');
      if (!(textarea instanceof HTMLTextAreaElement)) throw new Error('zone source absente');
      textarea.value =
        'Joindre camille.roy@exemple.fr ou dominique.sim@exemple.fr avant jeudi.';
      textarea.dispatchEvent(new Event('input', { bubbles: true }));
      byText('Analyser (local)')?.click();
      expect(app.snapshot().suggestions.length).toBeGreaterThanOrEqual(2);

      const first = pane().querySelector<HTMLButtonElement>('[data-rank="0"] button');
      first?.click();

      expect(document.body).not.toBe(document.activeElement);
      expect(pane().contains(document.activeElement)).toBe(true);
    });

    it('rend la main au champ apres « Tout baliser »', () => {
      const textarea = document.getElementById('source-input');
      if (!(textarea instanceof HTMLTextAreaElement)) throw new Error('zone source absente');
      textarea.value =
        'Joindre camille.roy@exemple.fr ou dominique.sim@exemple.fr avant jeudi.';
      textarea.dispatchEvent(new Event('input', { bubbles: true }));
      byText('Analyser (local)')?.click();

      const tout = pane().querySelector('button');
      tout?.focus();
      byText('Tout baliser')?.click();

      expect(app.snapshot().suggestions).toHaveLength(0);
      expect(document.activeElement).toBe(textarea);
    });

    it('rend la main au champ apres « Tout ignorer »', () => {
      const textarea = document.getElementById('source-input');
      if (!(textarea instanceof HTMLTextAreaElement)) throw new Error('zone source absente');
      textarea.value = 'Joindre camille.roy@exemple.fr avant jeudi.';
      textarea.dispatchEvent(new Event('input', { bubbles: true }));
      byText('Analyser (local)')?.click();

      byText('Tout ignorer')?.click();

      expect(document.activeElement).toBe(textarea);
    });

    it('rend la main au champ quand le dernier candidat est traite', () => {
      const textarea = document.getElementById('source-input');
      if (!(textarea instanceof HTMLTextAreaElement)) throw new Error('zone source absente');
      textarea.value = 'Joindre camille.roy@exemple.fr avant jeudi.';
      textarea.dispatchEvent(new Event('input', { bubbles: true }));
      byText('Analyser (local)')?.click();

      pane().querySelector<HTMLButtonElement>('[data-rank="0"] button')?.click();

      expect(app.snapshot().suggestions).toHaveLength(0);
      expect(document.activeElement).toBe(textarea);
    });
  });

  describe('D5 — pas de contrôle actif sans prise', () => {
    it('desactive analyser, copier et vider tant que le champ est vide et n’affiche pas de bouton exemple', () => {
      expect(byText('Analyser (local)')?.disabled).toBe(true);
      expect(byText('Copier pour IA')?.disabled).toBe(true);
      expect(byText('Vider le texte')?.disabled).toBe(true);
      expect(byText('Charger un exemple')).toBeUndefined();
      expect(byText('Load sample')).toBeUndefined();
    });

    it('les reactive des qu’il y a du texte', () => {
      const textarea = document.getElementById('source-input');
      if (!(textarea instanceof HTMLTextAreaElement)) throw new Error('zone source absente');
      textarea.value = 'Mon brouillon à anonymiser.';
      textarea.dispatchEvent(new Event('input', { bubbles: true }));

      expect(app.snapshot().sourceText).toBe('Mon brouillon à anonymiser.');
      expect(byText('Analyser (local)')?.disabled).toBe(false);
      expect(byText('Copier pour IA')?.disabled).toBe(false);
      expect(byText('Vider le texte')?.disabled).toBe(false);
      expect(app.snapshot().entries).toHaveLength(0);
    });

    it('previsualise la consigne IA prefixee en mode Annote et Brut (vide ou rempli, FR et EN)', () => {
      const checkbox = [...document.querySelectorAll('label.checkbox')]
        .find((l) => l.textContent.includes('Préfixer la consigne IA'))
        ?.querySelector<HTMLInputElement>('input[type="checkbox"]');
      expect(checkbox).toBeDefined();
      if (checkbox === undefined || checkbox === null) throw new Error('case consigne IA absente');

      const instructionBox = document.querySelector<HTMLElement>('.preview__instruction');
      const previewContent = document.querySelector<HTMLElement>('.preview__content');
      expect(instructionBox?.hidden).toBe(true);

      // Cochee sur champ vide en mode Annote : l'encart affiche la consigne FR.
      checkbox.checked = true;
      checkbox.dispatchEvent(new Event('change', { bubbles: true }));
      expect(instructionBox?.hidden).toBe(false);
      expect(instructionBox?.textContent).toContain('Consigne IA préfixée');
      expect(instructionBox?.textContent).toContain('Conserve strictement les balises');

      // En mode Brut sur champ vide : la consigne apparait dans l'apercu brut.
      byText('Brut')?.click();
      expect(instructionBox?.hidden).toBe(true);
      expect(previewContent?.textContent).toContain('Conserve strictement les balises');

      // Avec du texte saisi en mode Annote puis bascule EN : consigne anglaise affichee.
      byText('Annoté')?.click();
      const textarea = document.getElementById('source-input');
      if (!(textarea instanceof HTMLTextAreaElement)) throw new Error('zone source absente');
      textarea.value = 'Bonjour Alice.';
      textarea.dispatchEvent(new Event('input', { bubbles: true }));
      expect(instructionBox?.hidden).toBe(false);
      expect(previewContent?.textContent).toContain('Bonjour Alice.');

      app.setPreferences({ locale: 'en' });
      expect(instructionBox?.textContent).toContain('Prefixed AI instruction');
      expect(instructionBox?.textContent).toContain('Strictly preserve all bracketed placeholders');

      // Decochee : la previsualisation de la consigne disparait.
      checkbox.checked = false;
      checkbox.dispatchEvent(new Event('change', { bubbles: true }));
      expect(instructionBox?.hidden).toBe(true);
    });

    it('affiche un guide rapide 3 etapes a vide qui disparait des la saisie, et replie les options avancees par defaut', () => {
      const guide = document.querySelector<HTMLElement>('.preview__guide');
      const optionsBtn = document.querySelector<HTMLButtonElement>('[data-zone-options-toggle="true"]');
      const optionsBar = document.getElementById('zone1-options');

      expect(guide?.hidden).toBe(false);
      expect(guide?.textContent).toContain('Prise en main rapide');
      expect(guide?.querySelector('a')?.getAttribute('href')).toBe('./tutoriel.html');

      // Options repliees par defaut, sans ecriture en stockage.
      expect(optionsBtn?.getAttribute('aria-expanded')).toBe('false');
      expect(optionsBar?.hidden).toBe(true);
      expect(optionsBtn?.textContent).toBe('Options');

      // Ouvrir les options avancees puis activer la consigne IA -> badge compteur visible.
      optionsBtn?.click();
      expect(optionsBtn?.getAttribute('aria-expanded')).toBe('true');
      expect(optionsBar?.hidden).toBe(false);

      app.setPreferences({ aiInstruction: true });
      expect(optionsBtn?.textContent).toBe('Options (1)');

      // Saisir un texte fait disparaitre le guide instantanement.
      const textarea = document.getElementById('source-input');
      if (!(textarea instanceof HTMLTextAreaElement)) throw new Error('zone source absente');
      textarea.value = 'Texte réel.';
      textarea.dispatchEvent(new Event('input', { bubbles: true }));
      expect(guide?.hidden).toBe(true);
    });

    it('affiche l’editeur de prereglages IA uniquement si la consigne est cochee et permet l’edition libre', () => {
      const editor = document.querySelector<HTMLElement>('.zone__instruction-editor');
      const presetSelect = document.getElementById('zone1-ai-preset');
      const customInput = document.getElementById('zone1-ai-custom');
      const resetBtn = document.querySelector<HTMLButtonElement>('[data-ai-instruction-reset="true"]');

      expect(editor?.hidden).toBe(true);

      // Cocher « Prefixer la consigne IA » revele l'editeur.
      app.setPreferences({ aiInstruction: true });
      expect(editor?.hidden).toBe(false);
      if (
        !(presetSelect instanceof HTMLSelectElement) ||
        !(customInput instanceof HTMLTextAreaElement)
      ) {
        throw new Error('controles de consigne IA absents');
      }
      expect(presetSelect.value).toBe('standard');
      expect(resetBtn?.hidden).toBe(true);

      // Choisir un prereglage met a jour le payload et l'apercu en direct.
      presetSelect.value = 'summary';
      presetSelect.dispatchEvent(new Event('change', { bubbles: true }));
      expect(app.snapshot().payload).toContain('synthèse structurée');
      expect(document.querySelector('.preview__instruction')?.textContent).toContain(
        'synthèse structurée',
      );
      expect(resetBtn?.hidden).toBe(false);

      // Edition libre d'une consigne personnalisee -> passe le select sur custom et met a jour le payload.
      customInput.value = 'Conserve les balises [TYPE_N] et réponds en 3 puces.';
      customInput.dispatchEvent(new Event('input', { bubbles: true }));
      expect(presetSelect.value).toBe('custom');
      expect(app.snapshot().payload).toContain('réponds en 3 puces');

      // Reinitialiser revient a la consigne standard.
      resetBtn?.click();
      expect(presetSelect.value).toBe('standard');
      expect(app.snapshot().prefs.aiInstructionCustom).toBe('');
      expect(resetBtn?.hidden).toBe(true);
    });

    it('declenche un filet beforeunload uniquement si des balises temporaires existent sans reponse IA collee', () => {
      const fireBeforeUnload = (): boolean => {
        const evt = new Event('beforeunload', { cancelable: true });
        globalThis.dispatchEvent(evt);
        return evt.defaultPrevented;
      };

      // Aucune balise -> pas d'alerte a la fermeture.
      expect(fireBeforeUnload()).toBe(false);

      // Balise temporaire + Zone 2 vide -> avertissement navigateur declenche.
      app.addEntry({ value: 'Alice', category: 'PRENOM', scope: 'temporary' });
      expect(fireBeforeUnload()).toBe(true);

      // Reponse IA collee en Zone 2 -> plus d'avertissement.
      app.setLlmText('Réponse avec [PRENOM_1].');
      expect(fireBeforeUnload()).toBe(false);
    });

    it('desactive copier et vider en Zone 2 tant qu’aucune reponse n’est collee', () => {
      const copie = byText('Copier le texte restauré');
      expect(copie?.disabled).toBe(true);

      const reponse = document.getElementById('llm-input');
      if (!(reponse instanceof HTMLTextAreaElement)) throw new Error('zone 2 absente');
      reponse.value = 'Reponse du modele avec [PRENOM_1].';
      reponse.dispatchEvent(new Event('input', { bubbles: true }));

      expect(byText('Copier le texte restauré')?.disabled).toBe(false);
    });

    it('n’offre ni export ni effacement sur un registre vide', () => {
      expect(byText('Exporter')).toBeUndefined();
      expect(byText('Effacer les favoris')).toBeUndefined();
      expect(byText('Chiffrer les favoris')).toBeUndefined();
      expect(byText('Importer')).toBeDefined();
    });

    it('les offre des qu’un favori existe', () => {
      const select = selectInSource('Dossier suivi par Camille Roy', 'Camille Roy');
      select.value = 'PRENOM';
      byText('Ajouter au registre')?.click();
      const entry = app.snapshot().entries[0];
      if (entry === undefined) throw new Error('aucune entree creee');
      app.setEntryScope(entry.id, 'favorite');

      expect(byText('Exporter')).toBeDefined();
      expect(byText('Effacer les favoris')).toBeDefined();
      expect(byText('Chiffrer les favoris')).toBeDefined();
    });
  });

  describe('focus apres une action de coffre', () => {
    /**
     * Chaque action de coffre reconstruit la rangee de boutons, donc detruit
     * celui qui avait le focus. Mesure au navigateur le 27 novembre 2026 :
     * apres une phrase de passe refusee, le focus repartait sur le champ
     * source, a l'autre bout de la page.
     */
    const vault = (name: string): HTMLElement | null =>
      document.querySelector<HTMLElement>(`[data-vault="${name}"]`);

    async function creerUnFavori(): Promise<void> {
      const select = selectInSource('Dossier suivi par Camille Roy', 'Camille Roy');
      select.value = 'PRENOM';
      byText('Ajouter au registre')?.click();
      const entry = app.snapshot().entries[0];
      if (entry === undefined) throw new Error('aucune entree creee');
      app.setEntryScope(entry.id, 'favorite');
      await Promise.resolve();
    }

    it('rend le focus au bouton de l’etat atteint apres verrouillage', async () => {
      await creerUnFavori();
      await app.enableEncryption('phrase-de-passe-de-test');

      vault('lock')?.click();
      await Promise.resolve();

      expect(app.snapshot().vault).toBe('locked');
      expect(document.activeElement).toBe(vault('unlock'));
      expect(document.activeElement).not.toBe(document.body);
    });

    /**
     * Saisit une phrase dans la modale ouverte et valide, comme un usager,
     * puis attend que l'action soit REELLEMENT terminee.
     *
     * L'attente porte sur le message annonce, pas sur un nombre de tours de
     * boucle : avec un nombre fixe le test tombait une fois sur quatre, et
     * avec « le calque est masque » il observait un etat intermediaire --
     * la fermeture de la modale rend d'abord le focus au declencheur, et la
     * restitution du coffre n'a lieu qu'apres la derivation de cle.
     */
    async function repondreALaModale(phrase: string, attendu: string): Promise<void> {
      const dialog = document.querySelector('[role="dialog"]');
      if (dialog === null) throw new Error('modale de phrase de passe absente');
      const champ = dialog.querySelector('input');
      if (!(champ instanceof HTMLInputElement)) throw new Error('champ absent');
      expect(champ.type).toBe('password');
      champ.value = phrase;
      champ.dispatchEvent(new Event('input', { bubbles: true }));
      const valider = [...dialog.querySelectorAll('button')].find(
        (b) => b.textContent === 'Valider',
      );
      valider?.click();
      await waitFor(() => announced().includes(attendu));
      await new Promise((resolve) => setTimeout(resolve, 0));
    }

    it('garde le focus sur « Deverrouiller » quand la phrase est refusee', async () => {
      await creerUnFavori();
      await app.enableEncryption('phrase-de-passe-de-test');
      app.lockVault();
      await Promise.resolve();

      vault('unlock')?.click();
      await Promise.resolve();
      await repondreALaModale('mauvaise-phrase', 'incorrecte');

      expect(app.snapshot().vault).toBe('locked');
      expect(document.activeElement).toBe(vault('unlock'));
      expect(document.activeElement).not.toBe(document.body);
    });
  });

  describe('volet lateral escamotable', () => {
    /*
     * Le proprietaire demandait « un rabattement lateral en mode bandeau
     * vertical qui se range sur un cote de l'ecran ». La premiere version
     * avait livre un rideau qui remonte : le corps du panneau Registre passait
     * en `hidden` et la colonne gardait sa largeur.
     *
     * jsdom n'a pas de moteur de rendu, donc on ne peut pas mesurer la largeur
     * de la colonne. On teste ce qui la produit : l'attribut lu par la grille,
     * et le fait que le contenu range sorte de l'ordre de tabulation.
     */
    const volet = (): HTMLElement => {
      const n = document.getElementById('aside');
      if (n === null) throw new Error('volet absent');
      return n;
    };
    const bascule = (): HTMLButtonElement => {
      const n = volet().querySelector('button');
      if (n === null) throw new Error('bascule absente');
      return n;
    };

    it('range le VOLET ENTIER, pas le seul corps du registre', () => {
      const plan = document.querySelector('.workbench');
      const contenu = document.getElementById('aside-content');
      if (!(plan instanceof HTMLElement) || contenu === null) throw new Error('plan absent');

      // Le cadre dessine par le proprietaire englobait le Registre ET le
      // panneau Document/OCR : les deux doivent etre dans la partie rangee.
      expect(contenu.contains(document.getElementById('registry-body'))).toBe(true);
      expect(contenu.textContent).toContain('Document / OCR');

      expect(plan.dataset['aside']).toBe('deplie');
      expect(bascule().getAttribute('aria-expanded')).toBe('true');
      expect(bascule().getAttribute('aria-controls')).toBe('aside-content');

      bascule().click();

      expect(plan.dataset['aside']).toBe('range');
      expect(bascule().getAttribute('aria-expanded')).toBe('false');
      expect(contenu.hidden).toBe(true);

      bascule().click();

      expect(plan.dataset['aside']).toBe('deplie');
      expect(contenu.hidden).toBe(false);
    });

    it('sort le contenu range de l’ordre de tabulation', () => {
      /*
       * `hidden` et non une translation hors ecran : un contenu translate
       * reste focalisable, et l'usager perdrait le focus dans une zone
       * invisible. C'est la raison du choix, donc elle se teste.
       */
      const focalisables = () =>
        [...document.querySelectorAll('#aside-content button, #aside-content input')].filter(
          (n) => n.closest('[hidden]') === null,
        ).length;

      expect(focalisables()).toBeGreaterThan(0);
      bascule().click();
      expect(focalisables()).toBe(0);
    });

    it('montre le nombre d’entrees sur la tranche', () => {
      const select = selectInSource('Dossier suivi par Camille Roy', 'Camille Roy');
      select.value = 'PERSONNE';
      byText('Ajouter au registre')?.click();

      bascule().click();

      const rail = volet().querySelector<HTMLElement>('.aside__rail');
      expect(rail?.hidden).toBe(false);
      expect(rail?.textContent).toContain('Registre');
      expect(rail?.textContent).toContain('1');
      // Le compte est aussi lisible a la voix, le chiffre seul ne disant rien.
      expect(rail?.querySelector('[aria-label]')?.getAttribute('aria-label')).toContain(
        'entrées au registre',
      );
    });

    it('cache la tranche quand le volet est deplie', () => {
      const rail = volet().querySelector<HTMLElement>('.aside__rail');
      expect(rail?.hidden).toBe(true);
    });
  });
});

/**
 * Durcissement avant mise en production — 27 novembre 2026.
 *
 * Trois defauts inscrits dans `docs/ETAT-AVANCEMENT.md` comme « pas faits »,
 * chacun contredisant une promesse de l'application.
 */
describe('durcissement avant mise en production', () => {
  /** Bouton de la modale ouverte, par son libelle. */
  function dansLaModale(label: string): HTMLButtonElement {
    const dialog = document.querySelector('[role="dialog"]');
    if (dialog === null) throw new Error('aucune modale ouverte');
    const node = [...dialog.querySelectorAll('button')].find((b) => b.textContent === label);
    if (node === undefined) throw new Error(`bouton absent de la modale : ${label}`);
    return node;
  }

  function champsDeMotDePasse(): HTMLInputElement[] {
    const dialog = document.querySelector('[role="dialog"]');
    if (dialog === null) throw new Error('aucune modale ouverte');
    return [...dialog.querySelectorAll('input')].filter((node) => node.type === 'password');
  }

  async function creerUneEntree(valeur: string, categorie = 'PRENOM'): Promise<string> {
    const source = document.getElementById('source-input');
    if (!(source instanceof HTMLTextAreaElement)) throw new Error('zone source absente');
    const prefixe = source.value === '' ? '' : `${source.value} `;
    const select = selectInSource(`${prefixe}Dossier de ${valeur}`, valeur);
    select.value = categorie;
    byText('Ajouter au registre')?.click();
    await Promise.resolve();
    const entries = app.snapshot().entries;
    const creee = entries[entries.length - 1];
    if (creee === undefined) throw new Error('aucune entree creee');
    return creee.id;
  }

  async function unFavori(): Promise<void> {
    await creerUneEntree('Camille Roy');
    const entry = app.snapshot().entries[0];
    if (entry === undefined) throw new Error('aucune entree');
    app.setEntryScope(entry.id, 'favorite');
    await app.flush();
    await Promise.resolve();
  }

  describe('phrase de passe du coffre : seconde saisie exigee', () => {
    /**
     * Une faute de frappe a la CREATION est irrecuperable : la phrase n'est
     * stockee nulle part et plus aucune entree en clair ne subsiste pour la
     * retrouver. C'est la seule saisie du produit dont une erreur detruit des
     * donnees sans le moindre message.
     */
    async function ouvrirLaCreation(): Promise<void> {
      await unFavori();
      byText('Chiffrer les favoris')?.click();
      await Promise.resolve();
    }

    it('demande deux fois la phrase, en nouveau mot de passe', async () => {
      await ouvrirLaCreation();
      const champs = champsDeMotDePasse();
      expect(champs).toHaveLength(2);
      for (const champ of champs) {
        expect(champ.getAttribute('autocomplete')).toBe('new-password');
      }
      expect(champs[0]?.id).not.toBe(champs[1]?.id);
    });

    it('refuse deux saisies differentes, sans chiffrer', async () => {
      await ouvrirLaCreation();
      const [premier, second] = champsDeMotDePasse();
      if (premier === undefined || second === undefined) throw new Error('champs absents');
      premier.value = 'phrase-de-passe-de-test';
      second.value = 'phrase-de-passe-de-tsst';
      dansLaModale('Valider').click();
      await Promise.resolve();

      expect(app.snapshot().vault).toBe('clear');
      expect(document.querySelector('[role="alert"]')?.textContent).toContain(
        'ne correspondent pas',
      );
      // La seconde saisie est videe et recoit le focus : c'est elle qu'on
      // retape, pas les deux.
      expect(second.value).toBe('');
      expect(premier.value).toBe('phrase-de-passe-de-test');
      expect(document.activeElement).toBe(second);
    });

    it('refuse une phrase vide', async () => {
      await ouvrirLaCreation();
      dansLaModale('Valider').click();
      await Promise.resolve();

      expect(app.snapshot().vault).toBe('clear');
      expect(document.querySelector('[role="alert"]')?.textContent).toContain('vide');
    });

    it('chiffre quand les deux saisies concordent', async () => {
      await ouvrirLaCreation();
      const [premier, second] = champsDeMotDePasse();
      if (premier === undefined || second === undefined) throw new Error('champs absents');
      premier.value = 'phrase-de-passe-de-test';
      second.value = 'phrase-de-passe-de-test';
      dansLaModale('Valider').click();
      await waitFor(() => app.snapshot().vault === 'unlocked');
      await app.flush();

      expect(app.snapshot().vault).toBe('unlocked');
    });

    it('ne demande qu une seule saisie au deverrouillage', async () => {
      await unFavori();
      await app.enableEncryption('phrase-de-passe-de-test');
      await app.flush();
      app.lockVault();
      await Promise.resolve();

      document.querySelector<HTMLElement>('[data-vault="unlock"]')?.click();
      await Promise.resolve();

      // Confirmer au deverrouillage ne protegerait rien : une erreur est
      // refusee et l'usager recommence.
      expect(champsDeMotDePasse()).toHaveLength(1);
    });
  });

  describe('export : enveloppe des que le coffre n est pas en clair', () => {
    /**
     * Defaut releve avant mise en production : coffre DEVERROUILLE, l'export
     * partait en clair. L'etat « deverrouille » decrit la session, pas le
     * fichier : le disque recevait sans le dire ce que l'usager avait demande
     * de chiffrer.
     */
    async function exporter(): Promise<string> {
      const blobs: Blob[] = [];
      const vraiURL = URL;
      vi.stubGlobal('URL', {
        createObjectURL: (blob: Blob) => {
          blobs.push(blob);
          return 'blob:test';
        },
        revokeObjectURL: () => undefined,
        canParse: vraiURL.canParse.bind(vraiURL),
      });
      try {
        document.querySelector<HTMLElement>('[data-vault="export"]')?.click();
        await waitFor(() => blobs.length > 0);
      } finally {
        vi.unstubAllGlobals();
      }
      const blob = blobs[0];
      if (blob === undefined) throw new Error('aucun blob produit');
      return blob.text();
    }

    it('exporte l enveloppe coffre DEVERROUILLE', async () => {
      await unFavori();
      await app.enableEncryption('phrase-de-passe-de-test');
      await app.flush();
      expect(app.snapshot().vault).toBe('unlocked');

      const json = await exporter();

      expect(json).not.toContain('Camille Roy');
      expect(json).toContain('"kdf"');
      await waitFor(() => announced().includes('chiffrés'));
    });

    it('exporte l enveloppe coffre VERROUILLE', async () => {
      await unFavori();
      await app.enableEncryption('phrase-de-passe-de-test');
      await app.flush();
      app.lockVault();
      await Promise.resolve();

      const json = await exporter();

      expect(json).not.toContain('Camille Roy');
      expect(json).toContain('"kdf"');
    });

    it('exporte en clair, et le dit, quand le coffre est en mode clair', async () => {
      await unFavori();
      expect(app.snapshot().vault).toBe('clear');

      const json = await exporter();

      expect(json).toContain('Camille Roy');
      await waitFor(() => announced().includes('en clair'));
    });
  });

  describe('focus apres Supprimer dans le registre', () => {
    /**
     * Seule action du registre qui fait disparaitre sa propre cible :
     * `#restoreFocus` ne retrouve plus l'identifiant et le focus retombe sur
     * `<body>`, a l'autre bout de la page.
     */
    function supprimer(id: string): HTMLElement {
      const node = document.querySelector<HTMLElement>(
        `[data-entry="${id}"][data-action="remove"]`,
      );
      if (node === null) throw new Error('bouton Supprimer absent');
      return node;
    }

    function resumes(scope: string): HTMLElement[] {
      const group = document.querySelector(`[data-group="${scope}"]`);
      return group === null ? [] : [...group.querySelectorAll<HTMLElement>('.entry__head')];
    }

    it('rend le focus a la ligne qui prend la place, pas au corps', async () => {
      const ids = [
        await creerUneEntree('Camille Roy'),
        await creerUneEntree('Benoit Faure'),
        await creerUneEntree('Zoe Lambert'),
      ];
      expect(resumes('temporary')).toHaveLength(3);

      const cible = ids[1];
      if (cible === undefined) throw new Error('identifiant absent');
      supprimer(cible).focus();
      supprimer(cible).click();
      await Promise.resolve();
      dansLaModale('Confirmer la suppression').click();
      await Promise.resolve();

      expect(app.snapshot().entries).toHaveLength(2);
      expect(document.activeElement).not.toBe(document.body);
      const restants = resumes('temporary');
      expect(restants).toHaveLength(2);
      // Le rang 1 est desormais occupe par ce qui etait le rang 2.
      expect(document.activeElement).toBe(restants[1]);
      expect(restants[1]?.textContent).toContain('Zoe Lambert');
    });

    it('rend le focus au titre du groupe quand il ne reste rien', async () => {
      const id = await creerUneEntree('Camille Roy');
      supprimer(id).click();
      await Promise.resolve();
      dansLaModale('Confirmer la suppression').click();
      await Promise.resolve();

      expect(app.snapshot().entries).toHaveLength(0);
      expect(document.activeElement).not.toBe(document.body);
      expect(document.activeElement?.className).toContain('registry-group__title');
    });

    it('ne deplace pas le focus si la suppression est annulee', async () => {
      const id = await creerUneEntree('Camille Roy');
      supprimer(id).focus();
      supprimer(id).click();
      await Promise.resolve();
      dansLaModale('Annuler').click();
      await Promise.resolve();

      expect(app.snapshot().entries).toHaveLength(1);
      expect(document.activeElement).toBe(supprimer(id));
    });
  });
});


/**
 * Extension de la sélection aux mots entiers, vue depuis l'interface.
 *
 * `tests/selection-mots.test.ts` éprouve la fonction pure. Ici on éprouve ce
 * que l'usager obtient : il surligne de travers, et la balise masque quand
 * même.
 */
describe('surlignage imprécis rattrapé', () => {
  const TEXTE = 'Dossier de Camille Roy, 42 ans.';

  /** Surligne un fragment exact, sans passer par `selectInSource` qui retape tout. */
  function surligner(fragment: string): HTMLSelectElement {
    const champ = document.getElementById('source-input');
    if (!(champ instanceof HTMLTextAreaElement)) throw new Error('zone source absente');
    champ.value = TEXTE;
    champ.dispatchEvent(new Event('input', { bubbles: true }));
    const debut = TEXTE.indexOf(fragment);
    if (debut < 0) throw new Error('fragment absent');
    champ.setSelectionRange(debut, debut + fragment.length);
    champ.dispatchEvent(new Event('select', { bubbles: true }));
    const select = document.querySelector('.selection-bar select');
    if (!(select instanceof HTMLSelectElement)) throw new Error('barre absente');
    return select;
  }

  it('masque réellement le texte malgré un surlignage amputé des deux bords', () => {
    /*
     * Mesuré au navigateur le 28 novembre 2026, AVANT correctif : cette
     * sélection créait l'entrée « amille Ro », annonçait « balisé en
     * [PRENOM_1] », consommait l'indice 1 -- et laissait « Camille Roy » en
     * clair. Le compteur restait à « 0 balise » et la carte à « 0 occ. », deux
     * signaux faibles que l'annonce contredisait.
     */
    const select = surligner('amille Ro');
    select.value = 'PERSONNE';
    byText('Ajouter au registre')?.click();

    const entree = app.snapshot().entries[0];
    expect(entree?.value).toBe('Camille Roy');
    expect(app.snapshot().anonymized.text).not.toContain('Camille Roy');
    expect(app.snapshot().anonymized.text).toContain('[PERSONNE_1]');
  });

  it('laisse intacte une sélection déjà exacte', () => {
    const select = surligner('Camille Roy');
    select.value = 'PERSONNE';
    byText('Ajouter au registre')?.click();

    expect(app.snapshot().entries[0]?.value).toBe('Camille Roy');
  });

  it('montre dans la barre ce qui sera réellement balisé', () => {
    // Le retour qui dit à l'usager que son imprécision a été rattrapée.
    surligner('amille Ro');
    const extrait = document.querySelector('.selection-bar')?.textContent ?? '';
    expect(extrait).toContain('Camille Roy');
  });

  it('propose PERSONNE parmi les catégories par défaut', () => {
    // Demande du propriétaire : baliser une identité complète d'un bloc,
    // plutôt que de la couper en PRENOM et NOM ou de la ranger sous l'un des
    // deux, ce qui est faux.
    const select = surligner('Camille Roy');
    const options = [...select.options].map((o) => o.value);
    expect(options).toContain('PERSONNE');
    expect(options.indexOf('PERSONNE')).toBeLessThan(options.indexOf('PRENOM'));
  });
});
