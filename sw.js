// Service worker : intercepte les pages chargées dans le navigateur et les fait passer par le proxy (Scramjet).
importScripts("controller/controller.sw.js");

self.addEventListener("fetch", (event) => {
	if ($scramjetController.shouldRoute(event)) {
		event.respondWith($scramjetController.route(event));
	}
});
