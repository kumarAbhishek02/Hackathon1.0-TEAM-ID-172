export interface User {
  id: string;
  name: string;
  handle: string;
  email?: string;
  avatar?: string;
  color?: string;
}

export interface Message {
  id: number;
  senderId: string;
  recipientId: string;
  text: string;
  createdAt: string;
}

export interface Conversation {
  person: User;
  lastMessage: Message;
  unread: number;
}

export interface MessagePage {
  messages: Message[];
  hasMore: boolean;
}
