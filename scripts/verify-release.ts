/**
 * Porte de SORTIE : ce que `npm run verify` ne peut pas voir.
 *
 * `verify` prouve que le code est juste. Il ne prouve pas que le produit a le
 * droit d'etre mis en ligne. Ce script echoue (exit 1) tant qu'il reste une
 * decision du proprietaire :
 *
 *  - un champ de `src/config/legal.ts` non renseigne (LCEN art. 6-III pour
 *    l'identite de l'editeur et de l'hebergeur, RGPD art. 15 pour le contact,
 *    RGAA pour le canal de signalement d'accessibilite) ;
 *  - l'absence de `LICENSE`, qui laisse le code sans droit d'usage ;
 *  - un marqueur de redaction oublie dans un fichier publie.
 *
 * Il ne corrige rien et ne devine rien : ces valeurs ne peuvent venir que du
 * proprietaire, et les inventer dans des mentions legales n'a aucune valeur.
 *
 * Usage : `npm run verify:release`. A enchainer APRES `npm run verify`.
 */
import { existsSync, readFileSync } from 'node:fs';
import { LEGAL, TODO, missingLegalFields } from '../src/config/legal.ts';

/** Lignes deja prefixees : l'ordre de lecture compte plus que la structure. */
const blockers: string[] = [];
const notes: string[] = [];

// 1. Identite legale.
const missing = missingLegalFields();
if (missing.length > 0) {
  blockers.push(
    `- ${String(missing.length)} champ(s) de src/config/legal.ts non renseigne(s) :`,
    ...missing.map((label) => `      ${label}`),
  );
}

// 2. Licence. Sans elle, « code public » ne veut rien dire : le droit
// d'auteur s'applique par defaut et personne n'a le droit de s'en servir.
if (!existsSync('LICENSE')) {
  blockers.push('- LICENSE absent : choisir une licence (voir docs/MISE-EN-PRODUCTION.md).');
} else if (!readFileSync('LICENSE', 'utf8').includes('Apache License')) {
  // La licence retenue est Apache 2.0. Un LICENSE qui ne serait plus celui-la
  // rendrait faux ce que le README et le NOTICE annoncent.
  blockers.push('- LICENSE n’est pas le texte Apache 2.0 annonce par le NOTICE et le README.');
}

// 3. Avis de licence : titulaire du droit d'auteur.
//
// La licence est Apache 2.0 (decision du proprietaire, 27 novembre 2026). Le
// texte vit dans `LICENSE`, verbatim ; le titulaire, lui, va dans `NOTICE`.
// C'est la meme information que `publisherName`, et elle manque tant que le
// marqueur est la.
if (!existsSync('NOTICE')) {
  blockers.push('- NOTICE absent : Apache 2.0 attend l’avis de droit d’auteur.');
} else if (readFileSync('NOTICE', 'utf8').includes(TODO)) {
  blockers.push('- NOTICE : titulaire du droit d’auteur non renseigne.');
}

// 4. Texte de remplissage dans les pages livrees.
//
// On ne scanne QUE les pages HTML livrees, pas les sources : `legal.ts`
// DECLARE le marqueur `TODO` et ses commentaires parlent de ce qui « reste a
// remplir ». L'usage du marqueur comme VALEUR, lui, est deja vu par le point 1.
for (const page of ['index.html', 'tutoriel.html', 'rssi.html']) {
  if (!existsSync(page)) continue;
  const html = readFileSync(page, 'utf8').toUpperCase();
  for (const marker of ['LOREM IPSUM', 'À COMPLÉTER', 'A COMPLETER']) {
    if (html.includes(marker)) notes.push(`${page} contient « ${marker} »`);
  }
}

if (blockers.length > 0) {
  process.stderr.write('\nverify-release : BLOQUANT\n');
  for (const line of blockers) process.stderr.write(`  ${line}\n`);
  for (const note of notes) process.stderr.write(`  ? ${note}\n`);
  process.stderr.write(
    '\nCes valeurs sont des decisions du proprietaire : elles ne peuvent pas\n' +
      'etre devinees. Voir docs/MISE-EN-PRODUCTION.md.\n',
  );
  process.exit(1);
}

for (const note of notes) process.stdout.write(`verify-release ? ${note}\n`);
process.stdout.write(
  `verify-release OK : identite legale complete (editeur ${LEGAL.publisherName}), ` +
    `LICENSE present, aucun marqueur ${TODO} en valeur.\n`,
);
