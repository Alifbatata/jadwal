#!/usr/bin/env node
/**
 * Éprouve le garde-fou anti-fuite (`scripts/controle-fuites.mjs`) : pose des termes interdits
 * **inventés** là où une fuite pourrait se glisser, et vérifie que le contrôle les voit, qu'il ne
 * les recopie jamais dans sa sortie, et qu'il laisse passer ce qui est propre.
 *
 * Un garde-fou qu'on n'a jamais vu refuser quelque chose n'est pas un garde-fou, c'est une
 * intention. Un garde-fou qu'on n'a vu refuser qu'un seul cas facile ne vaut guère mieux : le
 * 28 novembre 2026, celui-ci laissait passer sans un mot tout terme qui porte des deux-points.
 *
 *     pnpm fuites:test                                   tous les cas, puis la liste du poste
 *     node scripts/eprouver-garde-fou.mjs --sans-liste-reelle
 *                                                        les cas seuls (la CI, qui n'a pas la liste)
 *     node scripts/eprouver-garde-fou.mjs --controle <fichier>
 *                                                        éprouve une autre version du contrôle
 *
 * Chaque cas vit dans **un dépôt jetable**, créé dans le dossier temporaire, avec sa propre liste
 * de termes inventés, posée par `git config` de ce dépôt-là. Rien ne touche le dépôt où l'on
 * travaille, rien ne contacte un serveur : la seule poussée est faite vers un dépôt nu local, pour
 * voir le vrai crochet `pre-push` refuser.
 *
 * **Les termes de la liste privée ne paraissent dans aucun cas.** La dernière partie lit la liste
 * du poste et vérifie, en mémoire, que chacun de ses termes se trouve lui-même : rien n'est écrit
 * sur le disque ni affiché, seuls des rangs le sont.
 */
import { spawnSync } from 'node:child_process';
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const arguments_ = process.argv.slice(2);
const racine = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const indexControle = arguments_.indexOf('--controle');
const controle = resolve(
	indexControle >= 0
		? (arguments_[indexControle + 1] ?? '')
		: join(racine, 'scripts', 'controle-fuites.mjs')
);
const sansListeReelle = arguments_.includes('--sans-liste-reelle');

/** L'environnement des processus lancés : rien du dépôt courant ni de la liste du poste. */
const environnement = Object.fromEntries(
	Object.entries(process.env).filter(
		([cle]) =>
			!cle.startsWith('GIT_') &&
			cle !== 'JADWAL_TERMES_INTERDITS' &&
			cle !== 'JADWAL_HISTORIQUE_ACCEPTE'
	)
);
// Une identité et une configuration neutres : ni celle du poste, ni ses crochets globaux.
Object.assign(environnement, {
	GIT_CONFIG_NOSYSTEM: '1',
	GIT_AUTHOR_NAME: 'Personne Essai',
	GIT_AUTHOR_EMAIL: 'essai@example.org',
	GIT_COMMITTER_NAME: 'Personne Essai',
	GIT_COMMITTER_EMAIL: 'essai@example.org'
});

function lancerGit(cwd, args, options = {}) {
	const resultat = spawnSync('git', args, {
		cwd,
		env: { ...environnement, ...(options.env ?? {}) },
		input: options.input,
		encoding: 'utf8',
		maxBuffer: 256 * 1024 * 1024
	});
	if (resultat.status !== 0 && !options.echecPermis) {
		throw new Error(`git ${args[0]} a échoué (${resultat.status}) : ${resultat.stderr}`);
	}
	return options.echecPermis ? resultat : resultat.stdout.trim();
}

// ---------------------------------------------------------------------------------------------
// Ce que l'épreuve sait vérifier.

/** La forme sous laquelle une sortie trahirait un terme : casse, accents et blancs effacés. */
const plier = (texte) =>
	texte
		.normalize('NFKD')
		.toLowerCase()
		.normalize('NFKD')
		.replace(/[\p{M}\p{Cf}]/gu, '')
		.replace(/\s+/gu, ' ');

const resultats = [];
let casCourant = '';

function verifier(nom, ok, detail = '') {
	resultats.push({ cas: casCourant, nom, ok });
	process.stdout.write(
		`  ${ok ? 'ok  ' : 'FAUX'}  ${nom}${!ok && detail ? `  (${detail})` : ''}\n`
	);
}

/** Lance le contrôle dans un dépôt jetable et vérifie qu'il ne recopie aucun terme inventé. */
function lancerControle(depot, mode, entree = '', options = []) {
	const resultat = spawnSync('node', [controle, mode, ...options], {
		cwd: depot.dossier,
		env: environnement,
		input: entree,
		encoding: 'utf8',
		maxBuffer: 64 * 1024 * 1024
	});
	const sortie = `${resultat.stdout ?? ''}${resultat.stderr ?? ''}`;
	const trahis = depot.termes.filter(
		(terme) => sortie.includes(terme) || plier(sortie).includes(plier(terme).trim())
	);
	verifier(
		`${mode} : aucun terme recopié dans la sortie`,
		trahis.length === 0,
		`${trahis.length} terme(s) d'essai recopié(s)`
	);
	return { code: resultat.status, sortie };
}

/** Le contrôle doit refuser, et désigner chaque lieu attendu par son rang. */
function attendreRefus(nom, resultat, attendus = []) {
	verifier(`${nom} : refusé`, resultat.code === 1, `code de sortie ${resultat.code}`);
	for (const { rang, ou } of attendus) {
		const lignes = resultat.sortie.split('\n').filter((ligne) => ligne.includes(`terme n°${rang}`));
		const trouve = lignes.some((ligne) => (ou ? ligne.includes(ou) : true));
		verifier(
			`${nom} : désigne ${ou ?? 'le lieu'} et le terme n°${rang}`,
			trouve,
			lignes.length === 0 ? `aucune ligne pour le terme n°${rang}` : 'lieu absent'
		);
	}
}

function attendrePassage(nom, resultat) {
	verifier(`${nom} : laisse passer`, resultat.code === 0, `code de sortie ${resultat.code}`);
}

/** Le contrôle doit refuser sans s'effondrer : un message à lui, pas une pile d'appels. */
function attendreRefusPropre(nom, resultat, motif) {
	verifier(`${nom} : refusé`, resultat.code === 1, `code de sortie ${resultat.code}`);
	verifier(
		`${nom} : le dit, sans pile d'appels`,
		motif.test(resultat.sortie) && !/\n\s+at .+:\d+:\d+\)?\n/.test(resultat.sortie),
		'message attendu absent'
	);
}

// ---------------------------------------------------------------------------------------------
// Les dépôts jetables.

const dossiers = [];

/**
 * Un dépôt neuf, sa liste de termes inventés (le texte du fichier de liste, tel quel) et de quoi
 * y écrire. `liste: null` : aucune liste configurée.
 */
function depotJetable({ liste, termes = [] } = {}) {
	const dossier = mkdtempSync(join(tmpdir(), 'jadwal-garde-fou-'));
	dossiers.push(dossier);
	const depot = join(dossier, 'depot');
	mkdirSync(depot);
	lancerGit(depot, ['init', '-q', '-b', 'main']);
	for (const [cle, valeur] of [
		['core.autocrlf', 'false'],
		['core.hooksPath', join(dossier, 'aucun-crochet')],
		['commit.gpgsign', 'false'],
		['tag.gpgsign', 'false']
	]) {
		lancerGit(depot, ['config', cle, valeur]);
	}
	const cheminListe = join(dossier, 'termes-inventes.txt');
	if (liste !== null && liste !== undefined) {
		writeFileSync(cheminListe, liste);
		lancerGit(depot, ['config', 'jadwal.termes-interdits', cheminListe]);
	}
	return {
		dossier: depot,
		cheminListe,
		termes,
		git: (args, options) => lancerGit(depot, args, options),
		ecrire(chemin, contenu) {
			mkdirSync(dirname(join(depot, chemin)), { recursive: true });
			writeFileSync(join(depot, chemin), contenu);
		},
		retirer(chemin) {
			rmSync(join(depot, chemin), { force: true });
		},
		commit(message, env = {}) {
			lancerGit(depot, ['add', '-A']);
			lancerGit(depot, ['commit', '-q', '--allow-empty', '--no-verify', '-m', message], { env });
			return lancerGit(depot, ['rev-parse', 'HEAD']);
		},
		reecrireListe(texte) {
			writeFileSync(cheminListe, texte);
		},
		accepter(texte) {
			const chemin = join(dossier, 'historique-accepte.txt');
			writeFileSync(chemin, texte);
			lancerGit(depot, ['config', 'jadwal.historique-accepte', chemin]);
			return chemin;
		}
	};
}

const ZERO = '0'.repeat(40);
const ligneDePoussee = (avant, apres, ref = 'refs/heads/main', distante = ref) =>
	`${ref} ${apres} ${distante} ${avant}\n`;

/** `--cas <texte>` : seuls les cas dont le nom contient ce texte (pour montrer vite un cas rouge). */
const indexFiltre = arguments_.indexOf('--cas');
const filtre = indexFiltre >= 0 ? (arguments_[indexFiltre + 1] ?? '') : '';

function cas(nom, corps) {
	if (filtre && !nom.includes(filtre)) return;
	casCourant = nom;
	process.stdout.write(`\n${nom}\n`);
	try {
		corps();
	} catch (erreur) {
		verifier('le cas se déroule jusqu’au bout', false, String(erreur.message).split('\n')[0]);
	}
}

// ---------------------------------------------------------------------------------------------
// Les termes inventés. Aucun ne ressemble à quoi que ce soit de réel.

const DEUX_POINTS = 'zorglub:4711';
const ACCENTS = 'éléphanteau-témoin';
const ESPACES = 'grand phare bleu';
const NOM = 'carnet-orange';
const REGEX = 'a.b*c(d)+[e]';
const CASSE = 'Ornithorynque';

process.stdout.write(`Épreuve du garde-fou : ${controle}\n`);

cas('Un dépôt propre passe, dans chaque mode', () => {
	const depot = depotJetable({ liste: `${DEUX_POINTS}\n${NOM}\n`, termes: [DEUX_POINTS, NOM] });
	depot.ecrire('LISEZMOI.md', '# Un dépôt sans rien à cacher\n');
	const avant = depot.commit('docs: start');
	depot.ecrire('notes.md', 'Rien ici non plus.\n');
	const apres = depot.commit('docs: add notes');
	attendrePassage('--arbre', lancerControle(depot, '--arbre'));
	attendrePassage('--historique', lancerControle(depot, '--historique'));
	attendrePassage('--pousse', lancerControle(depot, '--pousse', ligneDePoussee(avant, apres)));
});

cas('Deux-points : un terme qui en porte, dans un fichier', () => {
	const depot = depotJetable({ liste: `${DEUX_POINTS}\n`, termes: [DEUX_POINTS] });
	depot.ecrire('LISEZMOI.md', '# Essai\n');
	const avant = depot.commit('docs: start');
	depot.ecrire(
		'docs/notes.md',
		`Première ligne.\nDeuxième ligne.\nLe relais écoute ${DEUX_POINTS} ici.\n`
	);
	const apres = depot.commit('docs: add notes');
	attendreRefus('--arbre', lancerControle(depot, '--arbre'), [{ rang: 1, ou: 'docs/notes.md:3' }]);
	attendreRefus('--historique', lancerControle(depot, '--historique'), [
		{ rang: 1, ou: 'docs/notes.md:3' }
	]);
	attendreRefus('--pousse', lancerControle(depot, '--pousse', ligneDePoussee(avant, apres)), [
		{ rang: 1, ou: 'docs/notes.md:3' }
	]);
});

cas('Deux-points : un terme qui en porte, dans un message de commit', () => {
	const depot = depotJetable({ liste: `${DEUX_POINTS}\n`, termes: [DEUX_POINTS] });
	depot.ecrire('LISEZMOI.md', '# Essai\n');
	const avant = depot.commit('docs: start');
	depot.ecrire('LISEZMOI.md', '# Essai, deux\n');
	const apres = depot.commit(`chore: move the relay to ${DEUX_POINTS}\n\nNothing else.`);
	attendreRefus('--pousse', lancerControle(depot, '--pousse', ligneDePoussee(avant, apres)), [
		{ rang: 1, ou: 'message' }
	]);
	attendreRefus('--historique', lancerControle(depot, '--historique'), [
		{ rang: 1, ou: 'message' }
	]);
});

cas('Deux-points : dans le chemin d’un fichier, et sur un chemin autorisé', () => {
	// Un chemin à deux-points ne s'écrit pas sur un disque Windows : il se pose directement dans un
	// arbre de git, qui n'a pas cette limite, et un clone sous Linux le sortirait tel quel.
	const depot = depotJetable({
		liste: `${NOM} | a:b/autorise.md\n${DEUX_POINTS}\n`,
		termes: [NOM, DEUX_POINTS]
	});
	depot.ecrire('LISEZMOI.md', '# Essai\n');
	const avant = depot.commit('docs: start');
	const blobPermis = depot.git(['hash-object', '-w', '--stdin'], {
		input: `On parle de ${NOM}.\n`
	});
	const blobPropre = depot.git(['hash-object', '-w', '--stdin'], { input: 'Rien.\n' });
	const blobLisezmoi = depot.git(['rev-parse', 'HEAD:LISEZMOI.md']);
	const sousArbre = depot.git(['mktree'], {
		input: `100644 blob ${blobPermis}\tautorise.md\n100644 blob ${blobPropre}\t${DEUX_POINTS}.txt\n`
	});
	const arbre = depot.git(['mktree'], {
		input: `100644 blob ${blobLisezmoi}\tLISEZMOI.md\n040000 tree ${sousArbre}\ta:b\n`
	});
	const apres = depot.git(['commit-tree', arbre, '-p', avant, '-m', 'docs: add odd paths']);
	depot.git(['update-ref', 'refs/heads/main', apres]);
	const resultat = lancerControle(depot, '--pousse', ligneDePoussee(avant, apres));
	attendreRefus('--pousse', resultat, [{ rang: 2, ou: '(nom)' }]);
	verifier(
		'--pousse : le contenu autorisé du chemin à deux-points reste autorisé',
		!resultat.sortie
			.split('\n')
			.some((ligne) => ligne.includes('autorise.md') && ligne.includes('terme n°1')),
		'le chemin autorisé est signalé'
	);
	attendreRefus('--historique', lancerControle(depot, '--historique'), [{ rang: 2, ou: '(nom)' }]);
});

cas('Caractères spéciaux d’expression régulière', () => {
	const depot = depotJetable({ liste: `${REGEX}\n`, termes: [REGEX] });
	depot.ecrire('propre.md', 'aXbbbc(d)+[e] ab*c(d)+[e] a.b*cd+e\n');
	depot.commit('docs: start');
	attendrePassage(
		'--arbre, motif lu comme une expression : rien',
		lancerControle(depot, '--arbre')
	);
	depot.ecrire('sale.md', `On écrit ${REGEX} tel quel.\n`);
	depot.commit('docs: add the term');
	attendreRefus('--arbre, motif littéral', lancerControle(depot, '--arbre'), [
		{ rang: 1, ou: 'sale.md:1' }
	]);
});

cas('Casse : ASCII', () => {
	const depot = depotJetable({ liste: `${CASSE}\n`, termes: [CASSE] });
	depot.ecrire('a.md', `${CASSE.toUpperCase()}\n`);
	depot.ecrire('b.md', `x ${CASSE.toLowerCase()} y\n`);
	depot.commit('docs: start');
	attendreRefus('--arbre', lancerControle(depot, '--arbre'), [
		{ rang: 1, ou: 'a.md:1' },
		{ rang: 1, ou: 'b.md:1' }
	]);
});

cas('Casse : hors ASCII', () => {
	const depot = depotJetable({ liste: `${ACCENTS}\n`, termes: [ACCENTS] });
	depot.ecrire('a.md', `Titre\n${ACCENTS.toUpperCase()}\n`);
	depot.commit('docs: start');
	attendreRefus('--arbre', lancerControle(depot, '--arbre'), [{ rang: 1, ou: 'a.md:2' }]);
});

cas(
	'Accents : forme décomposée, accents absents, formes de compatibilité, caractères invisibles',
	() => {
		const depot = depotJetable({ liste: `${ACCENTS}\n`, termes: [ACCENTS] });
		depot.ecrire('nfd.md', `${ACCENTS.normalize('NFD')}\n`);
		depot.ecrire('sans.md', 'elephanteau-temoin\n');
		depot.ecrire('large.md', 'ｅｌｅｐｈａｎｔｅａｕ－ｔｅｍｏｉｎ\n');
		depot.ecrire('invisible.md', 'élé\u00adphan\u200bteau-témoin\n');
		depot.commit('docs: start');
		attendreRefus('--arbre', lancerControle(depot, '--arbre'), [
			{ rang: 1, ou: 'nfd.md:1' },
			{ rang: 1, ou: 'sans.md:1' },
			{ rang: 1, ou: 'large.md:1' },
			{ rang: 1, ou: 'invisible.md:1' }
		]);
	}
);

cas('Accents : un terme écrit sans accent dans la liste, avec accent dans le texte', () => {
	const depot = depotJetable({ liste: 'elephanteau-temoin\n', termes: ['elephanteau-temoin'] });
	depot.ecrire('a.md', `${ACCENTS}\n`);
	depot.commit('docs: start');
	attendreRefus('--arbre', lancerControle(depot, '--arbre'), [{ rang: 1, ou: 'a.md:1' }]);
});

cas('Espaces, tabulations et espaces insécables', () => {
	const depot = depotJetable({ liste: `${ESPACES}\n`, termes: [ESPACES] });
	depot.ecrire('double.md', 'grand  phare   bleu\n');
	depot.ecrire('tab.md', 'grand\tphare\tbleu\n');
	depot.ecrire('nbsp.md', 'grand\u00a0phare\u202fbleu\n');
	depot.ecrire('propre.md', 'grandphare bleu, grand pharebleu\n');
	depot.commit('docs: start');
	const resultat = lancerControle(depot, '--arbre');
	attendreRefus('--arbre', resultat, [
		{ rang: 1, ou: 'double.md:1' },
		{ rang: 1, ou: 'tab.md:1' },
		{ rang: 1, ou: 'nbsp.md:1' }
	]);
	verifier(
		'--arbre : un terme collé à son voisin n’est pas le terme',
		!resultat.sortie.includes('propre.md'),
		'propre.md signalé'
	);
});

cas('Un terme coupé par une fin de ligne', () => {
	const depot = depotJetable({ liste: `${ESPACES}\n`, termes: [ESPACES] });
	depot.ecrire('texte.md', 'Avant.\nLe grand phare\nbleu, après.\n');
	depot.ecrire('crlf.md', 'Avant.\r\nLe grand\r\nphare bleu.\r\n');
	depot.ecrire('code.ts', '/**\n * Le grand\n * phare bleu.\n */\n');
	depot.ecrire('citation.md', '> Le grand phare\n> bleu.\n');
	depot.ecrire('script.sh', '# Le grand\n#   phare bleu\n');
	depot.commit('docs: start');
	attendreRefus('--arbre', lancerControle(depot, '--arbre'), [
		{ rang: 1, ou: 'texte.md:2' },
		{ rang: 1, ou: 'crlf.md:2' },
		{ rang: 1, ou: 'code.ts:2' },
		{ rang: 1, ou: 'citation.md:1' },
		{ rang: 1, ou: 'script.sh:1' }
	]);
});

cas('Fins de ligne \\r\\n : le bon numéro de ligne, le terme en fin de ligne', () => {
	const depot = depotJetable({ liste: `${NOM}\n`, termes: [NOM] });
	depot.ecrire('crlf.md', `un\r\ndeux\r\ntrois ${NOM}\r\nquatre\r\n`);
	depot.ecrire('cr.md', `un\rdeux ${NOM}\r`);
	depot.commit('docs: start');
	attendreRefus('--arbre', lancerControle(depot, '--arbre'), [
		{ rang: 1, ou: 'crlf.md:3' },
		{ rang: 1, ou: 'cr.md:2' }
	]);
});

cas('Noms de fichiers et de dossiers', () => {
	const depot = depotJetable({ liste: `${NOM}\n`, termes: [NOM] });
	depot.ecrire('LISEZMOI.md', '# Essai\n');
	const avant = depot.commit('docs: start');
	depot.ecrire(`notes/${NOM}.md`, 'Contenu propre.\n');
	depot.ecrire(`${NOM.toUpperCase()}/lisez.md`, 'Contenu propre.\n');
	const apres = depot.commit('docs: add notes');
	attendreRefus('--arbre', lancerControle(depot, '--arbre'), [
		{ rang: 1, ou: 'notes/' },
		{ rang: 1, ou: '/lisez.md' }
	]);
	attendreRefus('--pousse', lancerControle(depot, '--pousse', ligneDePoussee(avant, apres)), [
		{ rang: 1, ou: '(nom)' }
	]);
	attendreRefus('--historique', lancerControle(depot, '--historique'), [{ rang: 1, ou: '(nom)' }]);
});

cas('Auteur et auteur du commit', () => {
	const depot = depotJetable({ liste: `${NOM}\n${DEUX_POINTS}\n`, termes: [NOM, DEUX_POINTS] });
	depot.ecrire('LISEZMOI.md', '# Essai\n');
	const avant = depot.commit('docs: start');
	depot.ecrire('LISEZMOI.md', '# Essai, deux\n');
	const apres = depot.commit('docs: edit', {
		GIT_AUTHOR_NAME: `Personne ${DEUX_POINTS}`,
		GIT_COMMITTER_EMAIL: `essai@${NOM}.example`
	});
	attendreRefus('--pousse', lancerControle(depot, '--pousse', ligneDePoussee(avant, apres)), [
		{ rang: 1, ou: 'en-tête' },
		{ rang: 2, ou: 'en-tête' }
	]);
	attendreRefus('--historique', lancerControle(depot, '--historique'), [
		{ rang: 1, ou: 'en-tête' },
		{ rang: 2, ou: 'en-tête' }
	]);
});

cas('Étiquettes et branches : leur nom, leur message', () => {
	const depot = depotJetable({ liste: `${NOM}\n${DEUX_POINTS}\n`, termes: [NOM, DEUX_POINTS] });
	depot.ecrire('LISEZMOI.md', '# Essai\n');
	const commit = depot.commit('docs: start');
	depot.git(['tag', '-a', 'v1', '-m', `Release served on ${DEUX_POINTS}`]);
	depot.git(['tag', `v2-${NOM}`]);
	depot.git(['branch', `essai/${NOM}`]);
	const etiquette = depot.git(['rev-parse', 'refs/tags/v1']);
	attendreRefus(
		'--pousse, étiquette annotée',
		lancerControle(depot, '--pousse', ligneDePoussee(ZERO, etiquette, 'refs/tags/v1')),
		[{ rang: 2, ou: 'étiquette' }]
	);
	attendreRefus(
		'--pousse, nom d’étiquette',
		lancerControle(depot, '--pousse', ligneDePoussee(ZERO, commit, `refs/tags/v2-${NOM}`)),
		[{ rang: 1, ou: 'référence' }]
	);
	attendreRefus(
		'--pousse, nom de branche distante',
		lancerControle(
			depot,
			'--pousse',
			ligneDePoussee(ZERO, commit, 'refs/heads/main', `refs/heads/${NOM}`)
		),
		[{ rang: 1, ou: 'référence' }]
	);
	attendreRefus('--historique', lancerControle(depot, '--historique'), [
		{ rang: 1, ou: 'référence' },
		{ rang: 2, ou: 'étiquette' }
	]);
});

cas('Fichiers binaires : octets nuls, attribut « binary », UTF-16', () => {
	const depot = depotJetable({
		liste: `${DEUX_POINTS}\n${ACCENTS}\n`,
		termes: [DEUX_POINTS, ACCENTS]
	});
	depot.ecrire('.gitattributes', '*.png binary\n');
	depot.ecrire(
		'octets-nuls.bin',
		Buffer.concat([
			Buffer.from([0, 1, 2, 0]),
			Buffer.from(`xx${DEUX_POINTS}yy`),
			Buffer.from([0, 255])
		])
	);
	depot.ecrire('image.png', `\x89PNG tEXt Comment ${DEUX_POINTS}\n`);
	depot.ecrire('utf16.txt', Buffer.from(`\ufeffLe ${ACCENTS} ici`, 'utf16le'));
	depot.ecrire(
		'utf8-binaire.bin',
		Buffer.concat([
			Buffer.from([0, 0]),
			Buffer.from(ACCENTS.toUpperCase(), 'utf8'),
			Buffer.from([0])
		])
	);
	const commit = depot.commit('docs: start');
	const attendus = [
		{ rang: 1, ou: 'octets-nuls.bin' },
		{ rang: 1, ou: 'image.png' },
		{ rang: 2, ou: 'utf16.txt' },
		{ rang: 2, ou: 'utf8-binaire.bin' }
	];
	attendreRefus('--arbre', lancerControle(depot, '--arbre'), attendus);
	attendreRefus(
		'--pousse',
		lancerControle(depot, '--pousse', ligneDePoussee(ZERO, commit)),
		attendus
	);
});

cas('Un gros fichier : le terme à la fin de vingt mégaoctets', () => {
	const depot = depotJetable({ liste: `${NOM}\n`, termes: [NOM] });
	const ligne = 'lorem ipsum dolor sit amet, consectetur adipiscing elit, sed do eiusmod tempor\n';
	const nombre = Math.ceil((20 * 1024 * 1024) / ligne.length);
	depot.ecrire('gros.txt', `${ligne.repeat(nombre)}fin ${NOM}\n`);
	depot.commit('docs: start');
	attendreRefus('--arbre', lancerControle(depot, '--arbre'), [
		{ rang: 1, ou: `gros.txt:${nombre + 1}` }
	]);
});

cas('Autorisations : un chemin exact, et rien d’autre', () => {
	const depot = depotJetable({ liste: `${NOM} | docs/permis.md\n`, termes: [NOM] });
	depot.ecrire('docs/permis.md', `On cite ${NOM} ici, et c'est voulu.\n`);
	const avant = depot.commit('docs: start');
	attendrePassage('--arbre, le chemin autorisé', lancerControle(depot, '--arbre'));
	depot.ecrire('docs/permis.md.bak', `${NOM}\n`);
	depot.ecrire('documents/permis.md', `${NOM}\n`);
	const apres = depot.commit(`docs: copy the note about ${NOM}`);
	const resultat = lancerControle(depot, '--pousse', ligneDePoussee(avant, apres));
	attendreRefus('--pousse', resultat, [
		{ rang: 1, ou: 'docs/permis.md.bak:1' },
		{ rang: 1, ou: 'documents/permis.md:1' },
		{ rang: 1, ou: 'message' }
	]);
	verifier(
		'--pousse : le chemin autorisé lui-même n’est pas signalé',
		!resultat.sortie.includes('docs/permis.md:1'),
		'docs/permis.md signalé'
	);
});

cas('Autorisations à un commit : ce commit-là, et une empreinte assez longue', () => {
	const depot = depotJetable({ liste: `${NOM}\n`, termes: [NOM] });
	depot.ecrire('docs/permis.md', `Première mention de ${NOM}.\n`);
	const premier = depot.commit('docs: start');
	depot.ecrire('docs/permis.md', `Seconde mention de ${NOM}.\n`);
	const second = depot.commit('docs: edit');
	depot.reecrireListe(`${NOM} | docs/permis.md@${premier}\n`);
	const resultat = lancerControle(depot, '--historique');
	attendreRefus('--historique', resultat, [{ rang: 1, ou: second.slice(0, 10) }]);
	verifier(
		'--historique : le commit autorisé n’est pas signalé',
		!resultat.sortie.includes(premier.slice(0, 10)),
		'le premier commit est signalé'
	);
	depot.reecrireListe(`${NOM} | docs/permis.md@${premier.slice(0, 6)}\n`);
	attendreRefus(
		'--historique, empreinte de six caractères',
		lancerControle(depot, '--historique'),
		[{ rang: 1, ou: premier.slice(0, 10) }]
	);
});

cas('La liste : commentaires, terme vide, BOM, \\r\\n', () => {
	const depot = depotJetable({
		liste: `# ${DEUX_POINTS}\n\n   \n${NOM}   # un commentaire en fin de ligne\n`,
		termes: [DEUX_POINTS, NOM]
	});
	depot.ecrire('a.md', `Ligne : ${DEUX_POINTS}\n`);
	depot.commit('docs: start');
	attendrePassage('une ligne de commentaire n’est pas un terme', lancerControle(depot, '--arbre'));
	depot.ecrire('b.md', `Ligne : ${NOM}\n`);
	depot.commit('docs: add');
	attendreRefus(
		'un commentaire en fin de ligne ne fait pas partie du terme',
		lancerControle(depot, '--arbre'),
		[{ rang: 1, ou: 'b.md:1' }]
	);
	depot.reecrireListe(`\ufeff${NOM}\r\n# commentaire\r\n`);
	attendreRefus('une liste avec BOM et \\r\\n', lancerControle(depot, '--arbre'), [
		{ rang: 1, ou: 'b.md:1' }
	]);
	depot.reecrireListe(`${NOM}\n   | docs/permis.md\n`);
	attendreRefusPropre('un terme vide', lancerControle(depot, '--arbre'), /terme vide/);
	depot.reecrireListe(`${NOM}\n\u0301\u200b\n`);
	attendreRefusPropre(
		'un terme qui ne garde rien une fois plié',
		lancerControle(depot, '--arbre'),
		/terme vide/
	);
	depot.reecrireListe('# rien que des commentaires\n\n');
	attendreRefusPropre('une liste sans terme', lancerControle(depot, '--arbre'), /aucun terme/);
});

cas('La liste absente : le contrôle échoue fermé', () => {
	const sans = depotJetable({ liste: null, termes: [] });
	sans.ecrire('a.md', 'Rien.\n');
	sans.commit('docs: start');
	attendreRefusPropre('aucune liste configurée', lancerControle(sans, '--arbre'), /introuvable/);
	sans.git(['config', 'jadwal.termes-interdits', join(sans.dossier, '..', 'nulle-part.txt')]);
	attendreRefusPropre(
		'une liste configurée mais absente',
		lancerControle(sans, '--arbre'),
		/introuvable/
	);
	sans.git(['config', 'jadwal.termes-interdits', join(sans.dossier, '..')]);
	attendreRefusPropre(
		'une liste qui est un dossier',
		lancerControle(sans, '--arbre'),
		/illisible|introuvable/
	);
	sans.git(['config', 'jadwal.termes-interdits', 'aucune']);
	const sortie = lancerControle(sans, '--arbre');
	verifier(
		'« aucune », dit explicitement : le contrôle se tait et le dit',
		sortie.code === 0 && /désactivé/.test(sortie.sortie),
		`code ${sortie.code}`
	);
});

cas('L’index : un terme indexé, puis retiré du disque seulement', () => {
	const depot = depotJetable({ liste: `${NOM}\n`, termes: [NOM] });
	depot.ecrire('LISEZMOI.md', '# Essai\n');
	depot.commit('docs: start');
	depot.ecrire('notes.md', `Indexé : ${NOM}\n`);
	depot.git(['add', 'notes.md']);
	depot.ecrire('notes.md', 'Propre sur le disque.\n');
	attendreRefus('--arbre', lancerControle(depot, '--arbre'), [{ rang: 1, ou: 'notes.md:1' }]);
});

cas('L’historique : un terme retiré depuis reste dans les commits', () => {
	const depot = depotJetable({ liste: `${NOM}\n`, termes: [NOM] });
	depot.ecrire('vieux.md', `${NOM}\n`);
	const premier = depot.commit('docs: start');
	depot.retirer('vieux.md');
	depot.ecrire('LISEZMOI.md', '# Propre\n');
	const second = depot.commit('docs: clean');
	attendrePassage('--arbre', lancerControle(depot, '--arbre'));
	attendreRefus('--historique', lancerControle(depot, '--historique'), [
		{ rang: 1, ou: `${premier.slice(0, 10)}:vieux.md:1` }
	]);
	depot.ecrire('LISEZMOI.md', '# Propre, deux\n');
	const troisieme = depot.commit('docs: edit');
	attendrePassage(
		'--pousse de ce qui suit le nettoyage',
		lancerControle(depot, '--pousse', ligneDePoussee(second, troisieme))
	);
	attendreRefus(
		'--pousse d’une branche neuve : tout ce qu’elle emporte',
		lancerControle(depot, '--pousse', ligneDePoussee(ZERO, troisieme)),
		[{ rang: 1, ou: `${premier.slice(0, 10)}:vieux.md:1` }]
	);
});

cas('L’historique accepté : connu dans les commits nommés, jamais ailleurs', () => {
	const depot = depotJetable({ liste: `${DEUX_POINTS}\n${NOM}\n`, termes: [DEUX_POINTS, NOM] });
	depot.ecrire('vieux.md', `${NOM}\n`);
	const premier = depot.commit('docs: start');
	depot.retirer('vieux.md');
	depot.ecrire('LISEZMOI.md', '# Propre\n');
	const second = depot.commit('docs: clean');
	depot.accepter(`# Publié avant la réparation\n${premier}\t2\tvieux.md\n`);
	const connu = lancerControle(depot, '--historique');
	attendrePassage('--historique, trouvaille acceptée', connu);
	verifier(
		'--historique : la trouvaille acceptée est comptée',
		/1 trouvaille\(s\) connue\(s\)/.test(connu.sortie),
		'compte absent'
	);
	depot.ecrire('vieux.md', `${NOM}\n`);
	const troisieme = depot.commit('Revert "docs: clean"');
	attendreRefus('--arbre, le même texte revenu', lancerControle(depot, '--arbre'), [
		{ rang: 2, ou: 'vieux.md:1' }
	]);
	attendreRefus(
		'--pousse, le même texte revenu',
		lancerControle(depot, '--pousse', ligneDePoussee(second, troisieme)),
		[{ rang: 2, ou: 'vieux.md:1' }]
	);
	attendreRefus('--historique, le même texte revenu', lancerControle(depot, '--historique'), [
		{ rang: 2, ou: troisieme.slice(0, 10) }
	]);
	depot.accepter(`${premier}\t1\tvieux.md\n`);
	attendreRefus(
		'--historique, acceptée pour un autre terme',
		lancerControle(depot, '--historique'),
		[{ rang: 2, ou: premier.slice(0, 10) }]
	);
	depot.accepter(`${premier.slice(0, 12)}\t2\tvieux.md\n`);
	attendreRefusPropre(
		'une empreinte abrégée dans la liste acceptée',
		lancerControle(depot, '--historique'),
		/empreinte/
	);
	depot.git(['config', 'jadwal.historique-accepte', join(depot.dossier, '..', 'nulle-part.txt')]);
	attendreRefusPropre(
		'une liste acceptée configurée mais absente',
		lancerControle(depot, '--historique'),
		/introuvable/
	);
});

cas(
	'Proposer l’historique à accepter : empreintes et rangs, jamais un nom qui porte un terme',
	() => {
		const depot = depotJetable({ liste: `${DEUX_POINTS}\n${NOM}\n`, termes: [DEUX_POINTS, NOM] });
		depot.ecrire('vieux.md', `${NOM}\n`);
		depot.commit(`docs: start on ${DEUX_POINTS}`);
		depot.retirer('vieux.md');
		depot.commit('docs: clean');
		const proposition = lancerControle(depot, '--historique', '', ['--proposer']);
		const lignes = proposition.sortie.split('\n').filter((ligne) => /^[0-9a-f]{40}\t/.test(ligne));
		verifier('--proposer : réussit', proposition.code === 0, `code ${proposition.code}`);
		verifier(
			'--proposer : une ligne par trouvaille',
			lignes.length === 2,
			`${lignes.length} ligne(s)`
		);
		depot.accepter(`${lignes.join('\n')}\n`);
		attendrePassage(
			'--historique, avec la proposition acceptée',
			lancerControle(depot, '--historique')
		);
		depot.ecrire(`notes/${NOM}.md`, 'Propre.\n');
		depot.commit('docs: add notes');
		const avecNom = lancerControle(depot, '--historique', '', ['--proposer']);
		verifier(
			'--proposer : refuse de proposer un nom qui porte un terme',
			avecNom.code === 1,
			`code ${avecNom.code}`
		);
	}
);

cas('Le vrai crochet pre-push, vers un dépôt nu local', () => {
	// Sous Linux, git ignore sans un mot un crochet qui n'est pas exécutable : le mode suivi compte
	// autant que le texte du crochet. La copie prend donc le mode que le dépôt enregistre.
	const mode = spawnSync('git', ['ls-files', '-s', '.githooks/pre-push'], {
		cwd: racine,
		encoding: 'utf8'
	}).stdout.split(' ')[0];
	verifier('le crochet pre-push est suivi exécutable (100755)', mode === '100755', `mode ${mode}`);
	const depot = depotJetable({ liste: `${DEUX_POINTS}\n`, termes: [DEUX_POINTS] });
	for (const chemin of ['.githooks/pre-push', 'scripts/controle-dossiers-prives.mjs']) {
		mkdirSync(dirname(join(depot.dossier, chemin)), { recursive: true });
		copyFileSync(join(racine, chemin), join(depot.dossier, chemin));
	}
	chmodSync(join(depot.dossier, '.githooks/pre-push'), mode === '100755' ? 0o755 : 0o644);
	copyFileSync(controle, join(depot.dossier, 'scripts', 'controle-fuites.mjs'));
	depot.commit('chore: add the hook');
	depot.git(['config', 'core.hooksPath', '.githooks']);
	const nu = join(depot.dossier, '..', 'distant.git');
	lancerGit(dirname(nu), ['init', '-q', '--bare', nu]);
	depot.git(['remote', 'add', 'origin', nu]);
	// Chaque commit d'essai se pousse par son empreinte (`<sha>:refs/heads/main`) : rien à défaire
	// entre deux essais, ni `reset`, ni `--amend`.
	const pousser = (commit) =>
		depot.git(['push', '-q', 'origin', `${commit}:refs/heads/main`], { echecPermis: true });
	const distant = () =>
		lancerGit(nu, ['rev-parse', '--verify', '-q', 'refs/heads/main'], {
			echecPermis: true
		}).stdout.trim();
	const propre = depot.git(['rev-parse', 'HEAD']);
	const arbre = depot.git(['rev-parse', 'HEAD^{tree}']);

	const premiere = pousser(propre);
	verifier('une poussée propre passe', premiere.status === 0, `code ${premiere.status}`);
	verifier('le dépôt distant a reçu le commit propre', distant() === propre, 'distant vide');

	depot.ecrire('docs/notes.md', `Le relais écoute ${DEUX_POINTS}.\n`);
	const sale = depot.commit('docs: add notes');
	const fichier = pousser(sale);
	verifier(
		'le terme à deux-points dans un fichier : poussée refusée',
		fichier.status !== 0,
		`code ${fichier.status}`
	);
	verifier('le dépôt distant n’a pas bougé', distant() === propre, 'le distant a reçu le commit');
	verifier(
		'la sortie du crochet ne recopie pas le terme',
		!`${fichier.stdout}${fichier.stderr}`.includes(DEUX_POINTS),
		'terme recopié'
	);

	const bavard = depot.git([
		'commit-tree',
		arbre,
		'-p',
		propre,
		'-m',
		`docs: note the relay on ${DEUX_POINTS}`
	]);
	const message = pousser(bavard);
	verifier(
		'le terme à deux-points dans un message : poussée refusée',
		message.status !== 0,
		`code ${message.status}`
	);
	verifier(
		'le dépôt distant n’a toujours pas bougé',
		distant() === propre,
		'le distant a reçu le commit'
	);

	const sobre = depot.git(['commit-tree', arbre, '-p', propre, '-m', 'docs: note the relay']);
	const reprise = pousser(sobre);
	verifier('sans le terme, la poussée passe', reprise.status === 0, `code ${reprise.status}`);
	verifier('le dépôt distant a reçu le commit propre', distant() === sobre, 'distant en retard');
});

// ---------------------------------------------------------------------------------------------
// La liste du poste, en mémoire : chaque terme doit se trouver lui-même.

if (!sansListeReelle) {
	casCourant = 'La liste du poste';
	process.stdout.write('\nLa liste du poste, en mémoire (rien n’est écrit ni affiché)\n');
	try {
		const module = await import(pathToFileURL(controle).href);
		const chemin =
			spawnSync('git', ['config', '--get', 'jadwal.termes-interdits'], {
				cwd: racine,
				encoding: 'utf8'
			}).stdout.trim() ||
			process.env['JADWAL_TERMES_INTERDITS'] ||
			'';
		if (typeof module.chercher !== 'function') {
			verifier('le contrôle offre une recherche en mémoire', false, '`chercher` absente');
		} else if (!chemin || chemin === module.AUCUNE) {
			verifier(
				'la liste du poste est configurée',
				false,
				'aucune liste ; --sans-liste-reelle pour s’en passer'
			);
		} else {
			const termes = module.lireListe(chemin);
			verifier(`la liste du poste se lit (${termes.length} termes)`, termes.length > 0);
			const manques = [];
			for (const terme of termes) {
				const formes = [
					`avant ${terme.texte} après`,
					`AVANT\n${terme.texte.toUpperCase()}\nAPRÈS`,
					`avant ${terme.texte.normalize('NFD').replace(/ /g, '\n * ')} après`
				];
				const vus = formes.every((forme) =>
					module.chercher(forme, termes).some((trouvaille) => trouvaille.rang === terme.rang)
				);
				if (!vus) manques.push(terme.rang);
			}
			verifier(
				'chaque terme de la liste se trouve lui-même, en trois formes',
				manques.length === 0,
				`terme(s) n°${manques.join(', ')} jamais trouvé(s)`
			);
		}
	} catch (erreur) {
		// Le nom de l'erreur seulement : son message pourrait citer un terme de la liste.
		verifier('la liste du poste se lit', false, erreur.name);
	}
}

for (const dossier of dossiers) rmSync(dossier, { recursive: true, force: true });

const echecs = resultats.filter((resultat) => !resultat.ok);
const casEchoues = [...new Set(echecs.map((resultat) => resultat.cas))];
process.stdout.write(
	`\n${resultats.length} vérifications, ${echecs.length} fausse(s)` +
		(casEchoues.length
			? ` dans ${casEchoues.length} cas :\n${casEchoues.map((nom) => `  - ${nom}`).join('\n')}\n`
			: '.\n')
);
if (echecs.length === 0) {
	process.stdout.write('Le garde-fou voit ce qu’il doit voir.\n');
} else {
	process.stderr.write('\nLE GARDE-FOU LAISSE PASSER CE QU’IL DEVRAIT VOIR.\n');
	process.exitCode = 1;
}
