import { Conversation, Message, MessagePage, User } from './models';

export class ApiError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
  }
}

async function request<T>(path: string, body?: object, accountId?: string): Promise<T> {
  const headers = new Headers();
  if (body !== undefined) headers.set('Content-Type', 'application/json');
  if (accountId !== undefined) headers.set('X-Leafline-User', accountId);

  let response: Response;
  try {
    response = await fetch(`/api${path}`, {
      method: body === undefined ? 'GET' : 'POST',
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(12000),
      cache: 'no-store',
    });
  } catch {
    throw new ApiError('Could not reach the server. Try again in a moment.', 0);
  }

  const result = await response.json().catch(() => null);
  if (!response.ok || result === null) {
    const message = typeof result?.error === 'string'
      ? result.error
      : 'The server is unavailable. Try again in a moment.';
    throw new ApiError(message, response.status);
  }
  return result as T;
}

const threadPath = (peerId: string) => `/messages/${encodeURIComponent(peerId)}`;

export const chatApi = {
  session: () => request<{ user: User | null }>('/session'),
  login: (email: string, password: string) => request<{ user: User }>('/login', { email, password }),
  register: (name: string, email: string, password: string) =>
    request<{ user: User }>('/register', { name, email, password }),
  logout: (accountId: string) => request<{ ok: boolean }>('/logout', {}, accountId),
  people: (accountId: string, query: string, after?: string) => {
    const params = new URLSearchParams({ q: query });
    if (after) params.set('after', after);
    return request<{ people: User[]; hasMore: boolean }>(`/people?${params}`, undefined, accountId);
  },
  conversations: (accountId: string) => request<{ conversations: Conversation[] }>('/conversations', undefined, accountId),
  messages: (accountId: string, peerId: string, before?: number) =>
    request<MessagePage>(threadPath(peerId) + (before === undefined ? '' : `?before=${before}`), undefined, accountId),
  send: (accountId: string, peerId: string, text: string, clientId: string) =>
    request<{ message: Message }>(threadPath(peerId), { text, clientId }, accountId),
  markRead: (accountId: string, peerId: string, through: number) =>
    request<{ ok: boolean }>(`${threadPath(peerId)}/read`, { through }, accountId),
};
