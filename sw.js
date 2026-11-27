// Service worker : intercepte les pages chargées dans le navigateur et les fait passer par le proxy (Scramjet).
importScripts("controller/controller.sw.js");

// Début des adresses passées par le proxy (ex. /navigateur/~/sj/)
const PROXY_PREFIX = new URL("./~/sj/", self.registration.scope).pathname;

// Le navigateur met régulièrement ce service worker en veille : à son réveil, il a oublié
// les pages qui l'utilisent. Au lieu de laisser partir la requête (→ erreur 404 de GitHub),
// on demande aux pages de se réenregistrer et on attend qu'elles l'aient fait.
async function waitForController(event) {
	const clients = await self.clients.matchAll({ includeUncontrolled: true, type: "window" });
	for (const client of clients) client.postMessage({ $controller$swrevive: {} });
	for (let i = 0; i < 100; i++) {
		if ($scramjetController.shouldRoute(event)) return $scramjetController.route(event);
		await new Promise((r) => setTimeout(r, 100));
	}
	return new Response(
		`<!DOCTYPE html><html lang="fr"><meta charset="utf-8"><title>Proxy indisponible</title>
<body style="font-family:system-ui,sans-serif;background:#0f1115;color:#e8eaf0;text-align:center;padding:15vh 20px">
<h1 style="font-size:22px">Le proxy est en train de redémarrer</h1>
<p style="color:#8b93a7">Recharge la page dans quelques secondes.</p>
<button onclick="location.reload()" style="font:inherit;background:#6c8cff;color:#fff;border:0;padding:10px 18px;border-radius:999px;cursor:pointer">Recharger</button>`,
		{ status: 503, headers: { "content-type": "text/html; charset=utf-8" } }
	);
}

self.addEventListener("fetch", (event) => {
	if ($scramjetController.shouldRoute(event)) {
		event.respondWith($scramjetController.route(event));
	} else if (new URL(event.request.url).pathname.startsWith(PROXY_PREFIX)) {
		event.respondWith(waitForController(event));
	}
});
