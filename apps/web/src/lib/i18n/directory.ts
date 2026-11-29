// Les textes de l'annuaire (`/annuaire`, étape 26, ADR 0060, docs/maquettes/public-annuaire.md) :
// trouver une organisation par son nom ou sa localité, et garder son choix sur l'appareil. C'est une
// page publique : elle parle la langue de son adresse, et le pied commun vient de `../i18n.ts`.
//
// `elsewhere` est le renvoi vers l'annuaire, que l'écran de connexion affiche sous ses propres
// textes.
//
// L'ordre des clés compte pour le correcteur, qui relit les textes d'une langue à la suite : deux
// libellés courts, sans point final, qui se touchent forment une seule phrase, et une répétition
// (« cet appareil Cet appareil », « Seite Seite ») y est signalée. Ici, `kept` suit `keptTitle` et
// `keptNote` le suit, `forgotten` ne suit jamais `forget`, et `pageOf` précède `previous`. L'ordre est
// le même dans les cinq langues et dans `DirectoryTexts`.

import { plural, type Translations } from './space.js';

interface DirectoryTexts {
	readonly title: string;
	readonly intro: string;
	/** La description de la page pour les moteurs et les aperçus de lien. */
	readonly description: string;
	readonly keptTitle: string;
	/** Après « Garder ce choix », annoncé. */
	readonly kept: string;
	readonly keptNote: string;
	readonly forget: string;
	/** « Garder ce choix » d'une organisation qui a quitté l'annuaire entre-temps. */
	readonly gone: string;
	/** Après « Oublier ce choix », annoncé. */
	readonly forgotten: string;
	/** Le nom du repère de recherche, pour les lecteurs d'écran. */
	readonly searchLandmark: string;
	readonly searchLabel: string;
	readonly searchHint: string;
	readonly searchSubmit: string;
	readonly allTitle: string;
	readonly resultsTitle: (query: string) => string;
	readonly count: (count: number) => string;
	readonly keep: string;
	/** Le nom complet du bouton, pour distinguer ceux d'une même page. */
	readonly keepLabel: (name: string) => string;
	readonly empty: string;
	readonly noMatch: (query: string) => string;
	readonly noMatchHint: string;
	readonly pastEnd: string;
	readonly firstPage: string;
	readonly pagesLabel: string;
	readonly pageOf: (page: number, pages: number) => string;
	readonly previous: string;
	readonly next: string;
	/** Les refus, en `400` : une recherche trop longue, une page après la dernière permise. */
	readonly tooLong: (max: number) => string;
	readonly pageOutOfRange: (max: number) => string;
	readonly elsewhere: {
		readonly question: string;
		readonly link: string;
	};
}

export const directoryTexts: Translations<DirectoryTexts> = {
	fr: {
		title: 'Trouver une organisation',
		intro:
			'Les organisations qui ont choisi de paraître ici, avec leur localité. Celle que vous cherchez n’y est pas ? Ouvrez le lien ou le QR code qu’elle vous a donné : sa page s’ouvre de la même façon.',
		description: 'Cherchez une organisation par son nom ou sa localité, et ouvrez sa page.',
		keptTitle: 'Votre choix sur cet appareil',
		kept: 'Ce choix est gardé sur cet appareil.',
		keptNote: 'Cet appareil garde ce seul choix, dans un cookie qui ne sert qu’à cette page.',
		forget: 'Oublier ce choix',
		gone: 'Cette organisation ne paraît plus dans l’annuaire : rien n’est gardé.',
		forgotten: 'Ce choix est oublié. Cet appareil ne garde plus rien.',
		searchLandmark: 'Chercher une organisation',
		searchLabel: 'Nom ou localité',
		searchHint: 'Exemple : Bienne',
		searchSubmit: 'Chercher',
		allTitle: 'Toutes les organisations',
		resultsTitle: (query) => `Résultats pour « ${query} »`,
		count: (count) => (count === 1 ? '1 organisation' : `${count} organisations`),
		keep: 'Garder ce choix',
		keepLabel: (name) => `Garder ce choix : ${name}`,
		empty: 'Aucune organisation ne paraît encore dans l’annuaire.',
		noMatch: (query) => `Aucune organisation de l’annuaire ne correspond à « ${query} ».`,
		noMatchHint: 'Vérifiez l’orthographe, ou cherchez par la localité.',
		pastEnd: 'Il n’y a plus d’organisation sur cette page.',
		firstPage: 'Revenir à la première page',
		pagesLabel: 'Pages des résultats',
		pageOf: (page, pages) => `Page ${page} sur ${pages}`,
		previous: 'Page précédente',
		next: 'Page suivante',
		tooLong: (max) => `Votre recherche est trop longue : ${max} signes au plus.`,
		pageOutOfRange: (max) =>
			`Cette page n’existe pas : l’annuaire en montre ${max} au plus. Précisez votre recherche.`,
		elsewhere: {
			question: 'Vous cherchez le programme d’une organisation ?',
			link: 'Trouver une organisation'
		}
	},
	de: {
		title: 'Eine Organisation finden',
		intro:
			'Hier erscheinen die Organisationen, die das gewählt haben, mit ihrem Ort. Die gesuchte Organisation fehlt? Öffnen Sie den Link oder den QR-Code, den sie Ihnen gegeben hat. Die Seite der Organisation öffnet sich genauso.',
		description: 'Suchen Sie eine Organisation nach Name oder Ort und öffnen Sie ihre Seite.',
		keptTitle: 'Ihre Wahl auf diesem Gerät',
		kept: 'Diese Wahl ist auf diesem Gerät gespeichert.',
		keptNote: 'Dieses Gerät speichert nur diese Wahl, in einem Cookie, das nur dieser Seite dient.',
		forget: 'Diese Wahl vergessen',
		gone: 'Diese Organisation erscheint nicht mehr im Verzeichnis: Es wird nichts gespeichert.',
		forgotten: 'Diese Wahl ist vergessen. Dieses Gerät speichert nichts mehr.',
		searchLandmark: 'Eine Organisation suchen',
		searchLabel: 'Name oder Ort',
		searchHint: 'Beispiel: Biel',
		searchSubmit: 'Suchen',
		allTitle: 'Alle Organisationen',
		resultsTitle: (query) => `Ergebnisse für „${query}“`,
		count: (count) => (count === 1 ? '1 Organisation' : `${count} Organisationen`),
		keep: 'Diese Wahl speichern',
		keepLabel: (name) => `Diese Wahl speichern: ${name}`,
		empty: 'Noch keine Organisation erscheint im Verzeichnis.',
		noMatch: (query) => `Keine Organisation im Verzeichnis passt zu „${query}“.`,
		noMatchHint: 'Prüfen Sie die Schreibweise, oder suchen Sie nach dem Ort.',
		pastEnd: 'Auf dieser Seite gibt es keine Organisation mehr.',
		firstPage: 'Zurück zur ersten Seite',
		pagesLabel: 'Seiten der Ergebnisse',
		pageOf: (page, pages) => `Seite ${page} von ${pages}`,
		previous: 'Vorherige Seite',
		next: 'Nächste Seite',
		tooLong: (max) => `Ihre Suche ist zu lang: höchstens ${max} Zeichen.`,
		pageOutOfRange: (max) =>
			`Diese Seite gibt es nicht: Das Verzeichnis zeigt höchstens ${max} Seiten. Grenzen Sie Ihre Suche ein.`,
		elsewhere: {
			question: 'Sie suchen das Programm einer Organisation?',
			link: 'Eine Organisation finden'
		}
	},
	it: {
		title: 'Trova un’organizzazione',
		intro:
			'Le organizzazioni che hanno scelto di comparire qui, con la loro località. Quella che cerchi non c’è? Apri il link o il codice QR che ti ha dato: la sua pagina si apre allo stesso modo.',
		description: 'Cerca un’organizzazione per nome o per località, e apri la sua pagina.',
		keptTitle: 'La tua scelta su questo dispositivo',
		kept: 'Questa scelta è conservata su questo dispositivo.',
		keptNote:
			'Questo dispositivo conserva solo questa scelta, in un cookie che serve soltanto a questa pagina.',
		forget: 'Dimentica questa scelta',
		gone: 'Questa organizzazione non compare più nell’elenco: non viene conservato nulla.',
		forgotten: 'Questa scelta è dimenticata. Questo dispositivo non conserva più nulla.',
		searchLandmark: 'Cerca un’organizzazione',
		searchLabel: 'Nome o località',
		searchHint: 'Esempio: Bienne',
		searchSubmit: 'Cerca',
		allTitle: 'Tutte le organizzazioni',
		resultsTitle: (query) => `Risultati per «${query}»`,
		count: (count) => (count === 1 ? '1 organizzazione' : `${count} organizzazioni`),
		keep: 'Conserva questa scelta',
		keepLabel: (name) => `Conserva questa scelta: ${name}`,
		empty: 'Nessuna organizzazione compare ancora nell’elenco.',
		noMatch: (query) => `Nessuna organizzazione dell’elenco corrisponde a «${query}».`,
		noMatchHint: 'Controlla l’ortografia, oppure cerca per località.',
		pastEnd: 'In questa pagina non ci sono più organizzazioni.',
		firstPage: 'Torna alla prima pagina',
		pagesLabel: 'Pagine dei risultati',
		pageOf: (page, pages) => `Pagina ${page} di ${pages}`,
		previous: 'Pagina precedente',
		next: 'Pagina successiva',
		tooLong: (max) => `La ricerca è troppo lunga: ${max} caratteri al massimo.`,
		pageOutOfRange: (max) =>
			`Questa pagina non esiste: l’elenco ne mostra ${max} al massimo. Precisa la ricerca.`,
		elsewhere: {
			question: 'Cerchi il programma di un’organizzazione?',
			link: 'Trova un’organizzazione'
		}
	},
	en: {
		title: 'Find an organisation',
		intro:
			'The organisations that chose to appear here, with their town. Is the one you are looking for missing? Open the link or the QR code it gave you: its page opens in the same way.',
		description: 'Search for an organisation by name or town, and open its page.',
		keptTitle: 'Your choice on this device',
		kept: 'This choice is kept on this device.',
		keptNote: 'This device keeps this one choice, in a cookie used only by this page.',
		forget: 'Forget this choice',
		gone: 'This organisation no longer appears in the directory: nothing is kept.',
		forgotten: 'This choice is forgotten. This device keeps nothing any more.',
		searchLandmark: 'Search for an organisation',
		searchLabel: 'Name or town',
		searchHint: 'Example: Biel',
		searchSubmit: 'Search',
		allTitle: 'All organisations',
		resultsTitle: (query) => `Results for “${query}”`,
		count: (count) => (count === 1 ? '1 organisation' : `${count} organisations`),
		keep: 'Keep this choice',
		keepLabel: (name) => `Keep this choice: ${name}`,
		empty: 'No organisation appears in the directory yet.',
		noMatch: (query) => `No organisation in the directory matches “${query}”.`,
		noMatchHint: 'Check the spelling, or search by town.',
		pastEnd: 'There are no more organisations on this page.',
		firstPage: 'Back to the first page',
		pagesLabel: 'Pages of results',
		pageOf: (page, pages) => `Page ${page} of ${pages}`,
		previous: 'Previous page',
		next: 'Next page',
		tooLong: (max) => `Your search is too long: ${max} characters at most.`,
		pageOutOfRange: (max) =>
			`This page does not exist: the directory shows ${max} pages at most. Narrow your search.`,
		elsewhere: {
			question: 'Looking for the programme of an organisation?',
			link: 'Find an organisation'
		}
	},
	ar: {
		title: 'ابحث عن مؤسسة',
		intro:
			'المؤسسات التي اختارت أن تظهر هنا، مع مدينتها. لم تجد المؤسسة التي تبحث عنها؟ افتح الرابط أو رمز QR الذي أعطتك إياه: تُفتح صفحتها بالطريقة نفسها.',
		description: 'ابحث عن مؤسسة باسمها أو بمدينتها، وافتح صفحتها.',
		keptTitle: 'اختيارك على هذا الجهاز',
		kept: 'حُفظ هذا الاختيار على هذا الجهاز.',
		keptNote: 'يحفظ هذا الجهاز هذا الاختيار وحده، في ملف تعريف ارتباط لا يخدم إلا هذه الصفحة.',
		forget: 'انسَ هذا الاختيار',
		gone: 'لم تعد هذه المؤسسة تظهر في الدليل: لم يُحفظ شيء.',
		forgotten: 'نُسي هذا الاختيار. لم يعد هذا الجهاز يحفظ شيئًا.',
		searchLandmark: 'البحث عن مؤسسة',
		searchLabel: 'الاسم أو المدينة',
		searchHint: 'مثال: بيل',
		searchSubmit: 'ابحث',
		allTitle: 'كل المؤسسات',
		resultsTitle: (query) => `نتائج البحث عن «${query}»`,
		count: (count) =>
			plural('ar', count, {
				one: 'مؤسسة واحدة',
				two: 'مؤسستان',
				few: `${count} مؤسسات`,
				many: `${count} مؤسسةً`,
				other: `${count} مؤسسة`
			}),
		keep: 'احفظ هذا الاختيار',
		keepLabel: (name) => `احفظ هذا الاختيار: ${name}`,
		empty: 'لا تظهر أي مؤسسة في الدليل بعد.',
		noMatch: (query) => `لا توجد في الدليل مؤسسة توافق «${query}».`,
		noMatchHint: 'تحقّق من إملاء بحثك، أو ابحث باسم المدينة.',
		pastEnd: 'لم تعد في هذه الصفحة أي مؤسسة.',
		firstPage: 'العودة إلى الصفحة الأولى',
		pagesLabel: 'صفحات النتائج',
		pageOf: (page, pages) => `الصفحة ${page} من ${pages}`,
		previous: 'الصفحة السابقة',
		next: 'الصفحة التالية',
		tooLong: (max) => `بحثك طويل جدًا: ${max} حرفًا على الأكثر.`,
		pageOutOfRange: (max) =>
			`هذه الصفحة غير موجودة: لا يعرض الدليل أكثر من ${max} صفحة. حدّد بحثك أكثر.`,
		elsewhere: {
			question: 'تبحث عن برنامج مؤسسة؟',
			link: 'ابحث عن مؤسسة'
		}
	}
};
