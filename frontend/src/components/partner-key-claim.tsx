"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { Check, Copy, KeyRound, LoaderCircle } from "lucide-react";
import { Button } from "@/components/ui/button";

export function PartnerKeyClaim() {
  const [linkToken, setLinkToken] = useState("");
  const [code, setCode] = useState("");
  const [apiKey, setApiKey] = useState("");
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [loading, setLoading] = useState(false);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    const token = new URLSearchParams(window.location.hash.slice(1)).get("token") ?? "";
    if (window.location.hash) window.history.replaceState(null, "", window.location.pathname);
    // This is the intentional handoff from the browser URL fragment into in-memory state.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setLinkToken(token);
  }, []);

  async function claim(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setLoading(true);
    setError("");
    setMessage("");
    try {
      const response = await fetch("/api/partner-key-deliveries/claim", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ linkToken, verificationCode: code }),
        cache: "no-store",
      });
      const body = await response.json().catch(() => null) as { apiKey?: string; error?: string } | null;
      if (!response.ok || !body?.apiKey) throw new Error(body?.error ?? "Não foi possível validar o link e o código.");
      setApiKey(body.apiKey);
      setCode("");
      setLinkToken("");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Não foi possível resgatar a chave.");
    } finally { setLoading(false); }
  }

  async function copyKey() {
    try {
      await navigator.clipboard.writeText(apiKey);
      setCopied(true);
      setMessage("Chave copiada. Guarde-a em um local seguro.");
    } catch {
      setCopied(false);
      setMessage("Não foi possível copiar automaticamente. Selecione e copie a chave exibida.");
    }
  }

  return <main className="flex min-h-screen items-center justify-center bg-background px-4 py-10">
    <section className="surface-card w-full max-w-lg space-y-5 p-6 sm:p-8">
      <div className="flex size-12 items-center justify-center rounded-2xl bg-primary/10 text-primary"><KeyRound className="size-6" /></div>
      <div><p className="text-xs font-bold uppercase tracking-wider text-primary">Tribes · Integrações</p><h1 className="mt-1 font-heading text-2xl font-extrabold">Visualizar chave de API</h1><p className="mt-2 text-sm text-muted-foreground">Informe o código recebido no mesmo email do link para visualizar a chave.</p></div>

      {!linkToken && !apiKey && <div role="alert" className="rounded-xl border border-destructive/30 bg-destructive/5 p-4 text-sm text-destructive">Este link está incompleto ou já foi removido. Abra novamente o link original do email.</div>}

      {linkToken && !apiKey && <form onSubmit={claim} className="space-y-4">
        <label className="block space-y-1.5 text-sm font-medium" htmlFor="verification-code">Código de confirmação
          <input id="verification-code" className="h-12 w-full rounded-lg border border-border bg-background px-4 text-center font-mono text-xl tracking-[0.4em] outline-none focus-visible:ring-2 focus-visible:ring-ring" value={code} onChange={event => setCode(event.target.value.replace(/\D/g, "").slice(0, 6))} inputMode="numeric" autoComplete="one-time-code" pattern="\d{6}" minLength={6} maxLength={6} required autoFocus />
        </label>
        {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
        <Button type="submit" className="w-full" disabled={loading || code.length !== 6}>
          {loading ? <><LoaderCircle className="size-4 animate-spin" /> Validando…</> : "Confirmar e visualizar chave"}
        </Button>
        <p className="text-center text-xs text-muted-foreground">O link e o código expiram em 30 minutos e só podem ser usados uma vez.</p>
      </form>}

      {apiKey && <div className="space-y-4">
        <div role="status" className="rounded-xl border border-primary/30 bg-primary/5 p-4 text-sm">A chave foi criada e está sendo exibida agora. Copie e salve-a em um local seguro; ela não poderá ser mostrada novamente.</div>
        <div className="rounded-xl border border-border bg-muted/40 p-4">
          <p className="mb-2 text-xs font-semibold text-muted-foreground">Sua chave</p>
          <code className="block break-all select-all font-mono text-sm">{apiKey}</code>
        </div>
        <Button className="w-full" onClick={() => void copyKey()}>{copied ? <Check className="size-4" /> : <Copy className="size-4" />}{copied ? "Copiada" : "Copiar chave"}</Button>
        {message && <p role="status" className="text-center text-xs text-muted-foreground">{message}</p>}
        <p className="text-xs text-muted-foreground">Ao sair ou atualizar esta página, a chave deixará de estar disponível.</p>
      </div>}

      <div className="border-t border-border pt-4 text-center"><Button variant="ghost" render={<Link href="/" />}>Voltar à Tribes</Button></div>
    </section>
  </main>;
}
