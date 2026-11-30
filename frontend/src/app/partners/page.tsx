"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { ArrowLeft, KeyRound, Plus, RefreshCw, Send, ShieldCheck } from "lucide-react";
import { Button } from "@/components/ui/button";

const SCOPES = [
  "status:read", "events:read", "events:write", "organizers:write",
  "moderators:read", "moderators:write", "participants:write", "invitations:write",
  "organizer-grants:read",
] as const;

const SCOPE_DETAILS: Record<Scope, { label: string; description: string }> = {
  "status:read": {
    label: "Consultar o status da API",
    description: "Verifica se a API e a integração estão disponíveis.",
  },
  "events:read": {
    label: "Consultar eventos",
    description: "Lista eventos da integração e consulta seus detalhes.",
  },
  "events:write": {
    label: "Criar e gerenciar eventos",
    description: "Cria, atualiza e cancela eventos da integração.",
  },
  "organizers:write": {
    label: "Gerenciar tribos da integração",
    description: "Cria e atualiza tribos provisionais; não concede poderes de moderação.",
  },
  "moderators:read": {
    label: "Consultar pedidos e convites",
    description: "Consulta o andamento sem revelar dados pessoais dos envolvidos.",
  },
  "moderators:write": {
    label: "Solicitar moderação",
    description: "Envia, reenvia ou cancela pedidos pendentes; não altera moderadores ativos.",
  },
  "participants:write": {
    label: "Gerenciar inscrições e ingressos",
    description: "Cria ou cancela inscrições e renova segredos de resgate.",
  },
  "invitations:write": {
    label: "Gerenciar convites",
    description: "Cria, reenvia ou cancela convites individuais para participantes.",
  },
  "organizer-grants:read": {
    label: "Consultar organizadores designados",
    description: "Consulta designações ativas de organizadores humanos.",
  },
};

type Scope = typeof SCOPES[number];
type Credential = { id: string; label: string; scopes: Scope[]; createdAt: string; expiresAt: string; revokedAt: string | null };
type Application = { id: string; slug: string; name: string; status: "active" | "disabled"; scopes: Scope[]; requestsPerMinute: number; credentials: Credential[] };
type Partner = { id: string; slug: string; name: string; status: "active" | "disabled"; applications: Application[] };
type LoadState = "loading" | "ready" | "unauthenticated" | "forbidden" | "unconfigured" | "error";

function localDateTimeAfterYear() {
  const date = new Date();
  date.setFullYear(date.getFullYear() + 1);
  const local = new Date(date.getTime() - date.getTimezoneOffset() * 60_000);
  return local.toISOString().slice(0, 16);
}

function fieldClass() {
  return "h-10 w-full rounded-lg border border-border bg-background px-3 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring";
}

async function parseResponse(response: Response) {
  const body = await response.json().catch(() => ({})) as { error?: string };
  if (!response.ok) throw new Error(body.error ?? "Não foi possível concluir a operação.");
  return body;
}

function ScopeChecklist({
  available = [...SCOPES], value, onChange, title, description,
}: {
  available?: Scope[];
  value: Scope[];
  onChange: (scopes: Scope[]) => void;
  title: string;
  description: string;
}) {
  return <fieldset className="space-y-3">
    <legend className="text-sm font-semibold">{title}</legend>
    <p className="text-xs text-muted-foreground">{description}</p>
    <div className="grid gap-2 sm:grid-cols-2">
      {available.map(scope => <label key={scope} className="flex cursor-pointer items-start gap-3 rounded-lg border border-border bg-background p-3 transition-colors hover:bg-muted/40 has-[:checked]:border-primary/50 has-[:checked]:bg-primary/5">
        <input
          className="mt-0.5 size-4 shrink-0 accent-primary focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
          type="checkbox"
          checked={value.includes(scope)}
          onChange={event => onChange(
            event.target.checked ? [...value, scope] : value.filter(item => item !== scope),
          )}
        />
        <span className="min-w-0 space-y-1">
          <span className="block text-sm font-semibold text-foreground">{SCOPE_DETAILS[scope].label}</span>
          <span className="block text-xs leading-relaxed text-muted-foreground">{SCOPE_DETAILS[scope].description}</span>
          <code className="block break-all text-[11px] text-muted-foreground/80">{scope}</code>
        </span>
      </label>)}
    </div>
  </fieldset>;
}

export default function PartnersAdminPage() {
  const [state, setState] = useState<LoadState>("loading");
  const [partners, setPartners] = useState<Partner[]>([]);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const [reload, setReload] = useState(0);
  const [partnerName, setPartnerName] = useState("");
  const [partnerSlug, setPartnerSlug] = useState("");
  const [applicationForms, setApplicationForms] = useState<Record<string, { slug: string; name: string; scopes: Scope[]; requestsPerMinute: string }>>({});
  const [deliveryForms, setDeliveryForms] = useState<Record<string, { email: string; label: string; scopes: Scope[]; expiresAt: string }>>({});

  const refresh = useCallback(async (signal?: AbortSignal) => {
    try {
      const response = await fetch("/api/admin/partners", { cache: "no-store", signal });
      if (response.status === 401) { setState("unauthenticated"); return; }
      if (response.status === 403) { setState("forbidden"); return; }
      if (response.status === 503) {
        const body = await response.json().catch(() => null) as { error?: string } | null;
        setError(body?.error ?? "Acesso administrativo indisponível.");
        setState("unconfigured");
        return;
      }
      const body = await parseResponse(response) as { partners: Partner[] };
      setPartners(body.partners);
      setState("ready");
    } catch (cause) {
      if (signal?.aborted) return;
      setError(cause instanceof Error ? cause.message : "Não foi possível carregar parceiros.");
      setState("error");
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    // Start an asynchronous read; all state updates happen after the fetch settles.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void refresh(controller.signal);
    return () => controller.abort();
  }, [refresh, reload]);

  async function mutate(path: string, method: "POST" | "PATCH", payload: unknown) {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const response = await fetch(path, {
        method,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
        cache: "no-store",
      });
      const body = await parseResponse(response) as { delivery?: { email: string } };
      if (body.delivery) setNotice(`Link e código enviados para ${body.delivery.email}. A chave só será criada após a confirmação.`);
      else setNotice("Alterações salvas.");
      setState("loading");
      setReload(value => value + 1);
      return true;
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Não foi possível concluir a operação.");
      return false;
    } finally { setBusy(false); }
  }

  async function createPartner(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (await mutate("/api/admin/partners", "POST", { name: partnerName, slug: partnerSlug })) {
      setPartnerName(""); setPartnerSlug("");
    }
  }

  function applicationForm(partnerId: string) {
    return applicationForms[partnerId] ?? { slug: "", name: "", scopes: ["status:read", "events:read", "events:write"], requestsPerMinute: "120" };
  }

  function deliveryForm(application: Application) {
    return deliveryForms[application.id] ?? {
      email: "", label: "Integração", scopes: application.scopes,
      expiresAt: localDateTimeAfterYear(),
    };
  }

  function setDeliveryForm(application: Application, patch: Partial<ReturnType<typeof deliveryForm>>) {
    setDeliveryForms(current => ({ ...current, [application.id]: { ...deliveryForm(application), ...patch } }));
  }

  return <div className="min-h-screen bg-background">
    <header className="border-b border-border bg-card">
      <div className="mx-auto flex max-w-6xl items-center justify-between gap-3 px-4 py-4 sm:px-6">
        <div className="flex items-center gap-3">
          <Button variant="outline" size="sm" render={<Link href="/" />}><ArrowLeft className="size-4" /> Voltar</Button>
          <span className="hidden h-5 w-px bg-border sm:block" />
          <span className="flex items-center gap-2 font-heading text-sm font-extrabold"><KeyRound className="size-4 text-primary" /> Tribes · Parceiros</span>
        </div>
        <Button variant="outline" size="sm" onClick={() => { setError(""); setState("loading"); setReload(value => value + 1); }} disabled={state === "loading"}>
          <RefreshCw className={`size-4 ${state === "loading" ? "animate-spin" : ""}`} /> Atualizar
        </Button>
      </div>
    </header>

    <main className="mx-auto max-w-6xl space-y-6 px-4 py-8 sm:px-6">
      <div>
        <p className="text-xs font-bold uppercase tracking-wider text-primary">Painel administrativo</p>
        <h1 className="mt-1 font-heading text-2xl font-extrabold sm:text-3xl">Parceiros e credenciais</h1>
        <p className="mt-2 text-sm text-muted-foreground">Cadastre integrações e entregue as chaves por um link de visualização única.</p>
      </div>

      {error && <div role="alert" className="rounded-xl border border-destructive/30 bg-destructive/5 p-4 text-sm text-destructive">{error}</div>}
      {notice && <div role="status" className="rounded-xl border border-primary/30 bg-primary/5 p-4 text-sm">{notice}</div>}

      {state === "loading" && <div role="status" className="surface-card p-8 text-center text-sm text-muted-foreground">Carregando parceiros…</div>}
      {state === "unauthenticated" && <div className="surface-card space-y-3 p-8 text-center">
        <h2 className="font-heading text-lg font-bold">Entre para administrar parceiros</h2>
        <p className="text-sm text-muted-foreground">Acesse com uma conta autorizada para consultar as métricas.</p>
        <Button render={<Link href={`/entrar?next=${encodeURIComponent("/partners")}`} />}>Entrar</Button>
      </div>}
      {state === "forbidden" && <div role="alert" className="surface-card p-8 text-center">
        <h2 className="font-heading text-lg font-bold">Conta sem permissão</h2>
        <p className="mt-2 text-sm text-muted-foreground">Somente emails autorizados para o painel de métricas podem acessar esta área.</p>
      </div>}
      {state === "unconfigured" && <div role="alert" className="surface-card p-8 text-center">
        <h2 className="font-heading text-lg font-bold">Acesso administrativo indisponível</h2>
        <p className="mt-2 text-sm text-muted-foreground">{error || "Configure METRICS_ADMIN_EMAILS no backend."}</p>
      </div>}
      {state === "error" && <div className="surface-card p-8 text-center">
        <p className="text-sm text-muted-foreground">Não foi possível carregar o painel.</p>
        <Button className="mt-4" variant="outline" onClick={() => setReload(value => value + 1)}>Tentar novamente</Button>
      </div>}

      {state === "ready" && <>
        <section className="surface-card space-y-4 p-5 sm:p-6">
          <div><h2 className="font-heading text-lg font-bold">Cadastrar parceiro</h2><p className="mt-1 text-xs text-muted-foreground">Cada parceiro representa uma empresa integrada.</p></div>
          <form onSubmit={createPartner} className="grid gap-3 sm:grid-cols-[1fr_1fr_auto]">
            <label className="space-y-1 text-xs font-medium">Nome<input className={fieldClass()} value={partnerName} onChange={event => setPartnerName(event.target.value)} required minLength={2} maxLength={120} /></label>
            <label className="space-y-1 text-xs font-medium">Slug<input className={fieldClass()} value={partnerSlug} onChange={event => setPartnerSlug(event.target.value)} required pattern="[a-z0-9][a-z0-9_-]{1,79}" placeholder="minha-empresa" /></label>
            <Button type="submit" className="self-end" disabled={busy}><Plus className="size-4" /> Criar parceiro</Button>
          </form>
        </section>

        {partners.length === 0 && <div className="surface-card p-8 text-center text-sm text-muted-foreground">Ainda não há parceiros cadastrados.</div>}
        {partners.map(partner => <section key={partner.id} className="surface-card space-y-5 p-5 sm:p-6">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div><div className="flex flex-wrap items-center gap-2"><h2 className="font-heading text-lg font-bold">{partner.name}</h2><StatusBadge status={partner.status} /></div><p className="mt-1 font-mono text-xs text-muted-foreground">{partner.slug} · {partner.id}</p></div>
            <Button variant="outline" size="sm" disabled={busy} onClick={() => void mutate(`/api/admin/partners/${partner.id}/status`, "PATCH", { status: partner.status === "active" ? "disabled" : "active" })}>
              {partner.status === "active" ? "Desativar parceiro" : "Reativar parceiro"}
            </Button>
          </div>

          <form onSubmit={async event => {
            event.preventDefault();
            const form = applicationForm(partner.id);
            if (await mutate(`/api/admin/partners/${partner.id}/applications`, "POST", {
              ...form, requestsPerMinute: Number(form.requestsPerMinute),
            })) setApplicationForms(current => ({ ...current, [partner.id]: { ...form, slug: "", name: "" } }));
          }} className="space-y-3 rounded-xl border border-border p-4">
            <h3 className="flex items-center gap-2 text-sm font-bold"><Plus className="size-4 text-primary" /> Nova aplicação</h3>
            <div className="grid gap-3 sm:grid-cols-3">
              <label className="space-y-1 text-xs font-medium">Nome<input className={fieldClass()} value={applicationForm(partner.id).name} onChange={event => setApplicationForms(current => ({ ...current, [partner.id]: { ...applicationForm(partner.id), name: event.target.value } }))} required minLength={2} maxLength={120} /></label>
              <label className="space-y-1 text-xs font-medium">Identificador (slug)<input className={fieldClass()} value={applicationForm(partner.id).slug} onChange={event => setApplicationForms(current => ({ ...current, [partner.id]: { ...applicationForm(partner.id), slug: event.target.value } }))} required pattern="[a-z0-9][a-z0-9_-]{1,79}" placeholder="ex.: ticketing" /><span className="block text-[11px] font-normal text-muted-foreground">Nome curto usado para identificar a integração.</span></label>
              <label className="space-y-1 text-xs font-medium">Limite de requisições por minuto<input className={fieldClass()} type="number" min={1} max={10000} value={applicationForm(partner.id).requestsPerMinute} onChange={event => setApplicationForms(current => ({ ...current, [partner.id]: { ...applicationForm(partner.id), requestsPerMinute: event.target.value } }))} required /><span className="block text-[11px] font-normal text-muted-foreground">Máximo de chamadas à API por minuto.</span></label>
            </div>
            <ScopeChecklist
              title="Permissões disponíveis para esta aplicação"
              description="Selecione o que a integração poderá fazer. Cada chave criada depois poderá receber apenas parte destas permissões."
              value={applicationForm(partner.id).scopes}
              onChange={scopes => setApplicationForms(current => ({ ...current, [partner.id]: { ...applicationForm(partner.id), scopes } }))}
            />
            <Button type="submit" variant="outline" disabled={busy || partner.status !== "active"}>Criar aplicação</Button>
          </form>

          {partner.applications.map(application => {
            const form = deliveryForm(application);
            return <div key={application.id} className="space-y-4 rounded-xl border border-border p-4">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div><div className="flex flex-wrap items-center gap-2"><h3 className="font-semibold">{application.name}</h3><StatusBadge status={application.status} /></div><p className="mt-1 font-mono text-xs text-muted-foreground">{application.slug} · {application.requestsPerMinute} req/min</p></div>
                <Button variant="outline" size="sm" disabled={busy} onClick={() => void mutate(`/api/admin/partners/applications/${application.id}/status`, "PATCH", { status: application.status === "active" ? "disabled" : "active" })}>{application.status === "active" ? "Desativar aplicação" : "Reativar aplicação"}</Button>
              </div>

              <details className="rounded-lg bg-muted/40 p-3">
                <summary className="cursor-pointer text-sm font-semibold"><span className="inline-flex items-center gap-2"><Send className="size-4 text-primary" /> Enviar chave de API por email</span></summary>
                <form onSubmit={async event => {
                  event.preventDefault();
                  const expiresAt = new Date(form.expiresAt).toISOString();
                  if (await mutate(`/api/admin/partners/applications/${application.id}/key-deliveries`, "POST", { ...form, expiresAt })) {
                    setDeliveryForms(current => ({ ...current, [application.id]: { ...form, email: "" } }));
                  }
                }} className="mt-4 space-y-3">
                  <div className="grid gap-3 sm:grid-cols-2">
                    <label className="space-y-1 text-xs font-medium">Email do contato<input className={fieldClass()} type="email" autoComplete="email" value={form.email} onChange={event => setDeliveryForm(application, { email: event.target.value })} required /></label>
                    <label className="space-y-1 text-xs font-medium">Identificação da chave<input className={fieldClass()} value={form.label} onChange={event => setDeliveryForm(application, { label: event.target.value })} minLength={2} maxLength={120} required /></label>
                    <label className="space-y-1 text-xs font-medium sm:col-span-2">Validade da chave<input className={fieldClass()} type="datetime-local" value={form.expiresAt} onChange={event => setDeliveryForm(application, { expiresAt: event.target.value })} required /></label>
                  </div>
                  <ScopeChecklist
                    title="Permissões desta chave"
                    description="Escolha apenas os acessos necessários para esta chave. As opções estão limitadas às permissões da aplicação."
                    available={application.scopes}
                    value={form.scopes}
                    onChange={scopes => setDeliveryForm(application, { scopes })}
                  />
                  <p className="text-xs text-muted-foreground">O email contém o link e o código. A chave só será criada quando o contato confirmar o código; ela será mostrada uma única vez.</p>
                  <Button type="submit" disabled={busy || partner.status !== "active" || application.status !== "active" || form.scopes.length === 0}><Send className="size-4" /> Enviar link e código</Button>
                </form>
              </details>

              <div className="space-y-2">
                <h4 className="flex items-center gap-2 text-xs font-bold uppercase tracking-wide text-muted-foreground"><ShieldCheck className="size-4" /> Chaves emitidas</h4>
                {application.credentials.length === 0 ? <p className="text-xs text-muted-foreground">Nenhuma chave emitida.</p> : application.credentials.map(credential => {
                  const keyStatus = credential.revokedAt ? "revoked" : new Date(credential.expiresAt).getTime() <= Date.now() ? "expired" : "active";
                  return <div key={credential.id} className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-muted/40 px-3 py-2 text-xs">
                    <div><strong>{credential.label}</strong><p className="mt-1 text-muted-foreground">{credential.scopes.join(", ")}</p><p className="mt-1 text-muted-foreground">Expira em {new Date(credential.expiresAt).toLocaleString("pt-BR")}</p></div>
                    <div className="flex items-center gap-2"><StatusBadge status={keyStatus} />{keyStatus === "active" && <Button variant="outline" size="sm" disabled={busy} onClick={() => {
                      if (window.confirm(`Revogar a chave “${credential.label}”? Essa ação é imediata.`)) {
                        void mutate(`/api/admin/partners/credentials/${credential.id}/revoke`, "POST", {});
                      }
                    }}>Revogar</Button>}</div>
                  </div>;
                })}
              </div>
            </div>;
          })}
        </section>)}
      </>}
    </main>
  </div>;
}

function StatusBadge({ status }: { status: string }) {
  const labels: Record<string, string> = { active: "Ativo", disabled: "Desativado", revoked: "Revogada", expired: "Expirada" };
  return <span className={`rounded-full px-2.5 py-1 text-[10px] font-bold uppercase tracking-wide ${status === "active" ? "bg-primary/10 text-primary" : "bg-muted text-muted-foreground"}`}>{labels[status] ?? status}</span>;
}
