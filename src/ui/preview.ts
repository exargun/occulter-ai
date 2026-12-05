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

import type { AnonymizationResult, Locale, RegistryEntry } from '../core/types.ts';
import type { ReidentificationResult } from '../core/reidentifier.ts';
import { el } from './dom.ts';
import { tr } from './i18n.ts';

/**
 * Apercu annote de la Zone 1 : le texte anonymise, jetons en encre inversee.
 */
export function renderAnnotatedSource(
  source: string,
  result: AnonymizationResult,
  entries: readonly RegistryEntry[],
  locale: Locale = 'fr',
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
          title: tr(locale, `Valeur d'origine : ${original}`, `Original value: ${original}`),
          'aria-label': tr(
            locale,
            `Balise ${span.token}, valeur d'origine : ${original}`,
            `Token ${span.token}, original value: ${original}`,
          ),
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
 */
export function renderAnnotatedRestored(
  result: ReidentificationResult,
  onResolveOrphan?: (token: string, trigger: HTMLElement) => void,
  locale: Locale = 'fr',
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
          attrs: {
            title: tr(
              locale,
              `Valeur restituée depuis ${mark.token}`,
              `Value restored from ${mark.token}`,
            ),
          },
        }),
      );
    } else if (mark.kind === 'corrected') {
      fragment.appendChild(
        el(
          'span',
          {
            class: 'corrected',
            attrs: {
              title: tr(
                locale,
                `Correction manuelle de ${mark.token}`,
                `Manual fix for ${mark.token}`,
              ),
            },
          },
          el('span', {
            class: 'sr-only',
            text: tr(locale, 'Valeur corrigée manuellement : ', 'Manually corrected value: '),
          }),
          slice,
        ),
      );
    } else if (onResolveOrphan === undefined) {
      fragment.appendChild(
        el(
          'span',
          {
            class: 'orphan',
            attrs: {
              title: tr(locale, 'Balise inconnue du registre', 'Token not found in registry'),
            },
          },
          el('span', {
            class: 'sr-only',
            text: tr(locale, 'Balise non reconnue : ', 'Unrecognized token: '),
          }),
          slice,
        ),
      );
    } else {
      const trigger = el(
        'button',
        {
          class: 'orphan orphan--actionable',
          attrs: {
            type: 'button',
            title: tr(
              locale,
              'Balise inconnue — cliquez pour la corriger',
              'Unknown token — click to fix',
            ),
            'aria-label': tr(
              locale,
              `Corriger la balise non reconnue ${mark.token}`,
              `Fix unrecognized token ${mark.token}`,
            ),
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
 */
export function renderRaw(payload: string): DocumentFragment {
  const fragment = document.createDocumentFragment();
  fragment.appendChild(document.createTextNode(payload));
  return fragment;
}

/** Libelle de compteur affiche en permanence dans la barre d'action. */
export function sourceCounters(
  result: AnonymizationResult,
  source: string,
  locale: Locale = 'fr',
): string {
  const tokens = result.spans.length;
  if (locale === 'en') {
    return `${String(tokens)} token${tokens === 1 ? '' : 's'} · ${String(source.length)} chars`;
  }
  return `${String(tokens)} balise${tokens > 1 ? 's' : ''} · ${String(source.length)} car.`;
}

/** Libelle de diagnostic permanent de la Zone 2. */
export function restoreCounters(result: ReidentificationResult, locale: Locale = 'fr'): string {
  if (locale === 'en') {
    const parts = [
      `${String(result.restoredCount)} token${result.restoredCount === 1 ? '' : 's'} restored`,
    ];
    if (result.correctedCount > 0) {
      parts.push(`${String(result.correctedCount)} fixed`);
    }
    parts.push(`${String(result.unknownCount)} unrecognized`);
    return parts.join(' · ');
  }
  const plural = (n: number): string => (n > 1 ? 's' : '');
  const parts = [
    `${String(result.restoredCount)} balise${plural(result.restoredCount)} restaurée${plural(result.restoredCount)}`,
  ];
  if (result.correctedCount > 0) {
    parts.push(`${String(result.correctedCount)} corrigée${plural(result.correctedCount)}`);
  }
  parts.push(
    `${String(result.unknownCount)} balise${plural(result.unknownCount)} non reconnue${plural(result.unknownCount)}`,
  );
  return parts.join(' · ');
}
