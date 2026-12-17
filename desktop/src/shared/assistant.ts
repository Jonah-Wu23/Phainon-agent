import { createContext, useContext } from 'react';

export const AssistantName = createContext('古代机械');
export function useAssistantName() {
  return useContext(AssistantName);
}
