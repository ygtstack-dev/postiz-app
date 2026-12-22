'use client';

import { FC, useEffect } from 'react';
import { useCopilotKit } from '@copilotkit/react-core/v2/context';
import { useToaster } from '@gitroom/react/toaster/toaster';
import { useAiErrorText } from '@gitroom/frontend/components/settings/ai-settings.component';

// CopilotKit shows its errors only to developers
export const AssistantErrors: FC<{ onError: (error: string) => void }> = ({
  onError,
}) => {
  const { copilotkit } = useCopilotKit();

  useEffect(() => {
    const subscription = copilotkit.subscribe({
      onError: ({ error, code }) => {
        // an answer the user stopped or left ends with an error too
        if (code.startsWith('agent_run') && error?.name !== 'AbortError') {
          onError(error?.message || code);
        }
      },
    });
    return () => subscription.unsubscribe();
  }, [copilotkit, onError]);

  return null;
};

export const AssistantErrorsToaster: FC = () => {
  const toaster = useToaster();
  const errorText = useAiErrorText();

  return (
    <AssistantErrors
      onError={(error) => toaster.show(errorText(error), 'warning')}
    />
  );
};
