import { sendEmail } from "./email-provider.mjs";

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, character => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  })[character]);
}

export async function sendPartnerSocialProvisionEmail(email, token, partnerName, applicationName, tribeName, options = {}) {
  const url = new URL("/tribos/parceiro/confirmar", (options.env ?? process.env).FRONTEND_URL ?? "http://localhost:4317");
  url.hash = new URLSearchParams({ token }).toString();
  const partner = escapeHtml(partnerName);
  const application = escapeHtml(applicationName);
  const tribe = escapeHtml(tribeName);
  await sendEmail({
    to: email,
    textEncoding: "base64",
    subject: "Confirme a criação da sua tribo na Tribes",
    text: `A integração ${partner} (${application}) solicitou a criação da tribo ${tribe}.\n\nEntre ou crie uma conta Tribes com este e-mail para revisar os dados e confirmar a criação. O link expira em 7 dias.\n\nConfirmar: ${url.href}`,
    html: `<p>A integração <strong>${partner}</strong> (${application}) solicitou a criação da tribo <strong>${tribe}</strong>.</p><p>Entre ou crie uma conta Tribes com este e-mail para revisar os dados e confirmar a criação. O link expira em 7 dias.</p><p><a href="${escapeHtml(url.href)}">Revisar e confirmar tribo</a></p>`,
  }, options);
}

export async function sendPartnerSocialMemberInvitationEmail(email, token, partnerName, applicationName, tribeName, eventTitle, options = {}) {
  const url = new URL("/convite-parceiro", (options.env ?? process.env).FRONTEND_URL ?? "http://localhost:4317");
  url.hash = new URLSearchParams({ token }).toString();
  const partner = escapeHtml(partnerName);
  const application = escapeHtml(applicationName);
  const tribe = escapeHtml(tribeName);
  const event = escapeHtml(eventTitle);
  await sendEmail({
    to: email,
    textEncoding: "base64",
    subject: `Convite para participar de ${tribe} na Tribes`,
    text: `${partner} (${application}) convidou você para participar da tribo ${tribe}, relacionada ao evento ${event}.\n\nEntre ou crie uma conta Tribes com este e-mail para revisar e aceitar o convite. O link expira em 7 dias.\n\nAceitar convite: ${url.href}`,
    html: `<p><strong>${partner}</strong> (${application}) convidou você para participar da tribo <strong>${tribe}</strong>, relacionada ao evento <strong>${event}</strong>.</p><p>Entre ou crie uma conta Tribes com este e-mail para revisar e aceitar o convite. O link expira em 7 dias.</p><p><a href="${escapeHtml(url.href)}">Revisar e aceitar convite</a></p>`,
  }, options);
}
