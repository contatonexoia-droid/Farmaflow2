export const DEFAULT_PEC_LOYALTY_NAME = "Clube Fidelidade / PEC";
export const DEFAULT_PEC_LOYALTY_NOTICE =
  "Informe seu CPF para aplicarmos seu desconto Fidelidade / PEC no sistema da loja e confirmarmos o valor atualizado no WhatsApp antes da entrega.";

export function sanitizeCpf(value?: string | null): string {
  return String(value || "").replace(/\D/g, "").slice(0, 11);
}

export function formatCpf(value?: string | null): string {
  const digits = sanitizeCpf(value);
  if (digits.length <= 3) return digits;
  if (digits.length <= 6) return `${digits.slice(0, 3)}.${digits.slice(3)}`;
  if (digits.length <= 9) {
    return `${digits.slice(0, 3)}.${digits.slice(3, 6)}.${digits.slice(6)}`;
  }
  return `${digits.slice(0, 3)}.${digits.slice(3, 6)}.${digits.slice(6, 9)}-${digits.slice(9, 11)}`;
}

export function isValidCpf(value?: string | null): boolean {
  const cpf = sanitizeCpf(value);
  if (cpf.length !== 11) return false;
  if (/^(\d)\1{10}$/.test(cpf)) return false;

  let sum = 0;
  for (let i = 0; i < 9; i++) {
    sum += Number(cpf[i]) * (10 - i);
  }
  let remainder = (sum * 10) % 11;
  if (remainder === 10 || remainder === 11) remainder = 0;
  if (remainder !== Number(cpf[9])) return false;

  sum = 0;
  for (let i = 0; i < 10; i++) {
    sum += Number(cpf[i]) * (11 - i);
  }
  remainder = (sum * 10) % 11;
  if (remainder === 10 || remainder === 11) remainder = 0;
  return remainder === Number(cpf[10]);
}
