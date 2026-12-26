export interface ProviderEndpoints {
  kieBaseURL?: string;
  kieUploadBaseURL?: string;
  falQueueBaseURL?: string;
  falBaseURL?: string;
  elevenlabsBaseURL?: string;
  machgenBaseURL?: string;
  wavespeedBaseURL?: string;
  nunchuxBaseURL?: string;
  xBaseURL?: string;
  xaiBaseURL?: string;
  xaiManagementBaseURL?: string;
  openaiBaseURL?: string;
  anthropicBaseURL?: string;
  alibabaBaseURL?: string;
  googleBaseURL?: string;
  geminiBaseURL?: string;
  googleTokenURL?: string;
  flow2apiBaseURL?: string;
  pollIntervalMs?: number;
  timeoutMs?: number;
}

let endpoints: ProviderEndpoints = {};

export function providerEndpoints(): ProviderEndpoints {
  return endpoints;
}

export function configureProviderEndpoints(next: ProviderEndpoints): () => void {
  const previous = endpoints;
  endpoints = { ...next };
  return () => {
    endpoints = previous;
  };
}
