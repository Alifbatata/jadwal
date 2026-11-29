# L'annuaire, `/annuaire`

Écrit avant le code, à l'étape 26 (ADR 0060). Textes : `apps/web/src/lib/i18n/directory.ts`, dans
les cinq langues ; l'arabe se lit de droite à gauche. Cette description cite le français.

L'annuaire aide un visiteur à trouver son organisation quand il n'a ni son lien ni son QR code, et
garde son choix sur l'appareil s'il le demande. Il ne montre que les organisations qui ont choisi
d'y paraître, dans leurs Réglages (`responsables-reglages.md`) : c'est faux par défaut.

## L'adresse et la langue

`/annuaire` en français, `/annuaire/de`, `/annuaire/it`, `/annuaire/en` et `/annuaire/ar` dans les
autres langues. Rien n'est deviné : ni le navigateur, ni un cookie ne choisissent la langue. Une
recherche s'ajoute à l'adresse, `/annuaire/de?q=Biel`, et la page suivante aussi, `&page=2`.

C'est une page publique : ni coquille des responsables, ni session lue, ni JavaScript. Elle a le
style des pages des organisations (les polices du système, la couleur des liens, des cibles de
44 pixels au moins), et ne s'affiche pas dans le cadre d'un autre site.

## Structure, de haut en bas

1. Titre de niveau 1 : `Trouver une organisation`.
2. `Les organisations qui ont choisi de paraître ici, avec leur localité. Celle que vous cherchez
n'y est pas ? Ouvrez le lien ou le QR code qu'elle vous a donné : sa page s'ouvre de la même
façon.`
3. Le **choix de la langue**, comme sur la page d'une organisation : `Langue`, la liste des cinq
   langues en toutes lettres, puis `Changer`. La recherche et la page suivent.
4. **Le choix gardé**, seulement si cet appareil en garde un (voir plus bas). Titre de niveau 2 :
   `Votre choix sur cet appareil`. Puis le nom de l'organisation, en lien vers sa page, et sa
   localité ; `Cet appareil garde ce seul choix, dans un cookie qui ne sert qu'à cette page.` ; le
   bouton `Oublier ce choix`.
5. **La recherche**, un formulaire `GET` dans un repère de recherche, que les lecteurs d'écran
   entendent `Chercher une organisation` : le libellé `Nom ou localité`, l'aide `Exemple : Bienne`,
   un champ de 60 signes au plus, qui garde ce qui a été cherché, et le bouton `Chercher`.
6. **Les organisations**. Titre de niveau 2 : `Toutes les organisations` sans recherche,
   `Résultats pour « Bienne »` avec. Puis leur nombre : `1 organisation`, `12 organisations`. Puis
   la liste, vingt par page, par ordre alphabétique du nom, puis de la localité. Chaque ligne :
   - le **nom**, en lien vers la page de l'organisation, dans sa langue par défaut ;
   - la **localité** ;
   - le bouton `Garder ce choix`. Les lecteurs d'écran entendent `Garder ce choix : <nom>`, pour
     distinguer les boutons d'une même page.
7. **Les pages**, quand il y en a plus d'une, sous le nom `Pages des résultats` : `Page précédente`,
   `Page 2 sur 5`, `Page suivante`. Chacune garde la recherche. Un lien qui ne mène nulle part n'est
   pas affiché.
8. Le pied commun, sans le lien d'abonnement, qui n'a pas de sens ici : `Conditions d'utilisation`,
   puis la mention du service.

Rien d'autre sur une organisation : ni adresse, ni téléphone, ni couleur, ni programme.

## Quand il n'y a rien à montrer

- Aucune organisation dans l'annuaire : `Aucune organisation ne paraît encore dans l'annuaire.`
- Aucune ne correspond : `Aucune organisation de l'annuaire ne correspond à « Bienne ».`, puis
  `Vérifiez l'orthographe, ou cherchez par la localité.`
- Une page après la dernière : `Il n'y a plus d'organisation sur cette page.`, puis le lien
  `Revenir à la première page`.

## Les refus

En `400`, avec le formulaire de recherche, annoncé (`role="alert"`), et sans liste :

- une recherche de plus de 60 signes : `Votre recherche est trop longue : 60 signes au plus.` ;
- une page après la centième : `Cette page n'existe pas : l'annuaire en montre 100 au plus.
Précisez votre recherche.`

Une page illisible (`page=abc`) est ignorée : c'est la première.

## Garder le choix, et l'oublier

`Garder ce choix` envoie le formulaire (`POST`) de sa ligne. La page revient, avec en tête,
annoncé (`role="status"`), `Ce choix est gardé sur cet appareil.`, et le choix au point 4.

`Oublier ce choix` efface le cookie. La page revient avec `Ce choix est oublié. Cet appareil ne
garde plus rien.`

Le cookie, `jadwal_organisation`, ne porte que l'identifiant d'URL de l'organisation. Il n'est
envoyé qu'aux adresses `/annuaire` : la page d'une organisation, l'API et le widget ne le
reçoivent jamais. Un an, `HttpOnly`, `SameSite=Lax`, `Secure` en HTTPS. Aucun autre cookie, et
aucun tant que personne n'appuie sur `Garder ce choix`.

Seule une organisation de l'annuaire peut être gardée. Si elle le quitte ou si elle est suspendue,
le choix est oublié à la visite suivante, sans message.

La page ne renvoie pas d'elle-même vers l'organisation gardée : la personne l'ouvre d'un lien.

## Ce que la page ne fait pas

- Elle ne compte aucune visite, et ne retient aucune recherche.
- Elle ne dit pas qu'une organisation absente existe : une recherche ne voit que l'annuaire.
- Elle ne plie pas les accents : `Zurich` ne trouve pas `Zürich`.

## Référencement

La page sans recherche est indexable, avec ses cinq versions linguistiques. Une page avec une
recherche porte `noindex`. `robots.txt` autorise `/annuaire`.

## La même chose pour un programme

`GET /api/v1/organisations?q=Bienne&page=1`, mêmes bornes, mêmes refus : voir `docs/API.md`.
