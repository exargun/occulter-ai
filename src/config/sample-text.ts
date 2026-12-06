/**
 * Texte de demonstration charge depuis « Comment ca marche » (`#exemple`).
 *
 * Un visiteur sans texte sous la main arrive sur un champ vide et repart :
 * c'est le premier frein a l'essai, releve dans la passe UX du 27 novembre
 * 2026. L'exemple lui donne de quoi derouler un cycle complet en un clic.
 *
 * Trois exigences, dans cet ordre :
 *
 * 1. **Aucune donnee reelle.** Personnes, societe et adresse sont inventees.
 *    Le SIRET `12345678200010` est synthetique : il commence par
 *    `12345678`, ne correspond a aucun etablissement, et ses DEUX cles de
 *    Luhn sont calculees pour que le detecteur le reconnaisse -- celle des
 *    14 chiffres et celle du SIREN `123456782` pris isolement.
 *
 *    Il valait `12345678900007` jusqu'au 29 novembre 2026. Ce nombre passait
 *    Luhn sur 14 chiffres mais son SIREN `123456789`, non : ce n'etait donc
 *    pas un SIRET plausible, et le detecteur l'acceptait faute de controler
 *    le SIREN. Le detecteur le refuse desormais, et l'exemple a suivi. Aucun
 *    test ne l'avait vu tomber -- c'est la mesure au navigateur qui l'a
 *    montre : quatre candidats proposes, puis trois.
 *
 *    L'IBAN est l'exemple
 *    public de documentation francais, pas un compte. Le numero mobile est
 *    dans la plage `06 39 98 00 00` - `06 39 98 99 99`, que l'ARCEP reserve
 *    a la fiction : il n'est attribuable a personne. Le domaine est en
 *    `.example`, reserve par la RFC 2606 et non enregistrable.
 * 2. **De quoi montrer les deux chemins.** Telephone, courriel, IBAN et
 *    SIRET portent une cle verifiable, donc « Analyser (local) » les
 *    propose. Les noms propres et la societe, eux, n'ont aucune cle : ils se
 *    balisent a la main. C'est exactement la repartition du produit, et la
 *    cacher donnerait une fausse idee de ce qu'il detecte.
 * 3. **Aucune entree pre-balisee.** Charger l'exemple ne consomme aucun
 *    compteur : les jetons restent a attribuer par l'utilisateur.
 */
import type { Locale } from '../core/types.ts';

const SEP = String.fromCharCode(10);

export const SAMPLE_TEXT = [
  'Bonjour,',
  "Je reprends le dossier de Mme Clotilde Vanneste, salariée de Boréal Outillage depuis mars 2021. Elle conteste le calcul de sa prime d'ancienneté et souhaite une réponse écrite avant la fin du mois.",
  'Ses coordonnées : clotilde.vanneste@boreal-outillage.example, 06 39 98 12 47.',
  "Le virement de régularisation partirait vers l'IBAN FR76 3000 6000 0112 3456 7890 189, et l'établissement employeur porte le SIRET 12345678200010. Son siège est au 14 rue des Charmilles, 69007 Lyon.",
  "Son responsable, M. Anselme Picquart, conteste la date d'entrée retenue. Le service paie, représenté par Mme Oksana Berteau, maintient mars 2021.",
  'Peux-tu me rédiger une réponse argumentée, courtoise et ferme, qui expose le mode de calcul retenu et propose un entretien ?',
  'Merci.',
].join(SEP + SEP);

/**
 * Synthetic English sample text (RFC 2606 `.example` domain, official public
 * documentation IBAN `DE89 3704 0044 0532 0130 00`, fictional UK/EU phone
 * number, fictional people and company).
 */
export const SAMPLE_TEXT_EN = [
  'Hello,',
  'I am reviewing the case of Ms. Clara Vance, employed at Northwind Instruments since March 2021. She disputes her seniority bonus calculation and requested a written reply before month-end.',
  'Contact details: clara.vance@northwind-instruments.example, +44 20 7946 0192.',
  'The adjustment wire would go to IBAN DE89 3704 0044 0532 0130 00. Their headquarters are located at 42 Ashwood Lane, Bristol BS1 4TR.',
  'Her manager, Mr. Arthur Pendelton, challenges the start date on record. Payroll, represented by Ms. Nadia Korhonen, confirms March 2021.',
  'Could you draft a clear, polite, and firm response explaining the calculation method and offering a follow-up meeting?',
  'Thank you.',
].join(SEP + SEP);

export function sampleTextForLocale(locale: Locale = 'fr'): string {
  return locale === 'en' ? SAMPLE_TEXT_EN : SAMPLE_TEXT;
}
