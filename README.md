# Navigateur

Un navigateur web dans une page : onglets, barre d'adresse, recherche, précédent/suivant, raccourcis.

## Deux modes

- **Mode simple** (par défaut) : les pages s'affichent dans un cadre. Certains sites (Google, YouTube, Instagram…) refusent et s'ouvrent dans un vrai onglet.
- **Mode proxy** : avec un petit serveur sur Render, toutes les pages passent par ce serveur et restent dans le navigateur.

## Brancher le serveur proxy

[![Deploy to Render](https://render.com/images/deploy-to-render-button.svg)](https://render.com/deploy?repo=https://github.com/Tipiltheglitcher/navigateur)

1. Clique sur le bouton ci-dessus et connecte-toi à Render (avec GitHub).
2. Valide le déploiement (offre gratuite).
3. Copie l'adresse du serveur (`https://….onrender.com`) et colle-la dans ⚙ sur le site.

Le serveur n'accepte que les connexions venant de `https://tipiltheglitcher.github.io` (variable `ALLOWED_ORIGINS`).
Le serveur est à Francfort (région Render la plus proche de la France). En offre gratuite, il se met en veille : la première page peut mettre jusqu'à une minute à charger.

## Technique

Interface statique (GitHub Pages) + [Scramjet](https://github.com/MercuryWorkshop/scramjet) (moteur de proxy, licence AGPL-3.0) + epoxy-transport, et un serveur [Wisp](https://github.com/MercuryWorkshop/wisp-js) (`server/`).
