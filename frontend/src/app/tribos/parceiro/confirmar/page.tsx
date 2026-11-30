"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { LoaderCircle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { PasswordInput } from "@/components/ui/password-input";
import { Label } from "@/components/ui/label";
import { ThemeToggle } from "@/components/theme/theme-toggle";
import { captureUrlSecret } from "@/lib/url-secret.mjs";
import { clearPartnerSocialProvisionToken, getPartnerSocialProvisionToken, setPartnerSocialProvisionToken } from "@/lib/partner-social-session";

type ProvisionPreview = {
  confirmationToken: string;
  partner: { name: string };
  application: { name: string };
  tribe: { externalTribeId: string; name: string; description: string; category: string; format: string; city: string; neighborhood: string; isPrivate: boolean };
};

export default function PartnerSocialProvisionConfirmationPage() {
  const router = useRouter();
  const [preview, setPreview] = useState<ProvisionPreview | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [working, setWorking] = useState(false);
  const [confirmedSharing, setConfirmedSharing] = useState(false);
  const [password, setPassword] = useState("");
  const [passwordConfirmation, setPasswordConfirmation] = useState("");

  useEffect(() => {
    let active = true;
    const captured = captureUrlSecret();
    if (captured) setPartnerSocialProvisionToken(captured);
    const token = captured || getPartnerSocialProvisionToken();
    async function load() {
      if (!token) throw new Error("O link de confirmação está incompleto. Solicite um novo envio ao parceiro.");
      const sessionResponse = await fetch("/api/auth/me", { cache: "no-store", referrerPolicy: "no-referrer" });
      if (!sessionResponse.ok) throw new Error("Não foi possível verificar sua sessão.");
      const { user } = await sessionResponse.json();
      if (!user) {
        router.replace(`/entrar?next=${encodeURIComponent("/tribos/parceiro/confirmar")}`);
        return;
      }
      const response = await fetch("/api/partner-social-provisionings/preview", {
        method: "POST", cache: "no-store", referrerPolicy: "no-referrer",
        headers: { "Content-Type": "application/json" }, body: JSON.stringify({ token }),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error ?? "Não foi possível abrir a solicitação.");
      if (active) setPreview(result as ProvisionPreview);
    }
    void load().catch(loadError => { if (active) setError(loadError instanceof Error ? loadError.message : "Falha ao abrir a solicitação."); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [router]);

  async function confirm(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!preview || working) return;
    if (preview.tribe.isPrivate && !confirmedSharing) {
      setError("Confirme o compartilhamento de dados com o parceiro para continuar.");
      return;
    }
    if (preview.tribe.isPrivate && (!password || password !== passwordConfirmation || password.length > 128)) {
      setError("Defina e confirme uma senha para a tribo privada (até 128 caracteres).");
      return;
    }
    setWorking(true); setError("");
    try {
      const body: Record<string, unknown> = {
        confirmationToken: preview.confirmationToken,
        ...(preview.tribe.isPrivate ? { confirmPrivateSharing: true, password, passwordConfirmation } : {}),
      };
      const response = await fetch("/api/partner-social-provisionings/confirm", {
        method: "POST", cache: "no-store", referrerPolicy: "no-referrer",
        headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error ?? "Não foi possível confirmar a tribo.");
      clearPartnerSocialProvisionToken();
      router.replace(`/tribos/${encodeURIComponent(result.socialTribeId)}`);
      router.refresh();
    } catch (confirmError) {
      setError(confirmError instanceof Error ? confirmError.message : "Não foi possível confirmar a tribo.");
    } finally { setWorking(false); }
  }

  async function decline() {
    if (!preview || working) return;
    setWorking(true); setError("");
    try {
      const response = await fetch("/api/partner-social-provisionings/decline", {
        method: "POST", cache: "no-store", referrerPolicy: "no-referrer",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ confirmationToken: preview.confirmationToken }),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error ?? "Não foi possível recusar a solicitação.");
      clearPartnerSocialProvisionToken();
      setPreview(null);
      setError("Solicitação recusada. Nenhuma tribo social ou membership foi criada.");
    } catch (declineError) {
      setError(declineError instanceof Error ? declineError.message : "Não foi possível recusar a solicitação.");
    } finally { setWorking(false); }
  }

  return <main className="relative flex min-h-screen items-center justify-center px-4 py-10">
    <ThemeToggle className="absolute right-4 top-4" />
    <section className="w-full max-w-xl space-y-5 rounded-3xl border border-border bg-card p-6 shadow-lg sm:p-8">
      <h1 className="font-heading text-2xl font-extrabold">Confirmar criação da tribo</h1>
      {loading && !preview && !error ? <p role="status" className="flex items-center gap-2 text-sm text-muted-foreground"><LoaderCircle className="size-4 animate-spin" />Validando solicitação...</p> : null}
      {preview && <>
        <div className="space-y-2 rounded-xl bg-muted/50 p-4 text-sm">
          <p><strong>Parceiro:</strong> {preview.partner.name} ({preview.application.name})</p>
          <p><strong>Tribo:</strong> {preview.tribe.name}</p>
          <p>{preview.tribe.description}</p>
          <p>{preview.tribe.category} · {preview.tribe.format} · {preview.tribe.city}{preview.tribe.neighborhood ? ` · ${preview.tribe.neighborhood}` : ""}</p>
          <p><strong>Privacidade:</strong> {preview.tribe.isPrivate ? "Fechada — entrada por convite" : "Pública"}</p>
        </div>
        <p className="text-sm text-muted-foreground">Ao confirmar, sua conta será a moderadora inicial e membro da tribo. O parceiro ficará vinculado ao recurso; os dados exibidos acima poderão ser consultados pela integração. Atualizações da tribo social continuam sob controle de sua moderação.</p>
        <form onSubmit={confirm} className="space-y-4">
          {preview.tribe.isPrivate && <>
            <label className="flex items-start gap-3 text-sm"><input type="checkbox" checked={confirmedSharing} onChange={event => setConfirmedSharing(event.target.checked)} className="mt-1" /><span>Confirmo que autorizo o compartilhamento dos metadados desta tribo privada com {preview.partner.name} ({preview.application.name}).</span></label>
            <div className="space-y-1.5"><Label htmlFor="tribe-password">Senha da tribo privada</Label><PasswordInput id="tribe-password" value={password} onChange={event => setPassword(event.target.value)} maxLength={128} required /></div>
            <div className="space-y-1.5"><Label htmlFor="tribe-password-confirmation">Confirme a senha da tribo</Label><PasswordInput id="tribe-password-confirmation" value={passwordConfirmation} onChange={event => setPasswordConfirmation(event.target.value)} maxLength={128} required /></div>
          </>}
          {error && <p role="alert" className="rounded-xl border border-destructive/30 bg-destructive/10 px-3 py-2 text-sm text-destructive">{error}</p>}
          <div className="flex flex-wrap gap-3">
            <Button type="submit" disabled={working}>{working && <LoaderCircle className="size-4 animate-spin" />}{working ? "Confirmando..." : "Confirmar e criar tribo"}</Button>
            <Button type="button" variant="outline" disabled={working} onClick={() => void decline()}>Recusar solicitação</Button>
          </div>
        </form>
      </>}
      {!preview && error && <><p role="alert" className="rounded-xl border border-destructive/30 bg-destructive/10 px-3 py-2 text-sm text-destructive">{error}</p><Button variant="outline" onClick={() => router.push("/entrar")}>Entrar na Tribes</Button></>}
    </section>
  </main>;
}
