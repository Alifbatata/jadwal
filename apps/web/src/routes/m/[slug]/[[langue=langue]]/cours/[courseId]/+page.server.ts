// La page d'un cours, à son propre lien (docs/maquettes/public-cours.md).
//
// Elle existe pour deux raisons : c'est ce qu'on partage dans un message, et c'est ce qu'un moteur
// de recherche indexe. Un cours non publié, ou d'une organisation suspendue, répond comme un cours
// qui n'existe pas — le rôle public ne le voit pas, donc il n'y a rien à filtrer ici.

import { aDesInfos } from '#lib/public/infos.js';
import { expandOccurrences, todayInZone, type IsoDate } from '@jadwal/core';
import type { PageServerLoad } from './$types.js';
import { CACHE_PROGRAMME } from '#lib/server/api.js';
import {
	publicReader,
	readPublicCourses,
	readPublicPauses,
	readPublicPrayerDays,
	tableDesPrieres,
	type Langue,
	withPublicOrganisation
} from '#lib/server/public.js';
import { toException, toSchedule } from '#lib/server/programme.js';
import { nextDates } from '#lib/server/serialise.js';
import { appliquerVendredi, sessionsDuVendredi } from '#lib/server/vendredi.js';
import {
	appareilDuVisiteur,
	infosDe,
	introuvable,
	languesProposees,
	publicContext,
	referencement
} from '#lib/server/pages.js';
import { lienCours, lienFluxCours } from '#lib/public/liens.js';
import { sql } from '@jadwal/db';

/** Dix dates à venir : au-delà, personne ne lit (docs/maquettes/public-cours.md). */
const PROCHAINES = 10;

export const load: PageServerLoad = (event) =>
	withPublicOrganisation(event.params.slug, async () => {
		const { organisation, langue } = await publicContext(event);
		const courseId = event.params.courseId;
		const courses = await readPublicCourses(organisation.id, langue as Langue);
		const cours = courses.find((candidat) => candidat.id === courseId);
		// L'organisation est connue : son 404 parle la langue de la page, par défaut comprise.
		if (!cours) introuvable(event, langue);

		const today = todayInZone(organisation.time_zone, new Date());
		const pauses = await readPublicPauses(organisation.id);
		const exceptions = (
			(await publicReader().execute(sql`
			select "id", "course_id", "date"::text, "kind", "to_date"::text, "to_start"::text
			from "session_exception"
			where "organization_id" = ${organisation.id} and "course_id" = ${courseId}
		`)) as unknown as Parameters<typeof toException>[0][]
		).map(toException);

		// Le flux de ce seul cours (ADR 0028). La langue ne figure dans l'adresse que si elle n'est pas
		// celle de l'organisation : une adresse qu'on copie à la main gagne à rester courte.
		const demandee = langue === organisation.default_language ? undefined : langue;
		const fluxHttps = new URL(
			lienFluxCours(organisation.slug, courseId, demandee),
			event.url.origin
		).toString();

		const moteur = referencement(event, organisation, langue, (autre) =>
			lienCours(
				{
					slug: organisation.slug,
					langue: autre,
					langueParDefaut: organisation.default_language
				},
				courseId
			)
		);

		// « Ajouter ce cours à mon agenda » propose d'abord ce que l'appareil sait ouvrir (étape 18,
		// retour E1), comme la page d'abonnement.
		const { appareil, tousLesChoix } = appareilDuVisiteur(event);

		// Une séance déplacée le même jour, à une autre heure : la page dit un changement d'heure, avec
		// l'heure d'avant (relecture du lot 4), et non « Date exceptionnelle » pour une date qui n'a pas
		// changé. L'heure d'avant est celle que la règle du cours donne ce jour-là. Pour un cours qui suit
		// une prière, elle vient des heures de prière des seuls jours où une séance a changé d'heure, lues
		// comme pour la vue Semaine : les trois sources résolues, et le vendredi, l'heure de la dernière
		// session du vendredi à la place de l'iqama du Dhuhr (relecture du lot 5). Les autres séances
		// gardent leur règle, « 15 min après Maghrib », comme avant. Un jour qu'aucune source ne couvre
		// laisse l'heure d'avant inconnue, comme dans la vue Semaine.
		const schedule = toSchedule(cours);
		// Une séance annulée figure dans les prochaines dates, barrée, avec la marque de la vue Semaine
		// (docs/maquettes/public-cours.md) : elle compte parmi les dix, à sa date (étape 19, lot 2). Une
		// séance déplacée puis annulée y figure à sa nouvelle date et à sa nouvelle heure : l'exception
		// est lue quelle que soit sa date, et l'expansion la rend là (étape 20, C2).
		const prochaines = nextDates(schedule, exceptions, pauses, today, PROCHAINES, {
			includeCancelled: true
		});
		const memeJour = prochaines
			.filter((seance) => seance.status === 'moved_here' && seance.originalDate === seance.date)
			.map((seance) => seance.date);
		const premier = memeJour[0];
		const dernier = memeJour.at(-1);
		const prieres =
			schedule.timing.kind === 'prayer' && organisation.prayer_module && premier && dernier
				? appliquerVendredi(
						tableDesPrieres(await readPublicPrayerDays(organisation.id, premier, dernier)),
						sessionsDuVendredi(courses)
					)
				: null;
		const heureDAvant = (date: IsoDate): string | null =>
			expandOccurrences({
				schedules: [schedule],
				range: { from: date, to: date },
				...(prieres ? { prayerTimes: (jour: IsoDate) => prieres.get(jour) } : {})
			})[0]?.start ?? null;

		event.setHeaders({ 'cache-control': CACHE_PROGRAMME });
		// La langue du document, que le hook écrit sur `<html>` (voir la page du programme). Le 404
		// d'un cours inconnu la pose lui-même, par `introuvable`, avec le texte de la page d'erreur.
		event.locals.langue = langue;
		return {
			canonical: moteur.canonical,
			alternates: moteur.alternates,
			// L'onglet des prières de la navigation principale, si le module est allumé (étape 24).
			avecPrieres: organisation.prayer_module,
			// L'onglet des infos de la navigation principale, si l'organisation en a saisi (étape 24).
			avecInfos: aDesInfos(infosDe(organisation)),
			appareil,
			tousLesChoix,
			flux: {
				https: fluxHttps,
				webcal: fluxHttps.replace(/^https?:/, 'webcal:'),
				// Le nom que le flux d'un seul cours donne déjà à son calendrier (`buildAgenda`) : Outlook
				// le reprend, et les deux listes d'agendas se ressemblent.
				nom: cours.title ? `${organisation.name} – ${cours.title}` : organisation.name
			},
			organisation: {
				slug: organisation.slug,
				name: organisation.name,
				accentColor: organisation.accent_color,
				defaultLanguage: organisation.default_language
			},
			langue,
			langues: languesProposees(organisation),
			cours: {
				id: cours.id,
				/**
				 * `jumua` : la page parle d'une prière (étape 21), et une séance annulée dit « Session
				 * annulée », comme la vue Semaine (étape 20, C4).
				 */
				kind: cours.kind,
				title: cours.title ?? '',
				description: cours.description,
				audience: cours.audience,
				teachingLanguages: cours.teaching_language,
				room: cours.room,
				teacher: cours.teacher,
				startsOn: String(cours.starts_on).slice(0, 10),
				endsOn: cours.ends_on ? String(cours.ends_on).slice(0, 10) : null,
				recurrenceKind: cours.recurrence_kind,
				recurrenceWeekdays: cours.recurrence_weekday,
				recurrenceInterval: cours.recurrence_interval,
				recurrenceOrdinal: cours.recurrence_ordinal,
				recurrenceOrdinalWeekday: cours.recurrence_ordinal_weekday,
				recurrenceDates: cours.recurrence_dates,
				timingKind: cours.timing_kind,
				timingStart: cours.timing_start,
				timingEnd: cours.timing_end,
				timingPrayer: cours.timing_prayer,
				timingOffsetMinutes: cours.timing_offset_minutes,
				timingDurationMinutes: cours.timing_duration_minutes
			},
			prochaines: prochaines.map((seance) => ({
				date: seance.date,
				start: seance.start,
				end: seance.end,
				status: seance.status,
				anchor: seance.anchor ?? null,
				originalDate: seance.originalDate ?? null,
				originalStart:
					seance.status === 'moved_here' && seance.originalDate === seance.date
						? heureDAvant(seance.date)
						: null
			}))
		};
	});
