import test from "node:test";
import assert from "node:assert/strict";
import { readdirSync } from "node:fs";
import {
  getPageTitle,
  isMeasurablePath,
  NOINDEX_PATH_PREFIXES,
  SITEMAP_PATHS,
} from "../src/lib/site-routes.mjs";

const isNoindex = (path) => NOINDEX_PATH_PREFIXES.some((prefix) => path === prefix || path.startsWith(`${prefix}/`));

const appRoutes = readdirSync(new URL("../src/app", import.meta.url), { recursive: true })
  .filter((file) => /(^|\/)page\.tsx$/.test(file))
  .map((file) => `/${file.split("/").slice(0, -1).filter((part) => !part.startsWith("(")).join("/")}`);

test("every app page is either meant to be indexed or has noindex", () => {
  const indexable = [...SITEMAP_PATHS, "/cadastro", "/lista-de-espera"];
  for (const route of appRoutes) assert.notEqual(isNoindex(route), indexable.includes(route), route);
});

test("public pages never receive noindex", () => {
  for (const path of [...SITEMAP_PATHS, "/cadastro"]) assert.equal(isNoindex(path), false, path);
});

test("only public pages and the registration entry are measurable", () => {
  for (const path of [...SITEMAP_PATHS, "/cadastro", "/privacidade"]) assert.equal(isMeasurablePath(path), true, path);
  for (const path of [
    "/cadastro/confirmar", "/senha/redefinir", "/convite", "/convite-parceiro", "/ingressos/resgatar",
    "/partners/resgatar", "/tribos/abc", "/feed", "/entrar", "/minha-agenda", "/metricas", "/qr", "/explorar/x",
  ]) assert.equal(isMeasurablePath(path), false, path);
});

test("privacy policy can be found in search", () => {
  assert.equal(SITEMAP_PATHS.includes("/privacidade"), true);
  assert.equal(isNoindex("/privacidade"), false);
});

test("page titles come from the page heading", () => {
  assert.equal(getPageTitle("/"), "Tribes");
  assert.equal(getPageTitle("/faq"), "Perguntas frequentes | Tribes");
});
