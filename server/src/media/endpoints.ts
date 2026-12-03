export interface ProviderEndpoints {
  kieBaseURL?: string;
  kieUploadBaseURL?: string;
  falQueueBaseURL?: string;
  falBaseURL?: string;
  elevenlabsBaseURL?: string;
  machgenBaseURL?: string;
  wavespeedBaseURL?: string;
  nunchuxBaseURL?: string;
  xaiBaseURL?: string;
  openaiBaseURL?: string;
  alibabaBaseURL?: string;
  googleBaseURL?: string;
  googleTokenURL?: string;
  googleFlowBaseURL?: string;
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
