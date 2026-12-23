export {};

declare global {
  interface Window {
    __fixtureXss?: number;
  }
}
