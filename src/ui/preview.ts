/**
 * Rendu des deux apercus.
 *
 * Mode Annote : les jetons et les valeurs restituees sont marques.
 * Mode Brut   : le payload exact, au caractere pres, en monospace.
 *
 * Tout est construit par `createTextNode` / `createElement`. Le texte de
 * l'utilisateur n'est jamais interprete comme du balisage, meme colle depuis
 * une page web.
 */

import type { AnonymizationResult, RegistryEntry } from '../core/types.ts';
import type { ReidentificationResult } from '../core/reidentifier.ts';
import { el } from './dom.ts';

/**
 * Apercu annote de la Zone 1 : le texte anonymise, jetons en encre inversee.
 *
 * On reconstruit le texte a partir de la SOURCE et des spans plutot que de
 * re-analyser le texte anonymise : les offsets sont deja connus, et
 * re-analyser rouvrirait la porte a une erreur d'interpretation.
 *
 * Chaque jeton est focusable et porte la valeur d'origine en `title` (survol)
 * et en `aria-label` (lecteur d'ecran). Compromis assume : sur un document
 * tres balise, cela ajoute autant d'arrets de tabulation que de jetons. Le
 * cahier des charges demande explicitement l'acces au clavier, et chaque
 * arret correspond a une information que l'utilisateur peut vouloir verifier.
 */
export function renderAnnotatedSource(
  source: string,
  result: AnonymizationResult,
  entries: readonly RegistryEntry[],
): DocumentFragment {
  const byId = new Map(entries.map((entry) => [entry.id, entry]));
  const fragment = document.createDocumentFragment();
  let cursor = 0;

  for (const span of result.spans) {
    if (span.start > cursor) {
      fragment.appendChild(document.createTextNode(source.slice(cursor, span.start)));
    }
    const original = byId.get(span.entryId)?.value ?? span.matchedText;
    fragment.appendChild(
      el('span', {
        class: 'token',
        text: span.token,
        attrs: {
          tabindex: 0,
          title: `Valeur d'origine : ${original}`,
          'aria-label': `Balise ${span.token}, valeur d'origine : ${original}`,
        },
      }),
    );
    cursor = span.end;
  }

  if (cursor < source.length) {
    fragment.appendChild(document.createTextNode(source.slice(cursor)));
  }
  return fragment;
}

/**
 * Apercu annote de la Zone 2 : valeurs restituees soulignees, balises
 * orphelines en rouge tampon AVEC bordure pointillee ET prefixe textuel.
 *
 * Trois signaux, jamais la couleur seule (WCAG 1.4.1).
 */
export function renderAnnotatedRestored(
  result: ReidentificationResult,
  onResolveOrphan?: (token: string, trigger: HTMLElement) => void,
): DocumentFragment {
  const fragment = document.createDocumentFragment();

  const marks = [
    ...result.restored.map((span) => ({ ...span, kind: 'restored' as const })),
    ...result.corrected.map((span) => ({ ...span, kind: 'corrected' as const })),
    ...result.orphans.map((span) => ({ ...span, kind: 'orphan' as const })),
  ].sort((a, b) => a.start - b.start);

  let cursor = 0;
  for (const mark of marks) {
    if (mark.start > cursor) {
      fragment.appendChild(document.createTextNode(result.text.slice(cursor, mark.start)));
    }
    const slice = result.text.slice(mark.start, mark.end);

    if (mark.kind === 'restored') {
      fragment.appendChild(
        el('span', {
          class: 'restored',
          text: slice,
          attrs: { title: `Valeur restituée depuis ${mark.token}` },
        }),
      );
    } else if (mark.kind === 'corrected') {
      fragment.appendChild(
        el(
          'span',
          {
            class: 'corrected',
            attrs: { title: `Correction manuelle de ${mark.token}` },
          },
          el('span', { class: 'sr-only', text: 'Valeur corrigée manuellement : ' }),
          slice,
        ),
      );
    } else if (onResolveOrphan === undefined) {
      fragment.appendChild(
        el(
          'span',
          { class: 'orphan', attrs: { title: 'Balise inconnue du registre' } },
          el('span', { class: 'sr-only', text: 'Balise non reconnue : ' }),
          slice,
        ),
      );
    } else {
      // Un vrai <button> : l'orpheline doit etre atteignable au clavier et
      // annoncee comme actionnable, pas seulement cliquable a la souris.
      const trigger = el(
        'button',
        {
          class: 'orphan orphan--actionable',
          attrs: {
            type: 'button',
            title: 'Balise inconnue — cliquez pour la corriger',
            'aria-label': `Corriger la balise non reconnue ${mark.token}`,
          },
        },
        slice,
      );
      const token = mark.token;
      trigger.addEventListener('click', () => {
        onResolveOrphan(token, trigger);
      });
      fragment.appendChild(trigger);
    }
    cursor = mark.end;
  }

  if (cursor < result.text.length) {
    fragment.appendChild(document.createTextNode(result.text.slice(cursor)));
  }
  return fragment;
}

/**
 * Apercu brut : le payload exact envoye au presse-papiers, sans decorateur.
 *
 * Un simple noeud texte dans un `<pre>` : c'est le seul rendu dont on peut
 * garantir la fidelite au caractere pres, consigne IA et sauts de ligne
 * compris.
 */
export function renderRaw(payload: string): DocumentFragment {
  const fragment = document.createDocumentFragment();
  fragment.appendChild(document.createTextNode(payload));
  return fragment;
}

/** Libelle de compteur affiche en permanence dans la barre d'action. */
export function sourceCounters(result: AnonymizationResult, source: string): string {
  const tokens = result.spans.length;
  return `${String(tokens)} balise${tokens > 1 ? 's' : ''} · ${String(source.length)} car.`;
}

/** Libelle de diagnostic permanent de la Zone 2. */
export function restoreCounters(result: ReidentificationResult): string {
  const plural = (n: number): string => (n > 1 ? 's' : '');
  const parts = [
    `${String(result.restoredCount)} balise${plural(result.restoredCount)} restaurée${plural(result.restoredCount)}`,
  ];
  // Le compte des corrections n'apparait que s'il y en a : une ligne
  // « 0 corrigée » sur un retour propre serait du bruit.
  if (result.correctedCount > 0) {
    parts.push(`${String(result.correctedCount)} corrigée${plural(result.correctedCount)}`);
  }
  parts.push(
    `${String(result.unknownCount)} balise${plural(result.unknownCount)} non reconnue${plural(result.unknownCount)}`,
  );
  return parts.join(' · ');
}
