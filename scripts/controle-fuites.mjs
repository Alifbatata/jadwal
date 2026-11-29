#!/usr/bin/env node
/**
 * Le garde-fou : refuse de laisser partir vers le dépôt public un texte qui parle de la machine.
 *
 * `gitleaks` cherche ce qui *ressemble* à un secret. Ce contrôle-ci cherche ce qui *est* interdit
 * ici : l'adresse du serveur, son nom, les autres services qu'il héberge, ses comptes, ses chemins.
 * Rien de tout cela n'a la forme d'un secret — une adresse IP est un nombre, un nom de service est
 * un mot — et rien de tout cela n'a sa place dans un dépôt public qui ne parle que de jadwal.
 *
 *     node scripts/controle-fuites.mjs --arbre        ce que git suit aujourd'hui (fichiers et index)
 *     node scripts/controle-fuites.mjs --historique   tous les commits, étiquettes et refs
 *     node scripts/controle-fuites.mjs --tout         les deux
 *     node scripts/controle-fuites.mjs --pousse       lit l'entrée du crochet pre-push
 *
 * **La liste des termes n'est pas dans ce dépôt, et n'y sera jamais.** Elle vit dans `PRIVE/`, le
 * dossier de celui qui exploite cette instance, ignoré par git ; ce fichier n'en connaît aucun terme.
 * Son chemin se donne une fois :
 *
 *     git config jadwal.termes-interdits <chemin absolu>
 *
 * ou, à défaut, par la variable d'environnement `JADWAL_TERMES_INTERDITS`. Sans liste, le contrôle
 * **refuse** plutôt que de laisser passer : un garde-fou qui s'efface quand il n'a pas ses données
 * ne garde rien, exactement comme le crochet de secrets refuse sans gitleaks.
 *
 * Qui contribue depuis son propre clone n'a pas de liste et n'a aucune infrastructure à protéger. Il
 * le dit une fois, explicitement — `git config jadwal.termes-interdits aucune` — et le contrôle se
 * tait. Un geste nommé et relisible, pas un `--no-verify` qui efface tous les contrôles à la fois.
 *
 * Ce qui est trouvé n'est **jamais recopié** dans la sortie : le contrôle affiche le fichier, la
 * ligne et le **numéro** du terme dans la liste. Un chemin ou un nom de référence qui porte un terme
 * s'affiche masqué. Autrement, refuser une fuite la publierait dans un journal de console, puis dans
 * un rapport, puis dans un cache.
 *
 * ## La liste
 *
 * Un terme par ligne. `#` en début de ligne, ou après un blanc, ouvre un commentaire jusqu'au bout
 * de la ligne. Une ligne peut finir par `| chemin, chemin@commit` : les chemins où ce terme a le
 * droit de paraître (voir `autorise`). Un terme vide, ou qui ne garde rien une fois plié, rend la
 * liste invalide : le contrôle refuse.
 *
 * ## Comment il cherche
 *
 * Il ne lit **pas** la sortie de `git grep`. Le 28 novembre 2026, la version d'avant coupait chaque
 * ligne de cette sortie aux deux-points pour en tirer le chemin, le numéro et la trouvaille : tout
 * terme qui porte des deux-points y perdait son début, ne correspondait plus à rien, et était jeté
 * sans un mot. Ce contrôle-ci lit lui-même les objets de git (`git cat-file --batch`) et les fichiers
 * suivis ; le chemin vient de l'arbre, le commit de l'historique, la ligne du texte. Aucun séparateur
 * qu'un terme ou un chemin pourrait contenir n'entre dans le calcul.
 *
 * Le texte et les termes sont comparés **pliés** (voir `plier`) : casse effacée pour tout Unicode,
 * forme NFKD sans ses accents ni ses caractères invisibles. Un terme de plusieurs mots se trouve
 * quels que soient les blancs entre eux, fin de ligne comprise, et même si la ligne suivante commence
 * par une marque de commentaire (`//`, `#`, `*`, `>`, `--`, `;`, `%`). Les fichiers binaires sont
 * relus aussi, en UTF-8 et en UTF-16 ; les noms de fichiers et de dossiers, les messages, les auteurs,
 * les étiquettes et les noms de références aussi.
 *
 * ## L'historique déjà publié
 *
 * Un terme entré dans l'historique poussé ne s'en retire qu'en le réécrivant ; ce dépôt ne le
 * réécrit plus (étape 20). Ces trouvailles-là se nomment, une à une, dans une liste d'empreintes
 * **acceptées**, tenue elle aussi hors du dépôt :
 *
 *     git config jadwal.historique-accepte <chemin absolu>      (ou JADWAL_HISTORIQUE_ACCEPTE)
 *
 * Une ligne par trouvaille : `<empreinte complète du commit>	<rang du terme>	<lieu>`, séparés par
 * des tabulations ; le lieu est le chemin du fichier, ou `(nom) <chemin>`, `(message de commit)`,
 * `(en-tête du commit)`. Elle ne vaut que pour ces commits-là : jamais pour l'arbre de travail, ni
 * pour un commit neuf qui ramènerait le même texte.
 *
 *     node scripts/controle-fuites.mjs --historique --proposer > <fichier>
 *
 * écrit la liste qu'il faudrait accepter pour que l'historique passe : elle se relit, puis se
 * configure, ou non. Un nom de fichier, une référence ou une étiquette qui porte un terme ne s'y
 * propose pas.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, lstatSync, readFileSync } from 'node:fs';

const git = (args, options = {}) =>
	execFileSync('git', args, {
		encoding: 'utf8',
		maxBuffer: 1024 * 1024 * 1024,
		stdio: ['pipe', 'pipe', 'pipe'],
		...options
	});

/** La valeur qui dit « je n'ai pas de liste, et c'est voulu ». Voir plus bas. */
export const AUCUNE = 'aucune';

/** Au-delà, un texte n'est pas relu : il est refusé, parce qu'il n'a pas été relu. */
const TAILLE_MAX = 256 * 1024 * 1024;

/** Une erreur qui se dit en une phrase, sans pile d'appels ni contenu relu. */
class Refus extends Error {}

function configuration(cle, variable) {
	let configure = '';
	try {
		configure = git(['config', '--get', cle]).trim();
	} catch {
		// `git config --get` sort 1 quand la clé n'existe pas.
	}
	return configure || process.env[variable] || '';
}

/**
 * Le chemin de la liste, tel que le poste le donne. L'épreuve du PDF des conditions le lit aussi :
 * le PDF quitte le poste, et les mêmes termes n'y ont pas leur place.
 */
export function cheminDeLaListe() {
	return configuration('jadwal.termes-interdits', 'JADWAL_TERMES_INTERDITS');
}

// ---------------------------------------------------------------------------------------------
// Plier et chercher.

const MARQUES = /[\p{M}\p{Cf}]/gu;
// Un texte sans rien hors de l'ASCII imprimable n'a ni accent ni casse à plier autrement.
const HORS_ASCII = /[^\t\n\r\x20-\x7e]/;

/**
 * La forme sous laquelle on compare : NFKD (les formes de compatibilité, pleine chasse ou
 * ligatures, rejoignent leur lettre), casse effacée, accents et caractères invisibles (trait
 * d'union conditionnel, espace sans chasse) retirés. Les fins de ligne restent : elles comptent les
 * lignes.
 */
export function plier(texte) {
	if (!HORS_ASCII.test(texte)) return texte.toLowerCase();
	return texte
		.normalize('NFKD')
		.toLowerCase()
		.normalize('NFKD')
		.replace(MARQUES, '')
		.replace(/ß/g, 'ss')
		.replace(/ς/g, 'σ');
}

// En mode `u`, seuls les caractères de syntaxe s'échappent : `\-` y est une erreur.
const echapper = (texte) => texte.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');

/**
 * Entre deux mots d'un terme : au moins un blanc, n'importe lesquels, fins de ligne comprises, et
 * en début de ligne une marque de commentaire qui continue la phrase de la ligne d'avant.
 */
const ENTRE_DEUX_MOTS = String.raw`(?=\s)(?:\s|^[ \t]*(?:\/\/+|#+|\*+|>+|--+|;+|%+))+`;

function compiler(texte) {
	const plie = plier(texte).replace(/\s+/gu, ' ').trim();
	if (!plie) return null;
	if (!plie.includes(' ')) return { plie, motif: null };
	return {
		plie,
		motif: new RegExp(plie.split(' ').map(echapper).join(ENTRE_DEUX_MOTS), 'gmu')
	};
}

/**
 * Les trouvailles d'un texte : le rang de chaque terme trouvé et la ligne où il commence. Le texte
 * trouvé n'est jamais rendu.
 */
export function chercher(texte, termes) {
	const plie = plier(texte);
	let debuts = null;
	const ligneDe = (index) => {
		if (!debuts) {
			debuts = [0];
			for (const coupure of plie.matchAll(/\r\n|\r|\n/g)) {
				debuts.push(coupure.index + coupure[0].length);
			}
		}
		let bas = 0;
		let haut = debuts.length - 1;
		while (bas < haut) {
			const milieu = (bas + haut + 1) >> 1;
			if (debuts[milieu] <= index) bas = milieu;
			else haut = milieu - 1;
		}
		return bas + 1;
	};

	const trouvailles = [];
	for (const terme of termes) {
		const lignes = new Set();
		if (terme.motif) {
			for (const occurrence of plie.matchAll(terme.motif)) lignes.add(ligneDe(occurrence.index));
		} else {
			for (
				let index = plie.indexOf(terme.plie);
				index !== -1;
				index = plie.indexOf(terme.plie, index + 1)
			) {
				lignes.add(ligneDe(index));
			}
		}
		for (const ligne of lignes) trouvailles.push({ rang: terme.rang, ligne });
	}
	return trouvailles;
}

/** Un contenu tel qu'on le relit : du texte, et pour un binaire ses lectures plausibles. */
function lectures(contenu) {
	const textes = [contenu.toString('utf8')];
	const bomLe = contenu[0] === 0xff && contenu[1] === 0xfe;
	const bomBe = contenu[0] === 0xfe && contenu[1] === 0xff;
	if (contenu.includes(0) || bomLe || bomBe) {
		textes.push(contenu.toString('utf16le'), contenu.subarray(1).toString('utf16le'));
	}
	return textes;
}

function chercherDansContenu(contenu, termes) {
	if (contenu.length > TAILLE_MAX) return [{ rang: 0, ligne: '—', tropGros: true }];
	const vues = new Map();
	for (const texte of lectures(contenu)) {
		for (const trouvaille of chercher(texte, termes)) {
			vues.set(`${trouvaille.rang}:${trouvaille.ligne}`, trouvaille);
		}
	}
	return [...vues.values()];
}

/**
 * Un nom (chemin, référence) tel qu'on peut l'afficher : chaque morceau qui porte un terme est
 * masqué, et le nom entier s'il en reste un.
 */
function masquer(nom, termes) {
	if (chercher(nom, termes).length === 0) return nom;
	const masque = nom
		.split('/')
		.map((morceau) => (chercher(morceau, termes).length > 0 ? '[masqué]' : morceau))
		.join('/');
	return chercher(masque, termes).length > 0 ? '[nom masqué]' : masque;
}

// ---------------------------------------------------------------------------------------------
// La liste.

/** Un terme, son rang dans la liste, et les chemins où il a le droit d'apparaître. */
export function lireListe(chemin) {
	let contenu;
	try {
		contenu = readFileSync(chemin, 'utf8');
	} catch (erreur) {
		throw new Refus(`la liste est illisible (${erreur.code ?? erreur.name}).`);
	}
	const termes = [];
	for (const [index, brut] of contenu.split(/\r\n|\r|\n/).entries()) {
		const ligne = brut
			.replace(/^\ufeff/, '')
			.replace(/(^|\s)#.*$/u, '$1')
			.trim();
		if (!ligne) continue;
		const morceaux = ligne.split('|');
		if (morceaux.length > 2) {
			throw new Refus(`ligne ${index + 1} de la liste : plus d'une barre verticale.`);
		}
		const texte = morceaux[0].trim();
		let compile;
		try {
			compile = texte ? compiler(texte) : null;
		} catch {
			// Le message d'une erreur d'expression régulière recopierait le terme.
			throw new Refus(`ligne ${index + 1} de la liste : terme impossible à chercher.`);
		}
		if (!compile) throw new Refus(`ligne ${index + 1} de la liste : terme vide.`);
		termes.push({
			rang: termes.length + 1,
			texte,
			minuscule: texte.toLowerCase(),
			...compile,
			autorises: (morceaux[1] ?? '')
				.split(',')
				.map((valeur) => valeur.trim())
				.filter(Boolean)
		});
	}
	return termes;
}

/**
 * Ce terme a-t-il le droit d'être là ?
 *
 * Une autorisation s'écrit `chemin` — partout — ou `chemin@commit`, et alors dans ce commit-là
 * seulement. Elle vaut pour le **contenu** de ce chemin exact : ni pour son nom, ni pour un message,
 * ni pour un autre chemin qui lui ressemble.
 */
function autorise(terme, chemin, commit) {
	return terme.autorises.some((permission) => {
		const [cheminPermis, commitPermis] = permission.split('@');
		if (cheminPermis !== chemin) return false;
		if (!commitPermis) return true;
		// Un préfixe court accepterait trop de commits : sept caractères au moins, comme git.
		if (commitPermis.length < 7) return false;
		return commit !== null && commit.startsWith(commitPermis);
	});
}

/** Les trouvailles de l'historique déjà publié, nommées une à une. Voir l'en-tête. */
function lireAcceptes() {
	const chemin = configuration('jadwal.historique-accepte', 'JADWAL_HISTORIQUE_ACCEPTE');
	if (!chemin) return { chemin: '', cles: new Set() };
	if (!existsSync(chemin)) {
		throw new Refus(`la liste de l'historique accepté est introuvable : ${chemin}`);
	}
	let contenu;
	try {
		contenu = readFileSync(chemin, 'utf8');
	} catch (erreur) {
		throw new Refus(
			`la liste de l'historique accepté est illisible (${erreur.code ?? erreur.name}).`
		);
	}
	const cles = new Set();
	for (const [index, brut] of contenu.split(/\r\n|\r|\n/).entries()) {
		const ligne = brut.replace(/^\ufeff/, '');
		if (!ligne.trim() || ligne.trimStart().startsWith('#')) continue;
		const [commit, rang, ...lieu] = ligne.split('\t');
		if (
			!/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(commit ?? '') ||
			!/^[1-9]\d*$/.test(rang ?? '') ||
			lieu.length === 0
		) {
			throw new Refus(
				`ligne ${index + 1} de l'historique accepté : il faut l'empreinte complète du commit, ` +
					'le rang du terme et le lieu, séparés par des tabulations.'
			);
		}
		cles.add(`${commit}\t${rang}\t${lieu.join('\t')}`);
	}
	return { chemin, cles };
}

// ---------------------------------------------------------------------------------------------
// Lire les objets de git.

/** Les objets demandés, lus par `git cat-file --batch`, par paquets d'au plus 64 Mo. */
function lireObjets(empreintes) {
	const objets = new Map();
	const uniques = [...new Set(empreintes)].filter((empreinte) => !objets.has(empreinte));
	if (uniques.length === 0) return objets;
	const tailles = new Map();
	for (const ligne of git(['cat-file', '--batch-check'], {
		input: `${uniques.join('\n')}\n`
	}).split('\n')) {
		const [empreinte, type, taille] = ligne.split(' ');
		if (!empreinte) continue;
		if (type === 'missing' || taille === undefined)
			throw new Refus(`un objet de git manque : ${empreinte}`);
		tailles.set(empreinte, { type, taille: Number(taille) });
	}
	let paquet = [];
	let poids = 0;
	const vider = () => {
		if (paquet.length === 0) return;
		const sortie = execFileSync('git', ['cat-file', '--batch'], {
			input: `${paquet.join('\n')}\n`,
			maxBuffer: 1024 * 1024 * 1024,
			stdio: ['pipe', 'pipe', 'pipe']
		});
		let curseur = 0;
		while (curseur < sortie.length) {
			const finEntete = sortie.indexOf(0x0a, curseur);
			const [empreinte, type, taille] = sortie
				.subarray(curseur, finEntete)
				.toString('utf8')
				.split(' ');
			const debut = finEntete + 1;
			const fin = debut + Number(taille);
			objets.set(empreinte, { type, contenu: sortie.subarray(debut, fin) });
			curseur = fin + 1;
		}
		paquet = [];
		poids = 0;
	};
	for (const empreinte of uniques) {
		const { type, taille } = tailles.get(empreinte);
		if (taille > TAILLE_MAX) {
			objets.set(empreinte, { type, contenu: null, tropGros: true });
			continue;
		}
		if (poids + taille > 64 * 1024 * 1024) vider();
		paquet.push(empreinte);
		poids += taille;
	}
	vider();
	return objets;
}

/** Les entrées d'un objet arbre : mode, nom, empreinte. */
function entreesDArbre(contenu, longueur) {
	const entrees = [];
	let curseur = 0;
	while (curseur < contenu.length) {
		const espace = contenu.indexOf(0x20, curseur);
		const nul = contenu.indexOf(0x00, espace);
		entrees.push({
			mode: contenu.subarray(curseur, espace).toString('utf8'),
			nom: contenu.subarray(espace + 1, nul).toString('utf8'),
			empreinte: contenu.subarray(nul + 1, nul + 1 + longueur).toString('hex')
		});
		curseur = nul + 1 + longueur;
	}
	return entrees;
}

/**
 * Ce qui relit les objets : arbres aplatis et trouvailles des blobs, gardés par empreinte. Un même
 * arbre, un même fichier ne se lisent qu'une fois, quel que soit le nombre de commits qui les portent.
 */
function lecteur(termes) {
	const arbres = new Map(); // empreinte → entrées
	const aplatis = new Map(); // empreinte → [{ chemin, empreinte, mode }]
	const blobs = new Map(); // empreinte → trouvailles
	const noms = new Map(); // chemin → trouvailles

	function chargerArbres(racines) {
		let aLire = racines.filter((empreinte) => !arbres.has(empreinte));
		while (aLire.length > 0) {
			const lus = lireObjets(aLire);
			const suivants = new Set();
			for (const [empreinte, objet] of lus) {
				if (objet.type !== 'tree')
					throw new Refus(`objet inattendu à la place d'un arbre : ${empreinte}`);
				const entrees = entreesDArbre(objet.contenu, empreinte.length / 2);
				arbres.set(empreinte, entrees);
				for (const entree of entrees) {
					if (entree.mode === '40000' && !arbres.has(entree.empreinte))
						suivants.add(entree.empreinte);
				}
			}
			aLire = [...suivants];
		}
	}

	function aplatir(empreinte) {
		const connu = aplatis.get(empreinte);
		if (connu) return connu;
		const fichiers = [];
		for (const entree of arbres.get(empreinte)) {
			if (entree.mode === '40000') {
				for (const fichier of aplatir(entree.empreinte)) {
					fichiers.push({ ...fichier, chemin: `${entree.nom}/${fichier.chemin}` });
				}
			} else {
				fichiers.push({ chemin: entree.nom, empreinte: entree.empreinte, mode: entree.mode });
			}
		}
		aplatis.set(empreinte, fichiers);
		return fichiers;
	}

	function chargerBlobs(empreintes) {
		const aLire = empreintes.filter((empreinte) => !blobs.has(empreinte));
		for (const [empreinte, objet] of lireObjets(aLire)) {
			blobs.set(
				empreinte,
				objet.tropGros
					? [{ rang: 0, ligne: '—', tropGros: true }]
					: chercherDansContenu(objet.contenu, termes)
			);
		}
	}

	function trouvaillesDuNom(chemin) {
		let trouvailles = noms.get(chemin);
		if (!trouvailles) {
			trouvailles = chercher(chemin, termes);
			noms.set(chemin, trouvailles);
		}
		return trouvailles;
	}

	/** Les fichiers d'un arbre (sans les sous-modules, qui vivent dans un autre dépôt). */
	function fichiers(arbre) {
		chargerArbres([arbre]);
		return aplatir(arbre);
	}

	return { chargerArbres, aplatir, chargerBlobs, fichiers, blobs, trouvaillesDuNom };
}

// ---------------------------------------------------------------------------------------------
// Les surfaces.

/** Ce que git suit aujourd'hui : chaque chemin, son contenu sur le disque, et ce qui est indexé. */
function controlerArbre(termes) {
	const racine = git(['rev-parse', '--show-toplevel']).trim();
	const index = git(['ls-files', '-z', '-s'])
		.split('\0')
		.filter(Boolean)
		.map((ligne) => {
			const tabulation = ligne.indexOf('\t');
			const [mode, empreinte] = ligne.slice(0, tabulation).split(' ');
			return { mode, empreinte, chemin: ligne.slice(tabulation + 1) };
		});
	const relire = lecteur(termes);
	relire.chargerBlobs(
		index.filter((entree) => entree.mode !== '160000').map((entree) => entree.empreinte)
	);

	const trouvailles = [];
	const vues = new Set();
	const noter = (trouvaille) => {
		const cle = `${trouvaille.lieu}\t${trouvaille.chemin}\t${trouvaille.ligne}\t${trouvaille.rang}`;
		if (vues.has(cle)) return;
		vues.add(cle);
		trouvailles.push(trouvaille);
	};
	for (const entree of index) {
		for (const { rang } of relire.trouvaillesDuNom(entree.chemin)) {
			noter({ lieu: 'nom', chemin: entree.chemin, ligne: '', rang });
		}
		if (entree.mode === '160000') continue;
		const contenus = [relire.blobs.get(entree.empreinte) ?? []];
		const surLeDisque = `${racine}/${entree.chemin}`;
		if (existsSync(surLeDisque) && lstatSync(surLeDisque).isFile()) {
			const taille = lstatSync(surLeDisque).size;
			contenus.push(
				taille > TAILLE_MAX
					? [{ rang: 0, ligne: '—', tropGros: true }]
					: chercherDansContenu(readFileSync(surLeDisque), termes)
			);
		}
		for (const trouvaille of contenus.flat()) {
			const terme = termes[trouvaille.rang - 1];
			if (terme && autorise(terme, entree.chemin, null)) continue;
			noter({
				lieu: trouvaille.tropGros ? 'trop gros' : 'contenu',
				chemin: entree.chemin,
				ligne: trouvaille.ligne,
				rang: trouvaille.rang
			});
		}
	}
	return trouvailles;
}

/** L'en-tête et le message d'un commit ou d'une étiquette, lus comme du texte. */
function chercherDansObjetTexte(contenu, termes) {
	const separation = contenu.indexOf('\n\n');
	const finEntete = separation === -1 ? contenu.length : separation;
	const entete = contenu.subarray(0, finEntete);
	const message = separation === -1 ? Buffer.alloc(0) : contenu.subarray(separation + 2);
	const enLatin1 = /^encoding (?!utf-?8\s*$)/im.test(entete.toString('utf8'));
	const relire = (morceau) => {
		const vues = new Map();
		const textes = [morceau.toString('utf8'), ...(enLatin1 ? [morceau.toString('latin1')] : [])];
		for (const texte of textes) {
			for (const trouvaille of chercher(texte, termes))
				vues.set(`${trouvaille.rang}:${trouvaille.ligne}`, trouvaille);
		}
		return [...vues.values()];
	};
	return { entete: relire(entete), message: relire(message) };
}

/**
 * Des commits : l'arbre entier de chacun (pas seulement ce qu'il change — un fichier entré il y a
 * trois commits part aussi), les noms de ses fichiers, son en-tête (auteurs, signatures, étiquettes
 * fusionnées) et son message.
 */
function controlerCommits(commits, termes, acceptes) {
	const relire = lecteur(termes);
	const objets = lireObjets(commits);
	const racines = new Map();
	for (const commit of commits) {
		const objet = objets.get(commit);
		if (objet.type !== 'commit')
			throw new Refus(`objet inattendu à la place d'un commit : ${commit}`);
		const arbre = /^tree ([0-9a-f]+)$/m.exec(objet.contenu.subarray(0, 200).toString('utf8'))?.[1];
		if (!arbre) throw new Refus(`commit sans arbre : ${commit}`);
		racines.set(commit, arbre);
	}
	relire.chargerArbres([...new Set(racines.values())]);
	const blobsVus = new Set();
	for (const arbre of new Set(racines.values())) {
		for (const fichier of relire.aplatir(arbre))
			if (fichier.mode !== '160000') blobsVus.add(fichier.empreinte);
	}
	relire.chargerBlobs([...blobsVus]);

	const trouvailles = [];
	let connues = 0;
	const noter = (trouvaille, cleAcceptee) => {
		if (acceptes.cles.has(`${trouvaille.commit}\t${trouvaille.rang}\t${cleAcceptee}`)) {
			connues += 1;
			return;
		}
		trouvailles.push({ ...trouvaille, cleAcceptee });
	};
	for (const commit of commits) {
		const { entete, message } = chercherDansObjetTexte(objets.get(commit).contenu, termes);
		for (const { rang, ligne } of entete) {
			noter(
				{ commit, lieu: 'en-tête', chemin: '(en-tête du commit)', ligne, rang },
				'(en-tête du commit)'
			);
		}
		for (const { rang, ligne } of message) {
			noter(
				{ commit, lieu: 'message', chemin: '(message de commit)', ligne, rang },
				'(message de commit)'
			);
		}
		for (const fichier of relire.aplatir(racines.get(commit))) {
			for (const { rang } of relire.trouvaillesDuNom(fichier.chemin)) {
				noter(
					{ commit, lieu: 'nom', chemin: fichier.chemin, ligne: '', rang },
					`(nom) ${fichier.chemin}`
				);
			}
			if (fichier.mode === '160000') continue;
			for (const trouvaille of relire.blobs.get(fichier.empreinte)) {
				const terme = termes[trouvaille.rang - 1];
				if (terme && autorise(terme, fichier.chemin, commit)) continue;
				noter(
					{
						commit,
						lieu: trouvaille.tropGros ? 'trop gros' : 'contenu',
						chemin: fichier.chemin,
						ligne: trouvaille.ligne,
						rang: trouvaille.rang
					},
					fichier.chemin
				);
			}
		}
	}
	return { trouvailles, connues };
}

/**
 * Une référence et ce qu'elle désigne quand ce n'est pas un commit : son nom, et pour une étiquette
 * annotée son en-tête et son message, jusqu'à ce qu'elle désigne (un arbre ou un fichier y compris).
 */
function trouvaillesDeReference(nom, termes) {
	return chercher(nom, termes).map(({ rang }) => ({
		lieu: 'référence',
		chemin: nom,
		ligne: '',
		rang
	}));
}

function controlerReference(nom, empreinte, termes) {
	const trouvailles = nom ? trouvaillesDeReference(nom, termes) : [];
	const relire = lecteur(termes);
	let courant = empreinte;
	for (let profondeur = 0; profondeur < 32; profondeur += 1) {
		const objet = lireObjets([courant]).get(courant);
		if (objet.type === 'commit') break;
		if (objet.type === 'tag') {
			const { entete, message } = chercherDansObjetTexte(objet.contenu, termes);
			for (const { rang, ligne } of [...entete, ...message]) {
				trouvailles.push({
					commit: courant,
					lieu: 'étiquette',
					chemin: '(étiquette)',
					ligne,
					rang
				});
			}
			courant = /^object ([0-9a-f]+)$/m.exec(objet.contenu.toString('utf8'))?.[1];
			if (!courant) throw new Refus(`étiquette sans objet : ${empreinte}`);
			continue;
		}
		const fichiers =
			objet.type === 'tree'
				? relire.fichiers(courant)
				: [{ chemin: '(fichier étiqueté)', empreinte: courant, mode: '100644' }];
		relire.chargerBlobs(
			fichiers.filter((fichier) => fichier.mode !== '160000').map((fichier) => fichier.empreinte)
		);
		for (const fichier of fichiers) {
			for (const { rang } of objet.type === 'tree' ? relire.trouvaillesDuNom(fichier.chemin) : []) {
				trouvailles.push({ commit: courant, lieu: 'nom', chemin: fichier.chemin, ligne: '', rang });
			}
			for (const { rang, ligne } of relire.blobs.get(fichier.empreinte) ?? []) {
				trouvailles.push({ commit: courant, lieu: 'contenu', chemin: fichier.chemin, ligne, rang });
			}
		}
		break;
	}
	return trouvailles;
}

function lignesDePoussee() {
	const lignes = [];
	for (const ligne of readFileSync(0, 'utf8').split('\n')) {
		const [refLocale, local, refDistante, distant] = ligne.trim().split(/\s+/);
		if (!refLocale || !local) continue;
		lignes.push({ refLocale, local, refDistante: refDistante ?? '', distant: distant ?? '' });
	}
	return lignes;
}

function commitsDe(plages) {
	if (plages.length === 0) return [];
	try {
		return git(['rev-list', ...plages])
			.split('\n')
			.filter(Boolean);
	} catch {
		throw new Refus(
			'git ne sait pas relire ce qui part (un commit distant inconnu ici ?). `git fetch`, puis recommencer.'
		);
	}
}

// ---------------------------------------------------------------------------------------------

function principal() {
	const modes = new Set(process.argv.slice(2));
	if (modes.size === 0) modes.add('--tout');
	if (modes.has('--tout')) {
		modes.add('--arbre');
		modes.add('--historique');
	}

	const chemin = cheminDeLaListe();

	// La sortie explicite. Ce garde-fou protège **l'exploitant de cette instance** d'une fuite de son
	// infrastructure ; quelqu'un qui contribue depuis son propre clone n'a pas de liste, n'a rien à
	// protéger, et ne doit pas se heurter à un mur à chaque poussée. Il lui faut un geste conscient,
	// nommé et relisible — pas un contournement silencieux, et pas non plus un `--no-verify`.
	if (chemin === AUCUNE) {
		process.stdout.write(
			`Garde-fou désactivé par « git config jadwal.termes-interdits ${AUCUNE} ».\n`
		);
		return 0;
	}

	if (!chemin || !existsSync(chemin)) {
		process.stderr.write(
			`\n  Contrôle refusé : la liste des termes interdits est introuvable.\n\n` +
				(chemin ? `  Chemin configuré : ${chemin}\n\n` : '') +
				`  Elle vit dans PRIVE/, le dossier qui ne quitte pas ce poste. Une fois :\n\n` +
				`      git config jadwal.termes-interdits "<racine du dépôt>/PRIVE/garde-fou/termes-interdits.txt"\n\n` +
				`  Ce dépôt est public : sans cette liste, rien ne relit ce qui en part.\n\n` +
				`  Vous contribuez depuis votre propre clone et n'avez aucune infrastructure à\n` +
				`  protéger ? Dites-le une fois, explicitement :\n\n` +
				`      git config jadwal.termes-interdits ${AUCUNE}\n\n`
		);
		return 1;
	}

	const termes = lireListe(chemin);
	if (termes.length === 0) {
		process.stderr.write(`\n  Contrôle refusé : ${chemin} ne contient aucun terme.\n\n`);
		return 1;
	}
	const acceptes = lireAcceptes();

	const trouvailles = [];
	const surfaces = [];
	let connues = 0;

	if (modes.has('--arbre')) {
		surfaces.push("l'arbre de travail");
		trouvailles.push(...controlerArbre(termes));
	}

	let commits = [];
	if (modes.has('--pousse')) {
		const lignes = lignesDePoussee();
		const plages = [];
		for (const { refLocale, local, refDistante, distant } of lignes) {
			if (/^0+$/.test(local)) continue; // suppression d'une référence : rien ne part
			// Le nom local et le nom distant : c'est le second qui sera publié, mais le premier dit
			// souvent la même chose.
			for (const nom of new Set([refLocale, refDistante].filter(Boolean))) {
				trouvailles.push(...trouvaillesDeReference(nom, termes));
			}
			trouvailles.push(...controlerReference('', local, termes));
			const cible = git(['rev-parse', `${local}^{}`]).trim();
			if (git(['cat-file', '-t', cible]).trim() === 'commit') {
				plages.push(/^0+$/.test(distant) || !distant ? cible : `${distant}..${cible}`);
			}
		}
		commits = commitsDe(plages);
		surfaces.push(lignes.length === 0 ? 'rien à pousser' : `${commits.length} commit(s) à pousser`);
	} else if (modes.has('--historique')) {
		commits = git(['rev-list', '--all']).split('\n').filter(Boolean);
		const references = git(['for-each-ref', '--format=%(objectname) %(refname)'])
			.split('\n')
			.filter(Boolean)
			.map((ligne) => {
				const espace = ligne.indexOf(' ');
				return { empreinte: ligne.slice(0, espace), nom: ligne.slice(espace + 1) };
			});
		for (const { empreinte, nom } of references)
			trouvailles.push(...controlerReference(nom, empreinte, termes));
		surfaces.push(
			`${commits.length} commit(s) et ${references.length} référence(s) de l'historique`
		);
	}

	if (commits.length > 0) {
		const resultat = controlerCommits(commits, termes, acceptes);
		trouvailles.push(...resultat.trouvailles);
		connues = resultat.connues;
	}

	const surface = surfaces.join(' et ');

	// La liste à accepter, proposée : une ligne par trouvaille d'un commit, au format que lit
	// `jadwal.historique-accepte`. Elle s'écrit sur la sortie standard, se relit, et ne vaut rien
	// tant que personne ne la configure. Un nom de fichier qui porte un terme ne s'y écrit pas :
	// la ligne recopierait le terme.
	if (modes.has('--proposer')) {
		const proposables = trouvailles.filter(
			(trouvaille) => trouvaille.commit && trouvaille.cleAcceptee && trouvaille.lieu !== 'nom'
		);
		const lignes = [...new Set(proposables.map((t) => `${t.commit}\t${t.rang}\t${t.cleAcceptee}`))];
		process.stdout.write(
			`# Proposé par controle-fuites.mjs --proposer : ${lignes.length} ligne(s) pour ` +
				`${proposables.length} trouvaille(s) dans ${surface}.\n` +
				`${lignes.map((ligne) => `${ligne}\n`).join('')}`
		);
		const restent = trouvailles.length - proposables.length;
		if (restent > 0) {
			process.stderr.write(
				`\n  ${restent} trouvaille(s) ne se proposent pas (noms, références, étiquettes, fichiers trop gros) :\n` +
					`  les relire une à une avec le contrôle sans --proposer.\n\n`
			);
			return 1;
		}
		return 0;
	}

	const dontConnues =
		connues > 0 ? ` ${connues} trouvaille(s) connue(s), acceptée(s) dans ${acceptes.chemin}.` : '';
	if (trouvailles.length === 0) {
		process.stdout.write(
			`Garde-fou : ${termes.length} termes cherchés dans ${surface}. Aucune trouvaille.${dontConnues}\n`
		);
		return 0;
	}

	// Une trouvaille qui revient dans plusieurs commits (le même fichier, la même ligne) ne s'écrit
	// qu'une fois, avec le nombre de commits qui la portent.
	const groupes = new Map();
	for (const trouvaille of trouvailles) {
		const cle = `${trouvaille.lieu}\t${trouvaille.chemin}\t${trouvaille.ligne}\t${trouvaille.rang}`;
		const groupe = groupes.get(cle) ?? { ...trouvaille, commits: new Set() };
		if (trouvaille.commit) groupe.commits.add(trouvaille.commit);
		groupes.set(cle, groupe);
	}

	process.stderr.write(
		`\n  Refusé : ${trouvailles.length} trouvaille(s) dans ${surface}.${dontConnues}\n\n` +
			`  Les termes ne sont pas recopiés ici — les afficher, ce serait les publier. Le numéro\n` +
			`  renvoie au terme de même rang dans ${chemin} (lignes de commentaire non comptées).\n\n`
	);
	for (const groupe of groupes.values()) {
		const nom = groupe.chemin.startsWith('(') ? groupe.chemin : masquer(groupe.chemin, termes);
		const premier = [...groupe.commits][0];
		const ou = premier ? `${premier.slice(0, 10)}:${nom}` : nom;
		const suite =
			groupe.lieu === 'nom'
				? '  (nom)'
				: groupe.lieu === 'référence'
					? '  (référence)'
					: groupe.lieu === 'trop gros'
						? '  (trop gros pour être relu)'
						: `:${groupe.ligne}`;
		const tous = [...groupe.commits].map((commit) => commit.slice(0, 10));
		const autres =
			tous.length > 1
				? `  (${tous.length} commits : ${tous.slice(0, 8).join(', ')}${tous.length > 8 ? ', …' : ''})`
				: '';
		const rang =
			groupe.lieu === 'trop gros'
				? 'aucun terme : refusé faute de relecture'
				: `terme n°${groupe.rang}`;
		process.stderr.write(`      ${ou}${suite}  →  ${rang}${autres}\n`);
	}
	if (commits.length > 0) {
		const parRang = new Map();
		for (const trouvaille of trouvailles) {
			if (!trouvaille.commit) continue;
			const compte = parRang.get(trouvaille.rang) ?? { trouvailles: 0, commits: new Set() };
			compte.trouvailles += 1;
			compte.commits.add(trouvaille.commit);
			parRang.set(trouvaille.rang, compte);
		}
		if (parRang.size > 0) {
			process.stderr.write('\n  Par terme :\n');
			for (const [rang, compte] of [...parRang].sort(([a], [b]) => a - b)) {
				process.stderr.write(
					`      terme n°${rang}  :  ${compte.trouvailles} trouvaille(s) dans ${compte.commits.size} commit(s)\n`
				);
			}
		}
	}
	process.stderr.write(
		`\n  Une fuite poussée ne se rattrape pas : elle subsiste dans des journaux et des caches\n` +
			`  que ce dépôt ne contrôle pas. Réécrire le texte, pas seulement remplacer le mot.\n\n`
	);
	return 1;
}

function main() {
	try {
		return principal();
	} catch (erreur) {
		// Ni pile d'appels ni message brut de git : l'un et l'autre peuvent citer un chemin.
		const raison =
			erreur instanceof Refus
				? erreur.message
				: `erreur inattendue (${erreur.code ?? erreur.name}).`;
		process.stderr.write(`\n  Contrôle refusé : ${raison}\n\n`);
		return 1;
	}
}

// Importé par l'épreuve du PDF, ce fichier ne contrôle rien ; lancé, il contrôle.
if (import.meta.main) process.exitCode = main();
