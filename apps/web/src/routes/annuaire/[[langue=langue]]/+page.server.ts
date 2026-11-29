// L'annuaire (étape 26, ADR 0060, docs/maquettes/public-annuaire.md) : chercher une organisation par
// son nom ou sa localité, sans JavaScript, et garder son choix sur l'appareil.
//
// La langue est celle de l'adresse, jamais devinée : `/annuaire` en français, `/annuaire/de`… Rien
// ne lit la session : la page est publique (`hooks.server.ts`).
//
// Le seul cookie que la page pose est celui du choix, et seulement quand la personne appuie sur
// « Garder ce choix » ; « Oublier ce choix » le retire. La page dépend donc de ce cookie : elle ne se
// garde dans aucun cache partagé.

import { error, fail } from '@sveltejs/kit';
import { adresseDeLAnnuaire, SIGNES_AU_PLUS } from '#lib/annuaire.js';
import { isLangue, LANGUES, type Langue } from '#lib/i18n.js';
import {
	chercher,
	choixGarde,
	COOKIE_DU_CHOIX,
	dansLAnnuaire,
	lireRecherche,
	optionsDuChoix,
	pagesDe
} from '#lib/server/annuaire.js';
import type { Actions, PageServerLoad } from './$types.js';

function langueDe(segment: string | undefined): Langue {
	return segment && isLangue(segment) ? segment : 'fr';
}

/** L'adresse de l'annuaire dans une langue, la page gardée quand elle n'est pas la première. */
function adresseDe(langue: Langue, page: number): string {
	return adresseDeLAnnuaire(langue, { page });
}

export const load: PageServerLoad = async (event) => {
	const langue = langueDe(event.params.langue);
	// La langue du document, que le hook écrit sur `<html>`, avec son sens.
	event.locals.langue = langue;
	event.setHeaders({ 'cache-control': 'private, no-store' });

	const recherche = lireRecherche(event.url.searchParams);
	if ('refus' in recherche)
		error(400, { message: 'Bad Request', langue, annuaire: recherche.refus });

	const garde = await choixGarde(event.cookies, event.url);
	const { total, organisations } = await chercher(recherche);
	const origine = event.url.origin;
	return {
		langue,
		q: recherche.q,
		page: recherche.page,
		pages: pagesDe(total),
		total,
		organisations,
		garde,
		signesAuPlus: SIGNES_AU_PLUS,
		// Une recherche n'est pas une page à garder dans un moteur ; la liste, si (ADR 0029).
		indexable: recherche.q === '',
		canonical: new URL(adresseDe(langue, recherche.page), origine).toString(),
		alternates: [
			...LANGUES.map((autre) => ({
				hreflang: autre,
				href: new URL(adresseDe(autre, recherche.page), origine).toString()
			})),
			{ hreflang: 'x-default', href: new URL(adresseDe('fr', recherche.page), origine).toString() }
		]
	};
};

export const actions: Actions = {
	/**
	 * Garder le choix : le cookie ne porte que l'identifiant d'URL, et seulement d'une organisation
	 * de l'annuaire. Une organisation qui l'a quitté entre-temps n'est pas gardée.
	 */
	garder: async (event) => {
		const form = await event.request.formData();
		const trouvee = await dansLAnnuaire(String(form.get('slug') ?? ''));
		if (!trouvee) return fail(400, { partie: true });
		event.cookies.set(COOKIE_DU_CHOIX, trouvee.slug, optionsDuChoix(event.url));
		return { garde: true };
	},
	/** Oublier le choix : le cookie est retiré, et l'appareil ne garde plus rien. */
	oublier: async (event) => {
		event.cookies.delete(COOKIE_DU_CHOIX, { path: optionsDuChoix(event.url).path });
		return { oublie: true };
	}
};
