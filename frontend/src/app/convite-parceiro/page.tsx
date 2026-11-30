"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { LoaderCircle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { ThemeToggle } from "@/components/theme/theme-toggle";
import { captureUrlSecret } from "@/lib/url-secret.mjs";
import { clearPartnerSocialInvitationToken, getPartnerSocialInvitationToken, setPartnerSocialInvitationToken } from "@/lib/partner-social-session";

type InvitationPreview = {
  confirmationToken: string;
  partner: { name: string };
  application: { name: string };
  event: { title: string };
  tribe: { id: string; name: string };
};

export default function PartnerSocialInvitationPage() {
  const router = useRouter();
  const [preview, setPreview] = useState<InvitationPreview | null>(null);
  const [error, setError] = useState("");
  const [working, setWorking] = useState(false);

  useEffect(() => {
    let active = true;
    const captured = captureUrlSecret();
    if (captured) setPartnerSocialInvitationToken(captured);
    const token = captured || getPartnerSocialInvitationToken();
    async function load() {
      if (!token) throw new Error("O link do convite está incompleto. Solicite um novo convite ao parceiro.");
      const sessionResponse = await fetch("/api/auth/me", { cache: "no-store", referrerPolicy: "no-referrer" });
      if (!sessionResponse.ok) throw new Error("Não foi possível verificar sua sessão.");
      const { user } = await sessionResponse.json();
      if (!user) {
        router.replace(`/entrar?next=${encodeURIComponent("/convite-parceiro")}`);
        return;
      }
      const response = await fetch("/api/partner-social-invitations/preview", {
        method: "POST", cache: "no-store", referrerPolicy: "no-referrer",
        headers: { "Content-Type": "application/json" }, body: JSON.stringify({ token }),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error ?? "Não foi possível abrir o convite.");
      if (active) setPreview(result as InvitationPreview);
    }
    void load().catch(loadError => { if (active) setError(loadError instanceof Error ? loadError.message : "Falha ao abrir o convite."); });
    return () => { active = false; };
  }, [router]);

  async function respond(action: "confirm" | "decline") {
    if (!preview || working) return;
    setWorking(true); setError("");
    try {
      const response = await fetch(`/api/partner-social-invitations/${action}`, {
        method: "POST", cache: "no-store", referrerPolicy: "no-referrer",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ confirmationToken: preview.confirmationToken }),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error ?? "Não foi possível responder ao convite.");
      clearPartnerSocialInvitationToken();
      if (action === "confirm") {
        router.replace(`/tribos/${encodeURIComponent(result.tribeId)}`);
        router.refresh();
      } else {
        setPreview(null);
        setError("Você recusou o convite. Nenhuma membership foi criada.");
      }
    } catch (responseError) {
      setError(responseError instanceof Error ? responseError.message : "Não foi possível responder ao convite.");
    } finally { setWorking(false); }
  }

  return <main className="relative flex min-h-screen items-center justify-center px-4 py-10">
    <ThemeToggle className="absolute right-4 top-4" />
    <section className="w-full max-w-lg space-y-5 rounded-3xl border border-border bg-card p-6 shadow-lg sm:p-8">
      <h1 className="font-heading text-2xl font-extrabold">Convite para uma tribo</h1>
      {!preview && !error && <p role="status" className="flex items-center gap-2 text-sm text-muted-foreground"><LoaderCircle className="size-4 animate-spin" />Validando convite...</p>}
      {preview && <>
        <div className="space-y-2 rounded-xl bg-muted/50 p-4 text-sm">
          <p><strong>Tribo:</strong> {preview.tribe.name}</p>
          <p><strong>Evento:</strong> {preview.event.title}</p>
          <p><strong>Convite enviado por:</strong> {preview.partner.name} ({preview.application.name})</p>
        </div>
        <p className="text-sm text-muted-foreground">Ao aceitar, sua conta entrará na tribo. O convite não altera a titularidade do ingresso no parceiro.</p>
        <div className="flex flex-wrap gap-3">
          <Button disabled={working} onClick={() => void respond("confirm")}>{working && <LoaderCircle className="size-4 animate-spin" />}Aceitar e entrar</Button>
          <Button disabled={working} variant="outline" onClick={() => void respond("decline")}>Recusar convite</Button>
        </div>
      </>}
      {error && <p role="alert" className={`rounded-xl px-3 py-2 text-sm ${preview ? "border border-destructive/30 bg-destructive/10 text-destructive" : "text-muted-foreground"}`}>{error}</p>}
      {!preview && error && <Button variant="outline" onClick={() => router.push("/entrar")}>Entrar na Tribes</Button>}
    </section>
  </main>;
}
