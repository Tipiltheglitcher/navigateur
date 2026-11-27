// Serveur proxy (protocole Wisp) pour le Navigateur.
// Le site sur GitHub Pages s'y connecte pour charger les pages web à ta place.
import http from "node:http";
import { server as wisp, logging } from "@mercuryworkshop/wisp-js/server";

const PORT = Number(process.env.PORT) || 8080;

// Une erreur sur une seule connexion ne doit pas faire tomber tout le serveur.
process.on("uncaughtException", (err) => console.error("Erreur ignorée :", err?.message || err));
process.on("unhandledRejection", (err) => console.error("Promesse rejetée ignorée :", err?.message || err));

// Seuls ces sites ont le droit d'utiliser ce serveur (séparés par des virgules).
const ALLOWED_ORIGINS = (process.env.ALLOWED_ORIGINS || "https://tipiltheglitcher.github.io")
  .split(",").map(s => s.trim().replace(/\/$/, "")).filter(Boolean);

logging.set_level(logging.WARN);
// Uniquement le web (HTTP/HTTPS), pas d'autres services.
wisp.options.port_whitelist = [80, 443];
wisp.options.allow_udp_streams = false;
wisp.options.allow_private_ips = false;
wisp.options.allow_loopback_ips = process.env.ALLOW_LOOPBACK === "1"; // tests locaux uniquement

const server = http.createServer((req, res) => {
  const origin = (req.headers.origin || "").replace(/\/$/, "");
  const headers = { "Content-Type": "text/plain; charset=utf-8" };
  if (ALLOWED_ORIGINS.includes(origin)) headers["Access-Control-Allow-Origin"] = origin;
  res.writeHead(200, headers);
  res.end("Serveur du Navigateur : en ligne ✓");
});

server.on("upgrade", (req, socket, head) => {
  const origin = (req.headers.origin || "").replace(/\/$/, "");
  if (!ALLOWED_ORIGINS.includes(origin)) {
    socket.end("HTTP/1.1 403 Forbidden\r\n\r\n");
    return;
  }
  wisp.routeRequest(req, socket, head);
});

server.on("clientError", (err, socket) => { try { socket.destroy(); } catch {} });
server.keepAliveTimeout = 120000;

server.listen(PORT, () => {
  console.log(`Serveur prêt sur le port ${PORT} — sites autorisés : ${ALLOWED_ORIGINS.join(", ")}`);
});
