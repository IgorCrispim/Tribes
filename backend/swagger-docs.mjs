import { readFile } from "node:fs/promises";
import { sendJson } from "./http-utils.mjs";

const documentationPath = "/api/docs";
const specificationPath = `${documentationPath}/openapi.json`;
let specification;

const swaggerHtml = `<!doctype html>
<html lang="pt-BR">
  <head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <meta name="description" content="Documentação da API Tribes para parceiros.">
    <title>API de parceiros | Tribes</title>
    <link rel="stylesheet" href="https://unpkg.com/swagger-ui-dist@5.20.1/swagger-ui.css">
    <style>body { margin: 0; } .partner-note { padding: 16px 24px; background: #f3f4f6; color: #111827; font: 14px/1.5 sans-serif; } .partner-note strong { display: block; margin-bottom: 4px; }</style>
  </head>
  <body>
    <div class="partner-note"><strong>Integração server-to-server</strong>As rotas com chave de parceiro exigem HTTPS e Bearer token e não aceitam chamadas originadas de navegadores. Consulte os escopos exigidos em cada operação; use sua chave somente em um servidor seguro.</div>
    <div id="swagger-ui"></div>
    <script src="https://unpkg.com/swagger-ui-dist@5.20.1/swagger-ui-bundle.js"></script>
    <script>
      window.onload = () => window.SwaggerUIBundle({
        url: "${specificationPath}",
        dom_id: "#swagger-ui",
        deepLinking: true,
        displayRequestDuration: true,
        filter: true,
        persistAuthorization: false,
        supportedSubmitMethods: []
      });
    </script>
  </body>
</html>`;

export async function handleSwaggerRequest(request, response, url) {
  if (url.pathname !== documentationPath && url.pathname !== specificationPath) return false;

  if (request.method !== "GET" && request.method !== "HEAD") {
    sendJson(response, 405, { error: "Método não permitido." }, { Allow: "GET, HEAD" });
    return true;
  }

  if (url.pathname === documentationPath) {
    response.writeHead(200, {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-store",
    });
    response.end(request.method === "HEAD" ? undefined : swaggerHtml);
    return true;
  }

  try {
    specification ??= await readFile(new URL("./partner-openapi.json", import.meta.url), "utf8");
    response.writeHead(200, {
      "Content-Type": "application/vnd.oai.openapi+json; charset=utf-8",
      "Cache-Control": "no-store",
    });
    response.end(request.method === "HEAD" ? undefined : specification);
  } catch {
    sendJson(response, 503, { error: "Documentação da API temporariamente indisponível." });
  }
  return true;
}
