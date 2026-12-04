/**
 * Zone 2 — retour du LLM et restitution des valeurs d'origine.
 *
 * Meme principe que la Zone 1 : construction unique, mises a jour ciblees,
 * pour ne jamais faire perdre le curseur ni le focus clavier.
 */

import type { AppController, AppSnapshot } from '../app-controller.ts';
import type { Announcer } from '../a11y.ts';
import { copyToClipboard } from '../../core/clipboard-payload.ts';
import { storageLifetime } from '../../config/legal.ts';
import { STORAGE_KEYS } from '../../core/storage.ts';
import { button, el, labelledField, replaceChildren } from '../dom.ts';
import { renderAnnotatedRestored, renderRaw, restoreCounters } from '../preview.ts';

export interface ZoneRestoreDeps {
  readonly app: AppController;
  readonly announcer: Announcer;
  /** Ouvre la boite de correction d'une balise non reconnue. */
  readonly resolveOrphan: (token: string) => Promise<OrphanResolution | null>;
}

/** Choix de l'utilisateur pour une balise non reconnue. */
export type OrphanResolution =
  | { readonly kind: 'entry'; readonly entryId: string }
  | { readonly kind: 'text'; readonly value: string }
  | { readonly kind: 'remove' }
  | { readonly kind: 'cancel-override' };

/**
 * Pourquoi des balises ne sont pas reconnues, selon l'etat reel du registre.
 *
 * ## Les trois cas, et pourquoi il en faut trois
 *
 * La premiere version n'en distinguait qu'un : « absentes du registre, ou
 * issues d'une entree desactivee ». Mesure du 28 novembre 2026, onglet neuf
 * et registre vide : les deux causes proposees sont inapplicables -- aucune
 * entree desactivee a aller chercher, et « associer a une entree existante »
 * n'a rien a proposer.
 *
 * La deuxieme version distinguait le registre vide, et disait les valeurs
 * « plus recuperables ». C'etait faux dans le cas qui compte le plus :
 * **un coffre verrouille vide aussi le registre** -- `lockVault()` appelle
 * `removeScope('favorite')`, et un onglet neuf trouvant un coffre chiffre
 * demarre verrouille. Les valeurs sont alors a une phrase de passe, pas
 * perdues. Pire, cette version conseillait « Tout mettre en favori », donc
 * elle envoyait l'utilisateur droit dans le cas ou elle lui mentirait.
 *
 * D'ou un diagnostic qui lit `snapshot.vault` avant de conclure.
 *
 * La duree de vie n'est pas recopiee ici : c'est la meme phrase que le
 * panneau Registre et que la table des finalites, et c'etait deja le defaut
 * qu'on vient de corriger a deux endroits. Invariant 9.
 */
function diagnosticDesOrphelines(snapshot: AppSnapshot): string {
  if (snapshot.vault === 'locked' && snapshot.reference === 'locked') {
    return (
      'le coffre Favoris et le référentiel RSSI sont verrouillés, donc leurs entrées ne sont pas '
      + 'dans le registre. Déverrouillez-les : les valeurs reviendront et les balises se résoudront '
      + 'd’elles-mêmes.'
    );
  }
  if (snapshot.vault === 'locked') {
    return (
      'le coffre Favoris est verrouillé, donc ses entrées ne sont pas dans le registre. '
      + 'Déverrouillez-le : si vous aviez mis ces valeurs en favori, elles reviendront et '
      + 'les balises se résoudront d’elles-mêmes.'
    );
  }
  if (snapshot.reference === 'locked') {
    return (
      'le référentiel RSSI est verrouillé, donc ses règles ne sont pas dans le registre. '
      + 'Déverrouillez-le : si ces balises en provenaient, elles se résoudront d’elles-mêmes.'
    );
  }
  if (snapshot.entries.length === 0) {
    return (
      'le registre est vide. Si vous aviez balisé ce texte dans un autre onglet, les balises '
      + `temporaires sont perdues — « ${storageLifetime(STORAGE_KEYS.session)} » `
      + 'Les valeurs d’origine ne sont plus récupérables ici. Pour un prochain aller-retour, '
      + '« Tout mettre en favori » les conserve : les favoris, eux, survivent à l’onglet.'
    );
  }
  return (
    'absentes du registre, ou issues d’une entrée désactivée. Choisissez quoi en faire, '
    + 'ou laissez-les telles quelles.'
  );
}

export class ZoneRestoreView {
  readonly root: HTMLElement;
  readonly #app: AppController;
  readonly #announcer: Announcer;
  readonly #resolveOrphan: ZoneRestoreDeps['resolveOrphan'];

  readonly #textarea = el('textarea', {
    class: 'textarea',
    attrs: { spellcheck: 'false', rows: 14 },
  });
  readonly #counters = el('span', { class: 'counter' });
  readonly #previewBody = el('pre', { class: 'preview__content' });
  readonly #previewPane = el('div', { class: 'preview' });
  readonly #body = el('div', { class: 'zone__body' });
  readonly #orphanNote = el('p', { class: 'note note--warning' });

  readonly #previewToggle: HTMLButtonElement;
  readonly #modeAnnotated: HTMLButtonElement;
  readonly #modeRaw: HTMLButtonElement;

  /** Sans reponse collee, copier et vider n'ont aucune prise. */
  readonly #copyButton: HTMLButtonElement;
  readonly #clearButton: HTMLButtonElement;

  constructor(deps: ZoneRestoreDeps) {
    this.#app = deps.app;
    this.#announcer = deps.announcer;
    this.#resolveOrphan = deps.resolveOrphan;

    this.#previewToggle = button('Aperçu', {
      pressed: true,
      onClick: () => {
        const next = !this.#app.snapshot().prefs.previewOn;
        this.#app.setPreferences({ previewOn: next });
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

    this.#copyButton = button('Copier le texte restauré', {
      class: 'btn btn--primary',
      onClick: () => {
        void this.#copy();
      },
    });
    this.#clearButton = button('Vider le texte', {
      class: 'btn btn--small',
      onClick: () => {
        this.#app.clearLlmText();
        this.#textarea.value = '';
        this.#announcer.announce('Zone de réponse vidée.');
        this.#textarea.focus();
      },
    });

    this.root = this.#build();
    this.#textarea.addEventListener('input', () => {
      this.#app.setLlmText(this.#textarea.value);
    });
  }

  #build(): HTMLElement {
    const head = el(
      'div',
      { class: 'zone__head' },
      el('h2', {
        class: 'zone__title',
        text: '2. Réponse de l’IA',
        attrs: { id: 'zone2-title' },
      }),
      this.#counters,
      this.#previewToggle,
      el(
        'div',
        { class: 'masthead__tools', attrs: { role: 'group', 'aria-label': "Mode d'aperçu" } },
        this.#modeAnnotated,
        this.#modeRaw,
      ),
      this.#copyButton,
      this.#clearButton,
    );

    this.#previewPane.append(this.#previewBody);
    this.#body.append(
      labelledField(
        'llm-input',
        'Réponse générée par l’IA',
        this.#textarea,
        'Les balises sont reconnues même en minuscules, espacées ou échappées.',
      ),
      this.#previewPane,
    );

    this.#orphanNote.hidden = true;

    return el(
      'section',
      { class: 'zone', attrs: { 'aria-labelledby': 'zone2-title' } },
      head,
      this.#body,
      el('div', { class: 'panel__body' }, this.#orphanNote),
    );
  }

  async #copy(): Promise<void> {
    const outcome = await copyToClipboard(this.#app.snapshot().reidentified.text);
    if (outcome.ok) {
      this.#announcer.announce(`Texte restauré copié : ${String(outcome.characters)} caractères.`);
    } else {
      this.#announcer.alert(outcome.reason);
    }
  }

  update(snapshot: AppSnapshot): void {
    if (this.#textarea.value !== snapshot.llmText) this.#textarea.value = snapshot.llmText;

    const result = snapshot.reidentified;
    this.#counters.textContent = restoreCounters(result);

    const empty = snapshot.llmText === '';
    this.#copyButton.disabled = empty;
    this.#clearButton.disabled = empty;

    const { previewOn, previewMode } = snapshot.prefs;
    this.#body.dataset['preview'] = previewOn ? 'on' : 'off';
    this.#previewPane.hidden = !previewOn;
    this.#previewToggle.setAttribute('aria-pressed', String(previewOn));
    this.#modeAnnotated.setAttribute('aria-pressed', String(previewMode === 'annotated'));
    this.#modeRaw.setAttribute('aria-pressed', String(previewMode === 'raw'));

    // Liste concise des balises orphelines : l'utilisateur doit pouvoir
    // reperer qu'un [PRENOM_9] invente par le modele n'a rien restitue.
    this.#renderOrphanNote(snapshot);

    if (previewOn) this.#renderPreview(snapshot);
  }

  /**
   * Bandeau des balises non reconnues.
   *
   * Chaque jeton y est un vrai bouton, comme dans l'aperçu : c'est souvent
   * par là qu'on les traite, et un bandeau en lecture seule obligerait à
   * aller les chercher une par une dans le texte.
   */
  #renderOrphanNote(snapshot: AppSnapshot): void {
    const result = snapshot.reidentified;
    const overrides = [...snapshot.orphanOverrides.keys()];
    const hasContent = result.unknownTokens.length > 0 || overrides.length > 0;
    this.#orphanNote.hidden = !hasContent;
    if (!hasContent) return;

    const children: (Node | string)[] = [];

    if (result.unknownTokens.length > 0) {
      children.push(el('strong', { text: 'Balises non reconnues : ' }));
      for (const token of result.unknownTokens) {
        const trigger = button(token, {
          class: 'btn btn--small btn--danger mono',
          label: `Corriger la balise non reconnue ${token}`,
          onClick: () => {
            void this.#correctOrphan(token);
          },
        });
        children.push(trigger, ' ');
      }
      /*
       * Le diagnostic nommait deux causes et manquait la troisieme, qui est
       * la plus probable quand le registre est VIDE : la session a ete
       * perdue. Le registre temporaire vit dans `sessionStorage`, donc il
       * meurt avec l'onglet -- mesure du 28 novembre 2026, navigateur jamais
       * ferme, cle ecrite puis onglet referme : la cle est absente d'un
       * onglet neuf.
       *
       * Dans ce cas les deux causes affichees envoyaient l'utilisateur
       * chercher une entree desactivee qui n'existe pas, et « associer a une
       * entree existante » ne peut rien proposer. Pire, le conseil utile
       * arrive trop tard : les valeurs d'origine ne sont plus nulle part.
       * On dit donc ce qui s'est passe, et ce qui l'eviterait la prochaine
       * fois -- les favoris survivent a l'onglet, eux.
       */
      children.push(el('span', { text: `— ${diagnosticDesOrphelines(snapshot)}` }));
    }

    if (overrides.length > 0) {
      children.push(el('br', {}));
      children.push(el('strong', { text: 'Corrigées manuellement : ' }));
      for (const token of overrides) {
        children.push(
          button(token, {
            class: 'btn btn--small mono',
            label: `Revenir sur la correction de ${token}`,
            onClick: () => {
              this.#app.clearOrphanOverride(token);
              this.#announcer.announce(`Correction de ${token} annulée.`);
            },
          }),
          ' ',
        );
      }
      children.push(el('span', { text: '— cliquez pour revenir en arrière.' }));
    }

    replaceChildren(this.#orphanNote, ...children);
  }

  /** Demande à l'utilisateur quoi faire d'une balise non reconnue. */
  async #correctOrphan(token: string): Promise<void> {
    const choice = await this.#resolveOrphan(token);
    if (choice === null) return;

    switch (choice.kind) {
      case 'entry':
        this.#app.setOrphanOverride(token, { kind: 'entry', entryId: choice.entryId });
        this.#announcer.announce(`${token} associée à une balise du registre.`);
        break;
      case 'text':
        this.#app.setOrphanOverride(token, { kind: 'text', value: choice.value });
        this.#announcer.announce(`${token} remplacée par le texte saisi.`);
        break;
      case 'remove':
        this.#app.setOrphanOverride(token, { kind: 'remove' });
        this.#announcer.announce(`${token} retirée du texte restauré.`);
        break;
      case 'cancel-override':
        this.#app.clearOrphanOverride(token);
        this.#announcer.announce(`Correction de ${token} annulée.`);
        break;
    }
  }

  #renderPreview(snapshot: AppSnapshot): void {
    const raw = snapshot.prefs.previewMode === 'raw';
    this.#previewBody.className = `preview__content${raw ? ' preview__content--raw' : ''}`;
    this.#previewBody.setAttribute(
      'aria-label',
      raw ? 'Aperçu brut du texte restauré' : 'Aperçu annoté du texte restauré',
    );

    if (snapshot.llmText === '') {
      replaceChildren(
        this.#previewBody,
        el('span', {
          class: 'preview__empty',
          text: 'Collez ici la réponse du modèle pour retrouver vos valeurs.',
        }),
      );
      return;
    }
    replaceChildren(
      this.#previewBody,
      raw
        ? renderRaw(snapshot.reidentified.text)
        : renderAnnotatedRestored(snapshot.reidentified, (token) => {
            void this.#correctOrphan(token);
          }),
    );
  }
}
