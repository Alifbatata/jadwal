#!/usr/bin/env node
/**
 * Éprouve le bloc de site, journal et compression : **la vraie configuration**, jouée par un vrai
 * Caddy, dans un conteneur jetable. Une requête porteuse de secrets est envoyée et la ligne écrite
 * est relue ; une page et le widget sont demandés avec et sans compression, et relus décodés.
 *
 *     pnpm caddy:test
 *
 * ## Pourquoi un conteneur plutôt qu'un test unitaire
 *
 * Un journal d'accès mal filtré ne se voit pas à la relecture : `format filter` est un module de
 * Caddy, ses champs se désignent par un chemin (`request>headers>Cookie`), et une faute de frappe
 * dans ce chemin ne produit **aucune erreur** — le filtre ne s'applique simplement à rien, et le
 * secret part dans le fichier. Seule une ligne écrite par Caddy lui-même prouve quelque chose.
 *
 * ## Ce qu'il joue
 *
 * **Le bloc de site entier** est lu dans le fichier livré, pas recopié ici : le jour où quelqu'un
 * l'affaiblit, ce test tombe. Il est posé tel quel sous une adresse locale en HTTP, et
 * l'application qu'il sert par `reverse_proxy` est jouée par un second site du même Caddy, à
 * l'adresse que le bloc désigne : elle répond « ok », pose un faux cookie de session, et sert une
 * page HTML, le vrai widget construit et un fichier déjà compressé, comme le fait l'application.
 * Puis une requête est envoyée depuis l'intérieur du conteneur avec :
 *
 *   - un jeton de lien magique dans la requête (`?token=…`) ;
 *   - le même jeton dans l'en-tête `Referer`, parce qu'un navigateur le renvoie après la redirection ;
 *   - un cookie de session ;
 *   - un en-tête `Authorization` ;
 *   - un `X-Forwarded-For` portant une adresse IPv4 publique et une adresse IPv6.
 *
 * Puis une requête sur `/healthz`, qui doit être **servie** et **absente du journal** : c'est la
 * sonde, 576 fois par jour, et `log_skip` la garde dehors. Les deux moitiés comptent — un `/healthz`
 * absent du journal parce que la requête n'est jamais arrivée ne prouverait rien.
 *
 * Et l'on vérifie qu'aucun des quatre secrets n'est dans le fichier, que les adresses y sont
 * tronquées, et que le chemin demandé, lui, y est resté : un journal qui ne dit plus rien n'est pas
 * un journal filtré, c'est un journal supprimé.
 *
 * ## La compression
 *
 * Mesuré à l'étape 16 : rien n'était compressé, alors que l'application annonce
 * `Vary: accept-encoding`. La page HTML et le widget sont donc demandés quatre fois : comme un
 * navigateur, qui accepte gzip et zstd au même poids et doit recevoir gzip (étape 18) ; comme un
 * client qui n'accepte que gzip ; comme un client qui n'accepte que zstd ; et sans rien demander.
 * Le corps reçu est décodé selon ce que la réponse annonce et comparé à l'original, octet pour
 * octet. S'y ajoutent `Vary`, l'ETag et le `304` d'une revalidation, un client qui préfère zstd par
 * son poids, une réponse trop courte pour valoir la peine, un fichier que l'application sert déjà
 * compressé, et les en-têtes que le bloc pose ou retire : `Strict-Transport-Security` est là,
 * `Server` n'y est pas, et aucune des réponses de l'application ne porte `Via`. Les tailles envoyées
 * par Caddy sont affichées : c'est la mesure du gain. Les trois écarts d'`encode` que le commentaire
 * du bloc décrit, une plage demandée en zstd, un `HEAD` en gzip et l'ETag d'un `304`, sont relevés
 * et affichés à chaque passage, sur chaque version, sans être vérifiés : le bloc ne les corrige pas.
 *
 * La page HTML est représentative, pas rendue par le serveur : le texte de `/conditions`, mis en
 * mots par le module même de l'application (`apps/web/src/lib/conditions/rendu.js`), dans son
 * gabarit `app.html`. Une vraie page demanderait la base. Le widget, lui, est le vrai fichier
 * construit : `pnpm --filter @jadwal/widget build` s'il manque.
 *
 * ## La borne des quatorze jours
 *
 * Les conditions d'utilisation promettent qu'aucune ligne du journal ne vit plus de quatorze jours.
 * La coupe de chaque nuit est donc jouée une seconde fois, sur des morceaux datés par `touch -d`
 * juste avant et juste après la limite, et sur un morceau que **Caddy a vraiment roulé** : ceux-là
 * aussi doivent partir à temps, et Caddy ne les efface pas de lui-même tant qu'il ne roule pas de
 * nouveau. Le calcul des pires cas est refait avant, à partir de la minuterie livrée.
 *
 * ## L'application arrêtée
 *
 * Toutes les réponses d'avant viennent de l'application, relayées par Caddy. Pour finir, Caddy
 * repart sans elle, et c'est lui qui répond : `502`. On vérifie que ce `502` ne porte pas `Via`. Ses
 * en-têtes `Server` et `Strict-Transport-Security` sont affichés, pas vérifiés : la directive
 * `header` du bloc ne s'applique pas aux erreurs que Caddy écrit lui-même, et le commentaire du
 * bloc dit pourquoi.
 *
 * ## Ce que l'application reçoit
 *
 * La fausse application répond, à une adresse à elle, les en-têtes que Caddy lui a transmis :
 * `X-Forwarded-For`, `X-Forwarded-Proto`, `X-Forwarded-Host` et `Via`. Ce que le commentaire du bloc
 * en dit est donc mesuré à chaque passage, et non supposé. Et `caddy validate` relit le bloc seul :
 * il ne doit rien signaler, pas même une directive inutile.
 *
 * ## Le direct
 *
 * Le bloc passe `/broadcast` et `/listen/…` au relais du direct (ADR 0059). Un faux relais
 * (`scripts/faux-relais.mjs`, Node seul) écoute à l'adresse que le bloc désigne, dans l'espace réseau
 * du conteneur de Caddy, et répond chaque message par un écho. Une liaison WebSocket est ouverte à
 * travers le bloc : le premier message, jeton du poste compris, doit arriver au relais tel quel, avec
 * l'origine du navigateur ; Caddy est rechargé pendant qu'elle est ouverte, et elle doit passer
 * encore (`stream_close_delay`). Puis le journal est relu : la liaison y est, en `101`, et le jeton
 * n'y est pas ; un jeton mis dans l'adresse d'une liaison y est masqué.
 *
 * ## Les versions
 *
 * Sans rien dire, l'épreuve se joue deux fois : sur la plus ancienne version que le rôle Ansible
 * accepte, lue dans `jadwal_caddy_minimum` (2.10.0), et sur `caddy:2.11.4`, la version récente de
 * l'éditeur. Un filtre qui marche sur une version et pas sur celle qu'on sert ne protégerait rien,
 * et le bloc se comporte autrement selon la version : depuis 2.10.0, `reverse_proxy` ajoute `Via`
 * de lui-même (voir le commentaire du bloc). Qui sert une autre version l'éprouve en la nommant dans
 * `JADWAL_CADDY_IMAGE`, et seulement elle ; en deçà de 2.10.0, le rôle refuse de poser le bloc.
 */
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

/**
 * Les deux versions jouées quand `JADWAL_CADDY_IMAGE` n'en nomme aucune. La plus ancienne est celle
 * que le rôle exige, lue dans ses variables : le jour où le minimum bouge, l'épreuve le suit.
 */
function versionsParDefaut() {
	const variables = readFileSync(
		fileURLToPath(new URL('../infra/ansible/group_vars/all/main.yml', import.meta.url)),
		'utf8'
	);
	const minimum = /^jadwal_caddy_minimum: '(\d+\.\d+\.\d+)'$/m.exec(variables)?.[1];
	if (!minimum)
		throw new Error('jadwal_caddy_minimum est introuvable dans group_vars/all/main.yml.');
	return [`caddy:${minimum}`, 'caddy:2.11.4'];
}

if (!process.env['JADWAL_CADDY_IMAGE']) {
	const tombees = [];
	for (const image of versionsParDefaut()) {
		process.stdout.write(`\n══ ${image} ══\n\n`);
		const passage = spawnSync(process.execPath, [fileURLToPath(import.meta.url)], {
			stdio: 'inherit',
			env: { ...process.env, JADWAL_CADDY_IMAGE: image }
		});
		if (passage.status !== 0) tombees.push(image);
	}
	process.stdout.write(
		tombees.length === 0
			? `\nLe bloc tient sur les deux versions : ${versionsParDefaut().join(' et ')}.\n`
			: `\nLe bloc ne tient pas sur : ${tombees.join(', ')}.\n`
	);
	process.exit(tombees.length === 0 ? 0 : 1);
}

const IMAGE = process.env['JADWAL_CADDY_IMAGE'];
const CONTENEUR = 'jadwal-epreuve-journal';

/** Le fichier de site livré. Le domaine ne sert qu'à le trouver et à nommer son journal. */
const DOMAINE = process.env['JADWAL_DOMAINE'] ?? 'jadwal.voltia.ch';

/**
 * La durée promise par `docs/CONDITIONS.md`, et le seuil que `jadwal-journal-caddy.sh` doit en
 * tirer : un morceau part quand sa dernière écriture a plus de (jours - 2) jours moins douze heures,
 * soit onze jours et demi. Le calcul est dans l'en-tête du script, et il est refait plus bas.
 */
const JOURS = 14;
const SEUIL = (JOURS - 2) * 24 * 60 - 12 * 60;
const MINUTES_PAR_JOUR = 24 * 60;

/** Une durée de systemd en minutes, arrondie au-dessus : `5m`, `1min`, `30s`, `2h`. */
function enMinutes(duree) {
	const trouve = /^(\d+)\s*(s|sec|m|min|h)$/.exec(duree.trim());
	if (!trouve) throw new Error(`Durée de systemd que ce test ne sait pas lire : ${duree}`);
	const nombre = Number(trouve[1]);
	if (trouve[2] === 'h') return nombre * 60;
	if (trouve[2] === 's' || trouve[2] === 'sec') return Math.ceil(nombre / 60);
	return nombre;
}

/**
 * Le retard le plus grand d'un passage sur son heure : le délai aléatoire, plus la précision que
 * systemd s'accorde (une minute quand la minuterie ne dit rien). Lu dans la minuterie livrée, pour
 * que ce test tombe le jour où quelqu'un allonge le délai sans refaire le calcul.
 */
function retardDeLaMinuterie(minuterie) {
	if (!/^OnCalendar=\*-\*-\* \d\d:\d\d:\d\d UTC$/m.test(minuterie)) {
		throw new Error('La minuterie de la coupe ne passe plus une fois par nuit, en UTC.');
	}
	const valeur = (cle, defaut) => new RegExp(`^${cle}=(.+)$`, 'm').exec(minuterie)?.[1] ?? defaut;
	return enMinutes(valeur('RandomizedDelaySec', '0s')) + enMinutes(valeur('AccuracySec', '1min'));
}

/**
 * Le calcul des pires cas. Un passage par nuit, à l'heure dite plus un retard de 0 à `retard`
 * minutes, essayé minute par minute. Un morceau porte les lignes écrites entre le passage d'avant
 * et sa dernière écriture : à la coupe même pour une archive de la coupe, n'importe quand dans la
 * journée pour un morceau que Caddy a roulé. Il part au premier passage où sa dernière écriture a
 * plus de `seuil` minutes, et les retards sont choisis pour le faire durer le plus longtemps.
 *
 * Rend la vie la plus longue de la plus vieille ligne d'un morceau, en minutes.
 */
function pireDesCas(retard, seuil) {
	let plusLongue = 0;
	for (let avant = 0; avant <= retard; avant += 1) {
		const passageAvant = -MINUTES_PAR_JOUR + avant;
		for (let coupe = 0; coupe <= retard; coupe += 1) {
			for (let ecriture = passageAvant + 1; ecriture <= coupe; ecriture += 1) {
				// Le passage où le morceau part forcément : même sans retard, il a passé le seuil.
				// Avant celui-là, un retard nul suffit à le garder une nuit de plus.
				let nuit = 1;
				while (nuit * MINUTES_PAR_JOUR - ecriture <= seuil) nuit += 1;
				const depart = nuit * MINUTES_PAR_JOUR + retard;
				plusLongue = Math.max(plusLongue, depart - passageAvant);
			}
		}
	}
	return plusLongue;
}

/** `18726` → `13 j 0 h 06`. */
function duree(minutes) {
	const jours = Math.floor(minutes / MINUTES_PAR_JOUR);
	const heures = Math.floor((minutes % MINUTES_PAR_JOUR) / 60);
	return `${jours} j ${heures} h ${String(minutes % 60).padStart(2, '0')}`;
}

/**
 * Les quatre secrets de l'épreuve. Ce sont des chaînes inventées ici, jamais des vraies : elles
 * n'ont besoin que d'être reconnaissables dans un fichier.
 */
const SECRETS = {
	jeton: 'JETON-DE-LIEN-MAGIQUE-4f2a9c',
	session: 'JETON-DE-SESSION-8b71de',
	porteur: 'JETON-PORTEUR-1c0e55',
	chemin: 'JETON-DANS-LE-CHEMIN-3e6a04',
	// Le jeton du Referer est le même que celui de la requête : c'est le cas réel.
	get referer() {
		return this.jeton;
	}
};

/** L'adresse du visiteur, telle qu'un mandataire la transmettrait. */
const IPV4 = '203.0.113.45';
const IPV6 = '2001:db8:abcd:1234::1';
/** Ce qu'elles doivent devenir : /24 et /48. */
const IPV4_TRONQUEE = '203.0.113.0';
const IPV6_TRONQUEE = '2001:db8:abcd::';

const docker = (args, options = {}) =>
	execFileSync('docker', args, { encoding: 'utf8', ...options }).trim();

/**
 * Le corps du bloc de site, entre `<domaine> {` et l'accolade qui le ferme en première colonne,
 * lu **dans le fichier livré** : recopier ici ce qu'on prétend éprouver ne prouverait que la copie.
 * Le fichier est mis en forme comme `caddy fmt` le fait, une tabulation par niveau ; une accolade en
 * première colonne ne peut donc fermer que le bloc du site.
 */
function corpsDuSite(source) {
	const lignes = source.split(/\r?\n/);
	const debut = lignes.indexOf(`${DOMAINE} {`);
	if (debut < 0) throw new Error(`Aucun bloc « ${DOMAINE} { » dans le fichier de site.`);
	const fin = lignes.findIndex((l, i) => i > debut && l === '}');
	if (fin < 0) throw new Error(`Le bloc « ${DOMAINE} » ne se referme pas.`);
	return lignes.slice(debut + 1, fin).join('\n');
}

/** Ce que le bloc doit contenir pour que l'épreuve ait un sens, lu dans le bloc lui-même. */
function lire(corps, motif, absent) {
	const trouve = motif.exec(corps);
	if (!trouve) throw new Error(absent);
	return trouve[1] ?? trouve[0];
}

function nettoyer() {
	// Le faux relais d'abord : il vit dans l'espace réseau du conteneur de Caddy.
	for (const nom of [FAUX_RELAIS, CONTENEUR]) {
		try {
			docker(['rm', '--force', nom], { stdio: 'pipe' });
		} catch {
			/* le conteneur n'existait pas */
		}
	}
}

/** Une attente synchrone, sans dépendance : le script reste linéaire et lisible. */
function patienter(millisecondes) {
	Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, millisecondes);
}

/**
 * Attendre que Caddy écoute, sans dormir à l'aveugle. wget par défaut : curl n'est pas encore
 * installé au premier démarrage. Mais wget échoue sur un `502` : quand l'application est arrêtée,
 * c'est curl qui demande, et n'importe quelle réponse dit que Caddy écoute.
 */
function attendreCaddy(sonde = ['wget', '-q', '-O', '/dev/null']) {
	for (let essai = 0; essai < 50; essai += 1) {
		try {
			docker(['exec', CONTENEUR, ...sonde, 'http://127.0.0.1/'], { stdio: 'pipe' });
			return;
		} catch {
			patienter(100);
		}
	}
	process.stderr.write(docker(['logs', CONTENEUR]) + '\n');
	throw new Error(`Caddy n’a pas répondu dans le conteneur.`);
}

/**
 * Une requête depuis l'intérieur du conteneur, par curl, qui ne demande aucune compression si on ne
 * le lui dit pas. Rend le code, les en-têtes reçus (nom en minuscules, valeurs répétées jointes par
 * une virgule, chaîne vide si absent), et la taille du corps, laissé **tel que reçu** dans un
 * fichier du conteneur : rien n'est décodé en route. Chaque réponse est gardée dans `recues`, pour
 * vérifier à la fin ce qu'aucune ne doit porter.
 */
let requetes = 0;
const recues = [];
function demander(chemin, entetes = []) {
	requetes += 1;
	const recu = `/tmp/recu-${requetes}`;
	const args = ['exec', CONTENEUR, 'curl', '-sS', '-o', recu, '-D', '-'];
	for (const entete of entetes) args.push('-H', entete);
	args.push(`http://127.0.0.1${chemin}`);
	const [premiere, ...suite] = docker(args).split(/\r?\n/);
	const recus = new Map();
	for (const ligne of suite) {
		const separateur = ligne.indexOf(':');
		if (separateur <= 0) continue;
		const nom = ligne.slice(0, separateur).trim().toLowerCase();
		recus.set(nom, [...(recus.get(nom) ?? []), ligne.slice(separateur + 1).trim()]);
	}
	const reponse = {
		chemin,
		statut: Number(/^HTTP\/\S+ (\d{3})/.exec(premiere ?? '')?.[1]),
		entete: (nom) => (recus.get(nom) ?? []).join(', '),
		// curl ne crée pas le fichier quand il n'y a aucun corps, un 304 par exemple.
		octets: Number(
			docker(['exec', CONTENEUR, 'sh', '-c', `stat -c %s ${recu} 2>/dev/null || echo 0`])
		),
		recu
	};
	recues.push(reponse);
	return reponse;
}

/** Les décodeurs, par valeur de `Content-Encoding` ; la chaîne vide veut dire « rien à décoder ». */
const DECODEURS = new Map([
	['zstd', 'zstd -dcq'],
	['gzip', 'gzip -dc'],
	['', 'cat']
]);

/** L'empreinte du corps reçu, décodé selon ce que la réponse annonce : ce qu'un navigateur lirait. */
function empreinteLue(reponse) {
	const codage = reponse.entete('content-encoding');
	const decodeur = DECODEURS.get(codage);
	if (!decodeur) return `codage que ce test ne sait pas lire : ${codage}`;
	return docker(['exec', CONTENEUR, 'sh', '-c', `${decodeur} ${reponse.recu} | sha256sum`]).split(
		' '
	)[0];
}

/** L'empreinte d'un fichier servi par la fausse application, tel qu'elle le garde. */
const empreinteDe = (fichier) => docker(['exec', CONTENEUR, 'sha256sum', fichier]).split(' ')[0];

/** `19242` → `19 242`, sans dépendre de la langue de la machine. */
const octets = (n) => String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ' ');

const racine = execFileSync('git', ['rev-parse', '--show-toplevel'], { encoding: 'utf8' }).trim();
const site = readFileSync(join(racine, 'infra', 'caddy', `${DOMAINE}.caddy`), 'utf8');
const corps = corpsDuSite(site);
lire(corps, /^\tlog \{$/m, `Aucun bloc « log { » dans le bloc de ${DOMAINE}.`);
lire(
	corps,
	/^\tlog_skip\b.*\/healthz/m,
	'Le fichier de site ne garde plus /healthz hors du journal (log_skip).'
);
const journal = lire(corps, /output file (\S+)/, 'Le bloc « log » n’écrit pas dans un fichier.');
const HSTS = lire(
	corps,
	/Strict-Transport-Security "([^"]+)"/,
	'Le bloc ne pose plus Strict-Transport-Security.'
);
const amont = lire(corps, /^\treverse_proxy (\S+)/m, 'Le bloc ne passe plus par reverse_proxy.');
const [, hoteAmont, portAmont] = /^(.+):(\d+)$/.exec(amont) ?? [];
if (!portAmont) throw new Error(`Adresse d'application que ce test ne sait pas lire : ${amont}`);
// Le relais du direct, derrière son propre `handle` (ADR 0059). Le faux relais écoute à l'adresse que
// le bloc désigne, dans l'espace réseau du conteneur de Caddy.
const relaisAmont = lire(
	corps,
	/^\thandle @direct \{\n\t\treverse_proxy (\S+)/m,
	'Le bloc ne passe plus le direct au relais (handle @direct, reverse_proxy).'
);
lire(
	corps,
	/^\t@direct path \/broadcast \/listen\/\*$/m,
	'Le bloc ne désigne plus les deux portes du relais (@direct path /broadcast /listen/*).'
);
/** L'image de Node du `Dockerfile` du relais, par son digest : celle qui fait tourner le faux relais. */
const NODE =
	/^FROM (node@sha256:[0-9a-f]{64})/m.exec(
		readFileSync(join(racine, 'apps', 'live', 'Dockerfile'), 'utf8')
	)?.[1] ??
	(() => {
		throw new Error('Image de Node introuvable dans apps/live/Dockerfile.');
	})();
const FAUX_RELAIS = `${CONTENEUR}-relais`;

// Ce que sert la fausse application. La page : le texte de `/conditions`, mis en mots par le module
// de l'application, dans son gabarit. Les remplacements passent par une fonction, sans quoi un `$`
// du texte serait lu comme un motif de remplacement.
const WIDGET = join(racine, 'packages', 'widget', 'dist', 'jadwal-widget.js');
if (!existsSync(WIDGET)) {
	throw new Error(`Le widget n’est pas construit : lancer « pnpm --filter @jadwal/widget build ».`);
}
const { typographierHtml, versHtml } = await import(
	pathToFileURL(join(racine, 'apps', 'web', 'src', 'lib', 'conditions', 'rendu.js')).href
);
const page = readFileSync(join(racine, 'apps', 'web', 'src', 'app.html'), 'utf8')
	.replace('%lang%', () => 'fr')
	.replace('%dir%', () => 'ltr')
	.replace('%sveltekit.head%', () => '<title>Conditions d’utilisation · jadwal</title>')
	.replace(
		'%sveltekit.body%',
		() =>
			`<main>${typographierHtml(versHtml(readFileSync(join(racine, 'docs', 'CONDITIONS.md'), 'utf8')))}</main>`
	);

/**
 * L'adresse où la fausse application répond les en-têtes que Caddy lui a transmis, une paire
 * `nom=valeur` par en-tête, séparées par des barres verticales.
 */
const ENTETES_RECUS = '/entetes-recus';

// Le Caddy jetable : l'application d'abord, à l'adresse où le bloc l'attend ; puis le site de
// jadwal, **le bloc livré tel quel**, sous une adresse locale en HTTP. L'application pose un cookie
// de session sur toute réponse, répond à `ENTETES_RECUS` les en-têtes qu'elle a reçus, et répond
// « ok » à ce qu'elle ne sert pas. Elle sert la page sans
// `Vary`, comme SvelteKit, le widget avec le type et le `Vary` que l'application pose, et `/_app/`
// depuis une version compressée à côté du fichier, comme adapter-node. `file_server` pose de
// lui-même `Vary: Accept-Encoding` sur tout ce qu'il sert (relevé avec Caddy 2.11.4) : il est retiré
// de la page et remplacé sur le widget, sans quoi le `Vary` vérifié plus bas ne viendrait pas du bloc.
// Le second Caddyfile est le même sans l'application : Caddy y répond lui-même, par un `502`.
// L'administration de Caddy écoute dans le conteneur, et nulle part ailleurs : l'épreuve recharge la
// configuration, liaison du direct ouverte, comme un rechargement fait pour un autre site de l'hôte.
const OPTIONS = `{
	auto_https off
	admin localhost:2019
}
`;
const APPLICATION = `:${portAmont} {
	bind ${hoteAmont}
	header Set-Cookie "better-auth.session_token=${SECRETS.session}; Path=/; HttpOnly"
	root * /srv/app

	handle /conditions {
		rewrite * /conditions.html
		header -Vary
		file_server
	}
	handle /widget/* {
		header Content-Type "text/javascript; charset=utf-8"
		header >Vary accept-encoding
		file_server
	}
	handle /_app/* {
		file_server {
			precompressed gzip
		}
	}
	handle ${ENTETES_RECUS} {
		respond "X-Forwarded-For={http.request.header.X-Forwarded-For}|X-Forwarded-Proto={http.request.header.X-Forwarded-Proto}|X-Forwarded-Host={http.request.header.X-Forwarded-Host}|Via={http.request.header.Via}"
	}
	handle {
		respond "ok"
	}
}
`;
const JADWAL = `:80 {
${corps}
}
`;

const dossier = mkdtempSync(join(tmpdir(), 'jadwal-journal-'));
const chemin = join(dossier, 'Caddyfile');
writeFileSync(chemin, `${OPTIONS}\n${APPLICATION}\n${JADWAL}`);
const sansApplication = join(dossier, 'Caddyfile-sans-application');
writeFileSync(sansApplication, `${OPTIONS}\n${JADWAL}`);
const DEJA_COMPRESSE = '/_app/immutable/chunks/deja-compresse.js';
mkdirSync(join(dossier, 'app', 'widget'), { recursive: true });
mkdirSync(join(dossier, 'app', '_app', 'immutable', 'chunks'), { recursive: true });
writeFileSync(join(dossier, 'app', 'conditions.html'), page);
writeFileSync(join(dossier, 'app', 'widget', 'jadwal-widget.js'), readFileSync(WIDGET));
writeFileSync(join(dossier, 'app', ...DEJA_COMPRESSE.split('/')), readFileSync(WIDGET));

let echecs = [];
let verifications = 0;
let brut;

try {
	nettoyer();
	process.stdout.write(
		`Caddy ${IMAGE}, conteneur jetable, avec le bloc de site de ${DOMAINE} devant une fausse ` +
			`application sur ${amont}.\n\n`
	);

	// `docker create` puis `docker cp` plutôt qu'un montage : un montage Windows donne le bit
	// d'exécution à tout et des droits que Caddy refuse, et le contournement coûte plus cher que la
	// copie.
	docker([
		'create',
		'--name',
		CONTENEUR,
		IMAGE,
		'caddy',
		'run',
		'--adapter',
		'caddyfile',
		'--config',
		'/etc/caddy/Caddyfile'
	]);
	docker(['cp', chemin, `${CONTENEUR}:/etc/caddy/Caddyfile`]);
	docker(['cp', join(dossier, 'app'), `${CONTENEUR}:/srv/app`]);
	docker(['start', CONTENEUR]);

	attendreCaddy();

	// Les outils de l'épreuve. L'image de Caddy est une Alpine : curl pour lire les en-têtes et
	// garder le corps tel que reçu, zstd pour le décoder ; bash et les outils GNU pour les scripts,
	// écrits pour un serveur Debian.
	docker(
		[
			'exec',
			CONTENEUR,
			'apk',
			'add',
			'--no-cache',
			'bash',
			'coreutils',
			'findutils',
			'grep',
			'curl',
			'zstd'
		],
		{ stdio: 'pipe' }
	);
	// La version compressée que l'application garde à côté du fichier, comme adapter-node.
	docker([
		'exec',
		CONTENEUR,
		'sh',
		'-c',
		`gzip -9 -c /srv/app${DEJA_COMPRESSE} > /srv/app${DEJA_COMPRESSE}.gz`
	]);

	// La requête porteuse de secrets. `--header` de busybox wget, une fois par en-tête.
	const url = `http://127.0.0.1/api/auth/magic-link/verify?token=${SECRETS.jeton}&callbackURL=/organisations`;
	docker([
		'exec',
		CONTENEUR,
		'wget',
		'-q',
		'-O',
		'/dev/null',
		'--header',
		`Cookie: better-auth.session_token=${SECRETS.session}`,
		'--header',
		`Authorization: Bearer ${SECRETS.porteur}`,
		'--header',
		`Referer: https://${DOMAINE}/api/auth/magic-link/verify?token=${SECRETS.referer}`,
		'--header',
		`X-Forwarded-For: ${IPV4}, ${IPV6}`,
		url
	]);

	// La seconde forme : le jeton **dans le chemin**. Better Auth monte `/reset-password/<jeton>`
	// quelle que soit la configuration, et un filtre de requête ne le verrait pas passer.
	docker([
		'exec',
		CONTENEUR,
		'wget',
		'-q',
		'-O',
		'/dev/null',
		`http://127.0.0.1/api/auth/reset-password/${SECRETS.chemin}`
	]);

	// La sonde. On lit sa **réponse** : sans cela, un `/healthz` absent du journal parce que la
	// requête n'est jamais partie passerait pour un filtre qui marche.
	const reponseSonde = docker([
		'exec',
		CONTENEUR,
		'wget',
		'-q',
		'-O',
		'-',
		'http://127.0.0.1/healthz'
	]);

	brut = docker(['exec', CONTENEUR, 'cat', journal]);
	const lignes = brut
		.split('\n')
		.filter((l) => l.trim().length > 0)
		.map((l) => JSON.parse(l));
	const ligne = lignes.find((l) => String(l.request?.uri ?? '').includes('magic-link/verify'));
	if (!ligne) {
		throw new Error(
			`Aucune ligne de journal pour la requête envoyée. ${lignes.length} ligne(s) lue(s).`
		);
	}

	process.stdout.write('La ligne écrite par Caddy :\n\n');
	process.stdout.write(JSON.stringify(ligne, null, 1) + '\n\n');

	const verifier = (nom, condition) => {
		verifications += 1;
		if (!condition) echecs.push(nom);
	};

	for (const [quoi, valeur] of Object.entries({
		'le jeton du lien magique': SECRETS.jeton,
		'le jeton de session': SECRETS.session,
		'le jeton porteur': SECRETS.porteur,
		'le jeton porté par le chemin': SECRETS.chemin
	})) {
		verifier(`${quoi} est absent du fichier`, !brut.includes(valeur));
	}

	const parChemin = lignes.find((l) => String(l.request?.uri ?? '').includes('/reset-password/'));
	verifier(
		`la requête au jeton dans le chemin est bien journalisée`,
		parChemin !== undefined && String(parChemin.request.uri).includes('REDACTED')
	);

	verifier(
		`l’adresse du visiteur est tronquée (remote_ip)`,
		typeof ligne.request?.remote_ip === 'string' && /\.0$|::$/.test(ligne.request.remote_ip)
	);

	const xff = String(ligne.request?.headers?.['X-Forwarded-For'] ?? '');
	verifier(`X-Forwarded-For ne porte plus l’adresse IPv4 entière`, !xff.includes(IPV4));
	verifier(`X-Forwarded-For ne porte plus l’adresse IPv6 entière`, !xff.includes(IPV6));
	verifier(`X-Forwarded-For porte l’IPv4 tronquée en /24`, xff.includes(IPV4_TRONQUEE));
	verifier(`X-Forwarded-For porte l’IPv6 tronquée en /48`, xff.includes(IPV6_TRONQUEE));

	verifier(
		`le chemin demandé est toujours journalisé`,
		String(ligne.request?.uri ?? '').includes('/api/auth/magic-link/verify')
	);
	verifier(`le code de réponse est toujours journalisé`, typeof ligne.status === 'number');

	verifier(`la sonde est bien servie : /healthz répond`, reponseSonde === 'ok');
	verifier(
		`et elle ne va pas au journal : aucune ligne pour /healthz`,
		!lignes.some((l) => String(l.request?.uri ?? '') === '/healthz')
	);

	// ---------------------------------------------------------------------------------------------
	// Le direct (ADR 0059). Un faux relais écoute à l'adresse que le bloc désigne, dans l'espace réseau
	// du conteneur de Caddy ; un client ouvre deux liaisons à travers le bloc. Le poste, sur
	// `/broadcast`, envoie son jeton dans le premier message, comme le vrai poste ; un client fautif,
	// sur `/listen/…`, met un jeton dans l'adresse. Pendant que la première est ouverte, Caddy est
	// rechargé : elle doit passer encore (`stream_close_delay`). Puis le journal est relu.
	// ---------------------------------------------------------------------------------------------
	process.stdout.write('Le direct : une liaison à travers le bloc, vers un faux relais\n\n');
	docker([
		'run',
		'--detach',
		'--name',
		FAUX_RELAIS,
		'--network',
		`container:${CONTENEUR}`,
		'--mount',
		`type=bind,source=${join(racine, 'scripts', 'faux-relais.mjs')},target=/faux-relais.mjs,readonly`,
		NODE,
		'node',
		'/faux-relais.mjs',
		'serveur',
		relaisAmont
	]);
	for (let essai = 0; essai < 50; essai += 1) {
		if (docker(['logs', FAUX_RELAIS]).includes('le faux relais écoute')) break;
		patienter(100);
	}
	const ORIGINE_DU_SITE = `https://${DOMAINE}`;
	const JETON_DU_POSTE = 'JETON-DU-POSTE-DIFFUSER-7d3b91';
	const JETON_DANS_L_ADRESSE = 'JETON-DU-DIRECT-DANS-L-ADRESSE-52c0e8';
	const ouverture = JSON.stringify({ type: 'open', token: JETON_DU_POSTE, languages: ['fr'] });

	/** Le client du faux relais, dans le même conteneur. La pause laisse le temps de recharger. */
	const client = (adresse, message, pause, pendant) =>
		new Promise((resolue) => {
			const processus = spawn(
				'docker',
				[
					'exec',
					FAUX_RELAIS,
					'node',
					'/faux-relais.mjs',
					'client',
					`ws://127.0.0.1${adresse}`,
					ORIGINE_DU_SITE,
					message,
					String(pause)
				],
				{ stdio: ['ignore', 'pipe', 'pipe'] }
			);
			let sortie = '';
			processus.stdout.on('data', (morceau) => {
				sortie += morceau;
				if (pendant && sortie.includes('premier écho\n')) {
					pendant();
					pendant = null;
				}
			});
			processus.stderr.on('data', (morceau) => (sortie += morceau));
			processus.on('close', () => {
				const derniere = sortie.trim().split('\n').pop() ?? '';
				try {
					resolue(JSON.parse(derniere));
				} catch {
					resolue({ ouverte: false, echos: [], fermeeAvantLaFin: true, brut: sortie });
				}
			});
		});

	let recharge = null;
	const poste = await client('/broadcast', ouverture, 3000, () => {
		recharge = spawnSync(
			'docker',
			[
				'exec',
				CONTENEUR,
				'caddy',
				'reload',
				'--force',
				'--adapter',
				'caddyfile',
				'--config',
				'/etc/caddy/Caddyfile',
				'--address',
				'localhost:2019'
			],
			{ encoding: 'utf8' }
		);
	});
	const fautif = await client(`/listen/epreuve/fr?token=${JETON_DANS_L_ADRESSE}`, 'bonjour', 0);
	const [premier] = poste.echos;
	process.stdout.write(
		`  le poste : liaison ${poste.ouverte ? 'ouverte' : 'refusée'}, ${poste.echos.length} écho(s)` +
			`${poste.fermeeAvantLaFin ? ', fermée avant la fin' : ''} ; Caddy rechargé : ` +
			`${recharge?.status === 0 ? 'oui' : `non (${(recharge?.stderr ?? 'pas lancé').trim().split('\n').pop()})`}\n\n`
	);
	verifier(
		`la liaison du poste passe le bloc jusqu’au relais`,
		poste.ouverte && premier?.adresse === '/broadcast'
	);
	verifier(
		`le premier message, jeton compris, arrive au relais tel quel`,
		premier?.message === ouverture
	);
	verifier(`le relais reçoit l’origine du navigateur`, premier?.origine === ORIGINE_DU_SITE);
	verifier(`Caddy a été rechargé, liaison ouverte`, recharge?.status === 0);
	verifier(
		`la liaison passe encore après le rechargement (stream_close_delay)`,
		!poste.fermeeAvantLaFin && poste.echos[1]?.message === 'second'
	);
	verifier(
		`une liaison d’écoute passe le bloc jusqu’au relais`,
		fautif.ouverte && String(fautif.echos[0]?.adresse ?? '').startsWith('/listen/epreuve/fr')
	);

	// Caddy écrit la ligne d'une liaison quand elle se ferme : les deux le sont.
	patienter(500);
	const brutDuDirect = docker(['exec', CONTENEUR, 'cat', journal]);
	const lignesDuDirect = brutDuDirect
		.split('\n')
		.filter((l) => l.trim().length > 0)
		.map((l) => JSON.parse(l));
	const ligneDuPoste = lignesDuDirect.find((l) => l.request?.uri === '/broadcast');
	const ligneFautive = lignesDuDirect.find((l) =>
		String(l.request?.uri ?? '').startsWith('/listen/epreuve/fr')
	);
	verifier(
		`la liaison du poste est journalisée, en 101`,
		ligneDuPoste !== undefined && ligneDuPoste.status === 101
	);
	verifier(`le jeton du poste est absent du fichier`, !brutDuDirect.includes(JETON_DU_POSTE));
	verifier(
		`un jeton dans l’adresse d’une liaison y est masqué`,
		ligneFautive !== undefined &&
			String(ligneFautive.request.uri).includes('token=REDACTED') &&
			!brutDuDirect.includes(JETON_DANS_L_ADRESSE)
	);
	docker(['rm', '--force', FAUX_RELAIS], { stdio: 'pipe' });

	// ---------------------------------------------------------------------------------------------
	// Ce que l'application reçoit, et ce que `caddy validate` dit du bloc. Le commentaire du bloc
	// décrit les en-têtes que Caddy transmet ; ils sont relus ici, tels que la fausse application les
	// a reçus, et non recopiés de la documentation de Caddy.
	// ---------------------------------------------------------------------------------------------
	process.stdout.write(
		'Ce que l’application reçoit de Caddy, et ce que caddy validate en dit :\n\n'
	);

	docker(['cp', sansApplication, `${CONTENEUR}:/tmp/bloc-seul`]);
	const validation = spawnSync(
		'docker',
		[
			'exec',
			CONTENEUR,
			'caddy',
			'validate',
			'--adapter',
			'caddyfile',
			'--config',
			'/tmp/bloc-seul'
		],
		{ encoding: 'utf8' }
	);
	const avertissements = `${validation.stdout}\n${validation.stderr}`
		.split('\n')
		.filter((ligneLue) => /"level":"warn"/.test(ligneLue))
		.map((ligneLue) => /"msg":"([^"]*)"/.exec(ligneLue)?.[1] ?? ligneLue);
	for (const avertissement of avertissements)
		process.stdout.write(`  avertit : ${avertissement}\n`);
	verifier(`caddy validate accepte le bloc`, validation.status === 0);
	verifier(
		avertissements.length === 0
			? `caddy validate ne signale rien sur le bloc`
			: `caddy validate ne signale rien sur le bloc : ${avertissements.length} avertissement(s)`,
		avertissements.length === 0
	);

	const recus = new Map(
		docker(['exec', CONTENEUR, 'cat', demander(ENTETES_RECUS).recu])
			.split('|')
			.map((paire) => [paire.slice(0, paire.indexOf('=')), paire.slice(paire.indexOf('=') + 1)])
	);
	for (const [nom, valeur] of recus)
		process.stdout.write(`  reçu : ${nom}: ${valeur || '(absent)'}\n`);
	process.stdout.write('\n');
	verifier(
		`l’application reçoit X-Forwarded-For, l’adresse de qui s’est connecté à Caddy`,
		recus.get('X-Forwarded-For') === '127.0.0.1'
	);
	verifier(
		`l’application reçoit X-Forwarded-Proto et X-Forwarded-Host sans que le bloc les pose`,
		recus.get('X-Forwarded-Proto') === 'http' && recus.get('X-Forwarded-Host') === '127.0.0.1'
	);
	verifier(
		`l’application reçoit Via: 1.1 Caddy, que Caddy ajoute depuis 2.10.0`,
		recus.get('Via') === '1.1 Caddy'
	);

	// ---------------------------------------------------------------------------------------------
	// La compression, jouée par le bloc livré devant la fausse application. Ce que Caddy envoie est
	// gardé tel que reçu, décodé selon ce que la réponse annonce, et comparé à l'original.
	// ---------------------------------------------------------------------------------------------
	process.stdout.write('La compression, mesurée sur ce que Caddy a vraiment envoyé :\n\n');

	// Ce qu'envoie un navigateur d'aujourd'hui : gzip et zstd au même poids, avec brotli, que Caddy
	// n'a pas. Le bloc doit lui préférer gzip (étape 18, retour H3).
	const NAVIGATEUR = 'Accept-Encoding: gzip, deflate, br, zstd';
	const GZIP_SEUL = 'Accept-Encoding: gzip';
	const ZSTD_SEUL = 'Accept-Encoding: zstd';
	const servis = [
		{ quoi: 'la page HTML', chemin: '/conditions', fichier: '/srv/app/conditions.html' },
		{
			quoi: 'le widget',
			chemin: '/widget/jadwal-widget.js',
			fichier: '/srv/app/widget/jadwal-widget.js'
		}
	];
	const mesures = [];
	for (const { quoi, chemin, fichier } of servis) {
		const original = empreinteDe(fichier);
		const enNavigateur = demander(chemin, [NAVIGATEUR]);
		const enGzip = demander(chemin, [GZIP_SEUL]);
		const enZstd = demander(chemin, [ZSTD_SEUL]);
		const sans = demander(chemin);
		mesures.push({ quoi: `${quoi}, ${chemin}`, sans, enGzip, enZstd, enNavigateur });

		verifier(
			`${quoi} : gzip pour un navigateur, qui accepte aussi zstd au même poids`,
			enNavigateur.entete('content-encoding') === 'gzip'
		);
		verifier(
			`${quoi} : gzip pour un client qui n’accepte que gzip`,
			enGzip.entete('content-encoding') === 'gzip'
		);
		verifier(
			`${quoi} : zstd pour un client qui n’accepte que zstd`,
			enZstd.entete('content-encoding') === 'zstd'
		);
		verifier(
			`${quoi} : aucune compression pour un client qui n’en demande aucune`,
			sans.entete('content-encoding') === ''
		);
		for (const [comment, reponse] of [
			['par un navigateur', enNavigateur],
			['en gzip', enGzip],
			['en zstd', enZstd],
			['sans compression', sans]
		]) {
			verifier(
				`${quoi} : reçu ${comment}, puis décodé, le corps est l’original à l’octet près`,
				reponse.statut === 200 && empreinteLue(reponse) === original
			);
		}
		for (const [comment, reponse] of [
			['par un navigateur', enNavigateur],
			['en gzip', enGzip],
			['en zstd', enZstd]
		]) {
			const vary = reponse
				.entete('vary')
				.split(',')
				.filter((valeur) => valeur.trim().toLowerCase() === 'accept-encoding');
			verifier(`${quoi} : reçu ${comment}, Vary dit Accept-Encoding, une fois`, vary.length === 1);
		}
		for (const [comment, reponse] of [
			['compressée', enNavigateur],
			['non compressée', sans]
		]) {
			verifier(
				`${quoi} : réponse ${comment}, Strict-Transport-Security vaut « ${HSTS} »`,
				reponse.entete('strict-transport-security') === HSTS
			);
			verifier(
				`${quoi} : réponse ${comment}, aucun en-tête Server`,
				reponse.entete('server') === ''
			);
			verifier(`${quoi} : réponse ${comment}, aucun en-tête Via`, reponse.entete('via') === '');
		}
	}

	// L'ETag d'une représentation compressée ne peut pas être celle du fichier brut (RFC 9110,
	// 8.8.3.3), et un navigateur qui revalide avec elle doit encore obtenir un 304 : Caddy retire
	// son ajout de `If-None-Match` avant de passer la requête à l'application.
	const widget = mesures[1];
	verifier(
		`le widget reçu par un navigateur porte une ETag à lui, terminée par -gzip, distincte de ` +
			`celle du fichier brut`,
		widget.sans.entete('etag') !== '' &&
			widget.enNavigateur.entete('etag').endsWith('-gzip"') &&
			widget.enNavigateur.entete('etag') !== widget.sans.entete('etag')
	);
	const revalidation = demander('/widget/jadwal-widget.js', [
		NAVIGATEUR,
		`If-None-Match: ${widget.enNavigateur.entete('etag')}`
	]);
	verifier(
		`revalidé avec cette ETag, le widget rend 304, sans corps`,
		revalidation.statut === 304 && revalidation.octets === 0
	);

	// L'ordre des formats ne fait que départager deux poids égaux : un client qui préfère zstd par
	// son poids (`q`) le reçoit.
	const prefereZstd = demander('/widget/jadwal-widget.js', ['Accept-Encoding: zstd, gzip;q=0.5']);
	verifier(
		`un client qui préfère zstd par son poids le reçoit`,
		prefereZstd.entete('content-encoding') === 'zstd'
	);

	// Sous 512 octets, compresser coûte plus que ça ne rapporte : Caddy laisse passer.
	const courte = demander('/', [NAVIGATEUR]);
	verifier(
		`une réponse de deux octets n’est pas compressée`,
		courte.statut === 200 && courte.entete('content-encoding') === '' && courte.octets === 2
	);

	// Un fichier que l'application sert déjà compressé passe tel quel, sans une seconde couche. Et
	// un client qui ne demande rien le reçoit en clair : le transport de `reverse_proxy` demande gzip
	// à l'application de lui-même, puis décode.
	const dejaOriginal = empreinteDe(`/srv/app${DEJA_COMPRESSE}`);
	const deja = demander(DEJA_COMPRESSE, ['Accept-Encoding: zstd, gzip']);
	verifier(
		`un fichier déjà compressé par l’application passe tel quel : gzip, sans zstd par-dessus`,
		deja.entete('content-encoding') === 'gzip' && empreinteLue(deja) === dejaOriginal
	);
	const dejaSans = demander(DEJA_COMPRESSE);
	verifier(
		`et un client qui ne demande rien le reçoit en clair, à l’octet près`,
		dejaSans.entete('content-encoding') === '' && empreinteLue(dejaSans) === dejaOriginal
	);

	// Depuis Caddy 2.10.0, `reverse_proxy` ajoute `Via: 1.1 Caddy` à chaque réponse de l'application,
	// `304` compris.
	// Le bloc le retire (étape 18, retour H4) : aucune des réponses reçues plus haut ne le porte.
	// Toutes viennent de l'application ; la réponse que Caddy sert lui-même est vérifiée à la fin.
	const avecVia = recues.filter((reponse) => reponse.entete('via') !== '');
	verifier(
		avecVia.length === 0
			? `aucune des ${recues.length} réponses de l’application ne porte d’en-tête Via`
			: `aucune réponse de l’application ne porte d’en-tête Via : ${avecVia.length} sur ` +
					`${recues.length} en portent un (« ${avecVia[0].entete('via')} »), sur ` +
					[...new Set(avecVia.map((reponse) => reponse.chemin))].join(', '),
		avecVia.length === 0
	);

	const taille = (reponse, reference) =>
		reponse.entete('content-encoding') === ''
			? 'non compressé'
			: `${octets(reponse.octets)} (-${Math.round((1 - reponse.octets / reference) * 100)} %)`;
	process.stdout.write(
		`  ${''.padEnd(38)}${'brut'.padStart(10)}${'gzip'.padStart(18)}${'zstd'.padStart(18)}\n`
	);
	for (const { quoi, sans, enGzip, enZstd } of mesures) {
		process.stdout.write(
			`  ${quoi.padEnd(38)}${octets(sans.octets).padStart(10)}` +
				`${taille(enGzip, sans.octets).padStart(18)}${taille(enZstd, sans.octets).padStart(18)}\n`
		);
	}
	process.stdout.write('\n');

	// Les trois écarts d'`encode` que le commentaire du bloc décrit, relevés à chaque passage et sur
	// chaque version, affichés et non vérifiés : aucune ligne du bloc ne les corrige, et son
	// commentaire dit pourquoi ils sont acceptables. Une plage demandée par un client qui n'accepte
	// que zstd, un `HEAD` en gzip, et le `304` de la revalidation plus haut (étape 19 : le commentaire
	// les disait relevés en 2.8.0, une version que le rôle refuse désormais).
	const plage = demander(DEJA_COMPRESSE, [ZSTD_SEUL, 'Range: bytes=0-4095']);
	const tete = docker([
		'exec',
		CONTENEUR,
		'curl',
		'-sS',
		'-I',
		'-H',
		GZIP_SEUL,
		'http://127.0.0.1/widget/jadwal-widget.js'
	]);
	const enTete = (nom) =>
		new RegExp(`^${nom}:[ \\t]*(\\S.*?)\\s*$`, 'im').exec(tete)?.[1] ?? 'absent';
	process.stdout.write(
		`  Les écarts d’encode, relevés :\n` +
			`  une plage de 4 096 octets en zstd seul : ${plage.statut}, Content-Encoding : ` +
			`${plage.entete('content-encoding') || 'aucun'}, Content-Range : ` +
			`${plage.entete('content-range') || 'absent'}, corps de ${octets(plage.octets)} octets ;\n` +
			`  un HEAD en gzip : Content-Encoding : ${enTete('content-encoding')}, Content-Length : ` +
			`${enTete('content-length')} ;\n` +
			`  le 304 de la revalidation : ETag ${revalidation.entete('etag') || 'absente'}, pour ` +
			`${widget.enNavigateur.entete('etag')} envoyée.\n\n`
	);

	// ---------------------------------------------------------------------------------------------
	// La seconde moitié : la coupe quotidienne, jouée par **le vrai script**, pendant que Caddy tient
	// le fichier ouvert. C'est le seul moment où l'on peut savoir ce qu'il advient de sa position
	// d'écriture, et c'est ce qui a disqualifié `logrotate --copytruncate` (ADR 0039).
	// ---------------------------------------------------------------------------------------------
	process.stdout.write('La coupe quotidienne, jouée par jadwal-journal-caddy.sh :\n\n');

	docker([
		'exec',
		CONTENEUR,
		'mkdir',
		'-p',
		'/opt/jadwal/scripts',
		'/etc/jadwal',
		'/var/lib/jadwal'
	]);
	for (const script of ['jadwal-commun.sh', 'jadwal-journal-caddy.sh']) {
		docker(['cp', join(racine, 'infra', 'scripts', script), `${CONTENEUR}:/opt/jadwal/scripts/`]);
	}
	docker(['exec', CONTENEUR, 'chmod', '0755', '/opt/jadwal/scripts/jadwal-journal-caddy.sh']);
	// Le fichier d'environnement du serveur, réduit à la seule clé que la tâche y lit. Aucun secret.
	docker([
		'exec',
		CONTENEUR,
		'sh',
		'-c',
		`printf 'JADWAL_JOURNAL_CADDY=%s\\n' '${journal}' > /etc/jadwal/jadwal.env`
	]);
	// Une archive d'il y a vingt jours, pour voir la rétention mordre.
	const vieille = `${journal}.2026-09-01T000000Z`;
	docker([
		'exec',
		CONTENEUR,
		'sh',
		'-c',
		`echo vieux > ${vieille} && touch -d '20 days ago' ${vieille}`
	]);

	// Relu maintenant : les requêtes de la compression y ont ajouté leurs lignes.
	const lignesAvant = docker(['exec', CONTENEUR, 'cat', journal])
		.split('\n')
		.filter((l) => l.trim().length > 0).length;
	const coupe = docker(['exec', CONTENEUR, '/opt/jadwal/scripts/jadwal-journal-caddy.sh']);
	process.stdout.write(coupe + '\n\n');

	docker(['exec', CONTENEUR, 'wget', '-q', '-O', '/dev/null', 'http://127.0.0.1/apres-la-coupe']);
	const apres = docker(['exec', CONTENEUR, 'cat', journal]);
	const utiles = apres.split('\n').filter((l) => l.trim().length > 0);

	verifier(`après la coupe, aucun octet nul dans le journal`, !apres.includes('\u0000'));
	verifier(
		`après la coupe, le journal ne porte plus que ce qui a suivi`,
		utiles.length === 1 && utiles[0].includes('/apres-la-coupe')
	);
	verifier(
		`après la coupe, ce qui reste est toujours du JSON par ligne`,
		utiles.every((l) => {
			try {
				JSON.parse(l);
				return true;
			} catch {
				return false;
			}
		})
	);

	const archives = docker([
		'exec',
		CONTENEUR,
		'sh',
		'-c',
		`ls -1 ${journal}.*Z 2>/dev/null || true`
	])
		.split('\n')
		.filter((l) => l.trim().length > 0);
	verifier(`la coupe a laissé une archive datée, et une seule`, archives.length === 1);
	verifier(`l’archive de vingt jours a été effacée`, !archives.includes(vieille));

	if (archives.length === 1) {
		const archive = docker(['exec', CONTENEUR, 'cat', archives[0]]);
		const gardees = archive.split('\n').filter((l) => l.trim().length > 0);
		verifier(
			`l’archive porte les ${lignesAvant} lignes du journal, sans ligne vide`,
			gardees.length === lignesAvant
		);
		verifier(
			`l’archive ne porte toujours aucun secret`,
			!Object.values(SECRETS).some((valeur) => archive.includes(valeur))
		);
	}

	// ---------------------------------------------------------------------------------------------
	// La borne des quatorze jours (`docs/CONDITIONS.md`). D'abord le calcul des pires cas, à partir
	// de la minuterie livrée ; puis la coupe, jouée une seconde fois sur des morceaux datés juste
	// avant et juste après la limite, et sur un morceau que Caddy a vraiment roulé.
	// ---------------------------------------------------------------------------------------------
	process.stdout.write('La borne des quatorze jours :\n\n');

	const retard = retardDeLaMinuterie(
		readFileSync(join(racine, 'infra', 'systemd', 'jadwal-journal-caddy.timer'), 'utf8')
	);
	const plusLongue = pireDesCas(retard, SEUIL);
	process.stdout.write(
		`  Seuil d'effacement : ${SEUIL} minutes (${duree(SEUIL)}). Retard d'un passage sur son ` +
			`heure : ${retard} minutes au plus.\n` +
			`  Au pire, la plus vieille ligne d'un morceau vit ${duree(plusLongue)}.\n\n`
	);
	verifier(
		`au pire des retards de la minuterie, aucune ligne ne vit plus de ${JOURS} jours`,
		plusLongue <= JOURS * MINUTES_PAR_JOUR
	);

	// Un vrai roulement de Caddy. La coupe écrase au lieu de vider : le fichier courant garde sa
	// taille, atteint `roll_size` un jour ou l'autre, et Caddy le roule. On l'y amène d'un coup en
	// ajoutant des lignes vides, puis en redémarrant Caddy, qui reprend la taille du fichier à
	// l'ouverture et roule à la première écriture.
	const dossierJournal = journal.slice(0, journal.lastIndexOf('/'));
	const nomJournal = journal.slice(journal.lastIndexOf('/') + 1);
	const prefixe = nomJournal.includes('.')
		? nomJournal.slice(0, nomJournal.lastIndexOf('.'))
		: nomJournal;
	docker([
		'exec',
		CONTENEUR,
		'sh',
		'-c',
		`head -c 11534336 /dev/zero | tr '\\0' '\\n' >> ${journal}`
	]);
	docker(['restart', CONTENEUR]);
	attendreCaddy();
	let roules = [];
	for (let essai = 0; essai < 50; essai += 1) {
		roules = docker([
			'exec',
			CONTENEUR,
			'sh',
			'-c',
			`ls -1 ${dossierJournal}/${prefixe}-* 2>/dev/null || true`
		])
			.split('\n')
			.filter((l) => l.trim().length > 0);
		if (roules.some((nom) => nom.endsWith('.gz'))) break;
		patienter(100);
	}
	const roule = roules.find((nom) => nom.endsWith('.gz')) ?? roules[0];
	verifier(`Caddy a roulé le journal : ${roule ?? 'aucun morceau roulé'}`, roule !== undefined);
	process.stdout.write(`  Morceau roulé par Caddy : ${roule ?? '(aucun)'}\n\n`);

	// Les morceaux, datés par rapport à l'horloge du conteneur, celle que `find` lira.
	const maintenant = Number(docker(['exec', CONTENEUR, 'date', '+%s']));
	const iso = (age) => new Date((maintenant - age * 60) * 1000).toISOString();
	const nomDeCoupe = (age) =>
		`${journal}.${iso(age).slice(0, 10)}T${iso(age).slice(11, 19).replaceAll(':', '')}Z`;
	const nomDeCaddy = (dossier, debut, age) =>
		`${dossier}/${debut}-${iso(age).slice(0, 10)}T${iso(age).slice(11, 19).replaceAll(':', '-')}.000-size.log.gz`;

	const cas = [
		{
			// Coupée il y a onze nuits, et aussi vieille que les retards le permettent : elle
			// porte encore des lignes de moins de treize jours, qui peuvent rester une nuit de plus.
			quoi: `une archive coupée il y a onze nuits, au plus vieux`,
			chemin: nomDeCoupe(11 * MINUTES_PAR_JOUR + retard + 1),
			age: 11 * MINUTES_PAR_JOUR + retard + 1,
			part: false
		},
		{
			quoi: `une archive juste avant le seuil`,
			chemin: nomDeCoupe(SEUIL - 5),
			age: SEUIL - 5,
			part: false
		},
		{
			quoi: `une archive juste après le seuil`,
			chemin: nomDeCoupe(SEUIL + 5),
			age: SEUIL + 5,
			part: true
		},
		{
			// Coupée il y a douze nuits, et aussi jeune que les retards le permettent. Sa plus
			// vieille ligne a déjà presque treize jours : gardée cette nuit, l'archive partirait la
			// suivante, et cette ligne pourrait alors avoir vécu quatorze jours et quelques minutes.
			quoi: `une archive coupée il y a douze nuits, au plus jeune`,
			chemin: nomDeCoupe(12 * MINUTES_PAR_JOUR - retard - 1),
			age: 12 * MINUTES_PAR_JOUR - retard - 1,
			part: true
		},
		{
			quoi: `le morceau roulé par Caddy, juste après le seuil`,
			chemin: roule ?? `${dossierJournal}/${prefixe}-introuvable`,
			age: SEUIL + 5,
			part: true
		},
		{
			quoi: `un morceau roulé par Caddy, juste avant le seuil`,
			chemin: nomDeCaddy(dossierJournal, prefixe, SEUIL - 5),
			age: SEUIL - 5,
			part: false,
			copie: roule
		},
		{
			// Le serveur peut porter d'autres sites, dont le journal serait rangé au même endroit.
			quoi: `l'archive d'un autre site, de trente jours`,
			chemin: `${dossierJournal}/autre-site.log.2026-08-01T002000Z`,
			age: 30 * MINUTES_PAR_JOUR,
			part: false
		},
		{
			quoi: `un morceau roulé du journal d'un autre site, de trente jours`,
			chemin: nomDeCaddy(dossierJournal, 'autre-site', 30 * MINUTES_PAR_JOUR),
			age: 30 * MINUTES_PAR_JOUR,
			part: false
		}
	];

	for (const { chemin, age, copie } of cas) {
		const creer = copie ? `cp '${copie}' '${chemin}'` : `echo borne > '${chemin}'`;
		docker([
			'exec',
			CONTENEUR,
			'sh',
			'-c',
			`{ [ -e '${chemin}' ] || ${creer}; } && touch -d @${maintenant - age * 60} '${chemin}'`
		]);
	}

	const secondeCoupe = docker(['exec', CONTENEUR, '/opt/jadwal/scripts/jadwal-journal-caddy.sh']);
	process.stdout.write(secondeCoupe + '\n\n');

	const restants = docker(['exec', CONTENEUR, 'ls', '-1', dossierJournal])
		.split('\n')
		.filter((l) => l.trim().length > 0)
		.map((nom) => `${dossierJournal}/${nom}`);
	for (const { quoi, chemin, age, part } of cas) {
		const reste = restants.includes(chemin);
		verifier(`${quoi} (${duree(age)}) ${part ? 'part' : 'reste'}`, part ? !reste : reste);
	}

	// ---------------------------------------------------------------------------------------------
	// L'application arrêtée. Caddy repart avec le seul bloc de jadwal : plus rien n'écoute à
	// l'adresse de l'application, et c'est Caddy qui répond, par un `502`. C'est la seule réponse
	// de l'épreuve qu'il écrit lui-même : `reverse_proxy` n'y ajoute pas `Via`, faute de réponse de
	// l'application, et la directive `header` du bloc ne s'y applique pas (voir son commentaire).
	// ---------------------------------------------------------------------------------------------
	process.stdout.write('L’application arrêtée, ce que Caddy répond lui-même :\n\n');
	docker(['cp', sansApplication, `${CONTENEUR}:/etc/caddy/Caddyfile`]);
	docker(['restart', CONTENEUR]);
	attendreCaddy(['curl', '-sS', '-o', '/dev/null']);
	const panne = demander('/', [NAVIGATEUR]);
	process.stdout.write(
		`  ${panne.statut}, Server : ${panne.entete('server') || 'absent'}, ` +
			`Strict-Transport-Security : ${panne.entete('strict-transport-security') || 'absent'}, ` +
			`Via : ${panne.entete('via') || 'absent'}.\n\n`
	);
	verifier(`l’application arrêtée, Caddy répond lui-même : 502`, panne.statut === 502);
	verifier(`ce 502 ne porte aucun en-tête Via`, panne.entete('via') === '');
} finally {
	nettoyer();
	rmSync(dossier, { recursive: true, force: true });
}

if (echecs.length > 0) {
	process.stderr.write(`\nCe qui a échoué :\n`);
	for (const echec of echecs) process.stderr.write(`  - ${echec}\n`);
	process.stderr.write(
		`\nLe bloc de site ne tient pas ce qu’il promet. Corriger infra/caddy/${DOMAINE}.caddy, ou\n` +
			`infra/scripts/jadwal-journal-caddy.sh pour la durée du journal, puis relancer.\n`
	);
	process.exitCode = 1;
} else {
	process.stdout.write(
		`Les ${verifications} vérifications passent : aucun secret dans le fichier, adresses tronquées, chemin gardé, ` +
			`aucune ligne gardée plus de ${JOURS} jours, les pages compressées sans rien perdre, gzip ` +
			`pour un navigateur, et aucun en-tête Via, ni sur les réponses de l’application, ni sur ` +
			`le 502 que Caddy sert quand elle est arrêtée.\n`
	);
}
