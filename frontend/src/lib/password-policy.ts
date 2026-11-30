export const PASSWORD_MIN_LENGTH = 12;
export const PASSWORD_MAX_LENGTH = 128;
export const PASSWORD_HINT = "Use pelo menos 12 caracteres. Frases-senha longas são permitidas; evite senhas comuns.";

// Mesma regra do backend (backend/security.mjs). Vale apenas para criar ou
// redefinir senha. O login não valida, para não bloquear contas antigas.
export function passwordPolicyError(password: string): string | null {
  if (password.length < PASSWORD_MIN_LENGTH || password.length > PASSWORD_MAX_LENGTH) {
    return `A senha deve ter entre ${PASSWORD_MIN_LENGTH} e ${PASSWORD_MAX_LENGTH} caracteres.`;
  }
  if (["password", "password123", "123456789012", "qwerty123456", "letmein123456", "welcome123456", "iloveyou123", "admin123456", "senha123456", "senha123456789"].includes(password.toLowerCase())) return "Escolha uma senha menos comum.";
  return null;
}
