// Le choix de la langue de l'annuaire (ADR 0060) : la même liste déroulante, dans un formulaire
// `GET`, que sur la page d'une organisation (`#lib/public/ChoixDeLangue.svelte`). Chaque choix est
// l'adresse de l'annuaire dans cette langue, recherche comprise ; cette route y renvoie.
//
// L'adresse vient du navigateur, donc de n'importe qui : elle n'est suivie que si elle reste dans
// l'annuaire, sur ce service. Toute autre renvoie à l'annuaire en français.

import { redirect } from '@sveltejs/kit';
import { isLangue } from '#lib/i18n.js';
import type { RequestHandler } from './$types.js';

/** `/annuaire`, ou `/annuaire/<langue>` pour une des cinq langues : rien d'autre. */
function dansLAnnuaire(chemin: string): boolean {
	if (chemin === '/annuaire') return true;
	const langue = chemin.startsWith('/annuaire/') ? chemin.slice('/annuaire/'.length) : '';
	return isLangue(langue);
}

export const GET: RequestHandler = ({ url }) => {
	let vers: URL;
	try {
		vers = new URL(url.searchParams.get('vers') ?? '', url.origin);
	} catch {
		redirect(303, '/annuaire');
	}
	if (vers.origin !== url.origin || !dansLAnnuaire(vers.pathname)) redirect(303, '/annuaire');
	redirect(303, `${vers.pathname}${vers.search}`);
};
