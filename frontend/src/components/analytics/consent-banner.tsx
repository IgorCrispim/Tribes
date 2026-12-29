"use client";

import { useEffect, useRef } from "react";
import Link from "next/link";
import { Button } from "@/components/ui/button";
import type { ConsentChoice, ConsentState } from "@/lib/analytics.mjs";
import { PRIVACY_PATH } from "@/lib/site-routes.mjs";

const CURRENT_CHOICE_LABELS: Record<ConsentState, string> = {
  accepted: "Sua escolha atual: aceito.",
  declined: "Sua escolha atual: recusado.",
  undecided: "",
};

interface ConsentBannerProps {
  consent: ConsentState;
  /** Aberto pelo rodapé: recebe o foco e o devolve ao fechar. */
  shouldFocus: boolean;
  onChoose: (choice: ConsentChoice) => void;
}

export function ConsentBanner({ consent, shouldFocus, onChoose }: ConsentBannerProps) {
  const bannerRef = useRef<HTMLElement>(null);

  // Reserva espaço no fim da página para o aviso fixo não cobrir botões nem o rodapé.
  useEffect(() => {
    const banner = bannerRef.current;
    if (!banner) return;
    const reserveSpace = () => {
      document.body.style.paddingBottom = `${window.innerHeight - banner.getBoundingClientRect().top}px`;
    };
    const observer = new ResizeObserver(reserveSpace);
    observer.observe(banner);
    return () => {
      observer.disconnect();
      document.body.style.paddingBottom = "";
    };
  }, []);

  useEffect(() => {
    if (!shouldFocus) return;
    const opener = document.activeElement;
    bannerRef.current?.focus();
    return () => { if (opener instanceof HTMLElement) opener.focus(); };
  }, [shouldFocus]);

  return (
    <section
      ref={bannerRef}
      tabIndex={-1}
      aria-label="Aviso de cookies"
      className="fixed inset-x-3 bottom-3 z-50 mx-auto max-w-2xl rounded-2xl border border-border bg-card p-4 shadow-lg sm:flex sm:items-center sm:gap-4"
    >
      <p className="text-xs leading-relaxed text-muted-foreground">
        Usamos o Google Analytics para medir as visitas às páginas públicas, só se você aceitar. A escolha vale para o
        Google Analytics; a medição própria da Tribes está descrita na{" "}
        <Link href={PRIVACY_PATH} className="font-semibold text-primary underline underline-offset-4">política de privacidade</Link>.
        {consent !== "undecided" && <span className="mt-1 block font-semibold text-foreground">{CURRENT_CHOICE_LABELS[consent]}</span>}
      </p>
      <div className="mt-3 flex shrink-0 gap-2 sm:mt-0">
        <Button variant="outline" size="lg" className="flex-1 rounded-full px-5 font-semibold" onClick={() => onChoose("accepted")}>Aceitar</Button>
        <Button variant="outline" size="lg" className="flex-1 rounded-full px-5 font-semibold" onClick={() => onChoose("declined")}>Recusar</Button>
      </div>
    </section>
  );
}
