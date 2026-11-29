# Le direct : proposer l'écoute, et les langues par défaut

Écrite **avant** le code, à l'étape 25 (chantier E), pour les trois écrans qui changent : la
section « Le direct » des Réglages, le poste « Diffuser » quand l'écoute n'est pas proposée, et la
console du super-admin. Les décisions sont dans l'addendum du 29 novembre 2026 des ADR 0056 et 0057.
Textes : `apps/web/src/lib/i18n/settings.ts`, `live.ts` et `super-admin.ts`, dans les cinq langues.

Rien de ce qui suit ne se montre quand le direct n'est pas réglé sur l'instance
(`JADWAL_LIVE_URL` vide) : ni la section des Réglages, ni celle de la console, ni le poste.

## Réglages, section « Le direct »

Après « Heures de prière », réservée à la personne responsable et au super-admin entré. Deux
formulaires, comme pour les heures de prière : l'écoute se propose d'un bouton à part, pour qu'un
envoi des langues ne l'éteigne jamais par oubli d'une case.

1. Titre de niveau 2 : `Le direct`.
2. L'état de l'écoute, puis un bouton :
   - pas proposée (une organisation neuve) : `Vous ne proposez pas l'écoute : votre page publique n'a
pas d'onglet « Direct », et l'écran « Diffuser » ne lance aucun direct.`, et le bouton
     `Proposer l'écoute` ;
   - proposée : `Vous proposez l'écoute : votre page publique a un onglet « Direct », où chacun
écoute le sermon traduit dans sa langue.`, et le bouton `Ne plus proposer l'écoute`.

   Après le geste, en haut : `Votre page publique propose maintenant l'écoute.` ou
   `Votre page publique ne propose plus l'écoute.`

3. Les langues, comme avant, dans leur formulaire : `Langues de traduction du direct`, l'aide `Le
sermon est traduit vers les langues cochées. L'écran « Diffuser » ne propose qu'elles ; chaque
langue traduite se paie.`, une case par langue que le relais sert, le bouton `Enregistrer les
langues du direct`, puis `Les langues du direct sont enregistrées.` Elles se règlent aussi quand
   l'écoute n'est pas proposée : on prépare son direct avant de l'ouvrir.

Erreurs, en haut avec les autres, comme avant : `Cochez au moins une langue pour le direct.` et le
refus d'une langue que le relais ne sert pas.

Le journal de l'organisation reçoit une ligne par changement : `organization.live_listening` quand
la case change, `organization.live_languages` quand les langues changent. Un envoi qui ne change
rien n'écrit rien.

## La page publique

L'onglet `Direct` et la vue `?vue=direct` n'existent que si l'écoute est proposée **et** qu'il
reste une langue choisie que le relais sert. Sinon l'onglet manque, et `?vue=direct` montre la
semaine, comme une vue inconnue. Rien d'autre ne change à la vue d'écoute (ADR 0057).

## Le poste « Diffuser », écoute non proposée

Le lien `Diffuser` reste dans la navigation de qui a le droit de diffuser. L'écran garde son titre,
son introduction et la mention de la traduction automatique, puis, à la place des langues et du
bouton :

`L'écoute n'est pas proposée sur la page publique de votre organisation : personne ne pourrait
entendre ce direct. La personne responsable l'allume dans les réglages, section « Le direct ».`

Aucun bouton. Le jeton est refusé (409), comme quand aucune langue n'est servie.

## La console du super-admin, section « Le direct : langues par défaut »

Entre `Créer une organisation` et `Lien de connexion de secours`.

1. Titre de niveau 2 : `Le direct : langues par défaut`.
2. `Une organisation créée ici reçoit ces langues pour son direct ; sa personne responsable les
change ensuite dans ses réglages. Les organisations qui existent déjà gardent les leurs : pour
changer celles d'une organisation, entrez dans son espace, puis allez dans ses réglages.`
3. `Langues par défaut du direct`, une case par langue que le relais de l'instance sert, cochée si
   elle est dans le défaut, avec l'aide `Seules figurent ici les langues que ce service sait diffuser. Une organisation
neuve n'offre son direct qu'après que sa personne responsable a touché « Proposer l'écoute ».`
4. Le bouton `Enregistrer les langues par défaut`, puis `Les langues par défaut du direct sont
enregistrées. Elles valent pour les organisations créées dès à présent.`

Erreurs : `Cochez au moins une langue.` et le refus d'une langue que le relais ne sert pas. Une
langue du défaut que le relais ne sert plus reste dans le défaut : l'écran ne la montre pas, et
l'enregistrement ne l'efface pas.

L'écriture est signée par la base (la personne et l'heure, sur la ligne du réglage), et la requête
est inscrite au registre des accès du super-admin, comme tous ses gestes.
