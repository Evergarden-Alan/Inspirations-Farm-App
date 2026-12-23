export interface RequestGate {
  begin: () => number;
  isLatest: (token: number) => boolean;
  cancel: () => void;
}

export function createRequestGate(): RequestGate {
  let current = 0;
  return {
    begin: () => ++current,
    isLatest: (token: number) => token === current,
    cancel: () => { current += 1; },
  };
}
