#!/usr/bin/env node
/**
 * Éprouve l'**image du relais du direct** : ce qu'elle contient, et qu'elle sert, lancée par le
 * service `live` du fichier Compose de production (ADR 0059).
 *
 *     pnpm relais:test
 *
 * ## Pourquoi ce test existe
 *
 * Le relais a sa propre image (`apps/live/Dockerfile`), et elle doit tenir ce que tient celle du
 * serveur web : aucun outil de construction, un avis des licences qui couvre ce qu'elle porte, un
 * utilisateur sans droits, un système de fichiers qui ne s'écrit pas. Et le service `live` du
 * fichier Compose doit la faire tourner : éteint sans réglage, sain avec, son compteur du mois sur
 * un volume qui survit à une relance. Rien de cela ne se voit à la relecture du `Dockerfile` ou du
 * fichier Compose : un compteur écrit dans un dossier que le volume ne couvre pas fait refuser le
 * démarrage, et seule une image lancée pour de vrai le dit.
 *
 * ## Ce qu'il joue
 *
 * Le contenu de l'image : le magasin ne porte que `ws`, à la version de `apps/live/package.json` ;
 * aucune carte de sources ; `/app` ne porte que ce qui sert ; l'avis des licences recopie celle de
 * `ws` ; l'étiquette de licence ; l'utilisateur `node`. Puis l'image seule, sans volume : en lecture
 * seule, le compteur ne s'écrit pas, et le relais **refuse** de démarrer plutôt que de compter en
 * mémoire.
 *
 * Puis le service `live` **du fichier Compose de production**, lu tel quel. Une surcharge d'essai ne
 * change que ce qui désigne la machine : le chemin du fichier d'environnement et les noms du réseau
 * et des volumes. Le port est celui de `JADWAL_DIRECT_PORT`, comme sur un serveur, à une valeur
 * libre demandée au système. Le durcissement, la publication sur la boucle locale, la sonde, le
 * volume du compteur et le profil restent ceux du fichier livré :
 *
 * - sans le profil `direct`, le service n'existe pas ;
 * - sans `JADWAL_LIVE_TRANSLATOR`, il s'arrête en le disant ;
 * - avec, la sonde de Compose le dit sain ;
 * - un poste ouvre un direct (jeton signé par `apps/live/src/token.ts`), une personne écoute en
 *   français et reçoit des paquets codés de 2 404 octets ;
 * - une liaison venue d'une autre origine est refusée ;
 * - le compteur est écrit sur le volume, et relu tel quel après une relance du conteneur ;
 * - le système de fichiers du conteneur ne s'écrit pas ;
 * - un arrêt de Compose (signal) le fait sortir en 0, et il le note.
 *
 * ## Ce qu'il lui faut
 *
 * Docker et Compose 2.24.4 ou plus (pour `!override`). Rien d'autre : aucun secret, aucun port
 * fixe. `JADWAL_RELAIS_IMAGE` nomme une image déjà construite, que l'épreuve prend sans la
 * reconstruire et laisse en place (c'est ce que fait la CI) ; sinon elle la construit, et la retire.
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { createServer } from 'node:net';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import {
	construireImageDuRelais,
	DOSSIER_DU_COMPTEUR,
	PORT_DANS_LE_CONTENEUR,
	racine
} from './relais-en-marche.mjs';

const marque = randomUUID().slice(0, 8);
const IMAGE = process.env['JADWAL_RELAIS_IMAGE'] || `jadwal-relais-epreuve:${marque}`;
const CONSTRUITE_ICI = !process.env['JADWAL_RELAIS_IMAGE'];
const PROJET = `jadwal-epreuve-relais-${marque}`;
const COMPOSE = join(racine, 'infra', 'compose', 'docker-compose.yml');
const dossier = mkdtempSync(join(tmpdir(), 'jadwal-relais-'));

/** Un secret d'essai, écrit en mots : sans valeur hors de cette épreuve. */
const SECRET = 'secret-du-relais-pour-l-epreuve-de-son-image';
const ORIGINE = 'https://jadwal.example.test';
const ORGANISATION = 'epreuve-du-relais';
const LANGUES = ['fr', 'de'];
/** 200 ms de PCM 16 bits, mono, 24 kHz : ce que le poste envoie (ADR 0055). */
const MORCEAU_PCM = (24_000 * 2) / 5;
/** Ce que le relais en rend, codé (ADR 0057) : un demi-octet par échantillon, et quatre d'en-tête. */
const MORCEAU_CODE = MORCEAU_PCM / 4 + 4;

const { signToken } = await import(
	pathToFileURL(join(racine, 'apps', 'live', 'src', 'token.ts')).href
);

const echecs = [];
let verifications = 0;
function verifier(quoi, condition, detail = '') {
	verifications += 1;
	if (!condition) echecs.push(detail ? `${quoi} : ${detail}` : quoi);
	process.stdout.write(`  ${condition ? 'ok  ' : 'NON '} ${quoi}${detail ? ` (${detail})` : ''}\n`);
}

const docker = (args, options = {}) =>
	execFileSync('docker', args, { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024, ...options });

/** Une commande Docker dont l'échec est une réponse : rend le code et les deux sorties. */
const essayer = (args, options = {}) => {
	const passage = spawnSync('docker', args, { encoding: 'utf8', timeout: 120_000, ...options });
	return {
		code: passage.status,
		sortie: `${passage.stdout ?? ''}${passage.stderr ?? ''}`
	};
};

const envDeCompose = join(dossier, 'compose.env');
const envDuRelais = join(dossier, 'live.env');
const surcharge = join(dossier, 'epreuve.yml');
const compose = (args, options) =>
	essayer(
		[
			'compose',
			'--project-name',
			PROJET,
			'--file',
			COMPOSE,
			'--file',
			surcharge,
			'--env-file',
			envDeCompose,
			...args
		],
		options
	);

function nettoyer() {
	compose(['--profile', 'direct', 'down', '--volumes', '--remove-orphans']);
	if (CONSTRUITE_ICI) spawnSync('docker', ['image', 'rm', '-f', IMAGE], { stdio: 'ignore' });
	rmSync(dossier, { recursive: true, force: true });
}
process.on('exit', nettoyer);
process.on('SIGINT', () => process.exit(130));

const attendre = (millisecondes) => new Promise((resolve) => setTimeout(resolve, millisecondes));

// ---------------------------------------------------------------------------------------------

if (CONSTRUITE_ICI) {
	process.stdout.write(`\nConstruction de l'image du relais\n`);
	const construction = construireImageDuRelais(IMAGE);
	if (construction.status !== 0) {
		process.stderr.write(construction.stderr?.slice(-4000) ?? '');
		process.stderr.write('\nL’image du relais ne se construit pas. Rien d’autre n’a été tenté.\n');
		process.exit(1);
	}
} else {
	process.stdout.write(`\nL'image du relais : ${IMAGE}, déjà construite\n`);
}

process.stdout.write(`\nCe que l'image contient\n`);
const dans = (commande) =>
	docker(['run', '--rm', '--entrypoint', 'sh', IMAGE, '-c', commande])
		.split('\n')
		.map((ligne) => ligne.trim())
		.filter(Boolean);

const versionDeWs = JSON.parse(readFileSync(join(racine, 'apps', 'live', 'package.json'), 'utf8'))
	.dependencies.ws;
// Le magasin de pnpm porte un dossier par paquet (`nom@version`), plus son propre `node_modules`
// et son fichier de verrou : seuls les premiers sont des paquets.
const magasin = dans('ls /app/node_modules/.pnpm').filter((entree) => /.@\d/.test(entree));
verifier(
	`le magasin ne porte que ws ${versionDeWs}`,
	magasin.length === 1 && magasin[0] === `ws@${versionDeWs}`,
	magasin.join(', ')
);

const cartes = dans('find /app -type f -name "*.map"');
verifier('aucune carte de sources', cartes.length === 0, cartes.slice(0, 2).join(', '));

// Ce que `pnpm deploy` recopie du paquet et qui ne sert pas à l'exécution est retiré par le
// `Dockerfile` : sources, tests, configurations de TypeScript et de Vitest.
const ATTENDUS = ['LICENCES-TIERCES.md', 'LICENSE', 'dist', 'etat', 'node_modules', 'package.json'];
const app = dans('ls -A /app').sort();
verifier(
	'/app ne porte que ce qui sert',
	app.join(',') === ATTENDUS.join(','),
	app.filter((entree) => !ATTENDUS.includes(entree)).join(', ') ||
		ATTENDUS.filter((entree) => !app.includes(entree)).join(', ')
);
const tests = dans('find /app/dist -name "*.test.js"');
verifier('aucun test dans dist', tests.length === 0, tests.slice(0, 2).join(', '));

const avis = docker(['run', '--rm', '--entrypoint', 'cat', IMAGE, '/app/LICENCES-TIERCES.md']);
const sectionWs = avis.split(/^## /m).find((section) => section.startsWith(`ws ${versionDeWs}`));
verifier(
	'l’avis des licences tierces recopie celle de ws',
	sectionWs !== undefined &&
		sectionWs.includes('Licence déclarée : **MIT**') &&
		sectionWs.includes('Copyright (c) 2011 Einar Otto Stangvik') &&
		sectionWs.includes('Permission is hereby granted'),
	sectionWs ? `${sectionWs.trim().split('\n').length} lignes` : 'section absente'
);
verifier(
	'l’avis compte un seul composant tiers',
	avis.includes('**1 composants tiers.**'),
	avis.match(/\*\*\d+ composants tiers\.\*\*/)?.[0] ?? 'compte absent'
);

const inspecter = (format) => docker(['image', 'inspect', '--format', format, IMAGE]).trim();
verifier(
	'l’étiquette de licence dit « MIT »',
	inspecter('{{index .Config.Labels "org.opencontainers.image.licenses"}}') === 'MIT'
);
verifier('l’image tourne en node', inspecter('{{.Config.User}}') === 'node');
const proprietaire = dans(`stat -c %U ${DOSSIER_DU_COMPTEUR}`)[0];
verifier(
	`le dossier du compteur, ${DOSSIER_DU_COMPTEUR}, est à node`,
	proprietaire === 'node',
	proprietaire
);

process.stdout.write(`\nL'image seule, en lecture seule, sans volume\n`);
const sansVolume = essayer([
	'run',
	'--rm',
	'--read-only',
	'--env',
	'JADWAL_LIVE_TRANSLATOR=simulated',
	'--env',
	`JADWAL_LIVE_SECRET=${SECRET}`,
	'--env',
	`JADWAL_LIVE_ORIGIN=${ORIGINE}`,
	IMAGE
]);
verifier(
	'le compteur ne s’écrit pas, et le relais refuse de démarrer',
	sansVolume.code === 1 && sansVolume.sortie.includes("ne s'écrit pas"),
	`code ${sansVolume.code} : ${sansVolume.sortie.trim().split('\n').pop()}`
);

// ---------------------------------------------------------------------------------------------

process.stdout.write(`\nLe service live du fichier Compose de production\n`);

// Le port publié : celui que le fichier livré publie, sur la boucle locale, à la valeur que le
// playbook donnerait, ici un port libre demandé au système. La publication est celle du fichier,
// pas d'une surcharge : c'est elle que l'épreuve doit voir.
const portLibre = await new Promise((resolve, reject) => {
	const sonde = createServer();
	sonde.on('error', reject);
	sonde.listen(0, '127.0.0.1', () => {
		const { port } = sonde.address();
		sonde.close(() => resolve(port));
	});
});

// Ce que le playbook écrit sur un serveur, avec des valeurs d'essai. `JADWAL_IMAGE` n'est jamais
// tirée : seul `live` est lancé, mais Compose interpole tout le fichier.
const ecrireEnvDeCompose = (profil) =>
	writeFileSync(
		envDeCompose,
		[
			`JADWAL_IMAGE=jadwal-epreuve-jamais-tiree@sha256:${'0'.repeat(64)}`,
			`JADWAL_LIVE_IMAGE=${IMAGE}`,
			`JADWAL_DIRECT_PORT=${portLibre}`,
			...(profil ? ['COMPOSE_PROFILES=direct'] : []),
			''
		].join('\n')
	);
const ecrireEnvDuRelais = (traducteur) =>
	writeFileSync(
		envDuRelais,
		[
			`JADWAL_LIVE_TRANSLATOR=${traducteur}`,
			`JADWAL_LIVE_SECRET=${SECRET}`,
			`JADWAL_LIVE_ORIGIN=${ORIGINE}`,
			`JADWAL_LIVE_LANGUAGES=${LANGUES.join(',')}`,
			''
		].join('\n')
	);
// La surcharge d'essai : ce qui désigne la machine, rien d'autre.
writeFileSync(
	surcharge,
	[
		'services:',
		'  live:',
		'    env_file: !override',
		`      - path: ${JSON.stringify(envDuRelais)}`,
		'        format: raw',
		'networks:',
		'  jadwal:',
		`    name: ${PROJET}`,
		'  direct:',
		`    name: ${PROJET}-direct`,
		'volumes:',
		'  pgdata:',
		`    name: ${PROJET}-pgdata`,
		'  direct:',
		`    name: ${PROJET}-direct`,
		''
	].join('\n')
);
ecrireEnvDuRelais('simulated');

ecrireEnvDeCompose(false);
const sansProfil = compose(['config', '--services']);
verifier(
	'sans le profil direct, le service live n’existe pas',
	sansProfil.code === 0 && !sansProfil.sortie.split('\n').includes('live'),
	sansProfil.code === 0 ? sansProfil.sortie.trim().split('\n').join(', ') : sansProfil.sortie
);

ecrireEnvDeCompose(true);
const avecProfil = compose(['config', '--services']);
verifier(
	'avec lui, il existe',
	avecProfil.code === 0 && avecProfil.sortie.split('\n').includes('live'),
	avecProfil.sortie.trim().split('\n').join(', ')
);

ecrireEnvDuRelais('');
const eteint = compose(['run', '--rm', '--no-deps', '-T', 'live']);
verifier(
	'sans JADWAL_LIVE_TRANSLATOR, il s’arrête en le disant',
	eteint.code === 1 && eteint.sortie.includes('le direct est éteint'),
	`code ${eteint.code} : ${eteint.sortie.trim().split('\n').pop()}`
);

ecrireEnvDuRelais('simulated');
const lance = compose(['up', '--detach', '--no-deps', 'live']);
verifier('avec, il démarre', lance.code === 0, lance.code === 0 ? '' : lance.sortie.trim());

const conteneur = compose(['ps', '--all', '--quiet', 'live']).sortie.trim();
/** L'état de la sonde de Compose, et le code de sortie. */
const etat = () =>
	essayer([
		'inspect',
		'--format',
		'{{.State.Status}} {{.State.Health.Status}} {{.State.ExitCode}}',
		conteneur
	]).sortie.trim();
async function attendreSain() {
	for (let essai = 0; essai < 90; essai += 1) {
		if (etat().startsWith('running healthy')) return true;
		await attendre(1000);
	}
	return false;
}
verifier('la sonde de Compose le dit sain', await attendreSain(), etat());

const publie = compose(['port', 'live', String(PORT_DANS_LE_CONTENEUR)]).sortie.trim();
const port = Number(publie.split(':').pop());
verifier(
	'il ne publie son port que sur la boucle locale',
	publie === `127.0.0.1:${portLibre}`,
	publie
);
const relais = `ws://127.0.0.1:${port}`;

/** Une liaison, et ce qui y arrive. */
function liaison(chemin, entetes) {
	const socket = new WebSocket(`${relais}${chemin}`, entetes ? { headers: entetes } : undefined);
	socket.binaryType = 'arraybuffer';
	const recu = { messages: [], trames: [], ouverte: false, fermee: false, socket };
	socket.onopen = () => (recu.ouverte = true);
	socket.onclose = () => (recu.fermee = true);
	socket.onerror = () => undefined;
	socket.onmessage = (evenement) => {
		if (typeof evenement.data === 'string') recu.messages.push(JSON.parse(evenement.data));
		else recu.trames.push(evenement.data.byteLength);
	};
	return recu;
}
async function jusqua(condition, delai = 10_000) {
	const fin = Date.now() + delai;
	while (!condition()) {
		if (Date.now() > fin) return false;
		await attendre(25);
	}
	return true;
}

process.stdout.write(`\nUn direct, par le port publié\n`);
const auditeur = liaison(`/listen/${ORGANISATION}/fr`);
await jusqua(() => auditeur.messages.length > 0);
const poste = liaison('/broadcast');
await jusqua(() => poste.ouverte);
const jeton = signToken(SECRET, {
	organization: ORGANISATION,
	expiresAt: Date.now() + 60_000,
	languages: LANGUES
});
poste.socket.send(JSON.stringify({ type: 'open', token: jeton, languages: LANGUES }));
const ouvert = await jusqua(() => poste.messages.some((message) => message.type === 'opened'));
verifier('le poste ouvre le direct avec son jeton', ouvert, JSON.stringify(poste.messages[0]));

// Une seconde de son, au rythme du temps réel : un relais refuse plus de son que le temps écoulé.
for (let morceau = 0; morceau < 5; morceau += 1) {
	poste.socket.send(new Uint8Array(MORCEAU_PCM));
	await attendre(200);
}
await jusqua(() => auditeur.trames.length >= 5, 5000);
verifier(
	`la personne qui écoute reçoit des paquets codés de ${MORCEAU_CODE} octets`,
	auditeur.trames.length >= 5 && auditeur.trames.every((taille) => taille === MORCEAU_CODE),
	`${auditeur.trames.length} paquets : ${[...new Set(auditeur.trames)].join(', ')} octets`
);
poste.socket.send(JSON.stringify({ type: 'close' }));
const fini = await jusqua(() => poste.messages.some((message) => message.type === 'closed'));
verifier('le direct se ferme à la demande', fini);
auditeur.socket.close();

const ailleurs = liaison(`/listen/${ORGANISATION}/fr`, { origin: 'https://ailleurs.example' });
await jusqua(() => ailleurs.fermee, 5000);
verifier(
	'une liaison venue d’une autre origine est refusée',
	ailleurs.fermee && !ailleurs.ouverte,
	ailleurs.ouverte ? 'ouverte' : ''
);

process.stdout.write(`\nLe compteur, sur son volume\n`);
const lireCompteur = () =>
	compose(['exec', '-T', 'live', 'cat', `${DOSSIER_DU_COMPTEUR}/compteur.json`]).sortie.trim();
const avant = lireCompteur();
let compte;
try {
	compte = JSON.parse(avant);
} catch {
	compte = null;
}
verifier(
	'le direct est compté : deux langues, une seconde chacune au moins',
	compte !== null && compte.seconds >= 2,
	avant
);
const ecriture = compose(['exec', '-T', 'live', 'sh', '-c', 'touch /app/essai']);
verifier(
	'le système de fichiers du conteneur ne s’écrit pas',
	ecriture.code !== 0 && /Read-only file system/i.test(ecriture.sortie),
	ecriture.sortie.trim()
);
const relance = compose(['restart', 'live']);
verifier('le conteneur se relance', relance.code === 0, relance.sortie.trim().split('\n').pop());
verifier('et redevient sain', await attendreSain(), etat());
const apres = lireCompteur();
verifier(
	'le compteur est relu tel quel après la relance',
	apres === avant,
	`${avant} puis ${apres}`
);

process.stdout.write(`\nL'arrêt\n`);
compose(['stop', 'live']);
const arrete = etat();
const journal = compose(['logs', '--no-log-prefix', 'live']).sortie;
verifier(
	'un arrêt par signal le fait sortir en 0, et il le note',
	arrete.startsWith('exited') && arrete.endsWith(' 0'),
	`${arrete}, ${journal.includes('"event":"stopped"') ? 'noté' : 'pas noté'}`
);
verifier('le journal note l’arrêt', journal.includes('"event":"stopped"'));
verifier(
	'le journal ne recopie ni le jeton, ni le secret',
	!journal.includes(jeton) && !journal.includes(SECRET)
);

if (echecs.length > 0) {
	process.stdout.write(`\nLe journal du relais :\n`);
	for (const ligne of journal.trim().split('\n').slice(-20))
		process.stdout.write(`      ${ligne}\n`);
	process.stderr.write(`\nCe qui a échoué :\n`);
	for (const echec of echecs) process.stderr.write(`  - ${echec}\n`);
	process.exitCode = 1;
} else {
	process.stdout.write(
		`\nLes ${verifications} vérifications passent : l'image du relais ne porte que ws, et le ` +
			`service live du fichier Compose la fait tourner.\n`
	);
}
