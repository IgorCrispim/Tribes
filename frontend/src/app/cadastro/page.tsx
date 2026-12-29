import { AuthForm } from "@/components/social/auth-form";
import { buildPageMetadata } from "@/lib/page-metadata";

export const metadata = buildPageMetadata("/cadastro");

export default function RegisterPage() {
  return <AuthForm mode="register" />;
}
