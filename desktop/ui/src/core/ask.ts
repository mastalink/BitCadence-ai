export type AskRequest = {
  request: string;
  role: string;
  remove: string[];
  ask_at_end: boolean;
  repeat: string;
};

export type AskPlan = {
  steps: { id: string; label: string; note: string; gate: boolean }[];
  repeat: string;
};

export type AskClient = {
  role: () => Promise<string>;
  draft: (request: AskRequest) => Promise<AskPlan>;
  start: (request: AskRequest) => Promise<{ repeat: string; repeatError: string }>;
};
