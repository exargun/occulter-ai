/**
 * Point d'entree.
 *
 * L'ordre compte :
 *  1. l'instrumentation reseau s'installe AVANT tout autre code, sinon un
 *     appel sortant emis au demarrage echapperait au compteur et la mention
 *     « NET: 0 B » serait une affirmation invérifiable ;
 *  2. la persistance et le controleur se montent ;
 *  3. l'hydratation lit le stockage SANS jamais y ecrire ;
 *  4. les assets sont precharges, pour que le mode hors connexion tienne.
 */

import './styles/index.css';

import { NetworkAudit } from './ui/net-audit.ts';
import { AppController } from './ui/app-controller.ts';
import { AppView, preloadAssets } from './ui/app-view.ts';
import { createBrowserPersistence } from './core/storage.ts';
import { SAMPLE_TEXT, SAMPLE_TEXT_EN } from './config/sample-text.ts';
import { parseLocaleParam } from './ui/i18n.ts';

const network = new NetworkAudit();
network.install();

const persistence = createBrowserPersistence();
const app = new AppController({ persistence });

const view = new AppView({ app, persistence, network, root: document });

app.hydrate();

/*
 * `?lang=en` / `?lang=fr` : prioritaire sur la preference stockee, sans rien
 * ecrire en stockage (invariant 3).
 */
const urlLocale = parseLocaleParam(window.location.search);
if (urlLocale !== null) {
  app.setTransientLocale(urlLocale);
}

/*
 * `#exemple` : la page tutoriel renvoie ici avec ce fragment pour que le
 * visiteur arrive sur un texte deja rempli, plutot que sur un champ vide.
 * `#mentions` : `tutoriel.html` et `rssi.html` renvoient ici pour garantir
 * un acces direct aux mentions legales depuis chaque page du site (LCEN).
 *
 * Pourquoi les deux sont sans danger pour l'invariant 3, « zero ecriture de
 * stockage au chargement » : ni `setSourceText` ni `openLegalModal` n'ecrit
 * en stockage. Le fragment est consomme par `replaceState`.
 */
const cleanUrl = `${window.location.pathname}${window.location.search}`;
if (window.location.hash === '#exemple' || window.location.hash === '#sample') {
  if (app.snapshot().prefs.locale === 'en') app.setSourceText(SAMPLE_TEXT_EN);
  else app.setSourceText(SAMPLE_TEXT);
  window.history.replaceState(null, '', cleanUrl);
} else if (window.location.hash === '#mentions') {
  view.openLegalModal();
  window.history.replaceState(null, '', cleanUrl);
}

preloadAssets();
