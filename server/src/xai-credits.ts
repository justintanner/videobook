import { createXai } from "@apicity/xai";
import { providerEndpoints } from "./media/endpoints.js";

function cents(value: unknown): number | null {
  if (typeof value !== "string" || !/^-?\d+$/u.test(value)) return null;
  const amount = Number(value);
  return Number.isSafeInteger(amount) ? amount : null;
}

export async function readXaiCredits(apiKey: string, managementApiKey: string) {
  const endpoints = providerEndpoints();
  const provider = createXai({
    apiKey,
    managementApiKey,
    baseURL: endpoints.xaiBaseURL,
    managementBaseURL: endpoints.xaiManagementBaseURL,
    timeout: 5_000,
  });
  const { team_id: teamId } = await provider.get.v1.apiKey();
  if (!teamId?.trim()) throw new Error("Missing xAI team");
  const teams = provider.get.managementApi.v1.billing.teams;
  const [balance, preview] = await Promise.all([
    teams.prepaid.balance(teamId),
    teams.postpaid.invoice.preview(teamId).catch(() => null),
  ]);
  const ledger = cents(balance.total?.val);
  if (ledger === null) throw new Error("Invalid xAI prepaid balance");
  const posted = ledger === 0 ? 0 : -ledger;
  const invoice = preview?.coreInvoice;
  const used = cents(invoice?.prepaidCreditsUsed?.val);
  const remaining = used !== null && cents(invoice?.prepaidCredits?.val) === ledger
    ? posted - Math.abs(used)
    : null;
  return {
    value: posted / 100,
    unit: "USD" as const,
    ...(remaining !== null && Number.isSafeInteger(remaining) ? { estimatedRemainingUsd: remaining / 100 } : {}),
  };
}
