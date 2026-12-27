'use client';

import { createContext, useRef, useState } from 'react';
import { createChat, initialChatState, type Chat, type ChatState } from './chat-store';

export interface ChatApi {
  state: ChatState;
  chat: Chat;
}

export const ChatContext = createContext<ChatApi>({
  state: initialChatState,
  chat: createChat(() => {}),
});

/** Held above pane 01, so the conversation survives tab changes and maximizing. */
export function useChat(): ChatApi {
  const [state, setState] = useState(initialChatState);
  const chat = useRef<Chat | null>(null);
  chat.current ??= createChat(setState);
  return { state, chat: chat.current };
}
