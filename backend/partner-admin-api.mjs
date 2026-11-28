import { readJson, sendJson } from "./http-utils.mjs";
import { isMetricsAdmin, parseMetricsAdminEmails } from "./metrics-auth.mjs";
import { PartnerError } from "./partner-security.mjs";
import { partnerStore } from "./partner-store.mjs";
import { sendEmail as defaultSendEmail } from "./email-provider.mjs";
import { getSessionUser } from "./social-store.mjs";

const SESSION_COOKIE = "tribes_session";
const adminPrefix = "/api/admin/partners";
const deliveryClaimPath = "/api/partner-key-deliveries/claim";

export function createKeyClaimLimiter({ now = Date.now, limit = 30, windowMs = 60_000, maxEntries = 10_000 } = {}) {
  const attempts = new Map();
  return {
    blocked(ip) {
      const time = now();
      if (attempts.size >= maxEntries) {
        for (const [key, value] of attempts) if (value.until <= time) attempts.delete(key);
      }
      const current = attempts.get(ip);
      if (current?.until > time) return current.count >= limit;
      if (!current && attempts.size >= maxEntries) return true;
      attempts.set(ip, { count: 0, until: time + windowMs });
      return false;
    },
    record(ip) {
      const time = now();
      const current = attempts.get(ip);
      if (current?.until > time) current.count += 1;
      else if (attempts.size < maxEntries || current) attempts.set(ip, { count: 1, until: time + windowMs });
    },
  };
}

function readCookie(request, name) {
  for (const cookie of request.headers.cookie?.split(";") ?? []) {
    const separator = cookie.indexOf("=");
    if (separator < 0 || cookie.slice(0, separator).trim() !== name) continue;
    const value = cookie.slice(separator + 1).trim();
    try { return decodeURIComponent(value); } catch { return value; }
  }
  return null;
}

function allowedOrigin(origin) {
  if (!origin) return false;
  const configuredOrigins = [process.env.FRONTEND_URL, ...(process.env.FRONTEND_ORIGINS ?? "").split(",")];
  const allowed = new Set();
  for (const value of configuredOrigins) {
    if (!value?.trim()) continue;
    try { allowed.add(new URL(value.trim()).origin); } catch {}
  }
  try { return allowed.has(new URL(origin).origin); } catch { return false; }
}

async function readPayload(request) {
  return readJson(request, { maxSize: 16 * 1024, invalidMessage: "Objeto JSON inválido." });
}

function fail(response, error) {
  if (error instanceof PartnerError) {
    return sendJson(response, error.statusCode, { error: error.message, code: error.code }, error.headers);
  }
  if (error?.statusCode && error.statusCode < 500) {
    return sendJson(response, error.statusCode, { error: error.message ?? "Objeto JSON inválido.", code: "invalid_payload" });
  }
  return sendJson(response, 503, { error: "Não foi possível concluir a operação administrativa." });
}

function claimEmail({ link, code }) {
  return {
    textEncoding: "base64",
    subject: "Acesse sua chave de API da Tribes",
    text: `Foi solicitada uma chave de API da Tribes para este endereço.\n\nAbra o link para visualizar a chave: ${link}\n\nCódigo de confirmação: ${code}\n\nO link e o código expiram em 30 minutos e só podem ser usados uma vez. Se você não esperava esta mensagem, ignore-a.`,
    html: `<p>Foi solicitada uma chave de API da Tribes para este endereço.</p><p><a href="${link}">Abrir a página segura de resgate</a></p><p>Na página, informe este código de confirmação:</p><p style="font-size:24px;font-weight:bold;letter-spacing:5px">${code}</p><p>O link e o código expiram em 30 minutos e só podem ser usados uma vez. Se você não esperava esta mensagem, ignore-a.</p>`,
  };
}

export function createPartnerAdminRequestHandler({
  store = partnerStore,
  getUser = getSessionUser,
  sendEmail = defaultSendEmail,
  allowedEmails = parseMetricsAdminEmails,
  claimLimiter = createKeyClaimLimiter(),
} = {}) {
  return async function handlePartnerAdminRequest(request, response, url) {
    const pathname = url.pathname;
    const isClaim = pathname === deliveryClaimPath;
    const isAdminRoute = pathname === adminPrefix || pathname.startsWith(`${adminPrefix}/`);
    if (!isClaim && !isAdminRoute) return false;

    response.setHeader("Cache-Control", "no-store");
    if (isClaim) {
      if (request.method !== "POST") {
        sendJson(response, 405, { error: "Método não permitido." }, { Allow: "POST" });
        return true;
      }
      const ip = request.socket?.remoteAddress ?? "local";
      if (claimLimiter.blocked(ip)) {
        sendJson(response, 429, { error: "Muitas tentativas. Tente novamente em um minuto." }, { "Retry-After": "60" });
        return true;
      }
      claimLimiter.record(ip);
      try {
        const payload = await readPayload(request);
        const issued = await store.claimCredentialDelivery({
          linkToken: payload.linkToken,
          verificationCode: payload.verificationCode,
        });
        sendJson(response, 200, issued);
      } catch (error) { fail(response, error); }
      return true;
    }

    const emails = allowedEmails();
    if (!emails.size) {
      sendJson(response, 503, { error: "Acesso administrativo ainda não configurado." });
      return true;
    }
    let user;
    try { user = await getUser(readCookie(request, SESSION_COOKIE)); }
    catch { sendJson(response, 503, { error: "Não foi possível validar a sessão." }); return true; }
    if (!user) {
      sendJson(response, 401, { error: "Autenticação necessária." });
      return true;
    }
    if (!isMetricsAdmin(user.email, emails)) {
      sendJson(response, 403, { error: "Conta sem permissão para administrar parceiros." });
      return true;
    }
    if (request.method !== "GET" && !allowedOrigin(request.headers.origin)) {
      sendJson(response, 403, { error: "Origem da requisição não permitida." });
      return true;
    }

    try {
      if (pathname === adminPrefix) {
        if (request.method === "GET") {
          sendJson(response, 200, { partners: await store.listAdminPartners() });
        } else if (request.method === "POST") {
          const payload = await readPayload(request);
          const partner = await store.createPartner({ slug: payload.slug, name: payload.name, actorUserId: user.id });
          sendJson(response, 201, { partner });
        } else {
          sendJson(response, 405, { error: "Método não permitido." }, { Allow: "GET, POST" });
        }
        return true;
      }

      const applicationMatch = pathname.match(/^\/api\/admin\/partners\/([^/]+)\/applications$/);
      if (applicationMatch && request.method === "POST") {
        const payload = await readPayload(request);
        const application = await store.createApplication({
          partnerId: decodeURIComponent(applicationMatch[1]),
          slug: payload.slug,
          name: payload.name,
          scopes: payload.scopes,
          requestsPerMinute: payload.requestsPerMinute,
          actorUserId: user.id,
        });
        sendJson(response, 201, { application });
        return true;
      }

      const deliveryMatch = pathname.match(/^\/api\/admin\/partners\/applications\/([^/]+)\/key-deliveries$/);
      if (deliveryMatch && request.method === "POST") {
        const payload = await readPayload(request);
        const delivery = await store.createCredentialDelivery({
          applicationId: decodeURIComponent(deliveryMatch[1]),
          recipientEmail: payload.email,
          label: payload.label,
          scopes: payload.scopes,
          expiresAt: payload.expiresAt,
          actorUserId: user.id,
        });
        try {
          const frontendUrl = process.env.FRONTEND_URL ?? "http://localhost:4317";
          const claimUrl = new URL("/partners/resgatar", frontendUrl);
          claimUrl.hash = new URLSearchParams({ token: delivery.linkToken }).toString();
          await sendEmail({
            ...claimEmail({ link: claimUrl.href, code: delivery.verificationCode }),
            to: delivery.email,
          });
        } catch {
          await store.cancelCredentialDelivery(delivery.id, user.id).catch(() => {});
          sendJson(response, 503, { error: "Não foi possível enviar o email de resgate. Nenhuma chave foi ativada." });
          return true;
        }
        sendJson(response, 202, {
          delivery: { id: delivery.id, email: delivery.email, expiresAt: delivery.deliveryExpiresAt },
        });
        return true;
      }

      const partnerStatusMatch = pathname.match(/^\/api\/admin\/partners\/([^/]+)\/status$/);
      if (partnerStatusMatch && request.method === "PATCH") {
        const payload = await readPayload(request);
        const partner = await store.setStatus("partner", decodeURIComponent(partnerStatusMatch[1]), payload.status, user.id);
        sendJson(response, 200, { partner });
        return true;
      }

      const applicationStatusMatch = pathname.match(/^\/api\/admin\/partners\/applications\/([^/]+)\/status$/);
      if (applicationStatusMatch && request.method === "PATCH") {
        const payload = await readPayload(request);
        const application = await store.setStatus("application", decodeURIComponent(applicationStatusMatch[1]), payload.status, user.id);
        sendJson(response, 200, { application });
        return true;
      }

      const credentialRevokeMatch = pathname.match(/^\/api\/admin\/partners\/credentials\/([^/]+)\/revoke$/);
      if (credentialRevokeMatch && request.method === "POST") {
        const credential = await store.revokeKey(decodeURIComponent(credentialRevokeMatch[1]), user.id);
        sendJson(response, 200, { credential });
        return true;
      }

      sendJson(response, 404, { error: "Rota administrativa não encontrada." });
    } catch (error) { fail(response, error); }
    return true;
  };
}

export const handlePartnerAdminRequest = createPartnerAdminRequestHandler();
