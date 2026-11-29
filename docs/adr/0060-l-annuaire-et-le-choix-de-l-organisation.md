# 0060 : l'annuaire et le choix de l'organisation

- Statut : accepté
- Date : 2026-11-29
- Complète : [0026](0026-api-publique.md), [0027](0027-pages-publiques.md),
  [0029](0029-referencement-des-pages-publiques.md),
  [0053](0053-le-web-d-abord-la-coque-en-dernier.md)

## Contexte

L'ADR 0053 dit que chaque organisation a son adresse, et que le choix entre plusieurs organisations
« viendra avec la deuxième ». Une application des magasins ne peut pas être celle d'une seule
organisation : il faut qu'un visiteur puisse trouver la sienne, et que son appareil s'en souvienne.

Ce que le code faisait jusqu'ici :

- le rôle public (`jadwal_public`) lisait **toutes** les organisations actives, sans rien poser :
  `select "slug" from "organization"` en donnait la liste entière. Le plan de site s'en servait, et
  la page d'essai du widget aussi ;
- les pages publiques sont sans JavaScript (ADR 0027), et le côté public ne lit ni session ni
  cookie ;
- `/` mène à l'espace des responsables, ou à la connexion.

Trois contraintes viennent de la demande. Une organisation ne paraît dans l'annuaire que si elle l'a
choisi, et c'est faux par défaut, pour les organisations neuves comme pour celles qui existent. Une
organisation absente de l'annuaire reste lisible par son lien et par son QR code. Le choix gardé sur
l'appareil ne demande ni compte ni cookie de suivi.

## Décision

### Où vit l'annuaire

À `/annuaire`, une page publique hors de `/m/` : `/annuaire` en français, `/annuaire/de`,
`/annuaire/it`, `/annuaire/en` et `/annuaire/ar` dans les autres langues. La langue est dans
l'adresse, sans détection, comme sur la page d'une organisation. La page n'a pas la coquille des
responsables, ne lit pas la session, n'a pas de JavaScript et refuse d'être encadrée.

`/` ne change pas. La page de connexion porte un lien vers l'annuaire, pour qui arrive là en
cherchant une organisation.

Écartés :

- `/` pour les visiteurs non connectés : la même adresse servirait deux publics selon un cookie, et
  la connexion des responsables passerait derrière un écran qui n'est pas le leur ;
- `/m` : `/m/de` y serait à la fois une langue et l'identifiant possible d'une organisation ;
- une recherche en JavaScript : les pages publiques n'en ont pas.

### Ce que l'annuaire montre

Le nom, la localité et le lien de la page publique, rien d'autre. Un seul champ cherche dans le nom
et la localité, sans tenir compte de la casse ; sans recherche, la page montre tout l'annuaire.
Vingt organisations par page, cent pages au plus : au-delà, il faut préciser la recherche. La
recherche compte soixante signes au plus ; plus longue, la page et l'API la refusent en `400`. Les
jokers de `LIKE`, `%` et `_`, sont échappés et se cherchent comme des lettres. Le caractère
d'échappement est le point d'exclamation, échappé lui aussi, et non l'antislash par défaut :
l'antislash d'une recherche n'est alors qu'une lettre.

La localité est une saisie de l'organisation, dans l'écran Réglages, à côté du réglage. Elle n'est
lue que par l'annuaire.

L'API a la même route, `GET /api/v1/organisations`, avec les mêmes bornes, la même forme d'erreur,
un `ETag` et cinq minutes de cache (`docs/API.md`).

### Comment le choix est gardé sur l'appareil

Par un cookie de première partie, `jadwal_organisation`, qui ne porte que l'identifiant d'URL de
l'organisation choisie. `HttpOnly`, `SameSite=Lax`, `Secure` en HTTPS, un an, et un chemin limité à
`/annuaire` : les pages des organisations, l'API et le widget ne le reçoivent jamais. Il n'est posé
que lorsque la personne appuie sur « Garder ce choix » dans l'annuaire, et il s'efface depuis la
même page par « Oublier ce choix ». C'est le patron du cookie de la langue de l'espace.

Gardé, le choix paraît en tête de l'annuaire, avec le lien de l'organisation : la page ne renvoie
pas d'elle-même vers l'organisation. Une redirection automatique enfermerait la personne, puisque
la page d'une organisation n'a pas de chemin vers l'annuaire. Seule une organisation de l'annuaire
peut être gardée ; si elle le quitte, le choix est oublié à la visite suivante.

Écartés :

- le stockage local du navigateur : il demande du JavaScript, et il reste un stockage sur
  l'appareil, qui se déclare de la même façon ;
- un compte : écouter et lire restent sans compte (ADR 0058) ;
- le manifeste de chaque organisation, qui garde déjà son adresse quand on l'installe : il ne sert
  pas à une application commune à toutes.

### Ce que la base garantit

- Le réglage vit dans sa propre table, `organization_directory` : une ligne par organisation qui a
  répondu, avec sa localité et un drapeau `listed` qui vaut faux par défaut. Une organisation sans
  ligne n'y paraît pas : c'est le défaut, pour celles qui existent comme pour les neuves. Écrire est
  réservé à la personne responsable (et au super-admin entré). Une table à part, et non une colonne
  de plus sur l'organisation : la preuve de la migration 0089 dit l'état entier des colonnes de l'organisation,
  et une colonne ajoutée la ferait échouer au rejeu.
- **Le rôle public ne lit plus une organisation sans la nommer.** Sa politique sur `organization`
  exige que l'identifiant d'URL soit celui que la transaction pose, `jadwal.public_slug`. Sans lui,
  il ne voit aucune organisation, et donc rien de ce qui en dépend : cours, salles, pauses,
  exceptions, heures de prière. Les routes publiques posent l'identifiant de leur adresse, et le lien
  direct d'une organisation absente de l'annuaire marche comme avant.
- **Le rôle public n'énumère que l'annuaire**, par une fonction, `jadwal.public_directory()`, qui ne
  rend que les organisations actives et listées, et seulement leur identifiant d'URL, leur nom et
  leur localité. Il n'a aucun droit sur la table du réglage, et c'est le seul rôle qui appelle la
  fonction. Elle rend sa liste entière avant que la recherche la filtre : une condition de la
  recherche n'est jamais évaluée sur une organisation absente, et le temps d'une réponse ne dépend
  donc pas d'elles.
- La fonction suit le patron de `all_memberships` (migration 0086) : droits du définisseur, chemin de
  recherche figé, et le drapeau d'entretien du propriétaire levé le temps de sa seule lecture, puis
  remis comme elle l'a trouvé. Le propriétaire ne gagne aucune lecture hors de son drapeau.
  Écartée, une vue : elle lit sous les politiques de son propriétaire, mais appelle leurs fonctions
  avec les droits de qui la lit, et le rôle public ne peut pas exécuter celle du drapeau.
- La migration de droits est rejouable et finit par sa preuve, que des essais affaiblissent un à un.

## Conséquences

- Le plan de site ne liste plus que les organisations de l'annuaire. Une organisation absente reste
  lisible et indexable par son lien ; elle n'est simplement plus annoncée. Toutes les organisations
  qui existent en sortent, puisque le réglage est faux pour elles.
- Chaque lecture publique d'une organisation se fait dans une transaction en lecture seule qui pose
  son identifiant. Une lecture oubliée hors d'elle ne rend rien, et le code le dit par une erreur.
- Les conditions d'utilisation disent « quatre cookies, et aucun autre » : ce cinquième demande une
  nouvelle version du texte, que seul le chef de projet peut décider. Elle n'est pas écrite ici.
- La recherche ne plie pas les accents : `Zurich` ne trouve pas `Zürich`.

## Ce qui n'est pas fait

- Garder le choix depuis la page d'une organisation, ce qui servirait aux organisations absentes de
  l'annuaire. La page d'une organisation n'a ni formulaire ni cookie (ADR 0027), et vit souvent dans
  un cadre qui ne laisse pas poser de cookie.
- L'ouverture directe de l'organisation gardée : à reprendre avec la coque, quand la page d'une
  organisation aura un chemin de retour vers l'annuaire.
