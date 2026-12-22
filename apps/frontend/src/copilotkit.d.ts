// The types of this entry point need a newer module resolution than the
// project has, only what is used is declared
declare module '@copilotkit/react-core/v2/context' {
  export const useCopilotKit: () => {
    copilotkit: {
      subscribe(subscriber: {
        onError(event: { error: Error; code: string }): void;
      }): { unsubscribe(): void };
    };
  };
}
