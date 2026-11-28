#!/usr/bin/env node
/**
 * L'épreuve de charge du relais du direct (étape 25, ADR 0059), avec le traducteur simulé.
 *
 *     node infra/charge/direct.mjs [--auditeurs 100,300,1000] [--duree 600] [--sortie <fichier>]
 *
 * **Ne tourne jamais contre une instance en service.** Elle lève tout elle-même, dans Docker, et
 * retire tout en partant : un réseau à elle, le relais dans son image (`apps/live/Dockerfile`, durci
 * comme le service `live` du fichier Compose), et les auditeurs dans un second conteneur, sur le même
 * réseau. Les auditeurs ne passent donc pas par le transfert de ports du poste, qui coûte plus cher
 * que le relais sous Windows et fausserait la mesure.
 *
 * Pour chaque nombre d'auditeurs, répartis sur les sept langues : ils se branchent, un poste ouvre
 * un direct (jeton signé par `apps/live/src/token.ts`) et envoie du son au rythme du temps réel, par
 * morceaux de 200 ms, pendant la durée donnée (dix minutes par défaut), puis le ferme. Ce qui est
 * mesuré :
 *
 * - **chez le relais**, par `docker stats` toutes les dix secondes : la mémoire, le processeur (cent
 *   pour cent, c'est un cœur entier : le relais est un seul processus), et les octets sortants, dont
 *   on tire le débit pendant le direct ;
 * - **chez les auditeurs** : les paquets reçus contre les morceaux envoyés (les pertes : le relais
 *   saute des morceaux pour un appareil qui a plus de trois secondes de retard), et le **retard
 *   ajouté**, de l'envoi d'un morceau par le poste à sa réception par chaque auditeur. Poste et
 *   auditeurs sont dans le même programme, sur la même horloge. Le retard compte le relais, le réseau
 *   de Docker et la boucle des auditeurs eux-mêmes : c'est un plafond du retard du relais, pas sa
 *   mesure exacte.
 *
 * Les mesures sont propres au poste qui les fait : elles vont dans un rapport, pas dans le dépôt.
 * `--sortie` écrit le relevé complet en JSON.
 *
 * `JADWAL_CHARGE_RELAIS_IMAGE` nomme une image du relais déjà construite ; sinon elle est construite,
 * et retirée à la fin. Il faut Docker, et rien d'autre.
 */
import { spawn, spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const LANGUES = ['fr', 'de', 'it', 'en', 'sq', 'bs', 'tr'];
const ORGANISATION = 'charge';
/** 200 ms de PCM 16 bits, mono, 24 kHz : ce que le poste envoie (ADR 0055). */
const MORCEAU_MS = 200;
const MORCEAU_PCM = (24_000 * 2 * MORCEAU_MS) / 1000;
/** Ce que le relais rend par morceau et par auditeur (ADR 0057). */
const MORCEAU_CODE = MORCEAU_PCM / 4 + 4;

function option(nom, defaut) {
	const position = process.argv.indexOf(`--${nom}`);
	return position >= 0 ? process.argv[position + 1] : defaut;
}

// ---------------------------------------------------------------------------------------------
// Les auditeurs et le poste, dans leur conteneur
// ---------------------------------------------------------------------------------------------

/** Une ligne JSON sur la sortie : c'est ainsi que le conteneur parle à celui qui le lance. */
const dire = (objet) => process.stdout.write(`${JSON.stringify(objet)}\n`);
const attendre = (millisecondes) => new Promise((resolue) => setTimeout(resolue, millisecondes));

async function auditeurs() {
	const relais = option('relais');
	const combien = Number(option('auditeurs'));
	const duree = Number(option('duree'));
	const secret = process.env['JADWAL_CHARGE_SECRET'];
	const { signToken } = await import(pathToFileURL(option('jeton')).href);

	for (let essai = 0; ; essai += 1) {
		try {
			if ((await fetch(`${relais.replace('ws://', 'http://')}/healthz`)).ok) break;
		} catch {
			// pas encore à l'écoute
		}
		if (essai > 100) throw new Error('le relais ne répond pas');
		await attendre(200);
	}

	const morceaux = Math.round((duree * 1000) / MORCEAU_MS);
	/** L'instant d'envoi de chaque morceau, sur l'horloge de ce programme. */
	const envois = new Float64Array(morceaux).fill(Number.NaN);
	/** Le retard, milliseconde par milliseconde jusqu'à dix secondes ; au-delà, la dernière case. */
	const retards = new Uint32Array(10_001);
	let mauvaiseTaille = 0;
	let horsDuDirect = 0;

	const ecoutes = [];
	const brancher = (index) =>
		new Promise((resolue) => {
			const langue = LANGUES[index % LANGUES.length];
			const socket = new WebSocket(`${relais}/listen/${ORGANISATION}/${langue}`);
			socket.binaryType = 'arraybuffer';
			const ecoute = { langue, recus: 0, fermee: false, refus: null, socket };
			socket.onmessage = (evenement) => {
				if (typeof evenement.data === 'string') {
					const message = JSON.parse(evenement.data);
					if (message.type === 'refused') ecoute.refus = message.reason;
					resolue();
					return;
				}
				const maintenant = performance.now();
				if (evenement.data.byteLength !== MORCEAU_CODE) mauvaiseTaille += 1;
				const envoi = envois[ecoute.recus];
				ecoute.recus += 1;
				if (Number.isNaN(envoi)) {
					horsDuDirect += 1;
					return;
				}
				retards[Math.min(10_000, Math.max(0, Math.round(maintenant - envoi)))] += 1;
			};
			socket.onclose = () => {
				ecoute.fermee = true;
				resolue();
			};
			socket.onerror = () => undefined;
			ecoutes.push(ecoute);
		});

	// Par paquets de cinquante : mille poignées de main d'un coup mesureraient autre chose.
	for (let debut = 0; debut < combien; debut += 50) {
		await Promise.all(
			Array.from({ length: Math.min(50, combien - debut) }, (_, i) => brancher(debut + i))
		);
	}
	const branches = ecoutes.filter((ecoute) => !ecoute.fermee && ecoute.refus === null).length;
	dire({ etape: 'branches', branches, refus: combien - branches });

	const poste = new WebSocket(`${relais}/broadcast`);
	const duPoste = [];
	poste.onmessage = (evenement) => duPoste.push(JSON.parse(String(evenement.data)));
	await new Promise((resolue) => (poste.onopen = resolue));
	poste.send(
		JSON.stringify({
			type: 'open',
			token: signToken(secret, {
				organization: ORGANISATION,
				expiresAt: Date.now() + 60_000,
				languages: LANGUES
			}),
			languages: LANGUES
		})
	);
	while (!duPoste.some((message) => message.type === 'opened')) {
		if (duPoste.some((message) => message.type === 'closed')) throw new Error('direct refusé');
		await attendre(10);
	}
	dire({ etape: 'direct ouvert' });

	// Un son pur, le même morceau chaque fois : le traducteur simulé le rend tel quel.
	const pcm = Buffer.alloc(MORCEAU_PCM);
	for (let i = 0; i < MORCEAU_PCM / 2; i += 1) {
		pcm.writeInt16LE(Math.round(8000 * Math.sin((2 * Math.PI * 440 * i) / 24_000)), i * 2);
	}
	const depart = performance.now();
	let enRetard = 0;
	for (let morceau = 0; morceau < morceaux; morceau += 1) {
		const echeance = depart + morceau * MORCEAU_MS;
		const reste = echeance - performance.now();
		if (reste > 0) await attendre(reste);
		else if (reste < -MORCEAU_MS) enRetard += 1;
		envois[morceau] = performance.now();
		poste.send(pcm);
		if (morceau % 300 === 299)
			dire({ etape: 'en cours', secondes: ((morceau + 1) * MORCEAU_MS) / 1000 });
	}
	// Trois secondes pour que le dernier morceau arrive partout.
	await attendre(3000);
	dire({ etape: 'direct fini' });
	poste.send(JSON.stringify({ type: 'close' }));
	await attendre(1000);
	for (const ecoute of ecoutes) ecoute.socket.close();
	poste.close();

	const vivants = ecoutes.filter((ecoute) => ecoute.refus === null);
	const pertes = vivants.map((ecoute) => Math.max(0, morceaux - ecoute.recus));
	const total = retards.reduce((somme, n) => somme + n, 0);
	const centile = (part) => {
		let cumul = 0;
		for (let ms = 0; ms < retards.length; ms += 1) {
			cumul += retards[ms];
			if (cumul >= total * part) return ms;
		}
		return retards.length - 1;
	};
	let pire = 0;
	for (let ms = retards.length - 1; ms >= 0; ms -= 1) {
		if (retards[ms] > 0) {
			pire = ms;
			break;
		}
	}
	dire({
		etape: 'resultat',
		auditeurs: combien,
		branches,
		refus: Object.fromEntries(
			[...new Set(ecoutes.map((ecoute) => ecoute.refus).filter(Boolean))].map((raison) => [
				raison,
				ecoutes.filter((ecoute) => ecoute.refus === raison).length
			])
		),
		coupees: vivants.filter((ecoute) => ecoute.fermee && ecoute.recus < morceaux).length,
		morceaux,
		envoisEnRetard: enRetard,
		paquetsRecus: total + horsDuDirect,
		paquetsAttendus: morceaux * vivants.length,
		pertes: pertes.reduce((somme, n) => somme + n, 0),
		auditeursAvecPertes: pertes.filter((n) => n > 0).length,
		mauvaiseTaille,
		retardMs: { p50: centile(0.5), p95: centile(0.95), p99: centile(0.99), pire },
		dernierEtat: duPoste.filter((message) => message.type === 'status').pop() ?? null
	});
}

// ---------------------------------------------------------------------------------------------
// Celui qui lance tout, sur le poste
// ---------------------------------------------------------------------------------------------

/** `12.3MB`, `45.6MiB`, `789kB` → octets. Docker écrit le réseau en décimal, la mémoire en binaire. */
function octets(texte) {
	const trouve = /^([\d.]+)\s*([kKMGT]?i?B)$/.exec(texte.trim());
	if (!trouve) return Number.NaN;
	const unites = {
		B: 1,
		kB: 1e3,
		KB: 1e3,
		KiB: 1024,
		MB: 1e6,
		MiB: 1024 ** 2,
		GB: 1e9,
		GiB: 1024 ** 3,
		TB: 1e12,
		TiB: 1024 ** 4
	};
	return Number(trouve[1]) * (unites[trouve[2]] ?? Number.NaN);
}

async function orchestrer() {
	const ici = dirname(fileURLToPath(import.meta.url));
	const racine = resolve(ici, '..', '..');
	const { argumentsDuRelais, construireImageDuRelais, PORT_DANS_LE_CONTENEUR } = await import(
		pathToFileURL(join(racine, 'scripts', 'relais-en-marche.mjs')).href
	);
	const NODE = /^FROM (node@sha256:[0-9a-f]{64})/m.exec(
		readFileSync(join(racine, 'apps', 'live', 'Dockerfile'), 'utf8')
	)?.[1];
	const nombres = option('auditeurs', '100,300,1000').split(',').map(Number);
	const duree = Number(option('duree', '600'));
	const sortie = option('sortie');
	const marque = randomUUID().slice(0, 8);
	const image = process.env['JADWAL_CHARGE_RELAIS_IMAGE'] || `jadwal-relais-charge:${marque}`;
	const reseau = `jadwal-charge-${marque}`;
	const relais = `jadwal-charge-relais-${marque}`;
	const client = `jadwal-charge-auditeurs-${marque}`;
	/** Un secret d'essai, écrit en mots : sans valeur hors de cette épreuve. */
	const secret = 'secret-de-l-epreuve-de-charge-du-relais';

	const nettoyer = () => {
		for (const nom of [client, relais]) spawnSync('docker', ['rm', '-f', nom], { stdio: 'ignore' });
		spawnSync('docker', ['network', 'rm', reseau], { stdio: 'ignore' });
	};
	process.on('exit', () => {
		nettoyer();
		if (!process.env['JADWAL_CHARGE_RELAIS_IMAGE']) {
			spawnSync('docker', ['image', 'rm', '-f', image], { stdio: 'ignore' });
		}
	});
	process.on('SIGINT', () => process.exit(130));

	if (!process.env['JADWAL_CHARGE_RELAIS_IMAGE']) {
		process.stdout.write('Construction de l’image du relais…\n');
		const construction = construireImageDuRelais(image);
		if (construction.status !== 0) {
			process.stderr.write(construction.stderr.slice(-4000));
			process.exit(1);
		}
	}
	const docker = (args) => spawnSync('docker', args, { encoding: 'utf8' });
	const versionDocker = docker([
		'version',
		'--format',
		'{{.Server.Version}} {{.Server.Os}}/{{.Server.Arch}}'
	]).stdout.trim();
	const info = docker(['info', '--format', '{{.NCPU}} {{.MemTotal}}']).stdout.trim().split(' ');
	process.stdout.write(
		`Docker ${versionDocker}, ${info[0]} processeurs, ${(Number(info[1]) / 1024 ** 3).toFixed(1)} Gio ` +
			`pour les conteneurs. ${duree} s par mesure.\n`
	);

	const releves = [];
	for (const combien of nombres) {
		nettoyer();
		docker(['network', 'create', reseau]);
		const journal = [];
		const processusDuRelais = spawn(
			'docker',
			argumentsDuRelais({
				image,
				nom: relais,
				reseau,
				environnement: {
					JADWAL_LIVE_TRANSLATOR: 'simulated',
					JADWAL_LIVE_SECRET: secret,
					JADWAL_LIVE_ORIGIN: 'https://jadwal.example.test',
					JADWAL_LIVE_LANGUAGES: LANGUES.join(','),
					// Aucun plafond ne doit couper la mesure : c'est elle qui dira où les poser.
					JADWAL_LIVE_MAX_LISTENERS: '100000',
					JADWAL_LIVE_MAX_MINUTES: '720',
					JADWAL_LIVE_MONTHLY_MINUTES: '1000000'
				}
			}),
			{ stdio: ['ignore', 'pipe', 'pipe'] }
		);
		processusDuRelais.stdout.on('data', (morceau) => journal.push(String(morceau)));
		processusDuRelais.stderr.on('data', (morceau) => journal.push(String(morceau)));

		const echantillons = [];
		let phase = 'branchement';
		let resultat = null;
		const stats = setInterval(() => {
			const lu = docker(['stats', '--no-stream', '--format', '{{json .}}', relais]).stdout.trim();
			if (!lu) return;
			const s = JSON.parse(lu);
			const [, sortant] = s.NetIO.split('/');
			echantillons.push({
				phase,
				instant: Date.now(),
				processeur: Number.parseFloat(s.CPUPerc),
				memoire: octets(s.MemUsage.split('/')[0]),
				sortant: octets(sortant)
			});
		}, 10_000);

		await new Promise((resolue) => {
			const auditeursLances = spawn(
				'docker',
				[
					'run',
					'--rm',
					'--name',
					client,
					'--network',
					reseau,
					'--env',
					`JADWAL_CHARGE_SECRET=${secret}`,
					'--mount',
					`type=bind,source=${join(ici, 'direct.mjs')},target=/charge/direct.mjs,readonly`,
					'--mount',
					`type=bind,source=${join(racine, 'apps', 'live', 'src', 'token.ts')},target=/charge/token.ts,readonly`,
					NODE,
					'node',
					'/charge/direct.mjs',
					'--role',
					'auditeurs',
					'--relais',
					`ws://${relais}:${PORT_DANS_LE_CONTENEUR}`,
					'--auditeurs',
					String(combien),
					'--duree',
					String(duree),
					'--jeton',
					'/charge/token.ts'
				],
				{ stdio: ['ignore', 'pipe', 'pipe'] }
			);
			let reste = '';
			auditeursLances.stdout.on('data', (morceau) => {
				reste += morceau;
				const lignes = reste.split('\n');
				reste = lignes.pop() ?? '';
				for (const ligne of lignes) {
					let message;
					try {
						message = JSON.parse(ligne);
					} catch {
						continue;
					}
					if (message.etape === 'direct ouvert') phase = 'direct';
					if (message.etape === 'direct fini') phase = 'fin';
					if (message.etape === 'resultat') resultat = message;
					else process.stdout.write(`  [${combien}] ${ligne}\n`);
				}
			});
			auditeursLances.stderr.on('data', (morceau) => process.stderr.write(morceau));
			auditeursLances.on('close', resolue);
		});
		clearInterval(stats);
		spawnSync('docker', ['rm', '-f', relais], { stdio: 'ignore' });

		const pendant = echantillons.filter((e) => e.phase === 'direct');
		const debit =
			pendant.length >= 2
				? (pendant.at(-1).sortant - pendant[0].sortant) /
					((pendant.at(-1).instant - pendant[0].instant) / 1000)
				: Number.NaN;
		const moyenne = (valeurs) => valeurs.reduce((s, v) => s + v, 0) / valeurs.length;
		const releve = {
			auditeurs: combien,
			dureeSecondes: duree,
			relais: {
				memoireAuReposMio: echantillons[0] ? echantillons[0].memoire / 1024 ** 2 : null,
				memoireMaxMio: Math.max(...pendant.map((e) => e.memoire)) / 1024 ** 2,
				processeurMoyen: moyenne(pendant.map((e) => e.processeur)),
				processeurMax: Math.max(...pendant.map((e) => e.processeur)),
				debitSortantOctetsParSeconde: debit,
				debitAttenduOctetsParSeconde: combien * MORCEAU_CODE * (1000 / MORCEAU_MS),
				echantillons: pendant.length
			},
			auditeursMesures: resultat,
			finDuDirect:
				journal
					.join('')
					.split('\n')
					.find((ligne) => ligne.includes('"broadcast-ended"')) ?? null
		};
		releves.push(releve);
		process.stdout.write(
			`\n${combien} auditeurs : mémoire ${releve.relais.memoireMaxMio.toFixed(0)} Mio au plus ` +
				`(${releve.relais.memoireAuReposMio?.toFixed(0)} au repos), processeur ` +
				`${releve.relais.processeurMoyen.toFixed(1)} % en moyenne et ${releve.relais.processeurMax.toFixed(1)} % ` +
				`au plus, sortant ${(debit / 1e6).toFixed(2)} Mo/s (attendu ` +
				`${(releve.relais.debitAttenduOctetsParSeconde / 1e6).toFixed(2)}), pertes ` +
				`${resultat?.pertes} sur ${resultat?.paquetsAttendus} chez ${resultat?.auditeursAvecPertes} ` +
				`auditeur(s), retard ajouté p50 ${resultat?.retardMs.p50} ms, p99 ${resultat?.retardMs.p99} ms, ` +
				`pire ${resultat?.retardMs.pire} ms.\n\n`
		);
	}
	nettoyer();
	if (sortie)
		writeFileSync(sortie, `${JSON.stringify({ docker: versionDocker, info, releves }, null, 2)}\n`);
}

if (option('role') === 'auditeurs') await auditeurs();
else await orchestrer();
