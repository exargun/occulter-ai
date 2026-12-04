/**
 * Zone 1 — texte source, balisage, apercu et copie vers l'IA.
 *
 * La vue est construite UNE FOIS puis mise a jour par mutation ciblee. Une
 * reconstruction complete a chaque frappe ferait perdre le curseur du
 * `textarea` et le focus clavier, ce qu'aucun test axe ne detecte et qui rend
 * l'outil inutilisable sans souris.
 */

import type { AppController, AppSnapshot } from '../app-controller.ts';
import type { Announcer } from '../a11y.ts';
import { DEFAULT_CATEGORIES } from '../../core/types.ts';
import { SAMPLE_TEXT } from '../../config/sample-text.ts';
import { normalizeCategory } from '../../core/tokens.ts';
import {
  CHECKED_DETECTOR_KINDS,
  UNCHECKED_DETECTOR_KINDS,
  UNDETECTED_CATEGORIES,
} from '../../core/detectors.ts';
import { snapToWords } from '../../core/text-utils.ts';
import { htmlToMarkdown, shouldConvertHtml } from '../../core/html-to-markdown.ts';
import { copyToClipboard } from '../../core/clipboard-payload.ts';
import { button, el, labelledField, replaceChildren } from '../dom.ts';
import { renderAnnotatedSource, renderRaw, sourceCounters } from '../preview.ts';

/** Zone marquee derriere le texte source. */
interface BackdropMark {
  readonly start: number;
  readonly end: number;
  readonly kind: 'tagged' | 'candidate';
}

export interface ZoneSourceDeps {
  readonly app: AppController;
  readonly announcer: Announcer;
  /** Saisie texte modale ; resout a `null` si l'utilisateur annule. */
  readonly askText: (
    title: string,
    message: string,
    options: { readonly label: string; readonly value?: string },
  ) => Promise<string | null>;
  /** Confirmation modale ; resout a `false` si l'utilisateur renonce. */
  readonly confirm: (title: string, message: string, danger?: boolean) => Promise<boolean>;
}

/**
 * Abrege un extrait par le MILIEU.
 *
 * L'ancienne version coupait la fin (`slice(0, 57) + '...'`). Or la fin est
 * precisement ce que l'extension de selection vient de completer : la cacher
 * privait l'usager du seul retour qui lui dit que son surlignage imprecis a
 * ete rattrape.
 */
function abridge(text: string, max = 60): string {
  if (text.length <= max) return text;
  const tete = Math.ceil((max - 1) / 2);
  const queue = max - 1 - tete;
  return `${text.slice(0, tete)}\u2026${text.slice(text.length - queue)}`;
}

export class ZoneSourceView {
  readonly root: HTMLElement;
  readonly #app: AppController;
  readonly #announcer: Announcer;
  readonly #askText: ZoneSourceDeps['askText'];
  readonly #confirm: ZoneSourceDeps['confirm'];

  readonly #textarea = el('textarea', {
    class: 'textarea editor__input',
    attrs: { spellcheck: 'false', rows: 14 },
  });
  /**
   * Calque de surlignage.
   *
   * Un `<textarea>` ne sait pas colorer des portions de son contenu. On place
   * donc derriere lui une copie du texte, aux metriques strictement
   * identiques, dont les caracteres sont transparents : seuls les fonds des
   * portions marquees sont visibles, et le vrai texte du champ se superpose
   * dessus. Le defilement des deux est synchronise.
   */
  readonly #backdrop = el('div', { class: 'editor__backdrop', attrs: { 'aria-hidden': 'true' } });
  readonly #editor = el('div', { class: 'editor' });
  readonly #counters = el('span', { class: 'counter' });
  readonly #previewBody = el('pre', { class: 'preview__content' });
  readonly #previewPane = el('div', { class: 'preview' });
  readonly #body = el('div', { class: 'zone__body' });
  readonly #selectionBar = el('div', {
    class: 'selection-bar',
    attrs: { role: 'group', 'aria-label': 'Baliser la sélection' },
  });
  readonly #selectionExcerpt = el('span', { class: 'selection-bar__excerpt' });
  readonly #selectionLead = el('span', { class: 'mono', text: 'Balisage :' });
  #selectionControls: (HTMLSelectElement | HTMLInputElement | HTMLButtonElement)[] = [];
  readonly #categorySelect = el('select', { class: 'select' });
  readonly #suggestionsPane = el('section', {
    class: 'suggestions',
    // `tabindex="-1"` : le panneau n'entre pas dans l'ordre de tabulation,
    // mais peut recevoir le focus par programme apres une analyse.
    attrs: { 'aria-label': 'Suggestions de la détection locale', tabindex: '-1' },
  });

  /**
   * Rang a refocaliser au prochain rendu de la liste de candidats.
   *
   * Valider ou ignorer un candidat detruit la ligne, donc le bouton qui avait
   * le focus : sans cela le focus retombe sur `<body>` et la navigation
   * clavier repart du haut du document a chaque validation.
   */
  #pendingSuggestionFocus: number | null = null;

  /**
   * Texte sur lequel la derniere analyse a porte, ou `null` si aucune.
   *
   * Sert a n'afficher l'inventaire de couverture QUE lorsqu'il decrit le
   * texte present. Des que l'utilisateur modifie une lettre, l'analyse ne
   * parle plus de ce qu'il a sous les yeux et l'inventaire disparait : une
   * phrase « voici ce qui a ete cherche » qui survit a la frappe serait une
   * seconde fausse assurance, apres celle qu'elle corrige.
   */
  #analyzedText: string | null = null;

  /**
   * Nombre de candidats rendus par la derniere analyse, ou `null` si aucune.
   *
   * Distinct de la longueur de la liste affichee : l'utilisateur la vide en
   * validant ou en ignorant. C'est ce qui permet au titre de dire ce que
   * l'analyse a trouve plutot que ce qu'il reste a l'ecran.
   */
  #analyzedFound: number | null = null;

  readonly #previewToggle: HTMLButtonElement;
  readonly #modeAnnotated: HTMLButtonElement;
  readonly #modeRaw: HTMLButtonElement;
  readonly #instructionCheckbox = el('input', { attrs: { type: 'checkbox' } });
  readonly #pasteToggle: HTMLButtonElement;

  /**
   * Contrôles sans prise tant que le champ est vide.
   *
   * Au chargement, 22 controles etaient actifs et aucun n'avait de prise :
   * analyser le vide, copier le vide, vider le vide. Un bouton actif qui ne
   * fait rien apprend a l'utilisateur a ne plus lire les boutons.
   */
  readonly #needsText: HTMLButtonElement[] = [];
  readonly #sampleButton: HTMLButtonElement;

  #selection: { start: number; end: number; text: string } = { start: 0, end: 0, text: '' };

  constructor(deps: ZoneSourceDeps) {
    this.#app = deps.app;
    this.#announcer = deps.announcer;
    this.#askText = deps.askText;
    this.#confirm = deps.confirm;

    this.#previewToggle = button('Aperçu', {
      pressed: true,
      onClick: () => {
        const next = !this.#app.snapshot().prefs.previewOn;
        this.#app.setPreferences({ previewOn: next });
        this.#announcer.announce(next ? 'Aperçu affiché.' : 'Aperçu masqué.');
      },
    });

    this.#modeAnnotated = button('Annoté', {
      class: 'btn btn--small',
      pressed: true,
      onClick: () => {
        this.#app.setPreferences({ previewMode: 'annotated' });
      },
    });
    this.#modeRaw = button('Brut', {
      class: 'btn btn--small',
      pressed: false,
      onClick: () => {
        this.#app.setPreferences({ previewMode: 'raw' });
      },
    });

    this.#pasteToggle = button('Collage : Markdown', {
      class: 'btn btn--small',
      onClick: () => {
        const next = this.#app.snapshot().prefs.pasteMode === 'markdown' ? 'plain' : 'markdown';
        this.#app.setPreferences({ pasteMode: next });
        this.#announcer.announce(
          next === 'markdown'
            ? 'Collage converti en Markdown structuré.'
            : 'Collage inséré en texte brut.',
        );
      },
    });

    this.#sampleButton = button('Charger un exemple', {
      class: 'btn btn--small',
      onClick: () => {
        this.#loadSample();
      },
    });

    this.root = this.#build();
    this.#wire();
  }

  /**
   * Charge le texte de demonstration.
   *
   * Refuse d'ecraser un champ non vide : le bouton est deja desactive dans
   * ce cas, mais la garde tient aussi si l'appel vient d'ailleurs. Aucune
   * entree n'est pre-balisee -- cela consommerait des compteurs que
   * l'utilisateur n'a pas attribues.
   */
  #loadSample(): void {
    if (this.#app.snapshot().sourceText !== '') return;
    this.#app.setSourceText(SAMPLE_TEXT);
    this.#textarea.value = SAMPLE_TEXT;
    this.#announcer.announce(
      'Exemple chargé. Sélectionnez un nom pour le baliser, ou lancez l’analyse locale.',
    );
    this.#textarea.focus();
    this.#textarea.setSelectionRange(0, 0);
  }

  // -- Construction --------------------------------------------------------

  #build(): HTMLElement {
    const title = el('h2', { class: 'zone__title', text: '1. Texte source', attrs: { id: 'zone1-title' } });

    const instructionLabel = el(
      'label',
      { class: 'checkbox' },
      this.#instructionCheckbox,
      'Préfixer la consigne IA',
    );

    const analyzeButton = button('Analyser (local)', {
      class: 'btn btn--small',
      onClick: () => {
        this.#analyze();
      },
    });
    const copyButton = button('Copier pour IA', {
      class: 'btn btn--primary',
      onClick: () => {
        void this.#copy();
      },
    });
    const clearButton = button('Vider le texte', {
      class: 'btn btn--small',
      onClick: () => {
        this.#app.clearSourceText();
        this.#textarea.value = '';
        this.#announcer.announce('Zone source vidée. Le registre est inchangé.');
        this.#textarea.focus();
      },
    });
    this.#needsText.push(analyzeButton, copyButton, clearButton);

    const head = el(
      'div',
      { class: 'zone__head' },
      title,
      this.#counters,
      this.#sampleButton,
      this.#pasteToggle,
      analyzeButton,
      this.#previewToggle,
      el(
        'div',
        { class: 'masthead__tools', attrs: { role: 'group', 'aria-label': "Mode d'aperçu" } },
        this.#modeAnnotated,
        this.#modeRaw,
      ),
      instructionLabel,
      copyButton,
      clearButton,
    );

    this.#buildSelectionBar();

    this.#editor.append(this.#backdrop, this.#textarea);

    this.#previewPane.append(this.#previewBody);
    this.#body.append(
      labelledField(
        'source-input',
        'Texte à anonymiser',
        this.#textarea,
        'Les valeurs déjà balisées sont surlignées et soulignées dans le texte. Sélectionnez un mot puis utilisez la barre de balisage, ou Alt+Maj+B.',
        this.#editor,
      ),
      this.#previewPane,
    );

    this.#suggestionsPane.hidden = true;

    return el(
      'section',
      { class: 'zone', attrs: { 'aria-labelledby': 'zone1-title' } },
      head,
      this.#selectionBar,
      this.#body,
      this.#suggestionsPane,
    );
  }

  /**
   * Barre d'action ancree au-dessus du champ.
   *
   * Ancree et non flottante : un menu flottant au-dessus de la selection
   * entre en conflit avec le menu natif de iOS et Android, et reste
   * inatteignable au clavier comme au lecteur d'ecran.
   */
  #buildSelectionBar(): void {
    // La barre reste TOUJOURS dans le flux. La masquer puis la reveler
    // decalait tout le champ vers le bas au moment meme ou l'utilisateur
    // relache le bouton de la souris : le texte sautait sous le curseur et
    // la selection partait de travers. Elle a donc deux etats de meme
    // hauteur -- repos et actif -- et jamais de reflow.
    this.#selectionBar.dataset['state'] = 'idle';
    for (const category of DEFAULT_CATEGORIES) {
      this.#categorySelect.append(el('option', { text: category, attrs: { value: category } }));
    }
    this.#categorySelect.append(
      el('option', { text: 'Nouvelle catégorie...', attrs: { value: '__new__' } }),
    );
    this.#categorySelect.setAttribute('aria-label', 'Catégorie de la balise');

    const caseInsensitive = el('input', { attrs: { type: 'checkbox', checked: true } });
    const accentInsensitive = el('input', { attrs: { type: 'checkbox' } });
    const addButton = button('Ajouter au registre', {
      class: 'btn btn--small btn--primary',
      onClick: () => {
        this.#tagSelection(caseInsensitive.checked, accentInsensitive.checked);
      },
    });
    const cancelButton = button('Annuler', {
      class: 'btn btn--small',
      onClick: () => {
        this.#clearSelection();
      },
    });

    // Au repos, les controles sont desactives : ils gardent leur place, donc
    // leur hauteur, mais sortent de l'ordre de tabulation.
    this.#selectionControls = [
      this.#categorySelect,
      caseInsensitive,
      accentInsensitive,
      addButton,
      cancelButton,
    ];

    this.#selectionBar.append(
      this.#selectionLead,
      this.#selectionExcerpt,
      this.#categorySelect,
      el('label', { class: 'checkbox' }, caseInsensitive, 'Ignorer la casse'),
      el('label', { class: 'checkbox' }, accentInsensitive, 'Ignorer les accents'),
      addButton,
      cancelButton,
    );
    this.#hideSelectionBar();
  }

  /** Bascule la barre entre repos et actif, sans changer sa hauteur. */
  #setSelectionBarActive(active: boolean): void {
    this.#selectionBar.dataset['state'] = active ? 'active' : 'idle';
    this.#selectionLead.textContent = active ? 'Baliser :' : 'Balisage :';
    for (const control of this.#selectionControls) control.disabled = !active;
  }

  // -- Interactions --------------------------------------------------------

  #wire(): void {
    this.#textarea.addEventListener('input', () => {
      this.#app.setSourceText(this.#textarea.value);
    });

    for (const event of ['select', 'keyup', 'mouseup', 'focus'] as const) {
      this.#textarea.addEventListener(event, () => {
        this.#syncSelection();
      });
    }

    this.#textarea.addEventListener('paste', (event) => {
      this.#handlePaste(event);
    });

    // Le calque suit le champ au pixel pres, sinon les bandes se decalent
    // des que le texte depasse la hauteur visible.
    this.#textarea.addEventListener('scroll', () => {
      this.#backdrop.scrollTop = this.#textarea.scrollTop;
      this.#backdrop.scrollLeft = this.#textarea.scrollLeft;
    });

    this.#instructionCheckbox.addEventListener('change', () => {
      this.#app.setPreferences({ aiInstruction: this.#instructionCheckbox.checked });
    });

    let lastCategory = this.#categorySelect.value;
    this.#categorySelect.addEventListener('change', () => {
      if (this.#categorySelect.value !== '__new__') {
        lastCategory = this.#categorySelect.value;
        return;
      }
      // La modale est asynchrone : on retablit tout de suite le choix
      // precedent pour que le `select` n'affiche jamais « Nouvelle
      // categorie... » comme s'il s'agissait d'une valeur.
      this.#categorySelect.value = lastCategory;
      void this.#createCategory();
    });
  }

  /**
   * Cree une categorie personnalisee, normalisee en MAJUSCULES_ASCII.
   */
  async #createCategory(): Promise<void> {
    const raw = await this.#askText(
      'Nouvelle catégorie de balise',
      'Le libellé est normalisé en majuscules ASCII : « Numéro de dossier » devient NUMERO_DE_DOSSIER.',
      { label: 'Libellé de la catégorie' },
    );
    if (raw === null) return;

    const normalized = normalizeCategory(raw);
    if (normalized === null) {
      this.#announcer.alert(
        'Libellé inexploitable : il doit contenir au moins une lettre et ne pas commencer par un chiffre.',
      );
      return;
    }
    if (![...this.#categorySelect.options].some((option) => option.value === normalized)) {
      this.#categorySelect.add(
        el('option', { text: normalized, attrs: { value: normalized } }),
        this.#categorySelect.options.length - 1,
      );
    }
    this.#categorySelect.value = normalized;
    this.#categorySelect.focus();
    this.#announcer.announce(`Catégorie ${normalized} disponible.`);
  }

  /**
   * Collage enrichi.
   *
   * Le HTML du presse-papiers est converti en Markdown par `DOMParser`, qui
   * n'execute aucun script, et seule une CHAINE en ressort : rien de ce qui
   * est colle ne peut atteindre le DOM en tant que balisage.
   *
   * La conversion est ecartee quand elle n'apporte rien : un collage web
   * ordinaire sans structure ressortirait avec des `_` et des `[` echappes,
   * ce qui abimerait le texte au lieu de le preserver.
   */
  #handlePaste(event: ClipboardEvent): void {
    const data = event.clipboardData;
    if (data === null) return;

    const plain = data.getData('text/plain');
    const html = data.getData('text/html');
    if (this.#app.snapshot().prefs.pasteMode === 'plain' || html === '') return;
    if (!shouldConvertHtml(html)) return;

    const markdown = htmlToMarkdown(html);
    if (markdown === '') return;
    if (unescapeMarkdown(markdown).trim() === plain.trim()) return;

    event.preventDefault();
    this.#insertAtCursor(markdown);
    this.#announcer.announce('Collage converti en Markdown structuré.');
  }

  #insertAtCursor(text: string): void {
    const start = this.#textarea.selectionStart;
    const end = this.#textarea.selectionEnd;
    const value = this.#textarea.value;
    this.#textarea.value = value.slice(0, start) + text + value.slice(end);
    const caret = start + text.length;
    this.#textarea.setSelectionRange(caret, caret);
    this.#app.setSourceText(this.#textarea.value);
  }

  /**
   * Releve la selection, etendue aux mots entiers qu'elle entame.
   *
   * ## Pourquoi on n'ecrit PAS la selection etendue dans le champ
   *
   * `setSelectionRange` ici serait tentant -- l'usager verrait le surlignage
   * s'aligner. Deux raisons de s'en abstenir :
   *
   *  - au clavier, Maj+fleche declenche `select` a chaque pas ; reecrire la
   *    plage la recollerait aussitot au mot entier, et il deviendrait
   *    impossible de REDUIRE une selection ;
   *  - ce champ a deja connu une regression « le texte saute sous le curseur »
   *    signalee par le proprietaire. Toucher a la selection pendant que
   *    l'usager la trace est exactement le geste qui l'avait causee.
   *
   * L'extension est donc un etat DERIVE : elle decide de ce qui sera balise, et
   * l'extrait de la barre montre le resultat.
   */
  #syncSelection(): void {
    const brut = snapToWords(
      this.#textarea.value,
      this.#textarea.selectionStart,
      this.#textarea.selectionEnd,
    );
    const start = brut.start;
    const end = brut.end;
    const text = this.#textarea.value.slice(start, end).trim();
    this.#selection = { start, end, text };
    if (text === '') {
      if (this.#selectionBar.dataset['state'] === 'active') this.#hideSelectionBar();
    } else {
      this.#showSelectionBar(text);
    }
  }

  #showSelectionBar(text: string): void {
    this.#selectionExcerpt.textContent = abridge(text);
    this.#setSelectionBarActive(true);
  }

  #hideSelectionBar(): void {
    this.#selectionExcerpt.textContent =
      'sélectionnez un mot ou un groupe de mots (Alt+Maj+B)';
    this.#setSelectionBarActive(false);
  }

  /** Annule la selection en cours et rend le focus au champ. */
  #clearSelection(): void {
    const caret = this.#textarea.selectionEnd;
    this.#textarea.setSelectionRange(caret, caret);
    this.#hideSelectionBar();
    this.#textarea.focus();
  }

  /** Ouvre la barre de balisage au clavier (Alt+Maj+B). */
  focusTagger(): void {
    this.#syncSelection();
    if (this.#selection.text === '') {
      this.#announcer.alert('Sélectionnez d’abord un mot ou un groupe de mots.');
      this.#textarea.focus();
      return;
    }
    this.#categorySelect.focus();
  }

  #tagSelection(caseInsensitive: boolean, accentInsensitive: boolean): void {
    const value = this.#selection.text;
    if (value === '') return;

    const category = this.#categorySelect.value === '__new__' ? 'AUTRE' : this.#categorySelect.value;
    const entry = this.#app.addEntry({ value, category, caseInsensitive, accentInsensitive });
    if (entry === null) return;

    this.#announcer.announce(
      `${entry.value} balisé en [${entry.category}_${String(entry.index)}].`,
    );
    this.#hideSelectionBar();
    this.#textarea.focus();
  }

  /**
   * Analyse locale, puis on amene l'utilisateur au resultat.
   *
   * Mesure du 27 novembre 2026 a 1366 x 768 : le panneau de candidats
   * s'ouvrait a y = 905, soit ZERO pixel visible, sans defilement et sans
   * deplacement du focus. Au clavier il fallait huit tabulations pour
   * l'atteindre. Le focus sur le panneau le fait defiler dans la vue et
   * place le prochain Tab sur la premiere action.
   */
  #analyze(): void {
    const analyse = this.#app.snapshot().sourceText;
    const found = this.#app.analyze();
    /*
     * `analyze()` emet, donc le panneau s'est deja rendu une fois pendant
     * l'appel -- avec les champs d'avant, puisqu'on ne connait le nombre de
     * candidats qu'au retour. On enregistre, puis on refait le rendu.
     *
     * Sans ce second rendu, le titre du cas vide reste celui calcule avec
     * `#analyzedFound` a `null`, soit « Tous les candidats ont été traités »
     * sur une analyse qui n'a rien trouve. Un rendu de plus au clic est sans
     * consequence ; un titre faux, non.
     */
    this.#analyzedText = analyse;
    this.#analyzedFound = found.length;
    this.#renderSuggestions(this.#app.snapshot());
    /*
     * L'annonce du cas vide disait « aucun candidat détecté », point.
     *
     * Mesure du 27 novembre 2026 au navigateur, sur « Dossier suivi par
     * Camille Roy, transmis à Mme Vanneste pour avis. » : bandeau « aucun
     * candidat détecté », panneau masqué, compteur à 0 balise. Sur un outil
     * d'anonymisation, cette phrase se lit « il n'y a rien à anonymiser
     * ici » -- alors que l'analyse n'a jamais cherché de personne.
     *
     * L'annonce porte donc desormais le manque, pas seulement le vide. Elle
     * est lue par la region `aria-live` ET par le bandeau visible, donc les
     * deux publics l'entendent.
     */
    const jamaisCherche = UNDETECTED_CATEGORIES.join(', ');
    this.#announcer.announce(
      found.length === 0
        ? `Analyse locale terminée : aucun candidat détecté. Elle ne cherche pas ${jamaisCherche} : ces balises restent à poser à la main.`
        : `Analyse locale terminée : ${String(found.length)} candidat${found.length > 1 ? 's' : ''} à valider. Elle ne cherche pas ${jamaisCherche}.`,
    );
    /*
     * Le focus ne bouge QUE s'il y a une liste a parcourir. Le panneau
     * s'ouvre desormais aussi sur un resultat vide, pour porter
     * l'inventaire, mais ce n'est pas une raison pour arracher le focus du
     * bouton qu'on vient de presser : l'annonce porte deja le message, et le
     * panneau est juste en dessous. Decision deja prise et testee avant
     * cette passe ; la changer au passage serait un elargissement non
     * demande.
     */
    if (found.length > 0) {
      this.#suggestionsPane.focus();
      return;
    }
    /*
     * Resultat vide : le panneau s'ouvre mais personne ne le voit.
     *
     * Mesure du 27 novembre 2026, 1366 x 768, page NON defilee : le panneau
     * s'ouvre a y = 751 pour une vue de 768, soit 17 pixels visibles -- et
     * le resume, qui porte tout le message, 0 pixel. Un inventaire sous la
     * ligne de flottaison ne corrige rien.
     *
     * C'est exactement le defaut deja corrige sur la liste de candidats, qui
     * s'ouvrait a y = 905. La correction y etait le deplacement du focus ;
     * ici on ne veut surtout pas l'arracher au bouton qu'on vient de
     * presser, puisqu'il n'y a aucune liste a parcourir. D'ou un defilement
     * seul, et `nearest` : le minimum pour amener le panneau dans la vue,
     * sans recentrer la page sous l'oeil de l'utilisateur.
     *
     * jsdom ne definit pas `scrollIntoView` (il vaut `undefined`) : on verifie
     * sa presence avant l'appel pour ne pas lever d'exception non capturee
     * dans les tests montes. La preuve visuelle reste la mesure navigateur.
     */
    if (typeof this.#suggestionsPane.scrollIntoView === 'function') {
      this.#suggestionsPane.scrollIntoView({ block: 'nearest' });
    }
  }

  /**
   * Inventaire de ce que l'analyse cherche, et de ce qu'elle ne cherche pas.
   *
   * ## Pourquoi il existe
   *
   * L'absence de detecteur de patronyme est une decision assumee du produit,
   * ecrite en tete de `src/core/detectors.ts`. Elle n'etait ecrite QUE la :
   * deux commentaires de code source, que l'utilisateur ne lira jamais. A
   * l'ecran, rien -- ni dans `index.html`, ni dans les modales d'information.
   *
   * Consequence mesuree le 27 novembre 2026 : apres « Analyser » puis « Tout
   * baliser » sur le texte d'exemple, le compteur affiche « 4 balises » et la
   * charge utile destinee a l'IA emporte toujours trois personnes nommees,
   * leur employeur et une adresse postale. L'interface ne le dit nulle part.
   *
   * ## Pourquoi les deux listes sont CALCULEES
   *
   * Invariant 9. Les types cherches viennent de `DETECTOR_KINDS`, qui definit
   * le type `DetectorKind` lui-meme ; les categories non couvertes se
   * deduisent de la table `CATEGORY_BY_KIND`. Rien n'est recopie ici, donc
   * rien ne peut perimer : le jour ou un detecteur de personne existe,
   * `PERSONNE` quitte la seconde liste sans que cette vue change d'une ligne.
   *
   * Les libelles sont les noms bruts des types et des categories, ceux-la
   * memes qui s'affichent sur les cartes de candidats et dans la liste
   * deroulante de balisage -- pas une traduction, qui serait une seconde
   * source de verite a tenir a jour.
   */
  #buildCoverageNotice(): HTMLElement {
    return el(
      'details',
      { class: 'coverage' },
      el('summary', {
        class: 'coverage__summary',
        text: `Ce que l’analyse ne cherche pas : ${UNDETECTED_CATEGORIES.join(', ')}`,
      }),
      el('p', {
        class: 'muted',
        text:
          `Vérifiés par une clé de contrôle : ${CHECKED_DETECTOR_KINDS.join(', ')}. ` +
          `Reconnus à leur seule forme, donc à relire : ${UNCHECKED_DETECTOR_KINDS.join(', ')}.`,
      }),
      el('p', {
        class: 'muted',
        text:
          `L’analyse ne cherche ni ${UNDETECTED_CATEGORIES.join(', ni ')} : ` +
          'ces valeurs n’ont aucune clé vérifiable, et les deviner produirait surtout de fausses alertes. ' +
          'Elles se balisent à la main, en les sélectionnant dans le texte. ' +
          '« Aucun candidat détecté » ne veut donc pas dire « rien à anonymiser ».',
      }),
    );
  }

  async #copy(): Promise<void> {
    /*
     * Friction du referentiel verrouille -- specification § 6.
     *
     * ## Pourquoi elle se represente a CHAQUE copie
     *
     * Le fail-open silencieux garantit des fuites le matin par simple
     * oubli : on ouvre un onglet, on ne ressaisit pas la cle, et le texte
     * part sans les regles de l'organisation. Le fail-closed pur, lui,
     * pousse l'usager a ouvrir un autre onglet et a coller directement dans
     * son IA, ce qui est pire -- plus rien n'est anonymise du tout.
     *
     * Une confirmation UNE FOIS PAR SESSION aurait le meme defaut que le
     * fail-open : elle disparaitrait precisement dans le cas qu'elle vise,
     * la longue journee ou l'on copie vingt fois sans y penser. Elle se
     * represente donc a chaque copie, et c'est voulu, pas un oubli
     * d'optimisation.
     *
     * Elle ne se declenche que sur l'ECART : un poste sans referentiel du
     * tout n'a rien a avertir.
     */
    if (this.#app.copyWouldSkipReference()) {
      const continuer = await this.#confirm(
        'Référentiel verrouillé',
        'Les règles de votre organisation ne sont pas appliquées : le référentiel est ' +
          'verrouillé sur cet onglet. Le texte copié ne contiendra que vos propres balises. ' +
          'Déverrouillez-le dans le registre, ou copiez sans lui.',
        true,
      );
      if (!continuer) return;
    }

    const outcome = await copyToClipboard(this.#app.snapshot().payload);
    if (outcome.ok) {
      this.#announcer.announce(`Texte anonymisé copié : ${String(outcome.characters)} caractères.`);
    } else {
      this.#announcer.alert(outcome.reason);
    }
  }

  // -- Mise a jour ---------------------------------------------------------

  update(snapshot: AppSnapshot): void {
    if (this.#textarea.value !== snapshot.sourceText) {
      this.#textarea.value = snapshot.sourceText;
    }
    this.#counters.textContent = sourceCounters(snapshot.anonymized, snapshot.sourceText);

    const empty = snapshot.sourceText === '';
    for (const control of this.#needsText) control.disabled = empty;
    // L'exemple ne s'offre que sur un champ vide : il n'ecrase jamais un
    // texte en cours.
    this.#sampleButton.disabled = !empty;

    const { previewOn, previewMode, aiInstruction, pasteMode } = snapshot.prefs;
    this.#body.dataset['preview'] = previewOn ? 'on' : 'off';
    this.#previewPane.hidden = !previewOn;
    this.#previewToggle.setAttribute('aria-pressed', String(previewOn));
    this.#modeAnnotated.setAttribute('aria-pressed', String(previewMode === 'annotated'));
    this.#modeRaw.setAttribute('aria-pressed', String(previewMode === 'raw'));
    this.#instructionCheckbox.checked = aiInstruction;
    this.#pasteToggle.textContent = `Collage : ${pasteMode === 'markdown' ? 'Markdown' : 'Brut'}`;

    this.#syncCategories(snapshot);
    this.#renderBackdrop(snapshot);
    if (previewOn) this.#renderPreview(snapshot);
    this.#renderSuggestions(snapshot);
  }

  /**
   * Aligne la liste des catégories sur le registre.
   *
   * Une catégorie créée à la volée ne vivait que dans le `<select>` : après
   * un rechargement, le type « PERSONNE » de l'utilisateur disparaissait du
   * menu alors que ses entrées le portaient toujours. On reconstruit donc la
   * liste depuis les catégories par défaut ET celles réellement en usage.
   */
  #syncCategories(snapshot: AppSnapshot): void {
    const wanted = new Set<string>(DEFAULT_CATEGORIES);
    for (const entry of snapshot.entries) wanted.add(entry.category);

    const present = new Set(
      [...this.#categorySelect.options]
        .map((option) => option.value)
        .filter((value) => value !== '__new__'),
    );
    const missing = [...wanted].filter((category) => !present.has(category));
    if (missing.length === 0) return;

    // Le choix courant doit survivre a l'insertion.
    const current = this.#categorySelect.value;
    for (const category of missing.sort((a, b) => a.localeCompare(b))) {
      this.#categorySelect.add(
        el('option', { text: category, attrs: { value: category } }),
        this.#categorySelect.options.length - 1,
      );
    }
    if (current !== '') this.#categorySelect.value = current;
  }

  /**
   * Peint les zones repérées derriere le texte.
   *
   * Deux etats, distingues par autre chose que la seule couleur (WCAG 1.4.1) :
   *  - BALISE          : bande de surlignage + soulignement plein ;
   *  - CANDIDAT DETECTE: soulignement pointille rouge tampon, sans bande,
   *                      parce que rien n'a encore ete valide par
   *                      l'utilisateur et que la bande signifierait l'inverse.
   *
   * Les deux listes ne se chevauchent pas : `analyze()` ecarte deja les
   * valeurs presentes dans le registre. En cas de chevauchement residuel, le
   * balisage l'emporte -- c'est l'etat acquis.
   */
  #renderBackdrop(snapshot: AppSnapshot): void {
    const source = snapshot.sourceText;
    const marks: BackdropMark[] = snapshot.anonymized.spans.map((span) => ({
      start: span.start,
      end: span.end,
      kind: 'tagged' as const,
    }));
    for (const suggestion of snapshot.suggestions) {
      const overlaps = marks.some(
        (mark) => suggestion.start < mark.end && suggestion.end > mark.start,
      );
      if (!overlaps) marks.push({ start: suggestion.start, end: suggestion.end, kind: 'candidate' });
    }
    marks.sort((a, b) => a.start - b.start);

    const fragment = document.createDocumentFragment();
    let cursor = 0;
    for (const mark of marks) {
      if (mark.start > cursor) {
        fragment.appendChild(document.createTextNode(source.slice(cursor, mark.start)));
      }
      fragment.appendChild(
        el('mark', {
          class: mark.kind === 'tagged' ? 'mark mark--tagged' : 'mark mark--candidate',
          text: source.slice(mark.start, mark.end),
        }),
      );
      cursor = mark.end;
    }
    // Le saut de ligne final garantit que le calque et le champ se terminent
    // a la meme hauteur : sans lui, une derniere ligne vide n'existe que
    // dans le champ et le defilement se desynchronise d'une ligne.
    fragment.appendChild(document.createTextNode(`${source.slice(cursor)}
`));

    replaceChildren(this.#backdrop, fragment);
    this.#backdrop.scrollTop = this.#textarea.scrollTop;
    this.#backdrop.scrollLeft = this.#textarea.scrollLeft;
  }

  #renderPreview(snapshot: AppSnapshot): void {
    const raw = snapshot.prefs.previewMode === 'raw';
    this.#previewBody.className = `preview__content${raw ? ' preview__content--raw' : ''}`;
    this.#previewBody.setAttribute(
      'aria-label',
      raw ? 'Aperçu brut, tel que copié' : 'Aperçu annoté du texte anonymisé',
    );

    if (snapshot.sourceText === '') {
      replaceChildren(
        this.#previewBody,
        el('span', { class: 'preview__empty', text: 'Collez ou saisissez un texte à gauche.' }),
      );
      return;
    }
    replaceChildren(
      this.#previewBody,
      raw
        ? renderRaw(snapshot.payload)
        : renderAnnotatedSource(snapshot.sourceText, snapshot.anonymized, snapshot.entries),
    );
  }

  #renderSuggestions(snapshot: AppSnapshot): void {
    const suggestions = snapshot.suggestions;
    /*
     * L'inventaire ne s'affiche que s'il decrit le texte present : une
     * analyse a eu lieu, et pas une lettre n'a change depuis.
     */
    /*
     * L'analyse est OUBLIEE des que le texte change, et non simplement
     * jugee non pertinente par comparaison.
     *
     * Comparer suffirait si un texte ne pouvait pas revenir a l'identique.
     * Il le peut : analyser, purger la session, recharger l'exemple, et la
     * comparaison redevient vraie. Le panneau rouvrait alors en annoncant
     * « aucun candidat détecté » pour une analyse qui n'avait jamais eu lieu
     * sur ce texte-la -- la fausse assurance que cette passe corrige,
     * reintroduite par la porte de derriere.
     */
    if (this.#analyzedText !== snapshot.sourceText) {
      this.#analyzedText = null;
      this.#analyzedFound = null;
    }
    const inventairePertinent = this.#analyzedText !== null;

    if (suggestions.length === 0) {
      /*
       * Zero candidat ne veut plus dire panneau vide.
       *
       * Avant : le panneau passait en `hidden` et le seul retour etait
       * « aucun candidat détecté » dans le bandeau. Mesure du 27 novembre
       * 2026 sur un texte ne contenant que des noms : panneau masque,
       * compteur a 0 balise, apercu identique a la source. Rien a l'ecran ne
       * disait que les personnes n'avaient pas ete cherchees.
       *
       * Desormais le panneau reste ouvert pour porter l'inventaire -- c'est
       * exactement le moment ou l'utilisateur en a besoin.
       *
       * Le titre dit ce que l'analyse A TROUVE, pas l'etat de la liste.
       * Premiere version : « Aucun candidat détecté » des que la liste est
       * vide -- donc aussi apres « Tout baliser », ou le panneau affichait
       * « Aucun candidat détecté » sous un bandeau annoncant « 4 candidats
       * ajoutés au registre ». Une liste videe par l'utilisateur n'est pas
       * une analyse bredouille.
       */
      this.#suggestionsPane.hidden = !inventairePertinent;
      replaceChildren(
        this.#suggestionsPane,
        ...(inventairePertinent
          ? [
              el('h3', {
                class: 'panel__title',
                text:
                  this.#analyzedFound === 0
                    ? 'Aucun candidat détecté'
                    : 'Tous les candidats ont été traités',
              }),
              this.#buildCoverageNotice(),
            ]
          : []),
      );
      // Dernier candidat traite : la liste disparait sous le focus. On rend
      // la main au champ, pas a `<body>`.
      if (this.#pendingSuggestionFocus !== null) {
        this.#pendingSuggestionFocus = null;
        this.#textarea.focus();
      }
      return;
    }
    this.#suggestionsPane.hidden = false;

    // La liste est bornee en hauteur, donc elle defile sur elle-meme. Elle
    // est reconstruite a chaque rendu : sans report du defilement, valider
    // un candidat faisait sauter le contenu de 151 px sous l'oeil -- mesure
    // du 27 novembre 2026 sur 24 candidats. Meme famille que le saut
    // signale en recette.
    const previous = this.#suggestionsPane.querySelector('.suggestions__list');
    const keptScroll = previous === null ? 0 : previous.scrollTop;

    const list = el('ul', { class: 'suggestions__list' });
    let rank = 0;
    for (const suggestion of suggestions) {
      const position = rank;
      rank += 1;
      list.append(
        el(
          'li',
          { class: 'suggestion', dataset: { rank: String(position) } },
          el('span', { class: 'suggestion__kind', text: suggestion.kind }),
          el('span', { class: 'suggestion__value', text: suggestion.value }),
          el('span', {
            class: 'counter',
            text: suggestion.confidence === 'high' ? 'clé vérifiée' : 'à vérifier',
          }),
          button('Baliser', {
            class: 'btn btn--small btn--primary',
            label: `Baliser ${suggestion.value} en ${suggestion.category}`,
            onClick: () => {
              this.#pendingSuggestionFocus = position;
              this.#app.acceptSuggestion(suggestion);
              this.#announcer.announce(`${suggestion.value} ajouté au registre.`);
            },
          }),
          button('Ignorer', {
            class: 'btn btn--small',
            label: `Ignorer ${suggestion.value}`,
            onClick: () => {
              this.#pendingSuggestionFocus = position;
              this.#app.dismissSuggestion(suggestion);
            },
          }),
        ),
      );
    }

    replaceChildren(
      this.#suggestionsPane,
      el(
        'div',
        { class: 'panel__head' },
        el('h3', {
          class: 'panel__title',
          text: `Candidats détectés localement (${String(suggestions.length)})`,
        }),
        // Ces deux actions VIDENT le panneau, donc detruisent le bouton qui
        // a le focus. Le rang en attente fait rendre la main au champ
        // plutot qu'a `<body>`.
        button('Tout baliser', {
          class: 'btn btn--small',
          onClick: () => {
            this.#pendingSuggestionFocus = 0;
            const count = this.#app.acceptAllSuggestions();
            this.#announcer.announce(`${String(count)} candidats ajoutés au registre.`);
          },
        }),
        button('Tout ignorer', {
          class: 'btn btn--small',
          onClick: () => {
            this.#pendingSuggestionFocus = 0;
            this.#app.dismissAllSuggestions();
          },
        }),
      ),
      el(
        'p',
        { class: 'muted' },
        'Aucun remplacement n’a eu lieu : validez chaque candidat pour le baliser.',
      ),
      list,
      // L'inventaire figure AUSSI quand des candidats ont ete trouves : c'est
      // meme la le cas dangereux. Apres « Tout baliser » sur le texte
      // d'exemple, le compteur affiche « 4 balises » et trois personnes
      // nommees partent encore en clair. Un utilisateur a qui l'outil vient
      // de trouver quatre choses croit raisonnablement qu'il a tout trouve.
      this.#buildCoverageNotice(),
    );

    list.scrollTop = keptScroll;
    this.#restoreSuggestionFocus(list, suggestions.length);
  }

  /**
   * Rend le focus a la ligne qui a pris la place de celle qu'on vient de
   * traiter -- la suivante, ou la derniere si on etait en bas de liste.
   */
  #restoreSuggestionFocus(list: HTMLElement, remaining: number): void {
    const wanted = this.#pendingSuggestionFocus;
    if (wanted === null) return;
    this.#pendingSuggestionFocus = null;

    const rank = Math.min(wanted, remaining - 1);
    const row = list.querySelector<HTMLElement>(`[data-rank="${String(rank)}"]`);
    const target = row === null ? null : row.querySelector('button');
    if (target === null) {
      this.#suggestionsPane.focus();
      return;
    }
    target.focus();
  }
}

/** Retire les antislashs d'echappement Markdown, pour comparer deux textes. */
function unescapeMarkdown(text: string): string {
  return text.replace(/\\([\\`*_[\]<>])/g, '$1');
}
