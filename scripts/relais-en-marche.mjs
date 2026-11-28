/**
 * L'image du relais du direct, construite et lancée comme en production (ADR 0059).
 *
 * Trois épreuves s'en servent : `eprouver-relais.mjs`, qui éprouve l'image elle-même,
 * `eprouver-direct.mjs`, qui la met derrière le poste « Diffuser » dans Chrome quand
 * `JADWAL_DIRECT_RELAIS_IMAGE` la nomme, et `infra/charge/direct.mjs`, qui la charge. Elles doivent
 * la lancer de la même façon, avec le durcissement du fichier Compose de production, sans quoi l'une
 * prouverait ce que l'autre ne fait pas.
 */
import { spawnSync } from 'node:child_process';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const racine = resolve(dirname(fileURLToPath(import.meta.url)), '..');

/** Le `Dockerfile` du relais. Le contexte de construction est la racine du dépôt. */
export const DOCKERFILE_DU_RELAIS = join(racine, 'apps', 'live', 'Dockerfile');

/** Le port où le relais écoute **dans son conteneur** : l'image le pose (`ENV`). */
export const PORT_DANS_LE_CONTENEUR = 8080;

/** Le dossier du compteur dans l'image : le volume du fichier Compose le reprend. */
export const DOSSIER_DU_COMPTEUR = '/app/etat';

/**
 * Construit l'image. Le résultat est celui de `spawnSync` : la construction écrit sur sa sortie
 * d'erreur, et c'est à l'appelant d'en garder ce qui l'intéresse.
 */
export function construireImageDuRelais(etiquette) {
	return spawnSync('docker', ['build', '--file', DOCKERFILE_DU_RELAIS, '--tag', etiquette, '.'], {
		cwd: racine,
		stdio: ['ignore', 'pipe', 'pipe'],
		encoding: 'utf8',
		maxBuffer: 64 * 1024 * 1024
	});
}

/**
 * Les arguments de `docker run` pour le relais, durci comme le service `live` du fichier Compose :
 * système de fichiers en lecture seule, aucune capacité, aucun gain de droits. Le compteur va sur
 * un `tmpfs` : ces épreuves-là ne relancent pas le relais pour relire son compte, `eprouver-relais`
 * le fait, sur le vrai volume.
 *
 * @param {object} options
 * @param {string} options.image
 * @param {string} options.nom le nom du conteneur
 * @param {Record<string, string>} options.environnement les variables `JADWAL_LIVE_*`
 * @param {string} [options.publication] la valeur de `--publish`, ou rien
 * @param {string} [options.reseau] le réseau Docker, ou celui par défaut
 */
export function argumentsDuRelais({ image, nom, environnement, publication, reseau }) {
	return [
		'run',
		'--rm',
		'--name',
		nom,
		'--read-only',
		'--cap-drop',
		'ALL',
		'--security-opt',
		'no-new-privileges:true',
		'--tmpfs',
		`${DOSSIER_DU_COMPTEUR}:size=1m,uid=1000,gid=1000,mode=0700`,
		...(reseau ? ['--network', reseau] : []),
		...(publication ? ['--publish', publication] : []),
		...Object.entries(environnement).flatMap(([cle, valeur]) => ['--env', `${cle}=${valeur}`]),
		image
	];
}
