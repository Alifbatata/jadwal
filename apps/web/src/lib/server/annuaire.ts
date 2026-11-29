// L'annuaire (étape 26, ADR 0060, docs/maquettes/public-annuaire.md) : la recherche, ses bornes, et
// le choix gardé sur l'appareil. La page `/annuaire` et la route `/api/v1/organisations` lisent les
// mêmes bornes ici, et la même recherche.
//
// Rien ne filtre ici ce que l'annuaire montre : la fonction `jadwal.public_directory()` ne rend que
// les organisations actives qui ont choisi d'y paraître, et seulement leur identifiant d'URL, leur
// nom et leur localité. Elle rend sa liste entière avant que la recherche la filtre : les conditions
// de la recherche ne voient jamais une organisation absente.

import type { Cookies } from '@sveltejs/kit';
import { sql } from '@jadwal/db';
import { PAGES_AU_PLUS, PAR_PAGE, SIGNES_AU_PLUS } from '#lib/annuaire.js';
import { publicDatabase } from './public.js';

/** La forme d'un identifiant d'URL (`organization_slug_ck`) : autre chose n'est ni cherché ni gardé. */
const FORME_D_UN_IDENTIFIANT = /^[a-z0-9]+(-[a-z0-9]+)*$/;

/** Une organisation telle que l'annuaire la montre : rien d'autre. */
export interface EntreeDeLAnnuaire {
	slug: string;
	name: string;
	locality: string;
}

/** Ce qu'une adresse demande à l'annuaire, une fois lu et borné. */
export interface Recherche {
	/** Vide : tout l'annuaire. */
	q: string;
	page: number;
}

/** Les deux refus, nommés comme l'API les rend. */
export type RefusDeRecherche = 'query_too_long' | 'page_out_of_range';

/**
 * La recherche que demande l'adresse : `q`, sans blancs autour ni répétés, en forme normalisée ; et
 * `page`. Une page illisible est ignorée, comme `from` et `to` dans l'API : c'est la première. Une
 * recherche trop longue, ou une page lisible mais après la centième, est refusée : elle dit une
 * intention, et y répondre autre chose sans le dire serait mentir (`docs/API.md`).
 */
export function lireRecherche(
	parametres: URLSearchParams
): Recherche | { refus: RefusDeRecherche; q: string } {
	const q = (parametres.get('q') ?? '').normalize('NFC').trim().replace(/\s+/gu, ' ');
	if ([...q].length > SIGNES_AU_PLUS) return { refus: 'query_too_long', q: '' };
	const brute = parametres.get('page') ?? '';
	const page = /^[0-9]{1,9}$/.test(brute) ? Number(brute) : 1;
	if (page > PAGES_AU_PLUS) return { refus: 'page_out_of_range', q };
	return { q, page: Math.max(page, 1) };
}

/**
 * Le motif `ILIKE` d'une recherche : ses jokers se cherchent comme des lettres. Le caractère
 * d'échappement est le point d'exclamation, et non l'antislash par défaut : le motif s'écrit sans
 * qu'un antislash ait à traverser une chaîne.
 */
export function motifDe(q: string): string {
	return `%${q.replace(/[!%_]/gu, (joker) => `!${joker}`)}%`;
}

export interface Resultats {
	total: number;
	organisations: EntreeDeLAnnuaire[];
}

function rows<T>(result: unknown): T[] {
	if (Array.isArray(result)) return result as T[];
	const inner = (result as { rows?: unknown[] }).rows;
	return Array.isArray(inner) ? (inner as T[]) : [];
}

/**
 * Une page de l'annuaire, et le nombre d'organisations qui répondent. Sans recherche, tout
 * l'annuaire. Le même ordre partout : le nom, puis la localité, sans égard à la casse, puis
 * l'identifiant d'URL, pour qu'une page ne dépende pas du hasard des égalités.
 */
export async function chercher(recherche: Recherche): Promise<Resultats> {
	const motif = recherche.q === '' ? null : motifDe(recherche.q);
	const condition =
		motif === null
			? sql`true`
			: sql`("name" ilike ${motif} escape '!' or "locality" ilike ${motif} escape '!')`;
	const lignes = rows<EntreeDeLAnnuaire & { total: string | number }>(
		await publicDatabase().execute(sql`
			select "slug", "name", "locality", count(*) over () as "total"
			from jadwal.public_directory()
			where ${condition}
			order by lower("name"), lower("locality"), "slug"
			limit ${PAR_PAGE} offset ${(recherche.page - 1) * PAR_PAGE}
		`)
	);
	// Une page après la dernière ne rend aucune ligne, donc aucun total : on le compte à part.
	const total =
		lignes.length > 0
			? Number(lignes[0]?.total)
			: Number(
					rows<{ total: string | number }>(
						await publicDatabase().execute(sql`
							select count(*) as "total" from jadwal.public_directory() where ${condition}
						`)
					)[0]?.total ?? 0
				);
	return {
		total,
		organisations: lignes.map(({ slug, name, locality }) => ({ slug, name, locality }))
	};
}

/** Le nombre de pages d'un résultat, une au moins, cent au plus. */
export function pagesDe(total: number): number {
	return Math.min(Math.max(Math.ceil(total / PAR_PAGE), 1), PAGES_AU_PLUS);
}

/** Une organisation de l'annuaire, par son identifiant d'URL, ou `undefined`. */
export async function dansLAnnuaire(slug: string): Promise<EntreeDeLAnnuaire | undefined> {
	if (!FORME_D_UN_IDENTIFIANT.test(slug)) return undefined;
	return rows<EntreeDeLAnnuaire>(
		await publicDatabase().execute(sql`
			select "slug", "name", "locality" from jadwal.public_directory() where "slug" = ${slug}
		`)
	)[0];
}

// ---------------------------------------------------------------------------------------------
// Le choix gardé sur l'appareil (ADR 0060)
// ---------------------------------------------------------------------------------------------

/** Le cookie du choix. Il ne porte que l'identifiant d'URL de l'organisation choisie. */
export const COOKIE_DU_CHOIX = 'jadwal_organisation';
/** Un an, comme le choix de la langue de l'espace. */
const UN_AN = 31_536_000;

/**
 * Les options du cookie : envoyé aux seules adresses `/annuaire`, jamais aux pages des
 * organisations, à l'API ni au widget ; invisible du JavaScript d'une page ; jamais envoyé depuis
 * un autre site, sauf en suivant un lien ; en HTTPS seulement quand le service l'est.
 */
export function optionsDuChoix(url: URL) {
	return {
		path: '/annuaire',
		httpOnly: true,
		sameSite: 'lax' as const,
		secure: url.protocol === 'https:',
		maxAge: UN_AN
	};
}

/**
 * Le choix gardé sur cet appareil, s'il désigne encore une organisation de l'annuaire. Sinon, le
 * cookie est retiré : une organisation qui a quitté l'annuaire, ou qui est suspendue, n'est plus
 * gardée, et l'appareil ne garde rien de plus.
 */
export async function choixGarde(cookies: Cookies, url: URL): Promise<EntreeDeLAnnuaire | null> {
	const slug = cookies.get(COOKIE_DU_CHOIX);
	if (slug === undefined) return null;
	const trouvee = await dansLAnnuaire(slug);
	if (trouvee) return trouvee;
	cookies.delete(COOKIE_DU_CHOIX, { path: optionsDuChoix(url).path });
	return null;
}
