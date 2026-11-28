# Image du relais du direct (ADR 0055, ADR 0059).
#
#     docker build --file apps/live/Dockerfile .        (depuis la racine du dépôt)
#
# Une image à elle, et non un étage de l'image web : le relais ne porte ni le serveur web, ni
# `@jadwal/db`, ni ses scripts, ni ses migrations ; le serveur web ne portera jamais la clé du
# service de traduction. Le contexte de construction est la racine, parce que `pnpm` a besoin du
# fichier de verrou et de l'espace de travail ; `.dockerignore` est celui du dépôt.
#
# La même discipline que le `Dockerfile` de la racine : bases épinglées par digest, deux étages, un
# étage final qui ne garde que l'arbre que `pnpm deploy --prod` produit. Ce qui n'y est pas : ni
# pnpm, ni TypeScript, ni Vitest, ni les sources, ni les tests, ni les cartes de sources.
# `pnpm relais:test` le vérifie en lançant l'image, et le service `live` du fichier Compose avec.

# node:24.22.3-trixie-slim : la version de .node-version, et le digest du `Dockerfile` de la racine.
# Une seule image de base pour les deux : un relevé de version les change ensemble.
FROM node@sha256:af02d57b57719b9657a45199a79264a9437940cd55b3c7b3fc99615654f124a0 AS build
WORKDIR /app
ENV CI=1 COREPACK_ENABLE_DOWNLOAD_PROMPT=0
COPY . .
RUN --mount=type=cache,target=/pnpm/store,sharing=locked \
	corepack enable && \
	pnpm config set store-dir /pnpm/store --global && \
	# Le relais et ce dont il dépend, rien d'autre : ni le widget, ni le serveur web.
	pnpm install --frozen-lockfile --filter @jadwal/live... && \
	pnpm --filter @jadwal/live build && \
	pnpm deploy --filter=@jadwal/live --prod --ignore-scripts /app/out && \
	# Ce que `deploy` recopie du paquet et qui ne sert pas à l'exécution.
	rm -rf /app/out/src /app/out/tests /app/out/tsconfig.json /app/out/tsconfig.build.json \
		/app/out/vitest.config.ts /app/out/Dockerfile /app/out/pnpm-lock.yaml \
		/app/out/pnpm-workspace.yaml && \
	# Le dossier du compteur du mois. Il est à `node` dans l'image : un volume neuf monté ici en
	# reprend le propriétaire, et le relais peut y écrire sans que le reste du système de fichiers
	# cesse d'être en lecture seule.
	mkdir /app/out/etat && \
	# Le relais n'est pas empaqueté : `ws` reste un paquet de son magasin, que l'avis lit en entier.
	node scripts/licences-tierces.mjs /app/out --sans-code-incorpore > /app/out/LICENCES-TIERCES.md && \
	cp LICENSE /app/out/LICENSE

FROM node@sha256:af02d57b57719b9657a45199a79264a9437940cd55b3c7b3fc99615654f124a0 AS runtime
WORKDIR /app
# Dans le conteneur, le relais écoute sur toutes ses interfaces : c'est la publication de port du
# fichier Compose qui décide de ce que l'hôte expose (la boucle locale, et elle seule). Le port est
# celui de l'image, quel que soit le défaut du programme ; le compteur est dans le dossier que le
# volume reprend.
ENV NODE_ENV=production \
	JADWAL_LIVE_HOST=0.0.0.0 \
	JADWAL_LIVE_PORT=8080 \
	JADWAL_LIVE_COUNTER_FILE=/app/etat/compteur.json
# `node`, uid 1000, celui de l'image officielle, comme pour l'image web.
USER node

COPY --chown=node:node --from=build /app/out /app

# Le code est sous MIT, et `ws` aussi : l'avis des licences le recopie.
LABEL org.opencontainers.image.licenses="MIT"

EXPOSE 8080
# Pas de `HEALTHCHECK` ici, comme pour l'image web : la sonde est celle du fichier Compose.
CMD ["node", "dist/index.js"]
