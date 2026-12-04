import { MONTHS } from "@/types";
import type { FixedBill, CardTransaction, IncomeSource, IncomeSourceAmount } from "@/types";

/** Soma o valor líquido das transações (despesas negativas − créditos positivos). */
export function sumTransactions(txs: CardTransaction[]): number {
  return txs.reduce((s, t) => s - t.amount, 0);
}

type PurchaseDateFields = Pick<
  CardTransaction, "month" | "year" | "installment_current" | "transaction_date" | "created_at" | "id"
>;

/** Mês (índice absoluto) da fatura em que caiu a 1ª parcela da compra */
function purchaseMonthIndex(tx: PurchaseDateFields): number {
  return tx.year * 12 + tx.month - 1 - (Math.max(1, tx.installment_current) - 1);
}

/**
 * Ordena lançamentos de cartão da compra mais recente para a mais antiga.
 * A Lançamentos não grava transaction_date, então a data da compra vem do mês da
 * fatura menos as parcelas já pagas (ex: 10/12 em mar/26 = compra de jun/25).
 * Empates (mesmo mês) ficam na ordem em que foram lançados, o mais novo em cima.
 */
export function sortByPurchaseDate<T extends PurchaseDateFields>(txs: T[]): T[] {
  return [...txs].sort((a, b) =>
    purchaseMonthIndex(b) - purchaseMonthIndex(a)
    || (b.transaction_date ?? "").localeCompare(a.transaction_date ?? "")
    || (b.created_at ?? "").localeCompare(a.created_at ?? "")
    || b.id.localeCompare(a.id));
}

/** Conta de dízimo: marcada com is_tithe ou nomeada "dízimo"/"dizimo" (cadastro pela tela de contas) */
export function isTitheBill(bill: Pick<FixedBill, "name" | "is_tithe">): boolean {
  return !!bill.is_tithe || /d[ií]zimo/i.test(bill.name);
}

/** Filtra contas que não são dízimo. */
export function filterRegularBills(bills: FixedBill[]): FixedBill[] {
  return bills.filter(b => !isTitheBill(b));
}

/** Minúsculas e sem acentos/cedilha/til, para comparar textos ("acai" = "Açaí") */
export function normalizeText(text: string): string {
  return text.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().trim();
}

const WORD_START = new RegExp("(^|[\\s\\-/(])(\\p{L})", "gu");

/** Primeira letra de cada palavra em maiúscula; o restante é mantido ("INTER", "NUBANK"). */
export function capitalizeWords(text: string): string {
  return text
    .trim()
    .replace(/\s+/g, " ")
    .replace(WORD_START, (_, sep: string, letter: string) =>
      sep + letter.toLocaleUpperCase("pt-BR"),
    );
}

export function formatCurrency(value: number): string {
  return new Intl.NumberFormat("pt-BR", {
    style: "currency",
    currency: "BRL",
  }).format(value);
}

export function getMonthName(month: number): string {
  return MONTHS[month - 1] || "";
}

/** Data no fuso do usuário, no formato do banco. toISOString usaria UTC e viraria o dia às 21h. */
export function getLocalDateString(date = new Date()): string {
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${date.getFullYear()}-${month}-${day}`;
}

export function getCurrentMonth(): { month: number; year: number } {
  const now = new Date();
  return { month: now.getMonth() + 1, year: now.getFullYear() };
}

export function cn(...classes: (string | undefined | null | false)[]): string {
  return classes.filter(Boolean).join(" ");
}

export function isOverdue(dueDay: number, month: number, year: number): boolean {
  const now = new Date();
  const currentYear = now.getFullYear();
  const currentMonth = now.getMonth() + 1;
  const currentDay = now.getDate();

  if (year < currentYear) return true;
  if (year === currentYear && month < currentMonth) return true;
  if (year === currentYear && month === currentMonth && dueDay < currentDay) return true;
  return false;
}

export type DueUrgency = "overdue" | "today" | "tomorrow" | "soon" | "later";

export interface DueInfo {
  /** Texto legível: "Vence hoje!", "Vence em 3 dias", "Venceu ontem", etc. */
  label: string;
  urgency: DueUrgency;
}

/**
 * Retorna informação detalhada de vencimento relativa à data atual.
 *
 * — overdue  : vencimento já passou (ontem ou mais, ou mês encerrado)
 * — today    : vence hoje
 * — tomorrow : vence amanhã
 * — soon     : vence em 2–5 dias
 * — later    : vence em 6–10 dias (informativo, sem destaque)
 *
 * Retorna null quando o vencimento está a mais de 10 dias ou em mês futuro.
 */
export function getDueInfo(
  dueDay: number | null,
  month: number,
  year: number,
): DueInfo | null {
  if (!dueDay) return null;

  const now          = new Date();
  const currentYear  = now.getFullYear();
  const currentMonth = now.getMonth() + 1;
  const currentDay   = now.getDate();

  // Mês completamente passado (já tratado pelo status "overdue" via isOverdue)
  if (year < currentYear || (year === currentYear && month < currentMonth)) {
    return { label: "Mês encerrado", urgency: "overdue" };
  }

  // Mês futuro → sem urgência
  if (year > currentYear || (year === currentYear && month > currentMonth)) {
    return null;
  }

  // Mês atual: calcula diferença em dias
  const diff = dueDay - currentDay;

  if (diff < -1) {
    const d = Math.abs(diff);
    return { label: `Venceu há ${d} dia${d !== 1 ? "s" : ""}`, urgency: "overdue" };
  }
  if (diff === -1) return { label: "Venceu ontem",   urgency: "overdue"  };
  if (diff === 0)  return { label: "Vence hoje!",    urgency: "today"    };
  if (diff === 1)  return { label: "Vence amanhã",   urgency: "tomorrow" };
  if (diff <= 5)   return { label: `Vence em ${diff} dias`, urgency: "soon"  };
  if (diff <= 10)  return { label: `Vence em ${diff} dias`, urgency: "later" };
  return null;
}

/**
 * Calcula o número da parcela atual de forma dinâmica.
 * Se `installment_start_month/year` estiver preenchido, calcula com base no mês selecionado.
 * Caso contrário, cai de volta para o valor estático armazenado.
 *
 * Retorna null se a parcela ainda não começou ou já terminou.
 */
export function computeInstallment(
  bill: FixedBill,
  viewMonth: number,
  viewYear: number,
): { current: number; total: number } | null {
  if (!bill.installment_total) return null;

  if (bill.installment_start_month != null && bill.installment_start_year != null) {
    const elapsed =
      (viewYear - bill.installment_start_year) * 12 +
      (viewMonth - bill.installment_start_month);
    const current = elapsed + 1; // mês de início = parcela 1

    if (current < 1 || current > bill.installment_total) return null;
    return { current, total: bill.installment_total };
  }

  // Fallback: valor estático
  if (bill.installment_current != null) {
    return { current: bill.installment_current, total: bill.installment_total };
  }

  return null;
}

/** Indica se a conta vale no mês: já iniciada, não encerrada e, se parcelada, dentro do período. */
export function isBillActiveInMonth(bill: FixedBill, month: number, year: number): boolean {
  const abs = year * 12 + month;
  if (bill.stop_month != null && bill.stop_year != null
      && abs >= bill.stop_year * 12 + bill.stop_month) return false;
  if (!bill.installment_total) {
    return bill.start_month == null || bill.start_year == null
      || abs >= bill.start_year * 12 + bill.start_month;
  }
  if (bill.installment_start_month == null || bill.installment_start_year == null) return true;
  return computeInstallment(bill, month, year) !== null;
}

/**
 * Dado um mês/ano de início e um número de parcelas, retorna o mês/ano final.
 */
export function installmentEndDate(
  startMonth: number, startYear: number, total: number
): { month: number; year: number } {
  const totalMonthsIndex = startYear * 12 + startMonth - 1 + (total - 1);
  return {
    month: (totalMonthsIndex % 12) + 1,
    year: Math.floor(totalMonthsIndex / 12),
  };
}

/**
 * Resolve o valor efetivo de uma fonte de renda para um dado mês/ano.
 * Busca o registro mais recente em `amounts` com data de vigência ≤ mês/ano.
 * Fallback: `source.base_amount`.
 */
export function resolveSourceAmount(
  source: IncomeSource,
  month: number,
  year: number,
  amounts: IncomeSourceAmount[],
): number {
  const best = amounts
    .filter(a => a.source_id === source.id)
    .filter(a =>
      a.effective_year < year ||
      (a.effective_year === year && a.effective_month <= month)
    )
    .sort((a, b) => {
      if (a.effective_year !== b.effective_year) return b.effective_year - a.effective_year;
      return b.effective_month - a.effective_month;
    })[0];
  return best?.amount ?? source.base_amount;
}

/**
 * Indica se uma fonte de renda deve aparecer em um dado mês/ano:
 * - Avulsa (is_recurring=false): só no mês/ano exato de one_time_month/year.
 * - Recorrente com start_month/year: só a partir desse mês/ano (inclusive).
 * - Recorrente com stop_month/year: deixa de valer a partir desse mês/ano (inclusive),
 *   ou seja, é o primeiro mês sem a receita (ex: demissão).
 * - Recorrente sem nenhum dos dois: sempre aparece.
 */
export function isSourceActiveInMonth(
  source: IncomeSource,
  month: number,
  year: number,
): boolean {
  if (source.is_recurring === false) {
    return source.one_time_month === month && source.one_time_year === year;
  }
  const abs = year * 12 + month;
  if (source.start_month != null && source.start_year != null
      && abs < source.start_year * 12 + source.start_month) return false;
  if (source.stop_month != null && source.stop_year != null
      && abs >= source.stop_year * 12 + source.stop_month) return false;
  return true;
}

// ── Configuração do saldo acumulado ──────────────────────────────────────────

export interface AccumuladoConfig {
  /** Valor inicial já existente antes do período de acumulação (ex.: poupança) */
  saldoInicial: number;
  /** Mês a partir do qual começa a acumulação (1-12) */
  startMonth: number;
  /** Ano a partir do qual começa a acumulação */
  startYear: number;
}

const ACC_KEY = "renda_acc_config";

function defaultAccConfig(): AccumuladoConfig {
  return { saldoInicial: 0, startMonth: 1, startYear: new Date().getFullYear() };
}

/** Configuração guardada neste navegador, ou null se não houver nenhuma */
export function readStoredAccConfig(): AccumuladoConfig | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = localStorage.getItem(ACC_KEY);
    if (raw) return { ...defaultAccConfig(), ...JSON.parse(raw) };
  } catch {}
  return null;
}

/** Cópia local, para a primeira pintura; o valor oficial vem de loadAccConfig */
export function getAccConfig(): AccumuladoConfig {
  return readStoredAccConfig() ?? defaultAccConfig();
}

export function saveAccConfig(config: AccumuladoConfig): void {
  if (typeof window !== "undefined") {
    localStorage.setItem(ACC_KEY, JSON.stringify(config));
  }
}
