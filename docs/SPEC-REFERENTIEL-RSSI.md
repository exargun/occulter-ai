# Spécification — Référentiel RSSI chiffré, format `occulter.reference` v1

**État : implémenté en v1** (constructeur navigateur `rssi.html`, outil CLI
`npm run reference:seal`, lecture/validation `src/core/reference.ts`, enveloppe
AES-GCM `src/core/reference-envelope.ts`, allocation par table locale
`src/core/reference-install.ts`).

---

## 0. Décisions d'architecture retenues

| Sujet | Retenu | § |
| --- | --- | --- |
| Alimentation | Import manuel en V1 (constructeur local `rssi.html` + CLI `reference:seal`) | 4 |
| Niveau cryptographique | Symétrique AES-GCM 256, en-tête lié en AAD, emplacement de signature réservé | 5 |
| Règles regex | **Non en V1**, champ `kind` réservé | 3.3 |
| Référentiel verrouillé | Avertissement avec friction à chaque copie, zéro métadonnée en clair | 6 |
| Allocation des jetons | **Table `id → jeton` persistée par poste**, plancher séparé des favoris | 7 |

---

## 1. Ce que cette brique est, et ce qu'elle n'est pas

Une organisation veut que certains actifs soient **toujours** occultés avant
d'atteindre une IA : clients stratégiques, noms de code, dirigeants, domaines
internes. Elle distribue un fichier chiffré ; chaque poste l'importe une fois.

**Ce n'est pas un contrôle.** Rien de ce qui tourne dans un navigateur
n'empêche quiconque de coller son texte directement dans l'IA. La formulation
doit dire **aide à la conformité** et **réduction de surface**, jamais
application de politique. Une promesse d'exécutoire face à un RSSI se démonte
en une question, et emporte avec elle la crédibilité du reste.

La même retenue vaut pour ISO 27001 et NIS2 : l'outil **documente et outille**
une mesure, il ne la garantit pas.

---

## 2. Le registre passe à trois couches

| Rang | Couche | Durée | Modifiable par l'usager |
| --- | --- | --- | --- |
| 1 | **Référentiel RSSI** | tant que le fichier est importé | non ; désactivation ponctuelle selon paramétrage |
| 2 | **Favoris** | entre sessions | oui |
| 3 | **Temporaires** | la session | oui |

**Le rang ne remplace pas l'arbitrage du plus long intervalle.** Si une règle
RSSI `ACME` et un favori `ACME Industries` se chevauchent, c'est le plus long
qui gagne, puis le rang départage à longueur égale. Inverser cet ordre ferait
mordre une règle courte dans une valeur plus longue, et produirait
`[CLIENT_1] Industries` — une fuite présentée comme une protection.

**Doublon exact entre couches** : la règle RSSI prévaut, mais **le jeton du
favori reste restituable**. Des textes déjà anonymisés circulent avec l'ancien
jeton ; la ré-identification doit continuer de les lire. Le favori est masqué
dans l'interface, pas supprimé du moteur de restitution.

---

## 3. Le fichier, en clair (avant chiffrement)

```
{
  "format": "occulter.reference",
  "version": 1,
  "organisation": "…",
  "emisLe": "2026-11-27",
  "valideJusquau": "2027-11-27",
  "verrouillerDesactivation": false,
  "regles": [
    { "id": "r7f3a…", "kind": "literal", "valeur": "Boréal Outillage",
      "categorie": "SOCIETE", "casse": "ignorer", "accents": "ignorer" }
  ]
}
```

### 3.1 `id` : aléatoire, jamais dérivé de la valeur

L'identifiant sert à la déduplication et aux mises à jour v1 → v2. Il doit être
**tiré au hasard**, jamais un hachage de la valeur : un hachage de « Boréal
Outillage » se retrouve par dictionnaire, et l'identifiant, lui, se promène en
clair dans la table de correspondance locale (§ 7).

### 3.2 Réglages fins par entrée

`casse` et `accents` par règle, et non globalement. Un acronyme de trois lettres
ne tolère pas le même laxisme qu'un patronyme : `ACME` en casse ignorée mord
dans « acmé ». Le RSSI doit pouvoir serrer règle par règle.

### 3.3 `kind` : littéral seulement en V1

**Pas de regex en V1.** Deux raisons distinctes, et la seconde est la plus
gênante :

- **ReDoS.** JavaScript n'a pas de moteur à temps linéaire. Un seul motif mal
  écrit par un RSSI non spécialiste fige l'onglet de tous ses utilisateurs.
- **Pas de jeton stable possible.** Un motif reconnaît *plusieurs* valeurs. Le
  modèle « une entrée, un jeton » ne s'y applique pas ; il faudrait un jeton par
  valeur rencontrée, c'est-à-dire exactement le problème d'allocation que le § 7
  cherche à borner.

Le champ `kind` existe donc dès la V1, avec une seule valeur admise. C'est ce
qui permettra d'en ajouter sans changer de version de format.

### 3.4 Une valeur inconnue de `kind` fait REFUSER le fichier

Un lecteur V1 qui rencontre `kind: "regex"` et **l'ignore en silence** applique
un référentiel amputé en croyant l'appliquer entier. C'est un échec ouvert, et
l'usager ne le voit pas.

La V1 refuse donc le fichier et nomme les types non pris en charge. Variante
acceptable si l'usage le réclame : importer en affichant en permanence
« N règles non prises en charge par cette version » — mais jamais un silence.

### 3.5 Bornes de taille, vérifiées à l'analyse

Même classe de défaut que le plafond d'itérations PBKDF2 trouvé cette semaine :
un fichier fourni par un tiers ne doit pas pouvoir épuiser le poste.

| Borne | Valeur proposée |
| --- | --- |
| Taille du fichier | 2 Mio |
| Nombre de règles | 20 000 |
| Longueur d'une valeur | 512 caractères |

---

## 4. Alimentation : import manuel en V1

L'usager choisit le fichier, saisit la clé, c'est tout. Le chargement intranet
**n'est pas activé en V1** : s'il devient nécessaire avant le Lot 2, ce sera un
bloc `<script type="application/json">` injecté au déploiement — jamais un
module JavaScript. Après le Lot 2, `connect-src 'self'` existera pour les poids
des modèles et un `fetch` de JSON chiffré sera la forme la plus simple.

---

## 5. Chiffrement

- **AES-GCM 256.** Deux modes de clé :
  - **par défaut**, clé aléatoire de 256 bits rendue en blocs lisibles : pas de
    mot de passe faible possible, déchiffrement instantané, adaptée à un coffre
    d'équipe ;
  - **optionnel**, phrase de passe dérivée par PBKDF2-SHA-256, **600 000
    itérations au moins** — le plancher déjà en vigueur dans le coffre Favoris.
- **En-tête en clair réduit au minimum technique** : version, algorithme, sel,
  IV. Tout le reste — nom d'organisation, échéance, règles — est chiffré.
- **L'en-tête est lié en AAD.** Sans cela il est modifiable sans invalider le
  déchiffrement.
- **Emplacement de signature réservé** et ignoré en V1. Une signature prouve
  l'origine **parmi les détenteurs de la clé**, et seulement si la clé publique
  est épinglée là où l'usager ne peut pas la remplacer — ce qui, dans une page
  statique qu'il sert lui-même, n'existe pas. L'ajouter plus tard reste possible
  sans changer de version.
- **La clé du référentiel est indépendante de la phrase du coffre Favoris.**
  Une rotation d'entreprise ne doit jamais toucher au dictionnaire personnel.
- **Jamais de clé dans l'URL.** Ni paramètre, ni fragment : historique,
  favoris synchronisés, captures d'écran.
- **Au repos, seul le bloc chiffré est stocké.** Aucune règle en clair ne touche
  `localStorage`. La clé vit en RAM, et la fermeture de l'onglet la détruit.

### Limite à écrire noir sur blanc dans l'interface

Le chiffrement protège le référentiel **au repos et en transit** : partage,
stockage navigateur, vol de poste, extension indiscrète. Il ne protège pas
contre un utilisateur autorisé qui, disposant de la clé, inspecterait la mémoire
par F12 — c'est nécessaire au fonctionnement même de l'anonymisation. Le dire
franchement fait partie de la crédibilité vis-à-vis d'un RSSI.

---

## 6. Référentiel verrouillé : avertissement avec friction

La clé est en RAM seule, donc **re-saisie à chaque onglet**. L'état « verrouillé »
est donc fréquent, pas exceptionnel.

- La barre d'état affiche **`RSSI : VERROUILLÉ`** et rien d'autre. Ni
  organisation, ni version, ni nombre de règles : tout cela est chiffré (§ 5),
  et c'est cohérent — un référentiel verrouillé ne doit pas révéler de qui il
  vient.
- L'action principale propose de **déverrouiller**.
- Une action secondaire explicite, **« Copier sans le référentiel RSSI »**,
  demande une confirmation nette.

**Confirmation par copie, pas par session.** Le fail-open silencieux garantit
des fuites le matin par simple oubli ; le fail-closed pur pousse l'usager à
ouvrir un autre onglet et à coller directement, ce qui est pire. La friction
doit donc se représenter à chaque copie, sinon elle disparaît précisément dans
le cas qu'elle vise.

---

## 7. Allocation des jetons : table persistée par poste

**Tranché par le propriétaire.** Le fichier ne porte **aucun numéro de jeton**,
seulement un `id` technique aléatoire. Le moteur local attribue `[SOCIETE_1]`,
`[CLIENT_1]` aux entités réellement rencontrées, et **mémorise l'attribution**.

Deux bénéfices, de nature différente :

- **On ne fuite pas la taille du référentiel** vers le modèle tiers. Pas de
  `[CLIENT_348]` révélateur dans un prompt : les numéros suivent ce que ce poste
  a croisé, pas ce que l'organisation possède.
- **Mardi, `[SOCIETE_1]` désigne la même règle que lundi.** C'est ce que
  l'allocation par session ne garantit pas : coller mardi une réponse d'IA
  datant de lundi y restituerait un autre nom, **en silence**.

### 7.1 La table

```
clé      occulter.reference.tokens.v1        (localStorage, EN CLAIR)
valeur   { "<id de règle>": { "categorie": "SOCIETE", "index": 3 }, … }
```

Elle peut rester en clair parce qu'elle **ne contient aucune valeur** : un `id`
aléatoire (§ 3.1) et un numéro. C'est précisément pour cela que le § 3.1
interdit de dériver l'`id` de la valeur — un `id` qui serait un hachage de
« Boréal Outillage » se retrouverait par dictionnaire, et la table deviendrait
la liste en clair qu'on voulait chiffrer.

**Ce qu'elle laisse tout de même voir**, et qu'il faut écrire dans la modale de
confidentialité : le nombre de règles **rencontrées sur ce poste**, par
catégorie. Pas leur contenu, pas le nombre de règles du référentiel. C'est la
même nature de fuite que le plancher de compteurs des favoris, déjà stocké en
clair et déjà déclaré.

### 7.2 Le piège que cette décision découvre : le plancher de compteurs

Les jetons du référentiel partagent l'espace de numérotation des favoris et des
temporaires — sinon un `[SOCIETE_3]` du référentiel entrerait en collision avec
un `[SOCIETE_3]` personnel.

Mais **ils ne peuvent pas partager le MÊME magasin de plancher**.
`clearFavorites()` efface les favoris *et* leur plancher. Si le plancher du
référentiel y vivait, effacer ses favoris ferait redescendre le plancher, et le
jeton suivant réattribuerait un numéro déjà employé par une règle RSSI. C'est
l'invariant 7 par terre, déclenché par une action parfaitement banale.

Donc :

```
occulter.favorites.counters.v1      plancher des favoris      (existant)
occulter.reference.counters.v1      plancher du référentiel   (nouveau)
plancher effectif = max des deux, par catégorie
```

Et **effacer la table du § 7.1 ne fait jamais redescendre le plancher du
§ 7.2.** Les deux sont séparés pour cette raison.

### 7.3 Mise à jour v1 → v2 du référentiel

Les `id` étant stables, les jetons le sont aussi. Au détail près :

| Cas | Comportement |
| --- | --- |
| Règle conservée | garde son jeton |
| Règle ajoutée | reçoit un jeton à la première rencontre, au-dessus du plancher |
| Règle **retirée** en v2 | reste dans la table, donc un ancien texte se restitue encore ; elle n'est simplement plus appliquée |

### 7.4 Restitution référentiel verrouillé : ce qu'on peut et ce qu'on ne peut pas

La table donne `id → jeton`, pas `id → valeur`. Les valeurs sont dans le bloc
chiffré. Donc, verrouillé :

- l'application **reconnaît** `[SOCIETE_3]` comme un jeton du référentiel et
  peut le dire ;
- elle **ne peut pas** restituer la valeur.

Le message doit être explicite — « déverrouillez le référentiel pour restituer
ces balises » — et non un silence ou une balise laissée telle quelle sans
explication. C'est aussi la réponse à l'objection qu'on pourrait faire à cette
option : la stabilité des numéros ne dispense pas de la clé, elle garantit
seulement qu'une fois la clé saisie, **on restitue le bon nom**.

### 7.5 Oublier le référentiel

Une action « Oublier le référentiel » efface le bloc chiffré et, sur
confirmation séparée, la table. L'avertissement doit dire ce que la seconde
coûte : **les textes déjà anonymisés avec ces jetons ne seront plus
restituables**, même en réimportant le même fichier, puisque l'attribution est
perdue. Le plancher, lui, ne redescend pas.

## 8. Outil auteur, côté RSSI

Mode discret, 100 % client-side, dans la même application : importer un CSV
interne, régler casse et accents par entrée, poser l'échéance, générer la clé,
exporter le paquet chiffré. Aucune raison d'en faire un second produit, et une
bonne raison de ne pas le faire : c'est le même code de chiffrement, donc la
même surface auditée.

---

## 9. État de l'implémentation

La spécification v1 est implémentée dans :

- [`src/core/reference.ts`](../src/core/reference.ts), [`src/core/reference-envelope.ts`](../src/core/reference-envelope.ts), [`src/core/reference-install.ts`](../src/core/reference-install.ts) — schéma, canonicalisation JSON, vérification d'intégrité SHA-256 et installation.
- [`src/core/reference-builder.ts`](../src/core/reference-builder.ts), [`src/rssi.ts`](../src/rssi.ts), [`scripts/seal-reference.ts`](../scripts/seal-reference.ts) — construction et scellement côté navigateur (`rssi.html`) ainsi que par CLI (`npm run reference:seal`).
- [`src/ui/views/registry-panel.ts`](../src/ui/views/registry-panel.ts) — import, contrôle d'empreinte et consultation dans l'interface.

Réglages retenus en v1 (modifiables sans casser le format) :

| Réglage | Retenu en v1 | Se change sans casser le format ? |
| --- | --- | --- |
| § 3.4 — `kind` inconnu | **refus du fichier**, types non pris en charge nommés | oui, comportement de lecteur |
| § 3.5 — bornes 2 Mio / 20 000 règles / 512 caractères | constantes par défaut | oui, ajustables selon les référentiels réels |

