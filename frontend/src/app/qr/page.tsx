import type { Metadata } from "next";
import Image from "next/image";
import Link from "next/link";
import QRCode from "qrcode";

export const metadata: Metadata = {
  title: "Acesse a Tribes pelo QR Code | Tribes",
  description: "Leia o QR Code e conheça a Tribes.",
};

const TRIBES_URL = "https://tribeyourself.com.br";

export default async function QrPage() {
  const qrSvg = await QRCode.toString(TRIBES_URL, {
    type: "svg",
    errorCorrectionLevel: "H",
    margin: 4,
    width: 320,
    color: { dark: "#241c19", light: "#ffffff" },
  });

  return (
    <main className="flex min-h-screen items-center justify-center px-6 py-12">
      <section className="w-full max-w-md text-center">
        <Link href="/" aria-label="Tribes — página inicial" className="inline-flex">
          <Image src="/tribes-logo.svg" alt="Tribes" width={160} height={40} className="h-10 w-auto" />
        </Link>

        <h1 className="mt-10 font-heading text-3xl font-bold tracking-tight sm:text-4xl">
          Encontre sua tribo
        </h1>
        <p className="mx-auto mt-3 max-w-sm text-muted-foreground">
          Aponte a câmera do celular para o código e descubra a Tribes.
        </p>

        <div className="mx-auto mt-8 w-fit rounded-3xl border bg-white p-4 shadow-lg shadow-foreground/5">
          <div
            role="img"
            aria-label="QR Code para acessar o site tribeyourself.com.br"
            className="[&>svg]:block [&>svg]:h-64 [&>svg]:w-64 sm:[&>svg]:h-80 sm:[&>svg]:w-80"
            dangerouslySetInnerHTML={{ __html: qrSvg }}
          />
        </div>

        <p className="mt-6 text-sm text-muted-foreground">
          ou acesse <a href={TRIBES_URL} className="font-semibold text-primary underline underline-offset-4">tribeyourself.com.br</a>
        </p>
      </section>
    </main>
  );
}
