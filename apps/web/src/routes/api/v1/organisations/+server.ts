// L'annuaire, pour un programme (ADR 0060, `docs/API.md`) : les organisations qui ont choisi d'y
// paraître, par nom ou par localité, vingt par page. Les mêmes bornes que la page `/annuaire`, la même
// recherche, et la forme d'erreur de toute l'API.

import type { RequestHandler } from './$types.js';
import { PAGES_AU_PLUS, PAR_PAGE, SIGNES_AU_PLUS } from '#lib/annuaire.js';
import {
	allowRequest,
	publicError,
	publicOptions,
	publicResponse,
	tooManyRequests
} from '#lib/server/api.js';
import { chercher, lireRecherche } from '#lib/server/annuaire.js';
import { etagOf } from '#lib/server/public.js';

/**
 * Cinq minutes, comme les réglages d'affichage : une organisation qui quitte l'annuaire en sort vite,
 * et une panne du serveur ne vide pas la liste d'un client qui l'a déjà.
 */
const CACHE_ANNUAIRE = 'public, max-age=300, stale-while-revalidate=86400';

export const GET: RequestHandler = async (event) => {
	if (!(await allowRequest(event))) return tooManyRequests();
	const recherche = lireRecherche(event.url.searchParams);
	if ('refus' in recherche) {
		return recherche.refus === 'query_too_long'
			? publicError(400, 'query_too_long', `q must be ${SIGNES_AU_PLUS} characters or less.`)
			: publicError(400, 'page_out_of_range', `page must be ${PAGES_AU_PLUS} or less.`);
	}
	const { total, organisations } = await chercher(recherche);
	const corps = JSON.stringify({
		query: recherche.q,
		page: recherche.page,
		pageSize: PAR_PAGE,
		total,
		organizations: organisations.map(({ slug, name, locality }) => ({ slug, name, locality }))
	});
	// L'empreinte de ce qui est servi : la liste change, l'empreinte aussi, suppression comprise.
	return publicResponse(event, corps, {
		cacheControl: CACHE_ANNUAIRE,
		etag: etagOf(corps, 'directory')
	});
};

export const OPTIONS: RequestHandler = () => publicOptions();
