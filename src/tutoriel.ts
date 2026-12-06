/**
 * Point d'entree de la page tutoriel.
 *
 * Il ne fait QU'UNE chose : importer la feuille de style, pour que Vite
 * emette le lien vers le CSS commun dans `tutoriel.html`.
 *
 * ## Pourquoi il n'y a rien d'autre ici
 *
 * La page est entierement statique. Son contenu vit dans le HTML livre, donc
 * un robot qui n'execute pas JavaScript le lit en entier -- c'est la raison
 * d'etre de cette page autant que l'apprentissage du parcours. Mesure du 29
 * novembre 2026 : `index.html` ne presente que 24 mots et zero titre sans
 * script, parce que toute l'interface y est construite au chargement.
 *
 * Elle ne monte donc ni controleur, ni persistance, ni instrumentation
 * reseau. Rien a hydrater, rien a ecrire : l'invariant 3 -- zero ecriture de
 * stockage au chargement -- y est vrai par construction, pas par precaution.
 *
 * L'ecran principal ne porte plus de bouton d'exemple : le pre-remplissage
 * passe par les liens de cette page (et de `how-it-works.html`) vers
 * `index.html#exemple` / `index.html?lang=en#exemple`, et c'est l'application
 * qui charge le texte. `setSourceText` n'ecrit pas en stockage, verifie : elle
 * ne fait que poser la valeur et emettre.
 */

import './styles/index.css';
