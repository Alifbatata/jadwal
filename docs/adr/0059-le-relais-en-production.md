# 0059 : le relais du direct en production

- Statut : accepté
- Date : 2026-11-28
- Complète : [0034](0034-isolation-du-deploiement.md), [0039](0039-journal-d-acces-sans-adresse-ni-jeton.md),
  [0040](0040-conteneur-de-demarrage.md), [0045](0045-garde-du-deploiement.md),
  [0055](0055-le-relais-du-direct.md)

## Contexte

Le relais du direct (`apps/live`, ADR 0055) tournait sur le poste et dans les tests, jamais dans
une image. Rien ne disait comment il se pose à côté de l'application : quel réseau, quel port,
quel fichier d'environnement, où vit son compteur du mois, comment Caddy le sert en `wss`, et
comment il reste éteint sur une instance qui ne diffuse pas.

Trois faits relevés en le bâtissant :

- Caddy relaie une liaison WebSocket sans réglage, mais **coupe les liaisons en cours à chaque
  rechargement de sa configuration**, sauf si `stream_close_delay` dit d'attendre (documentation de
  `reverse_proxy`). Le Caddy de l'hôte peut servir d'autres sites, rechargés pour eux.
- Compose interpole **tout** le fichier, y compris les services dont le profil est éteint : une
  variable obligatoire (`${X:?…}`) y fait échouer chaque commande. Un service au profil allumé sans
  image est refusé (mesuré, Compose 5.7.1).
- Le relais écrit son compteur dès son démarrage : sur un système de fichiers en lecture seule et
  sans volume, il refuse de démarrer plutôt que de compter en mémoire.

## Décision

### Une image à lui

`apps/live/Dockerfile`, construit depuis la racine du dépôt. Même discipline que l'image web
(ADR 0034, 0043) : bases épinglées par le même digest, deux étages, `USER node`, rien de construit
dans l'étage final. Le magasin ne porte que `ws`, et l'avis des licences tierces le recopie.

Une image à part, et non un étage de l'image web : le relais ne porte ni le serveur web, ni
`@jadwal/db`, ni ses scripts ; l'application ne portera jamais la clé du service de traduction.
Dans son conteneur, le relais écoute sur toutes les interfaces, au port 8080 que l'image pose ; son
compteur est dans `/app/etat`, dossier à `node` que le volume reprend.

### Un service éteint par défaut, sur un réseau à lui

Le service `live` du fichier Compose n'existe que sous le profil `direct`, que le playbook allume
dans `compose.env` quand l'instance pose un traducteur. Il a :

- **son réseau**, `jadwal-direct`, où la base n'est pas : le relais ne connaît ni comptes ni
  organisations, et n'a rien à faire là où PostgreSQL écoute ;
- **son fichier d'environnement**, `live.env`, en `0600`, qui ne porte que le traducteur, le secret
  partagé avec l'application, l'origine du site, les langues et les plafonds ;
- **son port sur la boucle locale** (`jadwal_direct_port`), comme l'application ;
- **son volume**, `jadwal_direct`, pour le compteur du mois, que `retrait.yml` garde comme la base ;
- le même durcissement que l'application : `read_only`, `cap_drop: [ALL]`, `no-new-privileges`,
  et une sonde de Compose sur `/healthz`, que la veille lit avec les autres conteneurs.

### Sous le même nom, par deux chemins

Le bloc Caddy passe `/broadcast` et `/listen/*` au relais, et tout le reste à l'application. Ni
second certificat, ni second nom : l'application annonce `wss://<son nom>`. La sonde du relais ne se
lit que sur la boucle locale. Le jeton du poste voyage dans le premier message, que le journal
d'accès ne voit pas ; un jeton mis dans une adresse y serait masqué, comme celui du lien magique
(ADR 0039). `stream_close_delay` laisse une heure et cinq minutes aux liaisons ouvertes quand Caddy
est rechargé : un sermon ne s'interrompt pas pour la configuration d'un autre site.

### Éprouvé, pas encore publié

Le flux « Parcours » construit l'image depuis le commit, l'éprouve (`pnpm relais:test`, qui la fait
tourner par le service `live` du fichier Compose de production), puis joue le poste « Diffuser » et
l'écoute dans Chrome contre elle (`pnpm direct:test`). Un relais qui tombe rend le flux rouge, et la
garde du déploiement refuse alors aussi l'image de l'application de ce commit.

**La CI ne publie pas l'image du relais**, et c'est voulu pour l'instant : aucune instance ne doit
la faire tourner tant que son seul traducteur est simulé, et une image publiée sans garde serait la
seule du déploiement à partir sans elle. Le rôle `application` refuse donc d'allumer le direct
(`jadwal_direct_traducteur` doit rester vide). La publication, l'extension de la garde à cette
seconde image et la levée de ce refus viendront dans un même changement, avec le premier vrai
traducteur et le choix de l'hébergement.

## Conséquences

- Deux images à suivre au lieu d'une, avec la même base de Node : un relevé de version les change
  ensemble.
- Direct éteint, les deux chemins du relais rendent `502` ; l'application n'offre ni écran ni
  écoute, et personne ne les demande.
- Le rechargement de Caddy garde les liaisons ouvertes jusqu'à une heure et cinq minutes : un
  retrait de jadwal qui recharge Caddy pendant un direct le laisse finir.
- La limite de liaisons par adresse (ADR 0055) n'est pas posée : Caddy n'en a pas sans module
  tiers. Le plafond du relais (`JADWAL_LIVE_MAX_LISTENERS`) reste le seul, fixé sur l'épreuve de
  charge (`infra/charge/direct.mjs`).
