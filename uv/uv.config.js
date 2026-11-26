/*global Ultraviolet*/
// Dossier du site (ex. "/navigateur/" sur GitHub Pages)
(function () {
    var p = self.location.pathname;
    var i = p.indexOf("/service/");
    if (i < 0) i = p.indexOf("/uv/");
    var base = i >= 0 ? p.slice(0, i + 1) : p.replace(/[^/]*$/, "");
    self.__uv$config = {
        prefix: base + 'service/',
        encodeUrl: Ultraviolet.codec.xor.encode,
        decodeUrl: Ultraviolet.codec.xor.decode,
        handler: base + 'uv/uv.handler.js',
        client: base + 'uv/uv.client.js',
        bundle: base + 'uv/uv.bundle.js',
        config: base + 'uv/uv.config.js',
        sw: base + 'uv/uv.sw.js',
    };
})();
